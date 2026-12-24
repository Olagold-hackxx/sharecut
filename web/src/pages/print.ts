import { api, config, linkFor, type Card } from "../lib/api";
import { h, lostPage, show } from "../lib/ui";
import { thing } from "../lib/pictures";
import { qrSvg } from "../lib/qr";
import ribbon from "../img/ribbon.webp";

const params = new URLSearchParams(location.search);

const sheet = (title: string, sub: string, link: string, label: string, foot: string) =>
  h("article", { class: "sheet" }, h("img", { class: "ribbon", src: ribbon, alt: "" }), h("p", { class: "strip" }, "Testnet, no real money"),
    h("h1", {}, title), h("p", { class: "who" }, sub), h("div", { class: "code" }, qrSvg(link, label), thing("coin", { class: "on" }), thing("wallet", { class: "on" })), h("p", { class: "foot" }, foot));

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
