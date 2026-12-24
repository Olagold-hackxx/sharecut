import qrcode from "qrcode-generator";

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
  g.fillStyle = "#ff8a3c";
  g.fillRect(0, 0, 1080, 1920);
  g.fillStyle = "#1d1510";
  g.fillRect(0, 0, 1080, 130);
  g.fillStyle = "#fff3e2";
  g.textAlign = "center";
  g.font = "700 46px system-ui, sans-serif";
  g.fillText("Testnet, no real money", 540, 82);
  g.fillStyle = "#1d1510";
  g.font = "900 128px system-ui, sans-serif";
  g.fillText("Buy with", 540, 350);
  g.fillText("my code", 540, 480);
  g.font = "700 60px system-ui, sans-serif";
  g.fillText(fit(g, `${name} at ${shop}`, 960), 540, 590);
  drawQr(g, link, 150, 680, 780);
  g.fillStyle = "#1d1510";
  g.font = "700 54px system-ui, sans-serif";
  g.fillText("Show this at the counter", 540, 1580);
  g.font = "500 40px system-ui, sans-serif";
  g.fillText(link.replace(/^https?:\/\//, "").replace(/\?.*/, ""), 540, 1650);
  const blob = await new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("Could not make the picture."))), "image/png"));
  return new File([blob], "sharecut-status.png", { type: "image/png" });
}

function fit(g: CanvasRenderingContext2D, text: string, width: number): string {
  while (g.measureText(text).width > width && text.length > 4) text = text.slice(0, -2) + "…";
  return text;
}
