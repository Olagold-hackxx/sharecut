import { api, ApiError, CHANNELS, cut, naira, newRef, parseCode, when, type Channel, type Receipt, type Sale } from "../lib/api";
import { busy, every, h, lostPage, show, toast } from "../lib/ui";
import { thing } from "../lib/pictures";
import { shopName, t } from "../lib/lang";
import { waiting } from "../lib/wording";

interface Shop { id: string; name: string; sales: Receipt[] }
const KEY = "sharecut.shop-key";
const auth = () => ({ "x-shop-key": localStorage.getItem(KEY) ?? "" });
let stopPolling = () => {};

async function main(): Promise<void> {
  if (location.hash.length > 1) {
    localStorage.setItem(KEY, location.hash.slice(1));
    // Keep the key out of the address bar and history.
    history.replaceState(null, "", location.pathname);
  }
  if (!localStorage.getItem(KEY)) return askKey();
  try {
    home(await api<Shop>("/api/counter", undefined, auth()));
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      localStorage.removeItem(KEY);
      return askKey(e.message);
    }
    throw e;
  }
}

function askKey(error = ""): void {
  const key = h("input", { required: true, autocomplete: "off", autocapitalize: "none", spellcheck: "false" });
  show(h("form", { class: "narrow card", onsubmit: busy(async () => { localStorage.setItem(KEY, key.value.trim()); await main(); }) },
    h("h1", {}, t("Open your counter")), error ? h("p", { role: "alert" }, error) : h("p", { class: "soft" }, t("Use the key you got on setup day.")),
    h("label", {}, t("Shop key"), key), h("button", { class: "cta", type: "submit" }, t("Open"))));
}

function home(shop: Shop): void {
  const list = h("ul", { class: "lines" });
  const draw = (sales: Receipt[]) => list.replaceChildren(...(sales.length ? sales.map((s) => h("li", { class: "row" },
    h("div", {}, h("strong", { class: "num" }, naira(s.naira)), h("p", { class: "soft small" }, when(s.created_at))),
    h("span", { class: s.payout_status === "sent" ? "pill good" : "pill" }, t(s.payout_status === "sent" ? "{amount} paid" : "{amount} queued", { amount: naira(cut(s.naira)) }))))
    : [h("li", { class: "soft" }, t("No referred sales yet."))]));
  draw(shop.sales);
  show(h("section", { class: "narrow" }, h("h1", {}, shopName(shop.name)),
    h("button", { class: "cta new-sale", onclick: () => scan(performance.now()) }, t("New referred sale"), thing("stand", { class: "float" })),
    h("div", { class: "card" }, h("h2", {}, t("Latest sales")), list),
    h("a", { class: "link", href: `/print?shop=${shop.id}` }, t("Print the counter stand"))));
  stopPolling();
  stopPolling = every(4000, async () => draw((await api<Shop>("/api/counter", undefined, auth())).sales));
}

/** `started` is when the owner tapped "New referred sale"; time-to-log counts from there. */
function scan(started: number): void {
  stopPolling();
  let done = false;
  const video = h("video", { playsinline: true, muted: true, autoplay: true });
  const close = () => {
    done = true;
    (video.srcObject as MediaStream | null)?.getTracks().forEach((t) => t.stop());
  };
  const found = async (text: string): Promise<void> => {
    const code = parseCode(text);
    if (!code) throw new Error(t("That is not a ShareCut code."));
    const p = await api<{ id: string; name: string }>("/api/counter/scan", { promoter: code.id }, auth());
    close();
    amount(started, p, code.channel);
  };
  const typed = h("input", { maxlength: 60, autocomplete: "off", autocapitalize: "none", spellcheck: "false", placeholder: t("8-letter code") });
  const hint = h("p", { class: "center", "aria-live": "polite" }, t("Point the camera at the promoter's QR."));
  const frame = h("div", { class: "scan" }, video);
  show(h("section", { class: "narrow" }, frame, hint,
    h("form", { class: "stack", onsubmit: busy(() => found(typed.value)) }, h("label", {}, t("Or type the code"), typed), h("button", { class: "btn", type: "submit" }, t("Use code"))),
    h("button", { class: "link", onclick: () => { close(); void main(); } }, t("Cancel"))));
  void camera(video, () => done, found).catch(() => {
    if (done) return;
    frame.hidden = true;
    hint.textContent = t("The camera is not available. Type the code under the promoter's QR.");
    typed.focus();
  });
}

async function camera(video: HTMLVideoElement, stopped: () => boolean, found: (text: string) => Promise<void>): Promise<void> {
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 } } });
  if (stopped()) return stream.getTracks().forEach((t) => t.stop());
  video.srcObject = stream;
  await video.play();
  const read = await reader(video);
  let last = "";
  while (!stopped()) {
    const text = await read().catch(() => null);
    if (text && text !== last) {
      last = text;
      await found(text).catch((e: Error) => { toast(e.message); setTimeout(() => (last = ""), 2500); });
    }
    await new Promise((r) => setTimeout(r, 120));
  }
}

interface Detector { detect(v: HTMLVideoElement): Promise<{ rawValue: string }[]> }

/** The phone's built-in QR reader where there is one, otherwise jsQR. */
async function reader(video: HTMLVideoElement): Promise<() => Promise<string | null>> {
  const Native = (globalThis as unknown as { BarcodeDetector?: { new (o: object): Detector; getSupportedFormats(): Promise<string[]> } }).BarcodeDetector;
  if (Native && (await Native.getSupportedFormats().catch(() => [] as string[])).includes("qr_code")) {
    const d = new Native({ formats: ["qr_code"] });
    return async () => (await d.detect(video))[0]?.rawValue ?? null;
  }
  const { default: jsQR } = await import("jsqr");
  const canvas = document.createElement("canvas");
  const g = canvas.getContext("2d", { willReadFrequently: true })!;
  return async () => {
    if (!video.videoWidth) return null;
    const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = video.videoWidth * scale;
    canvas.height = video.videoHeight * scale;
    g.drawImage(video, 0, 0, canvas.width, canvas.height);
    return jsQR(g.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)?.data ?? null;
  };
}

function amount(started: number, p: { id: string; name: string }, channel: Channel): void {
  // One reference per sale: pressing the button again after a network error can't log it twice.
  const client_ref = newRef();
  let log_ms: number | undefined;
  const input = h("input", { class: "amount num", inputmode: "numeric", autocomplete: "off", "aria-label": t("Sale amount in naira"), placeholder: "₦0" });
  const gets = h("p", { class: "gets" }, t("{name} gets 5%", { name: p.name }));
  // The QR says where it was shared. The owner can correct that with one tap.
  const source = h("div", { class: "choices", role: "radiogroup", "aria-label": t("Where did the customer see the code?") },
    ...(Object.keys(CHANNELS) as Channel[]).map((c) => h("label", {}, h("input", { type: "radio", name: "channel", value: c, checked: c === channel, onchange: () => { channel = c; } }), h("span", {}, CHANNELS[c]))));
  const value = () => Number(input.value.replace(/\D/g, ""));
  input.addEventListener("input", () => {
    input.value = value() ? naira(value()) : "";
    gets.textContent = value() ? t("{name} gets {amount}", { name: p.name, amount: naira(cut(value())) }) : t("{name} gets 5%", { name: p.name });
  });
  show(h("form", { class: "narrow", onsubmit: busy(async () => {
    if (!value()) throw new Error(t("Enter the amount the customer paid."));
    log_ms ??= Math.round(performance.now() - started);
    done(p.name, await api<Sale>("/api/counter/sales", { promoter: p.id, naira: value(), channel, client_ref, log_ms }, auth()));
  }) }, h("div", { class: "till" }, h("h1", {}, t("How much did they pay?")), input, gets), source,
    h("button", { class: "cta wide big", type: "submit" }, t("Log sale")),
    h("button", { class: "link", type: "button", onclick: () => void main() }, t("Cancel"))));
  input.focus();
}

function done(name: string, sale: Sale): void {
  const status = h("div", { class: "stack center", "aria-live": "polite" });
  show(h("section", { class: "narrow" }, h("div", { class: "card warm center" }, thing("hongbao", { class: "float" }), h("h1", {}, t("Sale logged")), h("p", { class: "lead" }, t("{amount}, referred by {name}", { amount: naira(sale.receipt.naira), name })), status),
    h("button", { class: "cta wide big", onclick: () => { stopPolling(); scan(performance.now()); } }, t("New referred sale")),
    h("button", { class: "btn wide", onclick: () => { stopPolling(); void main(); } }, t("Done"))));
  stopPolling = every(1200, async () => {
    const { receipt: r } = await api<Sale>(`/api/sales/${sale.receipt.sale_hash}`);
    const sent = r.payout_status === "sent";
    status.replaceChildren(h("span", { class: sent ? "pill good" : "pill" }, sent ? t("{name} was paid {amount}", { name, amount: naira(cut(r.naira)) }) : t("{amount} on its way", { amount: naira(cut(r.naira)) })),
      ...(sent ? [] : [h("p", { class: "soft small" }, r.status === "paid" ? waiting(r.payout_reason, name) : t("You can carry on. The payout sends itself."))]));
    if (sent) stopPolling();
  });
}

main().catch((e) => lostPage(e.message));
