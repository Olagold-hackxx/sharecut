import { api, config, linkFor, type Card } from "../lib/api";
import { h, lostPage, show } from "../lib/ui";
import { qrSvg } from "../lib/qr";

const params = new URLSearchParams(location.search);

function coins(): HTMLElement {
  const box = h("div", { class: "coins", "aria-hidden": "true" });
  box.innerHTML = [0, 1, 2].map((i) => `<svg width="62" height="62" viewBox="0 0 64 64" style="transform:rotate(${(i - 1) * 14}deg)"><ellipse cx="32" cy="36" rx="27" ry="26" fill="#1d1510"/><circle cx="32" cy="30" r="26" fill="${i === 1 ? "#fff3e2" : "#ffc94d"}" stroke="#1d1510" stroke-width="3"/><path d="M32 30V12a18 18 0 0 1 17 12z" fill="#cf3a1e" stroke="#1d1510" stroke-width="2.5" stroke-linejoin="round"/></svg>`).join("");
  return box;
}

const sheet = (title: string, sub: string, link: string, label: string, foot: string) =>
  h("article", { class: "sheet" }, h("p", { class: "strip" }, "Testnet, no real money"), coins(), h("h1", {}, title), h("p", { style: "font-size:20px;font-weight:650" }, sub), qrSvg(link, label), h("p", { style: "font-weight:700" }, foot));

async function main(): Promise<void> {
  const ref = params.get("ref");
  const shopId = params.get("shop");
  let page: HTMLElement;
  if (ref) {
    const p = await api<Card>(`/api/promoters/${encodeURIComponent(ref)}`);
    page = sheet("Buy with my code", `${p.name} at ${p.shop}`, linkFor(p.id, "in_person"), `QR code for ${p.name}`, `Code: ${p.id}`);
  } else {
    const shop = (await config()).shops.find((s) => s.id === (shopId ?? "demo"));
    if (!shop) throw new Error("We don't know that shop.");
    page = sheet("Bring a friend, get 5%", `Promote ${shop.name}`, `${location.origin}/promoter?shop=${shop.id}`, `QR code to become a promoter for ${shop.name}`, "Scan to get your own QR");
  }
  show(page, h("div", { class: "center no-print" }, h("button", { class: "cta", onclick: () => window.print() }, "Print")));
}

main().catch((e) => lostPage(e.message));
