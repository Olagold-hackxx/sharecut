import qrcode from "qrcode-generator";
import ribbon from "../img/ribbon.webp";
import coin from "../img/coin.webp";
import wallet from "../img/wallet.webp";

function matrix(text: string) {
  const q = qrcode(0, "M");
  q.addData(text);
  q.make();
  return q;
}

export function qrSvg(text: string, label: string): SVGSVGElement {
  const q = matrix(text);
  const n = q.getModuleCount();
  let d = "";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) d += `M${x + 4} ${y + 4}h1v1h-1z`;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${n + 8} ${n + 8}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", label);
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.classList.add("qr");
  const bg = document.createElementNS(ns, "rect");
  bg.setAttribute("width", "100%");
  bg.setAttribute("height", "100%");
  bg.setAttribute("fill", "#fff");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", d);
  path.setAttribute("fill", "#000");
  svg.append(bg, path);
  return svg;
}

function drawQr(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number): void {
  const q = matrix(text);
  const n = q.getModuleCount();
  const cell = Math.floor(size / (n + 8));
  const pad = (size - cell * n) / 2;
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.roundRect(x, y, size, size, 36);
  ctx.fill();
  ctx.fillStyle = "#000";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) ctx.fillRect(x + pad + c * cell, y + pad + r * cell, cell, cell);
}

/** A 1080×1920 picture for WhatsApp status. */
export async function statusImage(name: string, shop: string, link: string): Promise<File> {
  const c = document.createElement("canvas");
  c.width = 1080;
  c.height = 1920;
  const g = c.getContext("2d")!;
  const [back, money, purse] = await Promise.all([ribbon, coin, wallet].map(async (src) => { const i = Object.assign(new Image(), { src }); await i.decode(); return i; }));
  await Promise.all(['400 200px Anton', '600 50px "Inter Tight"'].map((f) => document.fonts.load(f)));
  const ink = "#0d0b09";
  g.fillStyle = "#f6ecd6";
  g.fillRect(0, 0, 1080, 1920);
  g.drawImage(back, -180, 0, 1440, 1920);
  g.fillStyle = "#ffd27a";
  g.fillRect(0, 0, 1080, 110);
  g.fillStyle = ink;
  g.textAlign = "center";
  g.font = '700 44px "Inter Tight", sans-serif';
  g.fillText("Testnet, no real money", 540, 70);
  g.font = "400 290px Anton, Impact, sans-serif";
  g.fillText("BUY WITH", 540, 430);
  g.fillText("MY CODE", 540, 720);
  g.font = '600 50px "Inter Tight", sans-serif';
  const who = fit(g, `${name} at ${shop}`, 860);
  const half = g.measureText(who).width / 2 + 46;
  g.beginPath();
  g.roundRect(540 - half, 772, half * 2, 96, 48);
  g.fill();
  g.fillStyle = "#fff";
  g.fillText(who, 540, 837);
  g.fillStyle = ink;
  g.beginPath();
  g.roundRect(162, 912, 756, 756, 48);
  g.fill();
  drawQr(g, link, 170, 920, 740);
  g.drawImage(purse, 806, 706, 250, 250);
  g.drawImage(money, 10, 1540, 300, 300);
  g.fillStyle = "#fff";
  g.beginPath();
  g.roundRect(230, 1712, 620, 138, 69);
  g.fill();
  g.fillStyle = ink;
  g.font = '600 46px "Inter Tight", sans-serif';
  g.fillText("Show this at the counter", 540, 1772);
  g.font = '500 32px "Inter Tight", sans-serif';
  g.fillText(fit(g, link.replace(/^https?:\/\//, "").replace(/\?.*/, ""), 560), 540, 1822);
  const blob = await new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("Could not make the picture."))), "image/png"));
  return new File([blob], "sharecut-status.png", { type: "image/png" });
}

function fit(g: CanvasRenderingContext2D, text: string, width: number): string {
  while (g.measureText(text).width > width && text.length > 4) text = text.slice(0, -2) + "…";
  return text;
}
