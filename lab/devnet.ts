// A throwaway local CKB chain with unpatched FNN nodes on it.
//
// The Fiber contracts are deployed by transaction and wired in through the `scripts`
// config, the same mechanism testnet uses, so the browser node needs no patches either.
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
export const ROOT = resolve(import.meta.dirname, "..");
const BIN = join(ROOT, ".cache/bin");
const CONTRACTS = join(ROOT, ".cache/contracts");
const DEV_ARG = "0xc8328aabcd9b9e8e64fbc566c4385c3bdeb219d7";
export const CKB = 100_000_000n;
export const hex = (n: bigint | number) => "0x" + n.toString(16);
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function until<T>(what: string, fn: () => Promise<T | undefined | false | null>, ms = 60_000, every = 200): Promise<T> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
      last = undefined;
    } catch (e) {
      last = e;
    }
    await sleep(every);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${last}` : ""}`);
}

export async function rpc(url: string, method: string, params: unknown[] = []): Promise<any> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }),
    signal: AbortSignal.timeout(20_000),
  });
  const body: any = await res.json();
  if (body.error) throw new Error(`${method}: ${body.error.message}${body.error.data ? ` (${JSON.stringify(body.error.data)})` : ""}`);
  return body.result;
}

export interface FnnNode {
  name: string;
  dir: string;
  rpcUrl: string;
  p2pPort: number;
  pubkey: string;
  proc?: ChildProcess;
}

export class Devnet {
  readonly dir: string;
  readonly port: number;
  readonly ckbUrl: string;
  private procs = new Set<ChildProcess>();
  private miner?: NodeJS.Timeout;
  scriptsYaml = "";
  /** Local nodes live as long as this process, so a new one each time will do. */
  private readonly password = randomBytes(16).toString("hex");

  constructor(dir: string, portBase: number) {
    this.dir = dir;
    this.port = portBase;
    this.ckbUrl = `http://127.0.0.1:${portBase}`;
  }

  spawn(name: string, cmd: string, args: string[], env: Record<string, string> = {}): ChildProcess {
    const log = createWriteStream(join(this.dir, `${name}.log`), { flags: "a" });
    const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    p.stdout!.pipe(log, { end: false });
    p.stderr!.pipe(log, { end: false });
    this.procs.add(p);
    p.on("exit", () => this.procs.delete(p));
    return p;
  }

  async kill(p: ChildProcess | undefined, signal: NodeJS.Signals = "SIGKILL"): Promise<void> {
    if (!p || p.exitCode !== null || p.signalCode !== null) return;
    const gone = new Promise((r) => p.once("exit", r));
    p.kill(signal);
    await gone;
  }

  async start(): Promise<void> {
    rmSync(this.dir, { recursive: true, force: true });
    mkdirSync(this.dir, { recursive: true });
    const c = join(this.dir, "ckb");
    await run(join(BIN, "ckb"), ["init", "-C", c, "-c", "dev", "--force", "--ba-arg", DEV_ARG]);
    const toml = readFileSync(join(c, "ckb.toml"), "utf8")
      .replace('"127.0.0.1:8114"', `"127.0.0.1:${this.port}"`)
      .replace("/ip4/0.0.0.0/tcp/8115", `/ip4/127.0.0.1/tcp/${this.port + 1}`)
      .replace(/^modules = \[/m, 'modules = ["Indexer", "IntegrationTest", ')
      .replace('filter = "info"', 'filter = "warn"');
    writeFileSync(join(c, "ckb.toml"), toml);
    // `ckb init` writes the public test key that owns the local chain's coins into its spec.
    const key = readFileSync(this.specPath(), "utf8").match(new RegExp(`private key: ([0-9a-f]{64})(?:(?!private key)[^])*?args = "${DEV_ARG}"`))?.[1];
    if (!key) throw new Error("the dev chain spec has no test key");
    writeFileSync(join(this.dir, "dev.key"), key);
    this.spawn("ckb", join(BIN, "ckb"), ["run", "-C", c, "--indexer"]);
    await until("ckb rpc", () => rpc(this.ckbUrl, "get_tip_header"));
    await this.mine(5);
    await this.deployContracts();
    // One block every 400 ms keeps confirmations quick without busy-looping.
    this.miner = setInterval(() => void rpc(this.ckbUrl, "generate_block").catch(() => {}), 400);
  }

  async mine(n: number): Promise<void> {
    for (let i = 0; i < n; i++) await rpc(this.ckbUrl, "generate_block");
  }

  async cli(args: string[]): Promise<string> {
    const { stdout } = await run(join(BIN, "ckb-cli"), ["--url", this.ckbUrl, ...args], {
      env: { ...process.env, HOME: this.dir },
    });
    return stdout.trim();
  }

  async transfer(to: string, ckb: number, extra: string[] = []): Promise<string> {
    const out = await this.cli(["wallet", "transfer", "--privkey-path", join(this.dir, "dev.key"), "--to-address", to,
      "--capacity", String(ckb), "--fee-rate", "2000", ...extra]);
    const tx = out.match(/0x[0-9a-f]{64}/)?.[0];
    if (!tx) throw new Error(`ckb-cli: no tx hash in ${out}`);
    return tx;
  }

  async confirm(tx: string): Promise<void> {
    await until(`tx ${tx}`, async () => {
      if (!this.miner) await this.mine(1);
      return (await rpc(this.ckbUrl, "get_transaction", [tx])).tx_status.status === "committed";
    });
  }

  private async deployContracts(): Promise<void> {
    const dev = (await this.cli(["util", "key-info", "--privkey-path", join(this.dir, "dev.key")])).match(/testnet: (ckt1\w+)/)![1];
    const deployed: Record<string, { tx: string; hash: string }> = {};
    for (const name of ["auth", "funding-lock", "commitment-lock"]) {
      const file = join(CONTRACTS, name);
      const tx = await this.transfer(dev, 200_000, ["--to-data-path", file]);
      await this.confirm(tx);
      await this.mine(2);
      // The indexer must see the spent change cell before the next transfer picks inputs.
      await until("indexer", async () =>
        BigInt((await rpc(this.ckbUrl, "get_indexer_tip")).block_number) >= BigInt(await rpc(this.ckbUrl, "get_tip_block_number")));
      const cell = await rpc(this.ckbUrl, "get_live_cell", [{ tx_hash: tx, index: "0x0" }, true]);
      deployed[name] = { tx, hash: cell.cell.data.hash };
    }
    const dep = (n: string) => `        - cell_dep:
            out_point: { tx_hash: "${deployed[n].tx}", index: "0x0" }
            dep_type: code`;
    const script = (label: string, n: string) => `    - name: ${label}
      script: { code_hash: "${deployed[n].hash}", hash_type: data2, args: "0x" }
      cell_deps:
${dep(n)}
${dep("auth")}`;
    this.scriptsYaml = `  scripts:\n${script("FundingLock", "funding-lock")}\n${script("CommitmentLock", "commitment-lock")}\n`;
  }

  specPath(): string {
    return join(this.dir, "ckb/specs/dev.toml");
  }

  /** Config a browser node uses to join this chain. */
  browserConfig(ckbRpcUrl: string): string {
    return `fiber:
  listening_addr: "/ip4/127.0.0.1/tcp/8228"
  bootnode_addrs: []
  announce_listening_addr: false
  announce_private_addr: true
  chain: dev.toml
${this.scriptsYaml}
ckb:
  rpc_url: "${ckbRpcUrl}"
  tx_tracing_polling_interval_ms: 500
services: [fiber, ckb]
`;
  }

  async startFnn(name: string, slot: number, key: string): Promise<FnnNode> {
    const dir = join(this.dir, name);
    mkdirSync(join(dir, "ckb"), { recursive: true });
    const p2pPort = this.port + 2 + slot * 2;
    const rpcPort = p2pPort + 1;
    writeFileSync(join(dir, "ckb/key"), key);
    writeFileSync(join(dir, "config.yml"), `fiber:
  listening_addr: "/ip4/127.0.0.1/tcp/${p2pPort}"
  bootnode_addrs: []
  announce_listening_addr: true
  announce_private_addr: true
  chain: ${this.specPath()}
  store_sync_writes: true
${this.scriptsYaml}
rpc:
  listening_addr: "127.0.0.1:${rpcPort}"
  enabled_modules: [channel, payment, graph, info, invoice, peer, pubsub]
ckb:
  rpc_url: "${this.ckbUrl}"
  tx_tracing_polling_interval_ms: 300
services: [fiber, rpc, ckb]
`);
    const node: FnnNode = { name, dir, rpcUrl: `http://127.0.0.1:${rpcPort}`, p2pPort, pubkey: "" };
    await this.bootFnn(node);
    return node;
  }

  /** (Re)starts a node process on its existing data directory. */
  async bootFnn(node: FnnNode): Promise<void> {
    node.proc = this.spawn(node.name, join(BIN, "fnn"), ["-c", join(node.dir, "config.yml"), "-d", node.dir], {
      FIBER_SECRET_KEY_PASSWORD: this.password,
      RUST_LOG: "info",
    });
    const info = await until(`${node.name} rpc`, () => rpc(node.rpcUrl, "node_info"));
    node.pubkey = info.pubkey;
  }

  async addressOf(lockArg: string): Promise<string> {
    const out = await this.cli(["util", "key-info", "--lock-arg", lockArg]);
    return out.match(/testnet: (ckt1\w+)/)![1];
  }

  async fund(node: FnnNode, ckb: number): Promise<void> {
    const info = await rpc(node.rpcUrl, "node_info");
    const tx = await this.transfer(await this.addressOf(info.default_funding_lock_script.args), ckb);
    await this.confirm(tx);
  }

  async stop(): Promise<void> {
    clearInterval(this.miner);
    await Promise.all([...this.procs].map((p) => this.kill(p)));
  }
}

export { existsSync };
