import { api, ApiError, config, cut, duration, linkFor, naira, when, type Receipt, type Totals } from "../lib/api";
import { busy, copy, every, h, hash, lostPage, show, toast } from "../lib/ui";
import { qrSvg, statusImage } from "../lib/qr";
import type { Wallet } from "../lib/node";
import { shopName, t, zh } from "../lib/lang";
import { thing } from "../lib/pictures";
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
  const shop = h("select", { name: "shop" }, ...shops.map((s) => h("option", { value: s.id, selected: s.id === wanted }, shopName(s.name))));
  const note = h("p", { class: "soft small", "aria-live": "polite" }, t("Customers and the shop will see your nickname. The public receipts won't."));
  show(h("section", { class: "hero join" }, h("div", { class: "stack" }, thing("phone", { class: "float" }), h("h1", {}, t("Get your QR."), h("br"), t("Earn 5%.")),
    h("p", { class: "lead" }, t("When a friend buys with it, your cut lands on this page. It's test money, for trying the idea out."))),
    h("form", { class: "stack join-form", onsubmit: busy(async () => {
      note.textContent = t("Setting up your wallet. The first time downloads about 6 MB.");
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
    }) }, h("label", {}, t("Nickname"), name), h("label", {}, t("Shop"), shop), h("button", { class: "cta wide", type: "submit" }, t("Get my QR")), note)));
}

function readiness(me: Me): { good: boolean; pill: string; text: string } {
  if (me.mode === "hosted") return { good: true, pill: t("Hosted"), text: t("We hold your test payouts for you, so this page can stay closed.") };
  if (walletError) return { good: false, pill: t("Wallet off"), text: walletError };
  if (!wallet) return { good: false, pill: t("Starting"), text: t("Starting your wallet…") };
  if (!me.online) return { good: false, pill: t("Connecting"), text: t("Connecting to the shop…") };
  switch (me.stage) {
    case "ready": return { good: true, pill: t("Ready"), text: t("Keep this page open to get paid straight away. If you close it, payouts wait and arrive when you come back.") };
    case "needs_faucet": return { good: false, pill: t("Needs help"), text: t("Your wallet has used up its starter coins. Tell the shop, or switch to a hosted account below.") };
    default: return { good: false, pill: t("Setting up"), text: t("The shop is setting up your payment line. This takes a few minutes the first time. You can share your QR already.") };
  }
}

async function profile(first: Me): Promise<void> {
  const link = linkFor(first.id, "in_person");
  const pill = h("span", { class: "pill" });
  const state = h("p", { class: "soft small", "aria-live": "polite" });
  const total = h("p", { class: "total num" });
  const sales = h("p", {});
  const list = h("ul", { class: "lines" });
  const mode = h("div", { class: "stack" });
  let me = first;
  let running = false;

  const render = () => {
    const r = readiness(me);
    pill.className = r.good ? "pill good" : "pill";
    pill.textContent = r.pill;
    state.textContent = r.text;
    const { sales: made, sent, earned_naira } = me.totals;
    total.textContent = naira(earned_naira);
    sales.textContent = made === 1 ? t("1 sale, {sent} paid out", { sent }) : t("{sales} sales, {sent} paid out", { sales: made, sent });
    list.replaceChildren(...(me.sales.length
      ? me.sales.map((s) => h("li", { class: "stack", style: "gap:2px" },
          h("div", { class: "row" }, h("strong", { class: "num" }, `+${naira(cut(s.naira))}`),
            s.payout_status === "sent" ? h("span", { class: "pill good" }, t("Received")) : h("span", { class: "pill" }, t("Waiting"))),
          h("p", { class: "soft small" }, [t("From a {amount} sale, {when}", { amount: naira(s.naira), when: when(s.paid_at!) }), s.sent_at && t("Took {time}", { time: duration(s.sent_at - s.paid_at!) })].filter(Boolean).join(zh ? "，" : ". ")),
          s.payout_hash && s.payout_status === "sent" ? h("div", {}, hash(s.payout_hash, t("payout payment hash"))) : h("p", { class: "small" }, waiting(s.payout_reason, null))))
      : [h("li", { class: "soft" }, t("Your first payout will show up here. Send your QR to someone."))]));
  };

  const renderMode = () => mode.replaceChildren(
    h("h2", {}, me.mode === "hosted" ? t("Hosted account") : t("Can't keep this page open?")),
    h("p", { class: "soft" }, me.mode === "hosted"
      ? t("The shop's server keeps your test payouts. Switch back to have new ones sent to the wallet in this browser.")
      : t("Use a hosted account. The shop's server holds your test payouts, so you trust the shop instead of your own wallet.")),
    h("div", {}, h("button", { class: "btn", onclick: busy(async () => {
      const next = me.mode === "hosted" ? "browser" : "hosted";
      await api("/api/promoters/me/mode", { mode: next }, auth());
      me = { ...me, mode: next };
      if (next === "browser") void runWallet();
      renderMode();
      render();
    }) }, me.mode === "hosted" ? t("Use my own wallet") : t("Use a hosted account"))));

  show(h("section", { class: "narrow" },
    h("div", { class: "earned" }, h("div", { class: "row" }, h("h1", {}, me.name), pill), h("p", {}, t("You have earned")), total, sales, thing("coin", { class: "float" })),
    state,
    h("div", { class: "card warm" }, h("h2", {}, t("Your QR")), h("div", { class: "qr-box" }, qrSvg(link, t("Your personal QR code, code {id}", { id: me.id }))), h("p", { class: "center num" }, t("Code"), " ", h("strong", {}, me.id)),
      h("button", { class: "cta wide", onclick: busy(() => shareStatus(me)) }, t("Share on WhatsApp status")),
      h("button", { class: "btn wide", onclick: busy(() => shareGroup(me)) }, t("Send to a group chat")),
      h("div", { class: "links" },
        h("button", { class: "link", onclick: () => copy(link, t("Link")) }, t("Copy link")),
        h("a", { class: "link", href: `/print?ref=${me.id}` }, t("Print a card")),
        me.shop_id === "demo" ? h("a", { class: "link", href: `/r/${me.id}`, target: "_blank" }, t("Buy with my link")) : null)),
    h("div", { class: "plain" }, h("h2", {}, t("Payouts")), list),
    h("div", { class: "card" }, mode),
    h("p", { class: "soft small" }, `${t("Promoter for {shop}", { shop: shopName(me.shop) })}. ${t("On public receipts you appear as")} `, h("code", {}, me.public_id), ". ", h("a", { href: "/receipts" }, t("Check the receipts")))));
  render();
  renderMode();

  let received = me.totals.sent;
  every(2500, async () => {
    me = await api<Me>("/api/promoters/me", undefined, auth());
    if (me.totals.sent > received) toast(t("Payout received"));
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
  const file = await statusImage(me.name, shopName(me.shop), linkFor(me.id, "whatsapp_status"));
  if (navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] }).catch(() => {});
    return;
  }
  const url = URL.createObjectURL(file);
  h("a", { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  toast(t("Picture saved. Post it to your status."));
}

async function shareGroup(me: Me): Promise<void> {
  const text = `${t("Buying from {shop}? Use my code. (Testnet, no real money)", { shop: shopName(me.shop) })} ${linkFor(me.id, "group_chat")}`;
  if (navigator.share) await navigator.share({ text }).catch(() => {});
  else await copy(text, t("Message"));
}

main().catch((e) => lostPage(e.message));
