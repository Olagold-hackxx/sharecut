// Week 1 spike. Proves the one thing everything else depends on:
// an unpatched FNN node can open a private one-way channel to the official browser
// node and keysend to it with the sale's payment hash in custom_records.
// Also times FNN's own invoice events against polling get_invoice.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Devnet, ROOT, CKB, hex, rpc, sleep, until } from "./devnet.ts";
import { chromium, serve } from "./browser.ts";

const port = Number(process.env.PORT_BASE ?? 21100);
const net = new Devnet(join(ROOT, ".run/spike"), port);
const t0 = Date.now();
const log = (...a: unknown[]) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s`, ...a);
let browser: any, server: any;

try {
  await net.start();
  const shop = await net.startFnn("shop", 0, "11".repeat(32));
  await net.fund(shop, 100_000);
  const payer = await net.startFnn("payer", 1, "22".repeat(32));
  await net.fund(payer, 100_000);
  log("chain, shop and payer nodes up");

  const origin = `http://127.0.0.1:${port + 9}`;
  server = await serve(port + 9, {
    "/": { type: "text/html", body: "<!doctype html><title>spike</title>" },
    "/fiber.js": { type: "text/javascript", path: join(ROOT, "web/node_modules/@nervosnetwork/fiber-js/dist/index.js") },
  }, net.ckbUrl);
  browser = await chromium.launch();
  const page = await browser.newPage();
  page.on("pageerror", (e: Error) => log("page error:", e.message));
  await page.goto(origin);
  const info = await page.evaluate(async ([config, spec]: string[]) => {
    const w = window as any;
    const { Fiber, randomSecretKey } = await import("/fiber.js" as string);
    w.fiber = new Fiber();
    await w.fiber.start(config, randomSecretKey(), randomSecretKey(), spec, "error", "/spike");
    return w.fiber.nodeInfo();
  }, [net.browserConfig(`${origin}/ckb-rpc`), readFileSync(net.specPath(), "utf8")]);
  log("browser node up", info.version, info.pubkey);
  log("browser auto-accept needs its own CKB:", BigInt(info.auto_accept_channel_ckb_funding_amount) / CKB, "CKB");

  await page.evaluate((address: string) => (window as any).fiber.connectPeer({ address }), `/ip4/127.0.0.1/tcp/${shop.p2pPort}/ws`);
  await until("browser peer", async () => (await rpc(shop.rpcUrl, "list_peers")).peers.some((p: any) => p.pubkey === info.pubkey));
  log("browser connected to shop over WebSocket");

  // Without this grant the browser cannot accept a channel at all (see FIBER_NOTES.md).
  await net.confirm(await net.transfer(await net.addressOf(info.default_funding_lock_script.args), 200));
  await until("channel accepted", async () => {
    await rpc(shop.rpcUrl, "open_channel", [{ pubkey: info.pubkey, funding_amount: hex(500n * CKB), public: false, one_way: true }]);
    return true;
  });
  const ready = async (n: { rpcUrl: string }, pubkey: string) =>
    (await rpc(n.rpcUrl, "list_channels", [{ pubkey }])).channels.find((c: any) => c.state.state_name === "ChannelReady");
  const ch = await until("one-way channel ready", () => ready(shop, info.pubkey), 90_000);
  log("private one-way channel ready; public:", ch.is_public, "one_way:", ch.is_one_way, "shop can send", Number(BigInt(ch.local_balance)) / 1e8, "CKB");

  await rpc(payer.rpcUrl, "connect_peer", [{ address: `/ip4/127.0.0.1/tcp/${shop.p2pPort}` }]);
  await until("payer peer", async () => (await rpc(payer.rpcUrl, "list_peers")).peers.length);
  await until("payer open", async () => (await rpc(payer.rpcUrl, "open_channel", [{ pubkey: shop.pubkey, funding_amount: hex(5000n * CKB), public: false }]), true));
  await until("payer channel", () => ready(payer, shop.pubkey), 90_000);

  // Events versus polling, over 5 invoices.
  const ws = new WebSocket(shop.rpcUrl.replace("http", "ws"));
  const pushed = new Map<string, number>();
  await new Promise((r) => (ws.onopen = r));
  ws.onmessage = (m) => {
    const ev = JSON.parse(String(m.data)).params?.result?.PutCkbInvoiceStatus;
    if (ev?.invoice_status === "Paid") pushed.set(ev.payment_hash, Date.now());
  };
  ws.send(JSON.stringify({ id: 1, jsonrpc: "2.0", method: "subscribe_store_changes", params: [] }));
  let sale = "";
  for (let i = 0; i < 5; i++) {
    const inv = await rpc(shop.rpcUrl, "new_invoice", [{ amount: hex(50n * CKB), currency: "Fibd", description: "spike sale" }]);
    sale = inv.invoice.data.payment_hash;
    const start = Date.now();
    await rpc(payer.rpcUrl, "send_payment", [{ invoice: inv.invoice_address }]);
    await until("invoice paid", async () => (await rpc(shop.rpcUrl, "get_invoice", [{ payment_hash: sale }])).status === "Paid", 20_000, 50);
    const polled = Date.now() - start;
    await sleep(100);
    const ev = pushed.get(sale);
    log(`sale ${sale}: polling saw Paid after ${polled} ms, event after ${ev ? ev - start + " ms" : "never"}`);
  }
  ws.close();

  const before = (await page.evaluate(() => (window as any).fiber.listChannels({}))).channels[0].local_balance;
  const sent = await rpc(shop.rpcUrl, "send_payment", [{
    target_pubkey: info.pubkey, amount: hex((25n * CKB) / 10n), keysend: true, custom_records: { "0x1": sale },
  }]);
  const done = await until("keysend success", async () => {
    const p = await rpc(shop.rpcUrl, "get_payment", [{ payment_hash: sent.payment_hash }]);
    if (p.status === "Failed") throw new Error(p.failed_error);
    return p.status === "Success" && p;
  }, 30_000);
  const after = (await page.evaluate(() => (window as any).fiber.listChannels({}))).channels[0].local_balance;
  log("keysend", done.status, done.payment_hash);
  log("custom_records on the payment:", JSON.stringify(done.custom_records));
  log("browser balance", Number(BigInt(before)) / 1e8, "->", Number(BigInt(after)) / 1e8, "CKB");
  const listed = (await rpc(shop.rpcUrl, "list_payments", [{}])).payments.filter((p: any) => Object.values(p.custom_records ?? {}).includes(sale));
  if (listed.length !== 1 || BigInt(after) - BigInt(before) !== (25n * CKB) / 10n) throw new Error("spike failed");
  log("PASS: list_payments finds exactly one payout for that sale");
} catch (e) {
  console.error("SPIKE FAILED", e);
  process.exitCode = 1;
} finally {
  await browser?.close();
  server?.close();
  await net.stop();
  process.exit();
}
