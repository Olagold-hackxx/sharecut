import { api, ApiError, CHANNELS, config, cut, duration, linkFor, naira, when, type Receipt, type Totals } from "../lib/api";
import { busy, copy, every, h, hash, lostPage, show, toast } from "../lib/ui";
import { qrSvg, statusImage } from "../lib/qr";
import type { Wallet } from "../lib/node";
import { stallPicture, thing } from "../lib/pictures";
import { waiting } from "../lib/wording";

interface Me {
  id: string; public_id: string; name: string; shop: string; shop_id: string;
  mode: "browser" | "hosted"; online: boolean; stage: string; totals: Totals; sales: Receipt[];
}

const TOKEN = "sharecut.promoter";
const auth = () => ({ authorization: `Bearer ${localStorage.getItem(TOKEN)}` });

let wallet: Wallet | undefined;
let walletError = "";
let inWallet = 0n;

async function main(): Promise<void> {
  if (localStorage.getItem(TOKEN)) {
    try {
      return await profile(await api<Me>("/api/promoters/me", undefined, auth()));
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 401)) throw e;
      localStorage.removeItem(TOKEN);
    }
  }
  await signup();
}

async function signup(): Promise<void> {
  const { shops } = await config();
  const wanted = new URLSearchParams(location.search).get("shop") ?? "demo";
  const name = h("input", { name: "name", required: true, maxlength: 24, autocomplete: "nickname", placeholder: "Ada" });
  const shop = h("select", { name: "shop" }, ...shops.map((s) => h("option", { value: s.id, selected: s.id === wanted }, s.name)));
  const note = h("p", { class: "soft small", "aria-live": "polite" }, "Customers and the shop will see your nickname. The public receipts won't.");
  show(h("section", { class: "hero" }, h("div", { class: "scene join" }, stallPicture(), h("div", { class: "money paid" }, h("span", {}, "Your cut", h("i", { "aria-hidden": "true" })), h("b", {}, "5%"), h("span", {}, "Of every sale"))),
    h("div", { class: "hero-text" }, h("h1", {}, "Get your QR.", h("em", {}, "Earn 5%.")),
    h("p", { class: "lead" }, "When a friend buys with it, your cut lands on this page. It's test money, for trying the idea out."),
    h("form", { class: "stack join-form", onsubmit: busy(async () => {
      note.textContent = "Setting up your wallet. The first time downloads about 6 MB.";
      try {
        const { startWallet } = await import("../lib/node");
        wallet ??= await startWallet("promoter");
        const { token } = await api<{ token: string }>("/api/promoters", { name: name.value, shop: shop.value, pubkey: wallet.pubkey, lock_args: wallet.lockArgs });
        localStorage.setItem(TOKEN, token);
      } catch (e) {
        note.textContent = "";
        throw e;
      }
      await main();
    }) }, h("label", {}, "Nickname", name), h("label", {}, "Shop", shop), h("button", { class: "cta go wide", type: "submit" }, "Get my QR"), note))));
}

function readiness(me: Me): { good: boolean; pill: string; text: string } {
  if (me.mode === "hosted") return { good: true, pill: "Hosted", text: "We hold your test payouts for you, so this page can stay closed." };
  if (walletError) return { good: false, pill: "Wallet off", text: walletError };
  if (!wallet) return { good: false, pill: "Starting", text: "Starting your wallet…" };
  if (!me.online) return { good: false, pill: "Connecting", text: "Connecting to the shop…" };
  switch (me.stage) {
    case "ready": return { good: true, pill: "Ready", text: "Keep this page open to get paid straight away. If you close it, payouts wait and arrive when you come back." };
    case "needs_faucet": return { good: false, pill: "Needs help", text: "Your wallet has used up its starter coins. Tell the shop, or switch to a hosted account below." };
    default: return { good: false, pill: "Setting up", text: "The shop is setting up your payment line. This takes a few minutes the first time. You can share your QR already." };
  }
}

async function profile(first: Me): Promise<void> {
  const link = linkFor(first.id, "in_person");
  const pill = h("span", { class: "pill" });
  const state = h("p", { class: "soft small", "aria-live": "polite" });
  const stats = h("dl", { class: "stats" });
  const pics = [thing("tote"), thing("coin"), thing("wallet")];
  const list = h("ul", { class: "lines" });
  const mode = h("div", { class: "stack" });
  let me = first;
  let running = false;

  const render = () => {
    const r = readiness(me);
    pill.className = r.good ? "pill good" : "pill";
    pill.textContent = r.pill;
    state.textContent = r.text;
    stats.replaceChildren(
      h("div", {}, pics[0], h("dt", {}, "Referred sales"), h("dd", {}, me.totals.sales)),
      h("div", {}, pics[1], h("dt", {}, "Total earned"), h("dd", {}, naira(me.totals.earned_naira))),
      h("div", {}, pics[2], h("dt", {}, "Payouts received"), h("dd", {}, me.totals.sent)));
    list.replaceChildren(...(me.sales.length
      ? me.sales.map((s) => h("li", { class: "stack", style: "gap:2px" },
          h("div", { class: "row" }, h("strong", { class: "num" }, `+${naira(cut(s.naira))}`),
            s.payout_status === "sent" ? h("span", { class: "pill good" }, "Received") : h("span", { class: "pill" }, "Waiting")),
          h("p", { class: "soft small" }, `From a ${naira(s.naira)} sale, ${when(s.paid_at!)}${s.sent_at ? `. Took ${duration(s.sent_at - s.paid_at!)}` : ""}`),
          s.payout_hash && s.payout_status === "sent" ? h("div", {}, hash(s.payout_hash, "payout payment hash")) : h("p", { class: "small" }, waiting(s.payout_reason, "Your", true))))
      : [h("li", { class: "soft" }, "Your first payout will show up here. Send your QR to someone.")]));
  };

  const renderMode = () => mode.replaceChildren(
    h("h2", {}, me.mode === "hosted" ? "Hosted account" : "Can't keep this page open?"),
    h("p", { class: "soft" }, me.mode === "hosted"
      ? "The shop's server keeps your test payouts. Switch back to have new ones sent to the wallet in this browser."
      : "Use a hosted account. The shop's server holds your test payouts, so you trust the shop instead of your own wallet."),
    h("div", {}, h("button", { class: "btn", onclick: busy(async () => {
      const next = me.mode === "hosted" ? "browser" : "hosted";
      await api("/api/promoters/me/mode", { mode: next }, auth());
      me = { ...me, mode: next };
      if (next === "browser") void runWallet();
      renderMode();
      render();
    }) }, me.mode === "hosted" ? "Use my own wallet" : "Use a hosted account")));

  show(h("section", { class: "narrow" },
    h("div", { class: "cover" }, stallPicture(), h("div", {}, h("h1", {}, me.name), h("p", {}, `Promoter for ${me.shop}`), pill)),
    stats,
    state,
    h("div", { class: "card center" }, qrSvg(link, `Your personal QR code, code ${me.id}`), h("p", { class: "num" }, "Code: ", h("strong", {}, me.id)),
      h("div", { class: "stack wide" },
        h("button", { class: "cta go wide", onclick: busy(() => shareStatus(me)) }, "Share on WhatsApp status"),
        h("button", { class: "btn wide", onclick: busy(() => shareGroup(me)) }, "Send to a group chat"),
        h("div", { class: "wrap", style: "justify-content:center;column-gap:24px" },
          h("button", { class: "link", onclick: () => copy(link, "Link") }, "Copy link"),
          h("a", { class: "link", href: `/print?ref=${me.id}` }, "Print my card"),
          me.shop_id === "demo" ? h("a", { class: "link", href: `/r/${me.id}`, target: "_blank" }, "Buy with my link") : null))),
    h("div", { class: "card" }, h("h2", {}, "Payouts"), list),
    h("div", { class: "card" }, mode),
    h("p", { class: "soft small" }, "On public receipts you appear as ", h("code", {}, me.public_id), ". ", h("a", { href: "/receipts" }, "Check the receipts"))));
  render();
  renderMode();

  let received = me.totals.sent;
  every(2500, async () => {
    me = await api<Me>("/api/promoters/me", undefined, auth());
    if (me.totals.sent > received) toast("Payout received");
    received = me.totals.sent;
    render();
  }, true);
  if (me.mode === "browser") void runWallet();

  async function runWallet(): Promise<void> {
    if (running) return;
    running = true;
    walletError = "";
    try {
      const node = await import("../lib/node");
      wallet ??= await node.startWallet("promoter");
      render();
      const check = async () => {
        await node.reachShop(wallet!, me.online);
        const s = await node.channelState(wallet!);
        if (s.balance !== inWallet) {
          inWallet = s.balance;
          document.body.dataset.balance = String(inWallet);
        }
      };
      every(2000, check, true);
      // Phones drop the connection while locked, so reconnect the moment the page is back.
      document.addEventListener("visibilitychange", () => { if (!document.hidden) { void check().catch(() => {}); void keepAwake(); } });
      void keepAwake();
    } catch (e) {
      running = false;
      walletError = e instanceof Error ? e.message : String(e);
      render();
    }
  }
}

/** Keeps the screen on while the page is showing, where the browser allows it. */
async function keepAwake(): Promise<void> {
  await navigator.wakeLock?.request("screen").catch(() => {});
}

async function shareStatus(me: Me): Promise<void> {
  const file = await statusImage(me.name, me.shop, linkFor(me.id, "whatsapp_status"));
  if (navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] }).catch(() => {});
    return;
  }
  const url = URL.createObjectURL(file);
  h("a", { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  toast("Picture saved. Post it to your status.");
}

async function shareGroup(me: Me): Promise<void> {
  const text = `Buying from ${me.shop}? Use my code. (Testnet, no real money) ${linkFor(me.id, "group_chat")}`;
  if (navigator.share) await navigator.share({ text }).catch(() => {});
  else await copy(text, `${CHANNELS.group_chat} message`);
}

main().catch((e) => lostPage(e.message));
