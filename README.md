# ShareCut

A shop gives each promoter a personal QR code. When someone they referred buys, the shop's [Fiber](https://github.com/nervosnetwork/fiber) node pays the promoter 5% within seconds, exactly once. A public receipts page links every payout to its sale.

**Testnet only. No real money.** The service refuses to start on CKB mainnet.

Built by Abdul with support from the Nervos Spark Program. MIT licensed.

## How it works

1. A sale creates an invoice on the shop's node. On the demo site, the visitor or a demo payer pays it. At a pilot shop the customer pays the shop as usual, and a testnet invoice for the same amount mirrors the sale.
2. The payout service sees the invoice is `Paid` and writes down one payout for that payment hash.
3. It sends 5% to the promoter's node with `keysend`, carrying the sale's payment hash.
4. If the promoter is offline, the payout waits and goes out when they come back.

The promoter's node is the official Fiber browser node, running inside their page. Promoters who can't keep a page open can switch to a hosted account, where the server holds their test payouts. **There is no way to withdraw from a hosted account yet.**

| Folder | What's in it |
| --- | --- |
| `service/` | Payout service and API (Rust, SQLite) |
| `web/` | Demo shop, promoter, counter, receipts and print pages, in Chinese and English (TypeScript) |
| `web/art/` | The scripts that model and render every picture on the pages, so all of them are ours (Blender) |
| `lab/` | Local chain, week 1 spike and failure lab |
| `deploy/` | [Running it on a VPS](deploy/README.md) |
| `research/` | Pilot plan and interview guides |
| `pilot-logs/`, `pilot-data/` | [Logs](pilot-logs/README.md), [notes and the summary script](pilot-data/README.md) |

Also see [FIBER_NOTES.md](FIBER_NOTES.md) (what we learned about FNN) and [FAILURE_LAB.md](FAILURE_LAB.md) (what happens when things break).

## Run it on your computer

This starts a private CKB chain, two Fiber nodes, the service and the pages. It needs no testnet coins. You need x86-64 Linux, Rust 1.89 or newer, and Node 22.18 or newer.

```bash
scripts/fetch-bins.sh
```

```bash
(cd service && cargo build) && (cd web && npm ci && npm run build) && (cd lab && npm ci && npx playwright install chromium)
```

```bash
node lab/dev.ts
```

It prints the address of each page. Press Ctrl-C to stop; the next start begins from scratch.

## Failure lab

Six ways to break a payout, plus one extra, three runs each. It kills real nodes and checks two things from outside the service: what the shop node sent, and what the promoter's wallet received. **Run it again after any change to the payout path.**

```bash
node lab/failure-lab.ts
```

This uses a local chain and takes about 4 minutes. To run one scenario:

```bash
node lab/failure-lab.ts node-restart
```

The published results come from public testnet. This run takes longer, asks the [faucet](https://faucet.nervos.org) for 30,000 test CKB the first time, and rewrites `FAILURE_LAB.md`:

```bash
LAB_NET=testnet node lab/failure-lab.ts
```

If you are behind an HTTPS proxy, also set `NODE_USE_ENV_PROXY=1`.

## Other checks

Unit tests for the payout rules:

```bash
cd service && cargo test
```

Every page and flow in a real browser, including the counter camera (1 minute):

```bash
node lab/flows.ts
```

The week 1 spike, a payout into a browser node:

```bash
node lab/spike.ts
```

Every table in the final report, from the published logs and notes:

```bash
node pilot-data/summary.ts
```

## Languages

Pages open in Chinese, with a button for English. The choice is remembered, and English QR codes and links end in `?lang=en` so the customer sees English too. All the text is in `web/src/lib/lang.ts`; the build fails if a line has no Chinese. After adding Chinese text, run `python web/art/fonts.py` so the new characters are in the font.

## Never paid twice

- One payout record per sale, enforced by the database. A record marked sent can never change.
- An attempt is saved **before** the payment is sent.
- Before any retry, the service searches the shop node's own payments for that sale. If it can't search, it doesn't send.
- An error or timeout counts as "maybe sent" until the node says otherwise.
- `sharecut audit` compares every payout with the node and fails on a double.
