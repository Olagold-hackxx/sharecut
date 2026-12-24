import { api, CHANNELS, ckb, cut, duration, naira, when, type Receipt, type Sale, type Totals } from "../lib/api";
import { busy, every, h, hash, lostPage, show } from "../lib/ui";
import { waiting } from "../lib/wording";

const only = new URLSearchParams(location.search).get("sale");

function card(r: Receipt): HTMLElement {
  const sent = r.payout_status === "sent";
  return h("article", { class: "card receipt" },
    h("div", { class: "row" },
      h("div", {}, h("h2", { style: "font-size:17px" }, r.shop), h("p", { class: "soft small" }, `${when(r.created_at)}, ${CHANNELS[r.channel]}${r.kind === "demo" ? ", demo" : ""}`)),
      r.status === "paid" ? h("span", { class: sent ? "pill good" : "pill" }, sent ? "Paid out" : "Queued") : h("span", { class: "pill off" }, r.status === "open" ? "Not paid yet" : "Expired")),
    h("div", { class: "pair" },
      h("div", {}, h("h3", { class: "soft" }, "Sale"), h("b", {}, naira(r.naira)), h("p", { class: "soft small" }, ckb(r.amount)), hash(r.sale_hash, "sale payment hash")),
      h("div", {}, h("h3", { class: "soft" }, "Payout to ", h("code", {}, r.promoter.slice(0, 8))), h("b", {}, naira(cut(r.naira))),
        h("p", { class: "soft small" }, sent ? `${ckb(r.payout_amount)}, sent in ${duration(r.sent_at! - r.paid_at!)}` : r.status === "paid" ? waiting(r.payout_reason, "The promoter") : "Nothing is owed until the sale is paid."),
        sent ? hash(r.payout_hash!, "payout payment hash") : null)));
}

async function main(): Promise<void> {
  if (only) {
    const one = h("div", {});
    show(h("section", { class: "narrow" }, h("h1", { class: "center" }, "Receipt"), one, h("a", { class: "btn", href: "/receipts" }, "All receipts")));
    const draw = async () => one.replaceChildren(card((await api<Sale>(`/api/sales/${encodeURIComponent(only)}`)).receipt));
    await draw();
    every(3000, draw);
    return;
  }
  const totals = h("dl", { class: "stats" });
  const list = h("div", { class: "stack" });
  const older = h("div", { class: "stack" });
  let oldest = 0;
  const more = h("button", { class: "btn", hidden: true, onclick: busy(async () => {
    const { receipts } = await api<{ receipts: Receipt[] }>(`/api/receipts?before=${oldest}`);
    older.append(...receipts.map(card));
    if (receipts.length) oldest = receipts[receipts.length - 1].created_at;
    more.hidden = receipts.length < 50;
  }) }, "Show older");
  show(h("div", { class: "receipts-head" }, h("h1", {}, "Every sale, and the cut it paid"),
    h("p", { class: "lead" }, "Tap a payment hash to copy it. Promoters appear as scrambled IDs.")),
    totals, list, older, h("div", {}, more));
  // Tells the server once per visit that a promoter looked, for the pilot's RQ3.
  const token = localStorage.getItem("sharecut.promoter");
  let visit: Record<string, string> | undefined = token ? { "x-visit": "1", authorization: `Bearer ${token}` } : undefined;
  const refresh = async () => {
    const { receipts, totals: t } = await api<{ receipts: Receipt[]; totals: Totals }>("/api/receipts", undefined, visit);
    visit = undefined;
    totals.replaceChildren(
      h("div", {}, h("dt", {}, "Paid sales"), h("dd", {}, t.sales)),
      h("div", {}, h("dt", {}, "Payouts sent"), h("dd", {}, t.sent)),
      h("div", {}, h("dt", {}, "Average wait"), h("dd", {}, t.sent ? duration(t.average_delay_ms) : "–")));
    // Once older pages are open, the top of the list stays put so nothing goes missing between them.
    if (older.childElementCount) return;
    list.replaceChildren(...(receipts.length ? receipts.map(card) : [h("p", { class: "card" }, "No sales yet. ", h("a", { href: "/promoter" }, "Get a QR and make the first one"))]));
    if (receipts.length) oldest = receipts[receipts.length - 1].created_at;
    more.hidden = receipts.length < 50;
  };
  await refresh();
  every(5000, refresh);
}

main().catch((e) => lostPage(e.message));
