import qrcode from "qrcode-generator";
import { t, zh } from "./lang";
import { PICTURES } from "./pictures";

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
  const words = [t("Buy with"), t("my code"), t("Testnet, no real money"), t("{name} at {shop}", { name, shop }), t("Show this at the counter")];
  const face = 'Epilogue, "Inter Tight", "Noto Sans SC", sans-serif';
  const [envelope, lantern, coin] = await Promise.all([PICTURES.hongbao, PICTURES.lantern, PICTURES.coin].map(async (src) => { const i = Object.assign(new Image(), { src }); await i.decode(); return i; }));
  await Promise.all([700, 500].map((weight) => document.fonts.load(`${weight} 60px ${face}`, words.join(""))));
  const [apricot, cream, cocoa, red] = ["#f6d3b5", "#fdf4ea", "#34170d", "#b8321f"];
  const write = (text: string, y: number, weight: number, size: number, colour: string, width = 940) => {
    g.font = `${weight} ${size}px ${face}`;
    g.fillStyle = colour;
    g.fillText(fit(g, text, width), 540, y);
  };
  const round = (x: number, y: number, w: number, h: number, r: number, colour: string) => { g.fillStyle = colour; g.beginPath(); g.roundRect(x, y, w, h, r); g.fill(); };
  g.fillStyle = apricot;
  g.fillRect(0, 0, 1080, 1920);
  g.fillStyle = "#fae3cd"; // a moon behind the code
  g.beginPath();
  g.arc(540, 1130, 640, 0, 7);
  g.fill();
  g.textAlign = "center";
  write(words[2], 110, 500, 40, cocoa);
  g.letterSpacing = zh ? "0px" : "-9px";
  write(words[0], 340, 700, zh ? 200 : 190, cocoa);
  write(words[1], zh ? 570 : 520, 700, zh ? 200 : 190, cocoa);
  g.letterSpacing = "0px";
  write(words[3], 690, 500, 50, cocoa);
  round(160, 760, 760, 760, 64, "#fff");
  drawQr(g, link, 170, 770, 740);
  g.drawImage(lantern, 28, 0, 200, 200);
  g.drawImage(lantern, 852, 0, 200, 200);
  g.drawImage(coin, 14, 1530, 230, 230);
  g.drawImage(envelope, 850, 1520, 240, 240);
  round(240, 1660, 600, 160, 80, red);
  write(words[4], 1732, 700, zh ? 46 : 40, cream, 540);
  write(link.replace(/^https?:\/\//, "").replace(/\?.*/, ""), 1786, 500, 32, cream, 530);
  const blob = await new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error(t("Could not make the picture.")))), "image/png"));
  return new File([blob], "sharecut-status.png", { type: "image/png" });
}

function fit(g: CanvasRenderingContext2D, text: string, width: number): string {
  while (g.measureText(text).width > width && text.length > 4) text = text.slice(0, -2) + "…";
  return text;
}
