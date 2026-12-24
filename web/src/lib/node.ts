// Runs the official, unmodified browser Fiber node (@nervosnetwork/fiber-js).
import type { Fiber } from "@nervosnetwork/fiber-js";
import { config } from "./api";
import { t } from "./lang";

export interface Wallet {
  fiber: Fiber;
  pubkey: string;
  lockArgs: string;
}

const hexOf = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const bytesOf = (s: string) => Uint8Array.from(s.match(/../g)!, (x) => parseInt(x, 16));

/** Test-only keys. They hold worthless testnet coins, so local storage is good enough. */
function keys(name: string): { fiber: Uint8Array; ckb: Uint8Array } {
  const slot = `sharecut.keys.${name}`;
  const saved = localStorage.getItem(slot);
  if (saved) {
    const [fiber, ckb] = saved.split(".").map(bytesOf);
    return { fiber, ckb };
  }
  const k = { fiber: crypto.getRandomValues(new Uint8Array(32)), ckb: crypto.getRandomValues(new Uint8Array(32)) };
  localStorage.setItem(slot, `${hexOf(k.fiber)}.${hexOf(k.ckb)}`);
  return k;
}

/** Two tabs running one node would corrupt its channel state, so the second is refused. */
function onlyTab(name: string): Promise<void> {
  return new Promise((ok, no) => {
    void navigator.locks.request(`sharecut-node-${name}`, { ifAvailable: true }, (lock) => {
      if (!lock) return no(new Error(t("Your wallet is already open in another tab. Use that tab, or close it and reload.")));
      ok();
      return new Promise(() => {}); // held until the tab goes away
    });
  });
}

export async function startWallet(name: "promoter" | "customer"): Promise<Wallet> {
  if (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer === "undefined") {
    throw new Error(t("This browser can't run the payment wallet. Try a recent Chrome."));
  }
  await onlyTab(name);
  const [{ Fiber }, { parseDocument }, cfg] = await Promise.all([import("@nervosnetwork/fiber-js"), import("yaml"), config()]);
  const fiber = new Fiber();
  const ckbRpc = `${location.origin}/ckb-rpc`;
  const doc = parseDocument(cfg.browser.node_config ?? fiber.getDefaultConfig("testnet", ckbRpc), { schema: "failsafe" });
  doc.setIn(["ckb", "rpc_url"], ckbRpc);
  // A browser cannot listen or reach TCP bootnodes. It only ever needs the shop's node.
  doc.setIn(["fiber", "listening_addr"], "/ip4/127.0.0.1/tcp/8228");
  doc.setIn(["fiber", "announce_listening_addr"], "false");
  doc.setIn(["fiber", "bootnode_addrs"], []);
  doc.setIn(["fiber", "sync_network_graph"], "false");
  const k = keys(name);
  await fiber.start(doc.toString({ lineWidth: 0 }), k.fiber, k.ckb, cfg.browser.chain_spec, "error", `/sharecut-${name}`);
  const info = (await fiber.nodeInfo()) as unknown as { pubkey: string; default_funding_lock_script: { args: string } };
  return { fiber, pubkey: info.pubkey, lockArgs: info.default_funding_lock_script.args };
}

let disagreeSince = 0;

/**
 * Connects to the shop if needed. Returns whether this node says the shop is connected.
 *
 * `seenByShop` is the shop's side of the story. When the shop node restarts, the browser
 * node can go on listing the dead connection as live and never redial (FIBER_NOTES.md), and
 * FNN force-closes a channel whose payment goes 30 s without an answer. So when the two
 * sides disagree for 5 s, hang up and dial again.
 */
export async function reachShop(w: Wallet, seenByShop = true): Promise<boolean> {
  const { shop_node } = await config();
  const { peers } = await w.fiber.listPeers();
  if (peers.some((p) => p.pubkey === shop_node.pubkey)) {
    if (seenByShop) disagreeSince = 0;
    else if (!disagreeSince) disagreeSince = Date.now();
    if (!disagreeSince || Date.now() - disagreeSince < 5000) return true;
    await w.fiber.disconnectPeer({ pubkey: shop_node.pubkey });
  }
  disagreeSince = 0;
  await w.fiber.connectPeer({ address: shop_node.address });
  return false;
}

/** Channels with the shop: shannons this wallet holds, and whether any channel is ready. */
export async function channelState(w: Wallet): Promise<{ balance: bigint; ready: boolean; opening: boolean }> {
  const { channels } = await w.fiber.listChannels({});
  const ready = channels.filter((c) => c.state.state_name === "ChannelReady");
  return {
    balance: ready.reduce((sum, c) => sum + BigInt(c.local_balance), 0n),
    ready: ready.length > 0,
    opening: channels.some((c) => !["ChannelReady", "ShuttingDown", "Closed"].includes(c.state.state_name)),
  };
}
