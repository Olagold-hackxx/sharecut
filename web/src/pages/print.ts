import { api, config, linkFor, type Card } from "../lib/api";
import { shopName, t, zh } from "../lib/lang";
import { h, lostPage, show } from "../lib/ui";
import { thing } from "../lib/pictures";
import { qrSvg } from "../lib/qr";

const params = new URLSearchParams(location.search);

const sheet = (title: [string, string], sub: string, link: string, label: string, foot: string) =>
  h("article", { class: "sheet" }, h("p", { class: "strip" }, t("Testnet, no real money")), thing("lantern", { class: "l" }), thing("lantern", { class: "r" }),
    h("h1", {}, title[0], h("br"), title[1]), h("p", { class: "who" }, sub),
    h("div", { class: "code" }, qrSvg(link, label), thing("coin", { class: "l" }), thing("hongbao", { class: "r" })), h("p", { class: "foot" }, foot));

async function main(): Promise<void> {
  const ref = params.get("ref");
  const shopId = params.get("shop");
  let page: HTMLElement;
  if (ref) {
    const p = await api<Card>(`/api/promoters/${encodeURIComponent(ref)}`);
    page = sheet([t("Buy with"), t("my code")], t("{name} at {shop}", { name: p.name, shop: shopName(p.shop) }), linkFor(p.id, "in_person"), t("QR code for {name}", { name: p.name }), `${t("Code")} ${p.id}`);
  } else {
    const shop = (await config()).shops.find((s) => s.id === (shopId ?? "demo"));
    if (!shop) throw new Error(t("We don't know that shop."));
    const name = shopName(shop.name);
    page = sheet([t("Bring a friend,"), t("get 5%")], t("Promote {shop}", { shop: name }), `${location.origin}/promoter?shop=${shop.id}${zh ? "" : "&lang=en"}`, t("QR code to become a promoter for {shop}", { shop: name }), t("Scan to get your own QR"));
  }
  show(page, h("div", { class: "center no-print" }, h("button", { class: "cta", onclick: () => window.print() }, t("Print"))));
}

main().catch((e) => lostPage(e.message));
