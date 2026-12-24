// Walks the real pages through every way to join, buy and get paid, on a local chain.
//   node lab/flows.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CKB, ROOT, sleep, until } from "./devnet.ts";
import { chromium, PromoterTab, Stack } from "./stack.ts";

const s = new Stack({ dir: join(ROOT, ".run/flows"), port: 22600 });
const browser = await chromium.launch();
const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, acceptDownloads: true };
const t0 = Date.now();
const ok = (what: string) => console.log(`ok   ${what} (${Math.round((Date.now() - t0) / 1000)} s)`);
const check = (yes: unknown, what: string) => { if (!yes) throw new Error(what); };
const sent = async (sale: string) => (await s.api(`/api/sales/${sale}`)).receipt.payout_status === "sent";

async function ownWallet(tab: PromoterTab): Promise<void> {
  const page = await (await browser.newContext(phone)).newPage();
  await page.goto(`${s.origin}/r/${tab.id}?lang=en`); // what an English QR holds
  await page.getByRole("button", { name: /Ankara/ }).click();
  await page.getByRole("button", { name: "Pay from my own test wallet" }).click();
  const box = page.locator(".faucet");
  await box.waitFor({ timeout: 40_000 });
  const need = Number((await box.locator("..").innerText()).match(/at least (\d+)/)![1]);
  await s.net.transfer(await box.locator("code").innerText(), need); // stands in for the faucet
  await page.getByText(`${tab.name} got ₦250`).waitFor({ timeout: 60_000 });
  ok(`a customer paid from their own browser wallet, funded with exactly the ${need} CKB asked for`);
}

async function counterByCamera(tab: PromoterTab): Promise<void> {
  // The promoter shares their WhatsApp status picture; the shop's camera sees that picture.
  const [file] = await Promise.all([tab.page.waitForEvent("download"), tab.page.getByRole("button", { name: "Share on WhatsApp status" }).click()]);
  const picture = `data:image/png;base64,${readFileSync(await file.path()).toString("base64")}`;
  const page = await (await browser.newContext(phone)).newPage();
  await page.addInitScript((src: string) => {
    navigator.mediaDevices.getUserMedia = async () => {
      const img = Object.assign(new Image(), { src });
      await img.decode();
      const c = Object.assign(document.createElement("canvas"), { width: 720, height: 1280 });
      setInterval(() => c.getContext("2d")!.drawImage(img, 0, 0, 720, 1280), 100);
      return c.captureStream(10);
    };
  }, picture);
  await page.goto(`${s.origin}/counter#${s.shopKey}`);
  await page.getByRole("button", { name: "登记推荐销售" }).click();
  await page.getByLabel("销售金额（奈拉）").fill("3500", { timeout: 15_000 });
  check(await page.getByRole("radio", { name: "WhatsApp 动态" }).isChecked(), "the counter should know the code came from WhatsApp");
  await page.getByText("群聊", { exact: true }).click(); // the owner corrects it
  await page.screenshot({ path: join(s.opts.dir, "counter.png") });
  await page.getByRole("button", { name: "登记销售" }).click();
  await page.getByText(`${tab.name} 已收到 ₦175`).waitFor({ timeout: 30_000 });
  ok("the counter, in Chinese: the camera read the WhatsApp picture, and the shop logged a sale");
}

async function hosted(tab: PromoterTab): Promise<void> {
  await tab.page.getByRole("button", { name: "Use a hosted account" }).click();
  await tab.page.getByRole("heading", { name: "Hosted account" }).waitFor();
  await tab.close();
  const { receipt: r } = await s.api("/api/sales", { promoter: tab.id, naira: 5000, channel: "group_chat", client_ref: "flows-hosted-1" });
  await s.api(`/api/sales/${r.sale_hash}/pay-demo`, {});
  await until("hosted payout", () => sent(r.sale_hash), 30_000);
  ok("a hosted promoter was paid with their page closed");
}

try {
  await s.start();
  const tabs = await Promise.all(["Ada", "Bola", "Chidi", "Dayo"].map((n) => PromoterTab.signup(s, browser, n, n === "Bola" ? "test-shop" : "demo", phone)));
  await Promise.all(tabs.map((t) => t.ready()));
  ok("four promoters who joined at the same moment are all ready");
  const [ada, bola, chidi] = tabs;
  await Promise.all([ownWallet(ada), counterByCamera(bola), hosted(chidi)]);
  await sleep(2500);
  check((await ada.balance()) === (25n * CKB) / 10n, "Ada's wallet should hold 2.5 CKB");
  check((await bola.balance()) === (175n * CKB) / 100n, "Bola's wallet should hold 1.75 CKB");

  const look = await bola.context.newPage();
  await look.goto(`${s.origin}/receipts`);
  await look.locator(".receipt").first().waitFor();

  const out = join(s.opts.dir, "logs");
  const day = new Date(Date.now() + 3_600_000).toISOString().slice(0, 10);
  for (let i = 0; i < 2; i++) s.cli(["export-logs", "--day", day, "--out", out]); // the second must not fail or change lines
  const text = readFileSync(join(out, `${day}.jsonl`), "utf8");
  const log = text.trim().split("\n").map((l) => JSON.parse(l));
  const pilot = log.filter((e) => e.type === "sale_logged" && e.kind === "pilot");
  check(pilot.length === 1 && pilot[0].channel === "group_chat" && pilot[0].time_to_log_ms > 0, "the shop sale should be logged with its channel and time to log");
  check(log.filter((e) => e.type === "payout_sent").length === 3, "three payouts should be logged");
  check(log.filter((e) => e.type === "receipts_viewed").length === 1, "the promoter's visit to the receipts page should be logged once");
  check(!tabs.some((t) => text.includes(t.id) || text.includes(t.name)), "the public log must not hold promoter codes or names");
  s.cli(["audit"]);
  ok("the log has the channel, time to log and no names, and the audit agrees with the node");
} catch (e) {
  console.error("FAILED", e);
  process.exitCode = 1;
} finally {
  await browser.close();
  await s.stop();
  process.exit();
}
