// Runs all of ShareCut on a local chain until Ctrl-C. No testnet, faucet or VPS needed.
import { join } from "node:path";
import { ROOT } from "./devnet.ts";
import { Stack } from "./stack.ts";

const s = new Stack({ dir: join(ROOT, ".run/dev"), port: Number(process.env.PORT_BASE ?? 21200) });
process.on("SIGINT", () => void s.stop().then(() => process.exit()));
process.on("SIGTERM", () => void s.stop().then(() => process.exit()));
try {
  await s.start();
  console.log(`ShareCut is running on a local chain.
  Demo shop   ${s.origin}/
  Promoter    ${s.origin}/promoter
  Receipts    ${s.origin}/receipts
  Counter     ${s.origin}/counter#${s.shopKey}
  Logs        ${s.opts.dir}/*.log`);
} catch (e) {
  console.error(e);
  await s.stop();
  process.exit(1);
}
