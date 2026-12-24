import { ApiError, api, asChannel, ckb, config, cut, linkFor, naira, newRef, when, type Card, type Receipt, type Sale } from "../lib/api";
import { t } from "../lib/lang";
import { app, busy, copy, every, h, hash, lostPage, show } from "../lib/ui";
import { marketPicture, thing, type Thing } from "../lib/pictures";
import { waiting } from "../lib/wording";
import type { Wallet } from "../lib/node";

const params = new URLSearchParams(location.search);

const GOODS = [
  { name: t("Bottle of zobo"), price: 600, pic: "zobo" },
  { name: t("Jollof and chicken"), price: 2500, pic: "jollof" },
  { name: t("Phone charger"), price: 3500, pic: "charger" },
  { name: t("Ankara tote bag"), price: 5000, pic: "tote" },
] satisfies { name: string; price: number; pic: Thing }[];
type Good = (typeof GOODS)[number];

const moon = (pic: Thing) => h("span", { class: "moon" }, thing(pic));
const goodInside = (g: Good) => [moon(g.pic), h("span", {}, g.name), h("b", { class: "num" }, naira(g.price))];

/** Home, for anyone who came without a promoter's link. */
function home(myId: string | null): void {
  const step = (pic: Thing, title: string, text: string) => h("li", {}, thing(pic, { loading: "lazy" }), h("h3", {}, title), h("p", {}, text));
  const latest = h("ul", { class: "latest" });
  const link = myId ? `/r/${myId}` : "/promoter";
  show(
    h("section", { class: "hero" },
      h("div", { class: "hero-text" }, h("h1", {}, t("Send a customer."), h("br"), t("Get your cut.")),
        h("div", { class: "stack" }, h("p", { class: "lead" }, t("A friend buys with your QR. The shop's computer sends you 5% in seconds.")), h("div", {}, h("a", { class: "cta", href: "/promoter" }, t("Get my QR"))))),
      h("div", { class: "scene" }, marketPicture(),
        h("div", { class: "note" }, h("i", { class: "tick", "aria-hidden": "true" }), h("p", {}, h("strong", {}, t("{name} got {amount}", { name: "Ada", amount: naira(250) })), t("5% of a {amount} sale", { amount: naira(5000) }))))),
    h("section", {}, h("h2", { class: "big-h" }, t("Three steps, then it runs itself")), h("ol", { class: "how" },
      step("phone", t("Get your QR"), t("It comes with a small test wallet, right in your browser.")),
      step("megaphone", t("Share it"), t("Post it to your status, send it to a group, or print the card.")),
      step("hongbao", t("Get paid"), t("A friend buys, and your 5% lands before they put their phone away.")))),
    h("section", {}, h("div", { class: "split" }, h("h2", { class: "big-h" }, t("Try the demo shop")),
      h("p", { class: "lead" }, myId ? t("Buy something pretend with your own QR and watch your cut arrive.") : t("Get your QR first. Then buy something pretend with it and watch your cut arrive."))),
      h("div", { class: "goods" }, ...GOODS.map((g) => h("a", { class: "good-item", href: link }, ...goodInside(g))))),
    h("section", { class: "open" }, h("div", { class: "stack" }, h("h2", { class: "big-h" }, t("Every payout, in the open")),
      h("p", { class: "lead" }, t("Each sale sits next to the payout it caused, on a page anyone can check. Names stay hidden.")), h("div", {}, h("a", { class: "cta honey", href: "/receipts" }, t("See receipts")))), latest));
  void api<{ receipts: Receipt[] }>("/api/receipts").then(({ receipts }) => latest.replaceChildren(...receipts.filter((r) => r.payout_status === "sent").slice(0, 3)
    .map((r) => h("li", {}, h("b", {}, naira(r.naira)), h("span", {}, when(r.created_at)), h("b", {}, naira(cut(r.naira))))))).catch(() => {});
}

/** The demo shop, for a customer who followed a promoter's link. */
function store(card: Card): void {
  show(h("section", { class: "hero welcome" }, h("div", { class: "stack" }, h("h1", {}, t("{name} sent you", { name: card.name })),
    h("p", { class: "lead" }, t("Buy anything and {name} gets 5% straight away. It's all pretend, paid in test coins.", { name: card.name }))), thing("hongbao", { class: "float" })),
    h("section", {}, h("h2", {}, t("Pick something")), h("div", { class: "goods" }, ...GOODS.map((g) => h("button", { type: "button", class: "good-item", onclick: busy(() => buy(card, g)) }, ...goodInside(g))))));
}

async function main(): Promise<void> {
  const ref = params.get("ref");
  let card: Card | null = null;
  if (ref) card = await api<Card>(`/api/promoters/${encodeURIComponent(ref)}`).catch((e) => { if (e instanceof ApiError && e.status === 404) return null; throw e; });
  if (card && card.shop_id !== "demo") {
    show(h("section", { class: "narrow" }, h("div", { class: "card warm center" },
      h("h1", {}, t("Show this at {shop}", { shop: card.shop })),
      h("p", { class: "lead" }, t("{name} gets 5% of what you buy, as test coins. You pay the shop as usual.", { name: card.name })),
      (await import("../lib/qr")).qrSvg(linkFor(card.id, asChannel(params.get("c"))), t("QR code for {name}", { name: card.name })),
      h("p", { class: "num" }, t("Code"), " ", h("strong", {}, card.id)))));
    return;
  }
  if (card) return store(card);
  // A demo-shop promoter on their own device can go straight to buying with their own link.
  const token = localStorage.getItem("sharecut.promoter");
  const me = token ? await api<{ id: string; shop_id: string }>("/api/promoters/me", undefined, { authorization: `Bearer ${token}` }).catch(() => null) : null;
  home(me?.shop_id === "demo" ? me.id : null);
}

async function buy(card: Card, good: Good): Promise<void> {
  const sale = await api<Sale>("/api/sales", { promoter: card.id, naira: good.price, channel: asChannel(params.get("c")), client_ref: newRef() });
  checkout(card, sale, good);
}

function checkout(card: Card, sale: Sale, good: Good): void {
  const { receipt } = sale;
  const picture = h("div", { class: "stage" }, moon(good.pic));
  const payBox = h("div", { class: "stack" });
  const steps = h("ol", { class: "steps", "aria-live": "polite" });
  const after = h("div", { class: "wrap" });
  const stop = every(1200, async () => {
    const { receipt: r } = await api<Sale>(`/api/sales/${receipt.sale_hash}`);
    const paid = r.status === "paid";
    const sent = r.payout_status === "sent";
    payBox.hidden = paid || r.status === "expired";
    steps.replaceChildren(
      h("li", { class: paid ? "done" : r.status === "expired" ? "stop" : "now" }, h("div", {},
        h("h3", {}, paid ? t("You paid {amount}", { amount: naira(r.naira) }) : r.status === "expired" ? t("This order ran out of time") : t("Waiting for {amount}", { amount: naira(r.naira) })),
        r.status === "expired" ? t("Nothing was charged. Go back and order again.") : hash(r.sale_hash, t("sale payment hash")))),
      h("li", { class: sent ? "done" : paid ? "now" : "" }, h("div", {},
        h("h3", {}, t(sent ? "{name} got {amount}" : "{name}'s cut: {amount}", { name: card.name, amount: naira(cut(r.naira)) })),
        sent ? hash(r.payout_hash!, t("payout payment hash")) : paid ? h("p", { class: "soft small" }, waiting(r.payout_reason, card.name)) : null)),
    );
    after.replaceChildren(...(paid ? [h("a", { class: "cta", href: `/receipts?sale=${r.sale_hash}` }, t("See the receipt"))] : []),
      h("button", { class: "btn", onclick: () => { stop(); void main(); } }, t("Back to the shop")));
    if (sent && !picture.classList.contains("got")) {
      picture.classList.add("got");
      picture.replaceChildren(thing("hongbao", { class: "float" }));
    }
    if (sent || r.status === "expired") stop();
  });

  payBox.append(
    h("button", { class: "cta wide", onclick: busy(async () => { await api(`/api/sales/${receipt.sale_hash}/pay-demo`, {}); }) }, t("Pay {amount} with demo money", { amount: naira(receipt.naira) })),
    h("button", { class: "btn wide", onclick: busy(() => ownWallet(payBox, sale)) }, t("Pay from my own test wallet")),
    h("button", { class: "link", onclick: () => copy(sale.invoice!, t("Invoice")) }, t("Copy the invoice for another Fiber wallet")));
  show(h("section", { class: "narrow" },
    picture,
    h("div", { class: "order" }, h("h1", {}, good.name), h("div", { class: "row" }, h("b", { class: "price num" }, naira(receipt.naira)), h("p", {}, t("{name} gets {amount}", { name: card.name, amount: naira(cut(receipt.naira)) }))), h("p", { class: "soft small" }, ckb(receipt.amount))),
    h("div", { class: "card" }, payBox, steps, after)));
  app.scrollIntoView();
}

let wallet: Promise<Wallet> | undefined;

/** Pays with a Fiber wallet in this browser, funded by the visitor from the faucet. */
async function ownWallet(box: HTMLElement, sale: Sale): Promise<void> {
  const status = h("p", { "aria-live": "polite" }, t("Starting your test wallet. The first time downloads about 6 MB."));
  const panel = h("div", { class: "stack" }, h("h2", {}, t("Your test wallet")), status);
  box.append(panel);
  try {
    const { startWallet, reachShop, channelState } = await import("../lib/node");
    const { testnetAddress, balanceOf } = await import("../lib/ckb");
    const w = await (wallet ??= startWallet("customer"));
    const { shop_node } = await config();
    const need = BigInt(sale.receipt.amount);
    // 100 CKB is locked while the channel is open, and the change cell needs 61.
    const funding = need + 300n * 100_000_000n;
    const target = funding + 65n * 100_000_000n;
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let opened = 0;
    let askedFaucet = false;
    for (;;) {
      if (!panel.isConnected) return;
      if (!(await reachShop(w))) { status.textContent = t("Connecting to the shop…"); await pause(1500); continue; }
      const ch = await channelState(w);
      if (ch.ready && ch.balance >= need) break;
      if (ch.opening || Date.now() - opened < 15_000) { status.textContent = t("Opening your payment channel. This waits for the CKB test network, usually a minute or two."); await pause(2500); continue; }
      if ((await balanceOf(w.lockArgs)) < target) {
        if (!askedFaucet) {
          askedFaucet = true;
          const address = testnetAddress(w.lockArgs);
          status.replaceChildren(t("Get free test CKB for this address. You need at least {amount}. This page carries on by itself once it arrives.", { amount: Number(target / 100_000_000n) + 1 }));
          panel.append(h("div", { class: "stack faucet" },
            h("code", { class: "small", style: "overflow-wrap:anywhere" }, address),
            h("div", { class: "wrap" },
              h("button", { class: "btn", onclick: () => copy(address, t("Address")) }, t("Copy address")),
              h("a", { class: "btn", href: "https://faucet.nervos.org/", target: "_blank", rel: "noopener" }, t("Open the faucet")))));
        }
        await pause(4000);
        continue;
      }
      panel.querySelector(".faucet")?.remove();
      await w.fiber.openChannel({ pubkey: shop_node.pubkey, funding_amount: `0x${funding.toString(16)}`, public: false });
      opened = Date.now();
    }
    status.textContent = t("Paying…");
    await w.fiber.sendPayment({ invoice: sale.invoice! });
  } catch (e) {
    panel.remove();
    throw e;
  }
}

main().catch((e) => lostPage(e.message));
