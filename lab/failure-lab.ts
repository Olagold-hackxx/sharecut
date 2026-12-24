// Failure lab: breaks ShareCut on purpose, and checks that every sale still pays exactly once.
//
//   node failure-lab.ts               all scenarios, 3 runs each, on a local chain
//   LAB_NET=testnet node failure-lab.ts   the same on public testnet, writes FAILURE_LAB.md
//   node failure-lab.ts crash-before-send   one scenario, prints its runs, writes nothing
//
// Each scenario gets its own chain, nodes, service and browser, so several run at once.
// Results are judged from outside the service: by what the shop node really sent, and by
// what the wallet inside the promoter's browser really received.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CKB, ROOT, rpc, sleep, until } from "./devnet.ts";
import { chromium, CHAIN_MS, PromoterTab, Stack, TESTNET, type StackOptions } from "./stack.ts";

const RUNS = 3;
const PARALLEL = Number(process.env.LAB_PARALLEL ?? (TESTNET ? 1 : 3));
const REPORT = TESTNET ? join(ROOT, "FAILURE_LAB.md") : join(ROOT, ".run/lab/report.md");
const OUT = join(ROOT, TESTNET ? ".run/lab-testnet" : ".run/lab");

interface Run { sale: string; payouts: string[]; attempts: number; expected: number; received: string; notes: string; seconds: number; pass: boolean; error?: string }
interface Result { scenario: string; runs: Run[]; channels?: string[] }
/** Only testnet results are published. A local run is for checking changes. */
interface Ctx { s: Stack; tab: PromoterTab; browserPid: number; pubkey: string; i: number; note: (t: string) => void }
interface Scenario {
  title: string;
  expect: string;
  shop?: string;
  naira?: number;
  payouts?: number;
  options?: Partial<StackOptions>;
  setup?: (c: Ctx) => Promise<unknown>;
  /** Causes the failure and returns the sale it hit. */
  act: (c: Ctx) => Promise<string>;
}

const SCENARIOS: Record<string, Scenario> = {
  "duplicate-paid": {
    title: "The same Paid event arrives twice",
    expect: "The second event is ignored. One payout.",
    act: async (c) => {
      await c.s.restartService("duplicate-paid");
      await online(c);
      const sale = await buy(c);
      await until("duplicate handled", async () => (await log(c)).some((e) => e.type === "duplicate_paid_ignored" && e.sale_hash === sale));
      c.note("log shows the second Paid was ignored");
      return sale;
    },
  },
  "crash-before-send": {
    title: "The service crashes between writing the record and sending the payment",
    expect: "After a restart the payout is sent, once.",
    act: (c) => crash(c, "crash-before-send", 0),
  },
  "node-restart": {
    title: "The shop node restarts mid-payout",
    expect: "The payment in flight is followed to its end, not sent again.",
    act: async (c) => {
      // Freezing the promoter's browser holds the payment in flight while the node dies.
      process.kill(-c.browserPid, "SIGSTOP");
      let sale: string;
      try {
        sale = await buy(c);
        const p = await until("payment in flight", async () => (await sent(c.s, sale)).find((x) => x.status === "Inflight"), 15_000, 50);
        await c.s.net.kill(c.s.shop.proc);
        c.note(`node killed while ${p.payment_hash.slice(0, 10)}… was Inflight`);
        await sleep(1000);
        await c.s.net.bootFnn(c.s.shop);
      } finally {
        process.kill(-c.browserPid, "SIGCONT");
      }
      return sale;
    },
  },
  "tab-closed": {
    title: "The promoter's tab is closed when a payout is due",
    expect: "The payout waits, and arrives after the page is opened again.",
    act: async (c) => {
      await c.tab.close();
      await until("promoter offline", async () => !(await peers(c)).length);
      const sale = await buy(c);
      await until("queued", async () => (await receipt(c.s, sale)).payout_reason === "promoter_offline");
      await sleep(2000);
      if ((await sent(c.s, sale)).length) throw new Error("something was sent to a closed tab");
      c.note("queued as promoter_offline, nothing sent while closed");
      await c.tab.open();
      return sale;
    },
  },
  "channel-empty": {
    title: "The promoter's channel runs out of balance",
    expect: "The service opens another channel, then pays once.",
    shop: "test-shop",
    naira: 180_000, // a 90 CKB cut; each 200 CKB channel can carry about 100
    options: { channel: { funding_ckb: 200, low_water_ckb: 1 } },
    setup: async (c) => settled(c.s, await buy(c)), // drains the first channel to about 10 CKB
    act: async (c) => {
      const before = (await channels(c)).length;
      const sale = await buy(c);
      await until("queued", async () => (await receipt(c.s, sale)).payout_reason === "channel_low");
      await until("new channel", async () => (await channels(c)).length > before, CHAIN_MS);
      c.note(`queued as channel_low; channels ${before} → ${before + 1}`);
      return sale;
    },
  },
  "invoice-expired": {
    title: "The sale invoice expires before it's paid",
    expect: "No sale, no payout, and a late payment is refused.",
    payouts: 0,
    options: { timing: { demo_invoice_expiry_s: 3 } },
    act: async (c) => {
      const { receipt: r, invoice } = await order(c);
      await until("expired", async () => (await receipt(c.s, r.sale_hash)).status === "expired", 15_000);
      const late = await rpc(c.s.hosted.rpcUrl, "send_payment", [{ invoice }]).then((p) => p.status, (e: Error) => e.message);
      if (late === "Success" || late === "Created") throw new Error(`late payment was accepted: ${late}`);
      c.note("late payment refused by the node");
      return r.sale_hash;
    },
  },
  "crash-after-send": {
    title: "Extra: the service crashes after sending, before saving the payment hash",
    expect: "After a restart the payment is found in list_payments, not sent again.",
    act: (c) => crash(c, "crash-after-send", 1),
  },
};

// --- helpers ---

const receipt = async (s: Stack, sale: string) => (await s.api(`/api/sales/${sale}`)).receipt;
const settled = (s: Stack, sale: string) => until("payout sent", async () => (await receipt(s, sale)).payout_status === "sent", 60_000);

/** Every payment the shop node has made for a sale, read from the node itself. */
async function sent(s: Stack, sale: string): Promise<any[]> {
  const { payments } = await rpc(s.shop.rpcUrl, "list_payments", [{ limit: "0x1f4" }]);
  return payments.filter((p: any) => Object.values(p.custom_records ?? {}).includes(sale));
}

async function log(c: Ctx): Promise<any[]> {
  const day = new Date(Date.now() + 3_600_000).toISOString().slice(0, 10);
  const out = join(c.s.opts.dir, "logs");
  c.s.cli(["export-logs", "--day", day, "--out", out]);
  return readFileSync(join(out, `${day}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l));
}

async function peers(c: Ctx): Promise<any[]> {
  return (await rpc(c.s.shop.rpcUrl, "list_peers")).peers.filter((p: any) => p.pubkey !== c.s.hosted.pubkey);
}
async function channels(c: Ctx): Promise<any[]> {
  return (await rpc(c.s.shop.rpcUrl, "list_channels", [{}])).channels.filter((x: any) => x.pubkey === c.pubkey && x.state.state_name === "ChannelReady");
}
const online = (c: Ctx) => until("promoter online", async () => (await peers(c)).length === 1 && (await channels(c)).length > 0, 30_000);

let refs = 0;
function order(c: Ctx, naira = 5000) {
  return c.s.api("/api/sales", { promoter: c.tab.id, naira, channel: "in_person", client_ref: `lab-${process.pid}-${refs++}` });
}

/** Makes a sale and has it paid: demo sales by the demo payer, shop sales by the mirror. */
async function buy(c: Ctx): Promise<string> {
  const sc = SCENARIOS[process.argv[2]];
  if (sc.shop) {
    const r = await c.s.api("/api/counter/sales", { promoter: c.tab.id, naira: sc.naira, channel: "in_person", client_ref: `lab-${process.pid}-${refs++}` }, { "x-shop-key": c.s.shopKey });
    return r.receipt.sale_hash;
  }
  const { receipt: r } = await order(c);
  await c.s.api(`/api/sales/${r.sale_hash}/pay-demo`, {});
  return r.sale_hash;
}

async function crash(c: Ctx, fault: string, already: number): Promise<string> {
  await c.s.restartService(fault);
  await online(c);
  const dead = new Promise((r) => c.s.service!.once("exit", r));
  const sale = await buy(c);
  await Promise.race([dead, sleep(20_000).then(() => { throw new Error("the service did not crash"); })]);
  const n = (await sent(c.s, sale)).length;
  if (n !== already) throw new Error(`expected ${already} payments at the crash, found ${n}`);
  c.note(`crashed with ${n} payment${n === 1 ? "" : "s"} on the node`);
  await c.s.startService();
  return sale;
}

// --- one scenario ---

async function runScenario(name: string): Promise<Result> {
  const sc = SCENARIOS[name];
  const s = new Stack({ dir: TESTNET ? join(ROOT, ".run/testnet") : join(OUT, name), port: TESTNET ? 22800 : 22000 + Object.keys(SCENARIOS).indexOf(name) * 20, ...sc.options });
  const runs: Run[] = [];
  let funded: string[] = [];
  const server = await chromium.launchServer();
  const browser = await chromium.connect(server.wsEndpoint());
  try {
    await s.start();
    const tab = await PromoterTab.signup(s, browser, "Ada", sc.shop);
    await tab.ready();
    const notes: string[] = [];
    const c: Ctx = { s, tab, browserPid: server.process().pid, pubkey: "", i: 0, note: (t) => notes.push(t) };
    c.pubkey = (await peers(c))[0].pubkey;
    await sc.setup?.(c);
    for (c.i = 1; c.i <= RUNS; c.i++) {
      const start = Date.now();
      const expected = sc.payouts ?? 1;
      const cut = expected ? (BigInt(sc.naira ?? 5000) * 1_000_000n * 5n) / 100n : 0n;
      notes.length = 0;
      let run: Run;
      try {
        // The page refreshes its balance every 4 s; let the last run's payout show first.
        await sleep(4500);
        const before = await tab.balance();
        const sale = await sc.act(c);
        if (expected) await settled(s, sale);
        await until("wallet balance", async () => (await tab.balance()) >= before + cut, 20_000);
        // Long enough for a wrong second payout to be sent and to show up.
        await sleep(5000);
        const all = await sent(s, sale);
        const ok = all.filter((p) => p.status === "Success").map((p) => p.payment_hash);
        const open = all.filter((p) => !["Success", "Failed"].includes(p.status));
        const got = (await tab.balance()) - before;
        run = {
          sale, payouts: ok, attempts: all.length, expected, received: String(got), notes: notes.join("; "), seconds: Math.round((Date.now() - start) / 1000),
          pass: ok.length === expected && open.length === 0 && got === cut,
        };
      } catch (e) {
        run = { sale: "", payouts: [], attempts: 0, expected, received: "0", notes: notes.join("; "), seconds: Math.round((Date.now() - start) / 1000), pass: false, error: String(e).split("\n")[0] };
      }
      runs.push(run);
      console.log(`${run.pass ? "PASS" : "FAIL"} ${name} run ${c.i}: payouts ${run.payouts.length}/${run.expected}, wallet +${Number(run.received) / Number(CKB)} CKB, ${run.seconds}s. ${run.notes} ${run.error ?? ""}`);
      if (!run.pass) break;
    }
    // An outpoint is the funding transaction hash followed by a 4-byte index.
    funded = (await channels(c)).map((x: any) => x.channel_outpoint.slice(0, 66));
    if (runs.every((r) => r.pass)) s.cli(["audit"]); // throws if the service's own audit disagrees
  } finally {
    await server.kill();
    await s.stop();
  }
  return { scenario: name, runs, channels: funded };
}

// --- all scenarios, and the report ---

function report(results: Result[]): string {
  const runs = results.flatMap((r) => r.runs);
  const core = results.filter((r) => r.scenario !== "crash-after-send").flatMap((r) => r.runs);
  const doubles = runs.filter((r) => r.payouts.length > 1).length;
  const missed = runs.filter((r) => r.payouts.length < r.expected).length;
  const row = (r: Run, i: number) =>
    `| ${i + 1} | \`${r.sale || "none"}\` | ${r.payouts.length ? r.payouts.map((p) => `\`${p}\``).join("<br>") : "none"} | ${Number(r.received) / Number(CKB)} CKB | ${r.pass ? "Pass" : "**Fail**"}. ${[r.notes, r.error].filter(Boolean).join(". ")} (${r.seconds} s) |`;
  return `# Failure lab

<!-- Written by lab/failure-lab.ts. Do not edit by hand. -->

**${core.filter((r) => r.pass).length} of ${core.length} required runs passed, plus ${runs.filter((r) => r.pass).length - core.filter((r) => r.pass).length} of ${runs.length - core.length} extra runs. Double payouts: ${doubles}. Missed payouts: ${missed}.**

Run on ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC, against unpatched FNN v0.10.1 and the official browser node (\`@nervosnetwork/fiber-js\` 0.10.1).

${TESTNET
    ? `**These runs used public CKB testnet.** Fiber payments happen off-chain between two nodes, so a payment hash cannot be looked up in an explorer. The transactions that opened each promoter's channel can be, and are linked under each scenario. The nodes, the service and the browsers all ran on one machine.`
    : "**These runs used a private local chain, not testnet.**"}

Each run is judged from outside the payout service:

- **Payouts** counts the successful payments on the shop node that carry the sale's hash.
- **Wallet** is how much the balance rose in the wallet inside the promoter's browser. It must match the 5% cut exactly.

To repeat everything, see "Failure lab" in the [README](README.md).

## Failures found and fixed

| Scenario | What went wrong | Cause | Fix |
| --- | --- | --- | --- |
| The shop node restarts mid-payout | The payout stayed in flight for over a minute, and Fiber force-closed the promoter's channel. Nothing was paid twice | The browser node did not notice the shop node had died, so it never reconnected (bug 1 in [FIBER_NOTES.md](FIBER_NOTES.md)) | The promoter page compares its view with the shop's, and redials after 5 s of disagreement |
| The channel runs out of balance | The promoter never became ready, so the runs could not start | The test used a 150 CKB channel, which browser nodes ignore without an error | The service refuses a \`funding_ckb\` below 200 |

${results.map((r, i) => `## ${i + 1}. ${SCENARIOS[r.scenario].title}

Script: \`node failure-lab.ts ${r.scenario}\`

Expected: ${SCENARIOS[r.scenario].expect}

| Run | Sale payment hash | Payout payment hash | Wallet | Actual result |
| --- | --- | --- | --- | --- |
${r.runs.map(row).join("\n")}
${TESTNET && r.channels?.length ? `\nChannel opened on testnet: ${r.channels.map((t) => `[\`${t.slice(0, 10)}…${t.slice(-6)}\`](https://testnet.explorer.nervos.org/transaction/${t})`).join(", ")}\n` : ""}`).join("\n")}`;
}

async function runAll(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const queue = Object.keys(SCENARIOS);
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      const p = spawn(process.execPath, [import.meta.filename, name], { stdio: "inherit" });
      await new Promise((r) => p.once("exit", r));
    }
  }));
  const results = Object.keys(SCENARIOS).map((n) => JSON.parse(readFileSync(join(OUT, `${n}.json`), "utf8")) as Result);
  writeFileSync(REPORT, report(results));
  const bad = results.flatMap((r) => r.runs).filter((r) => !r.pass).length;
  console.log(bad ? `${bad} runs FAILED` : "all runs passed", `- see ${REPORT}`);
  process.exitCode = bad ? 1 : 0;
}

const only = process.argv[2];
if (!only) await runAll();
else if (only === "report") {
  const results = Object.keys(SCENARIOS).map((n) => JSON.parse(readFileSync(join(OUT, `${n}.json`), "utf8")) as Result);
  writeFileSync(REPORT, report(results));
} else if (!SCENARIOS[only]) {
  console.error(`Unknown scenario. Pick one of: ${Object.keys(SCENARIOS).join(", ")}`);
  process.exitCode = 1;
} else {
  mkdirSync(OUT, { recursive: true });
  const result: Result = await runScenario(only).catch((e) => ({ scenario: only, runs: [{ sale: "", payouts: [], attempts: 0, expected: 1, received: "0", notes: "setup failed", seconds: 0, pass: false, error: String(e).split("\n")[0] }] }));
  writeFileSync(join(OUT, `${only}.json`), JSON.stringify(result, null, 1));
  const ok = result.runs.length === RUNS && result.runs.every((r) => r.pass);
  if (result.runs[0]?.notes === "setup failed") console.log(`FAIL ${only}: ${result.runs[0].error}`);
  process.exit(ok ? 0 : 1);
}
