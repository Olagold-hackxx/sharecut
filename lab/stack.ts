// The whole product on a local chain: CKB, shop node, hosted node, payout service, pages.
import { execFileSync, type ChildProcess } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Devnet, ROOT, rpc, until, type FnnNode } from "./devnet.ts";
import { Testnet } from "./testnet.ts";
import { chromium } from "./browser.ts";

export const BIN = process.env.SHARECUT_BIN ?? join(ROOT, "service/target/debug/sharecut");

/** `LAB_NET=testnet` runs on public testnet. Anything else is a private local chain. */
export const TESTNET = process.env.LAB_NET === "testnet";
/** How long to wait for things that need blocks. */
export const CHAIN_MS = TESTNET ? 12 * 60_000 : 60_000;

export interface StackOptions {
  dir: string;
  port: number;
  /** Shorter waits than production, so a run takes seconds. */
  timing?: Record<string, number>;
  channel?: Record<string, number>;
}

export class Stack {
  net: Devnet;
  shop!: FnnNode;
  hosted!: FnnNode;
  service?: ChildProcess;
  readonly origin: string;
  readonly config: string;
  shopKey = "";
  readonly opts: StackOptions;

  constructor(opts: StackOptions) {
    this.opts = opts;
    this.net = new (TESTNET ? Testnet : Devnet)(opts.dir, opts.port);
    this.origin = `http://127.0.0.1:${opts.port + 6}`;
    this.config = join(opts.dir, "sharecut.toml");
  }

  async start(): Promise<void> {
    if (!existsSync(BIN)) throw new Error(`${BIN} is missing: run "cargo build" in service/`);
    if (!existsSync(join(ROOT, "web/dist/index.html"))) throw new Error(`web/dist is missing: run "npm ci && npm run build" in web/`);
    const { net, opts } = this;
    await net.start();
    [this.shop, this.hosted] = await Promise.all([net.startFnn("shop", 0, "11".repeat(32)), net.startFnn("hosted", 1, "22".repeat(32))]);
    await net.fund(this.shop, 1_000_000);
    await net.fund(this.hosted, 200_000);
    // Starter grants come from their own wallet, as in production.
    const grantKey = net instanceof Testnet ? net.key("grant") : join(opts.dir, "grant.key");
    if (!TESTNET) writeFileSync(grantKey, "33".repeat(32));
    const info = await net.cli(["util", "key-info", "--privkey-path", grantKey]);
    const grantAddr = info.match(/testnet: (ckt1\w+)/)![1];
    if (net instanceof Testnet) await net.claim(grantAddr, info.match(/lock_arg: (0x\w+)/)![1]);
    else {
      await net.confirm(await net.transfer(grantAddr, 100_000));
      writeFileSync(join(opts.dir, "browser.yml"), net.browserConfig("http://set-by-page.invalid"));
    }
    const table = (o: Record<string, number>) => Object.entries(o).map(([k, v]) => `${k} = ${v}`).join("\n");
    writeFileSync(this.config, `network = "${TESTNET ? "testnet" : "devnet"}"
listen = "127.0.0.1:${opts.port + 6}"
db = "${join(opts.dir, "sharecut.db")}"
web_dir = "${join(ROOT, "web/dist")}"

[shop_node]
rpc_url = "${this.shop.rpcUrl}"
browser_addr = "/ip4/127.0.0.1/tcp/${this.shop.p2pPort}/ws"
local_addr = "/ip4/127.0.0.1/tcp/${this.shop.p2pPort}"

[hosted_node]
rpc_url = "${this.hosted.rpcUrl}"
${TESTNET ? "funding_ckb = 9000" : ""}

[ckb]
rpc_url = "${net.ckbUrl}"
cli_path = "${join(ROOT, ".cache/bin/ckb-cli")}"
grant_key_path = "${grantKey}"

[channel]
${table({ max_grants_per_promoter: 10, ...opts.channel })}

[timing]
${table({ poll_ms: 300, rpc_timeout_ms: 4000, resolve_grace_ms: 6000, backoff_min_ms: 500, backoff_max_ms: 3000, open_timeout_ms: CHAIN_MS, grant_retry_ms: CHAIN_MS / 3, ...opts.timing })}

[limits]
registrations_per_hour = 1000
sales_per_hour = 10000

${TESTNET ? "" : `[browser]
node_config = "${join(opts.dir, "browser.yml")}"
chain_spec = "${net.specPath()}"`}
`);
    this.shopKey = this.cli(["add-shop", "test-shop", "Mama Tee Kitchen"]).match(/#(\w+)/)![1];
    await this.startService();
    await until("hosted channel", async () =>
      (await rpc(this.hosted.rpcUrl, "list_channels", [{}])).channels.some((c: any) => c.state.state_name === "ChannelReady"), CHAIN_MS);
  }

  cli(args: string[]): string {
    return execFileSync(BIN, ["-c", this.config, ...args], { encoding: "utf8", env: { ...process.env, RUST_LOG: "warn" } });
  }

  async startService(fault = ""): Promise<void> {
    this.service = this.net.spawn("service", BIN, ["-c", this.config, "serve"], { SHARECUT_FAULT: fault, RUST_LOG: "info", NO_COLOR: "1" });
    await until("service", async () => (await fetch(`${this.origin}/api/config`)).ok, 20_000, 100);
  }

  async restartService(fault = ""): Promise<void> {
    await this.net.kill(this.service);
    await this.startService(fault);
  }

  async api<T = any>(path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    const res = await fetch(this.origin + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const data: any = await res.json();
    if (!res.ok) throw new Error(`${path}: ${res.status} ${data.error}`);
    return data;
  }

  stop(): Promise<void> {
    return this.net.stop();
  }
}

/** A promoter using the real promoter page, with the official Fiber node inside it. */
export class PromoterTab {
  page: any;
  id = "";
  name = "";
  readonly stack: Stack;
  readonly context: any;
  constructor(stack: Stack, context: any) {
    this.stack = stack;
    this.context = context;
  }

  static async signup(stack: Stack, browser: any, name: string, shop = "demo", options = {}): Promise<PromoterTab> {
    const t = new PromoterTab(stack, await browser.newContext(options));
    t.name = name;
    // The pages open in Chinese. The lab reads the English ones; flows.ts also walks some in Chinese.
    await t.context.addInitScript(() => localStorage.setItem("sharecut.lang", "en"));
    await t.open(`?shop=${shop}`);
    await t.page.getByLabel("Nickname").fill(name);
    await t.page.getByRole("button", { name: "Get my QR" }).click();
    await t.page.getByRole("heading", { name, exact: true }).waitFor({ timeout: 30_000 });
    t.id = (await t.page.locator("svg.qr").getAttribute("aria-label")).match(/code (\w{8})$/)[1];
    return t;
  }
  async open(query = ""): Promise<void> {
    this.page = await this.context.newPage();
    await this.page.goto(`${this.stack.origin}/promoter${query}`);
  }
  async close(): Promise<void> {
    await this.page.close();
  }
  async ready(): Promise<void> {
    await this.page.locator(".pill.good", { hasText: "Ready" }).first().waitFor({ timeout: CHAIN_MS });
  }
  /** Shannons the wallet inside the page says it holds. */
  async balance(): Promise<bigint> {
    return BigInt((await this.page.evaluate(() => document.body.dataset.balance)) ?? 0);
  }
}

export { chromium };
