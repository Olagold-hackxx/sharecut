import { ApiError, api, asChannel, ckb, config, cut, naira, newRef, type Card, type Sale } from "../lib/api";
import { app, busy, copy, every, h, hash, lostPage, show } from "../lib/ui";
import { stallPicture, thing, type Thing } from "../lib/pictures";
import { waiting } from "../lib/wording";
import type { Wallet } from "../lib/node";

const params = new URLSearchParams(location.search);

const GOODS: { name: string; price: number; pic: Thing; tint: string }[] = [
  { name: "Bottle of zobo", price: 600, pic: "zobo", tint: "#fde3dd" },
  { name: "Jollof and chicken", price: 2500, pic: "jollof", tint: "#fff0c9" },
  { name: "Phone charger", price: 3500, pic: "charger", tint: "#dcecf2" },
  { name: "Ankara tote bag", price: 5000, pic: "tote", tint: "#e6f2d9" },
];
type Good = (typeof GOODS)[number];

function hero(card: Card | null): HTMLElement {
  const scene = h("div", { class: "scene" }, stallPicture(),
    h("div", { class: "money sale" }, h("span", {}, "Sale"), h("b", {}, naira(5000)), h("span", {}, "Ankara tote bag")),
    h("div", { class: "money paid" }, h("span", {}, "Payout sent", h("i", { "aria-hidden": "true" })), h("b", {}, naira(250)), h("span", {}, `To ${card?.name ?? "Ada"}`)));
  const text = card
    ? h("div", { class: "hero-text" },
        h("h1", {}, `${card.name} sent you`, h("em", {}, "to the shop")),
        h("p", { class: "lead" }, `Buy anything and ${card.name} gets 5% straight away. It's all pretend, paid in test coins.`),
        h("a", { class: "cta go", href: "#goods" }, "Pick something"))
    : h("div", { class: "hero-text" },
        h("h1", {}, "Send a customer.", h("em", {}, "Get your cut.")),
        h("p", { class: "lead" }, "When someone buys with your QR, the shop pays you 5% within seconds."),
        h("a", { class: "cta go", href: "/promoter" }, "Get my QR"));
  return h("section", { class: "hero" }, text, scene);
}

const step = (pic: Thing, tint: string, title: string, text: string) =>
  h("li", { style: `--tint:${tint}` }, thing(pic, { loading: "lazy" }), h("div", {}, h("h3", {}, title), h("p", {}, text)));

async function main(): Promise<void> {
  const ref = params.get("ref");
  let card: Card | null = null;
  if (ref) card = await api<Card>(`/api/promoters/${encodeURIComponent(ref)}`).catch((e) => { if (e instanceof ApiError && e.status === 404) return null; throw e; });

  if (card && card.shop_id !== "demo") {
    show(h("section", { class: "narrow" }, h("div", { class: "card center" },
      h("h1", {}, `Show this at ${card.shop}`),
      h("p", { class: "lead" }, `${card.name} gets 5% of what you buy, as test coins. You pay the shop as usual.`),
      (await import("../lib/qr")).qrSvg(`${location.origin}/r/${card.id}?c=${asChannel(params.get("c"))}`, `QR code for ${card.name}`),
      h("p", { class: "soft num" }, `Code: ${card.id}`))));
    return;
  }

  const goods = h("section", { class: "stack", id: "goods" });
  if (card) {
    goods.append(h("h2", {}, "Demo shop"), h("div", { class: "goods" }, ...GOODS.map((g) =>
      h("button", { type: "button", class: "good-item", style: `--tint:${g.tint}`, onclick: busy(() => buy(card, g)) }, thing(g.pic), h("span", {}, g.name), h("b", { class: "num" }, naira(g.price))))));
  } else {
    goods.append(h("h2", {}, "Try it yourself"), h("ol", { class: "how" },
      step("stand", "#fde3dd", "Get your QR", "It comes with a small test wallet that runs in this browser."),
      step("tote", "#e6f2d9", "Buy with your own link", "Open it and pick something from the demo shop."),
      step("coin", "#fff0c9", "Watch your cut arrive", "The sale and your payout show up side by side on a public receipt.")));
  }
  show(hero(card), goods);
}

async function buy(card: Card, good: Good): Promise<void> {
  const sale = await api<Sale>("/api/sales", { promoter: card.id, naira: good.price, channel: asChannel(params.get("c")), client_ref: newRef() });
  checkout(card, sale, good);
}

function checkout(card: Card, sale: Sale, good: Good): void {
  const { receipt } = sale;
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
        h("h3", {}, paid ? `You paid ${naira(r.naira)}` : r.status === "expired" ? "This order ran out of time" : `Waiting for ${naira(r.naira)}`),
        r.status === "expired" ? "Nothing was charged. Go back and order again." : hash(r.sale_hash, "sale payment hash"))),
      h("li", { class: sent ? "done" : paid ? "now" : "" }, h("div", {},
        h("h3", {}, sent ? `${card.name} got ${naira(cut(r.naira))}` : `${card.name}'s cut: ${naira(cut(r.naira))}`),
        sent ? hash(r.payout_hash!, "payout payment hash") : paid ? h("p", { class: "soft small" }, waiting(r.payout_reason, card.name)) : null)),
    );
    after.replaceChildren(...(paid ? [h("a", { class: "cta go", href: `/receipts?sale=${r.sale_hash}` }, "See the receipt")] : []),
      h("button", { class: "btn", onclick: () => { stop(); void main(); } }, "Back to the shop"));
    if (sent || r.status === "expired") stop();
  });

  payBox.append(
    h("button", { class: "cta go wide", onclick: busy(async () => { await api(`/api/sales/${receipt.sale_hash}/pay-demo`, {}); }) }, `Pay ${naira(receipt.naira)} with demo money`),
    h("button", { class: "btn wide", onclick: busy(() => ownWallet(payBox, sale)) }, "Pay from my own test wallet"),
    h("button", { class: "link", onclick: () => copy(sale.invoice!, "Invoice") }, "Copy the invoice for another Fiber wallet"));
  show(h("section", { class: "narrow" },
    h("div", { class: "order", style: `--tint:${good.tint}` }, h("div", {}, h("p", {}, good.name), h("h1", {}, naira(receipt.naira)), h("p", { class: "small" }, ckb(receipt.amount))), thing(good.pic)),
    h("div", { class: "card" }, payBox, steps, after)));
  app.scrollIntoView();
}

let wallet: Promise<Wallet> | undefined;

/** Pays with a Fiber wallet in this browser, funded by the visitor from the faucet. */
async function ownWallet(box: HTMLElement, sale: Sale): Promise<void> {
  const status = h("p", { "aria-live": "polite" }, "Starting your test wallet. The first time downloads about 6 MB.");
  const panel = h("div", { class: "stack" }, h("h2", {}, "Your test wallet"), status);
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
      if (!(await reachShop(w))) { status.textContent = "Connecting to the shop…"; await pause(1500); continue; }
      const ch = await channelState(w);
      if (ch.ready && ch.balance >= need) break;
      if (ch.opening || Date.now() - opened < 15_000) { status.textContent = "Opening your payment channel. This waits for the CKB test network, usually a minute or two."; await pause(2500); continue; }
      if ((await balanceOf(w.lockArgs)) < target) {
        if (!askedFaucet) {
          askedFaucet = true;
          const address = testnetAddress(w.lockArgs);
          status.replaceChildren(`Get free test CKB for this address. You need at least ${Number(target / 100_000_000n) + 1}. This page carries on by itself once it arrives.`);
          panel.append(h("div", { class: "stack faucet" },
            h("code", { class: "small", style: "overflow-wrap:anywhere" }, address),
            h("div", { class: "wrap" },
              h("button", { class: "btn", onclick: () => copy(address, "Address") }, "Copy address"),
              h("a", { class: "btn", href: "https://faucet.nervos.org/", target: "_blank", rel: "noopener" }, "Open the faucet"))));
        }
        await pause(4000);
        continue;
      }
      panel.querySelector(".faucet")?.remove();
      await w.fiber.openChannel({ pubkey: shop_node.pubkey, funding_amount: `0x${funding.toString(16)}`, public: false });
      opened = Date.now();
    }
    status.textContent = "Paying…";
    await w.fiber.sendPayment({ invoice: sale.invoice! });
  } catch (e) {
    panel.remove();
    throw e;
  }
}

main().catch((e) => lostPage(e.message));
