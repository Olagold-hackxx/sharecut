import { ApiError, api, asChannel, ckb, config, cut, naira, newRef, type Card, type Sale } from "../lib/api";
import { app, busy, copy, every, h, hash, lostPage, show } from "../lib/ui";
import { waiting } from "../lib/wording";
import type { Wallet } from "../lib/node";

const params = new URLSearchParams(location.search);

function art(paths: string): SVGSVGElement {
  // Fixed drawings from this file only.
  const t = document.createElement("template");
  t.innerHTML = `<svg viewBox="0 0 64 48" aria-hidden="true" fill="none" stroke="#1d1510" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
  return t.content.firstElementChild as SVGSVGElement;
}

const GOODS = [
  { name: "Bottle of zobo", price: 600, art: `<path d="M27 5h10v7l5 8v20a4 4 0 0 1-4 4H26a4 4 0 0 1-4-4V20l5-8z" fill="#fff"/><path d="M22 25h20v15a4 4 0 0 1-4 4H26a4 4 0 0 1-4-4z" fill="#a3213c"/>` },
  { name: "Jollof and chicken", price: 2500, art: `<path d="M8 26h48c0 11-9 18-24 18S8 37 8 26z" fill="#fff"/><path d="M13 26c2-10 10-14 19-14s17 4 19 14z" fill="#e8622c"/><path d="M36 14c4-6 11-5 12 0s-4 9-9 8" fill="#c98544"/>` },
  { name: "Phone charger", price: 3500, art: `<rect x="17" y="12" width="20" height="24" rx="5" fill="#ffd9a8"/><path d="M23 12V5M31 12V5M37 28h7c6 0 6-10 12-10"/><path d="M28 18l-4 7h6l-4 6" stroke="#cf3a1e"/>` },
  { name: "Ankara tote bag", price: 5000, art: `<path d="M14 17h36l-3 27H17z" fill="#f2a63b"/><path d="M23 17c0-15 18-15 18 0"/><path d="M20 30l6-6 6 6 6-6 6 6M22 38l5-5 5 5 5-5 5 5" stroke="#14683c"/>` },
];

const STALL = `<svg viewBox="0 0 360 250" aria-hidden="true">
<rect x="52" y="92" width="256" height="158" fill="#fff8f1"/><rect x="52" y="172" width="256" height="78" fill="#b8552e"/>
<path d="M52 198h256M52 224h256" stroke="#8d3d1e" stroke-width="3"/><rect x="42" y="160" width="276" height="16" rx="5" fill="#1d1510"/>
<path d="M38 50h284l22 46a19 19 0 0 1-38 0 19 19 0 0 1-42 0 19 19 0 0 1-42 0 19 19 0 0 1-42 0 19 19 0 0 1-42 0 19 19 0 0 1-42 0 19 19 0 0 1-42 0 19 19 0 0 1-38 0z" fill="#cf3a1e"/>
<path d="M96 50l-16 46a19 19 0 0 0 41 0l13-46zM172 50l-9 46a19 19 0 0 0 42 0l5-46zM248 50l-2 46a19 19 0 0 0 42 0l-4-46z" fill="#fff8f1"/>
<rect x="38" y="42" width="284" height="12" rx="6" fill="#1d1510"/>
<circle cx="176" cy="124" r="17" fill="#6b3f26"/><path d="M157 121c-2-24 40-24 38 0-10-9-28-9-38 0z" fill="#f2a63b"/><path d="M146 160c0-26 60-26 60 0z" fill="#14683c"/>
<g><rect x="76" y="126" width="16" height="34" rx="4" fill="#a3213c"/><rect x="98" y="126" width="16" height="34" rx="4" fill="#f2a63b"/><rect x="80" y="118" width="8" height="10" fill="#1d1510"/><rect x="102" y="118" width="8" height="10" fill="#1d1510"/></g>
<g transform="translate(238 112)"><rect width="42" height="48" rx="5" fill="#fff" stroke="#1d1510" stroke-width="3"/><path d="M8 8h9v9H8zM25 8h9v9h-9zM8 25h9v9H8zM24 24h4v4h-4zM30 30h4v4h-4zM24 32h3v3h-3z" fill="#1d1510"/><path d="M9 41h24" stroke="#cf3a1e" stroke-width="3"/></g>
</svg>`;

function hero(card: Card | null): HTMLElement {
  const stall = h("div", { class: "stall" });
  stall.innerHTML = STALL;
  stall.append(
    h("div", { class: "money a" }, h("small", {}, "Sale"), naira(5000)),
    h("div", { class: "money b" }, h("small", {}, "Payout sent"), naira(250)),
  );
  const text = card
    ? h("div", { class: "hero-text" },
        h("h1", {}, `${card.name} sent you here`),
        h("p", { class: "lead" }, `Buy anything below and ${card.name} gets 5% straight away. Everything is pretend, paid in test coins.`),
        h("a", { class: "cta", href: "#goods" }, "Pick something"))
    : h("div", { class: "hero-text" },
        h("h1", {}, "Send a customer. Get your cut."),
        h("p", { class: "lead" }, "When someone buys with your QR, the shop pays you 5% within seconds. Every payout has a public receipt."),
        h("div", { class: "wrap" }, h("a", { class: "cta", href: "/promoter" }, "Get my QR"), h("a", { class: "btn", href: "/receipts" }, "See receipts")));
  return h("section", { class: "hero" }, text, stall);
}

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
      h("button", { type: "button", class: "good-item", onclick: busy(() => buy(card, g.price)) }, art(g.art), h("span", {}, g.name), h("b", { class: "num" }, naira(g.price))))));
  } else {
    goods.append(h("div", { class: "card" },
      h("h2", {}, "Try the whole thing yourself"),
      h("ol", { class: "stack" },
        h("li", {}, h("strong", {}, "1. Get your QR. "), "It comes with a small test wallet that runs in this browser."),
        h("li", {}, h("strong", {}, "2. Open your own link "), "and buy something from the demo shop."),
        h("li", {}, h("strong", {}, "3. Watch the receipt. "), "The sale and your payout appear side by side.")),
      h("div", {}, h("a", { class: "cta", href: "/promoter" }, "Get my QR"))));
  }
  show(hero(card), goods);
}

async function buy(card: Card, price: number): Promise<void> {
  const sale = await api<Sale>("/api/sales", { promoter: card.id, naira: price, channel: asChannel(params.get("c")), client_ref: newRef() });
  checkout(card, sale);
}

function checkout(card: Card, sale: Sale): void {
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
    after.replaceChildren(...(paid ? [h("a", { class: "cta", href: `/receipts?sale=${r.sale_hash}` }, "See the receipt")] : []),
      h("button", { class: "btn", onclick: () => { stop(); void main(); } }, "Back to the shop"));
    if (sent || r.status === "expired") stop();
  });

  payBox.append(
    h("button", { class: "cta wide", onclick: busy(async () => { await api(`/api/sales/${receipt.sale_hash}/pay-demo`, {}); }) }, `Pay ${naira(receipt.naira)} with demo money`),
    h("button", { class: "btn wide", onclick: busy(() => ownWallet(payBox, sale)) }, "Pay from my own test wallet"),
    h("button", { class: "link", onclick: () => copy(sale.invoice!, "Invoice") }, "Copy the invoice for another Fiber wallet"));
  show(h("section", { class: "narrow" }, h("div", { class: "card" },
    h("h1", {}, naira(receipt.naira)), h("p", { class: "soft" }, `${ckb(receipt.amount)}. No real money moves.`), payBox, steps, after)));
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
