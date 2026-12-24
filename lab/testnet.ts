// The same product stack on public CKB testnet, with unpatched nodes on FNN's own testnet
// config. Keys, nodes and channels are kept in .run/testnet between runs.
import { randomBytes } from "node:crypto";
import http from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CKB, Devnet, ROOT, rpc, until, type FnnNode } from "./devnet.ts";

const CKB_RPC = process.env.CKB_RPC ?? "https://testnet.ckb.dev/";
const FAUCET = "https://faucet-api.nervos.org/claim_events";

export class Testnet extends Devnet {
  private proxy?: http.Server;

  /** Everything here talks to the CKB node through one local port, so an HTTPS proxy needs setting up once. */
  override async start(): Promise<void> {
    mkdirSync(this.dir, { recursive: true });
    this.proxy = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      for (let i = 0; i < 4; i++) {
        try {
          const r = await fetch(CKB_RPC, { method: "POST", headers: { "content-type": "application/json" }, body: Buffer.concat(chunks), signal: AbortSignal.timeout(15_000) });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          res.writeHead(200, { "content-type": "application/json" });
          return void res.end(Buffer.from(await r.arrayBuffer()));
        } catch {
          if (res.headersSent || res.destroyed) return;
          await new Promise((r) => setTimeout(r, 500 * 2 ** i));
        }
      }
      if (!res.destroyed) res.writeHead(502).end();
    });
    await new Promise<void>((r) => this.proxy!.listen(this.port, "127.0.0.1", r));
    await until("testnet", () => rpc(this.ckbUrl, "get_tip_header"));
  }

  /** A key made on the first run and kept. */
  key(name: string): string {
    const file = join(this.dir, `${name}.key`);
    if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString("hex"), { mode: 0o600 });
    return file;
  }

  override async startFnn(name: string, slot: number, _key: string): Promise<FnnNode> {
    const dir = join(this.dir, name);
    const p2pPort = this.port + 2 + slot * 2;
    if (!existsSync(join(dir, "ckb/key"))) {
      mkdirSync(join(dir, "ckb"), { recursive: true });
      writeFileSync(join(dir, "ckb/key"), readFileSync(this.key(name), "utf8"));
    }
    const node: FnnNode = { name, dir, rpcUrl: `http://127.0.0.1:${p2pPort + 1}`, p2pPort, pubkey: "" };
    await this.bootFnn(node);
    return node;
  }

  override async bootFnn(node: FnnNode): Promise<void> {
    node.proc = this.spawn(node.name, join(ROOT, ".cache/bin/fnn"), ["-c", join(ROOT, ".cache/bin/config/testnet/config.yml"), "-d", node.dir], {
      FIBER_SECRET_KEY_PASSWORD: readFileSync(this.key("password"), "utf8"),
      FIBER_LISTENING_ADDR: `/ip4/127.0.0.1/tcp/${node.p2pPort}`,
      FIBER_ANNOUNCE_LISTENING_ADDR: "false",
      FIBER_STORE_SYNC_WRITES: "true",
      RPC_LISTENING_ADDR: node.rpcUrl.slice(7),
      CKB_NODE_RPC_URL: this.ckbUrl,
      RUST_LOG: "info",
    });
    node.pubkey = (await until(`${node.name} rpc`, () => rpc(node.rpcUrl, "node_info"))).pubkey;
  }

  /** Asks the public faucet for 10,000 test CKB, only if a new wallet is still empty. */
  async claim(address: string, lockArg: string): Promise<void> {
    const script = { code_hash: "0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8", hash_type: "type", args: lockArg };
    const total = async () => BigInt((await rpc(this.ckbUrl, "get_cells_capacity", [{ script, script_type: "lock" }])).capacity);
    const seen = join(this.dir, `claimed-${lockArg}`);
    if (existsSync(seen)) return;
    if ((await total()) === 0n) {
      const res = await fetch(FAUCET, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ claim_event: { address_hash: address, amount: "10000" } }) });
      if (!res.ok) throw new Error(`faucet: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
      console.log(`asked the faucet for 10,000 test CKB for ${address}`);
      await until("faucet coins", async () => (await total()) >= 10_000n * CKB, 10 * 60_000, 5000);
    }
    writeFileSync(seen, "");
  }

  override async fund(node: FnnNode, _ckb: number): Promise<void> {
    const arg = (await rpc(node.rpcUrl, "node_info")).default_funding_lock_script.args;
    await this.claim(await this.addressOf(arg), arg);
  }

  override async stop(): Promise<void> {
    await super.stop();
    this.proxy?.close();
  }
}
