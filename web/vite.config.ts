import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "vite";

const isolation = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };
const service = process.env.SHARECUT_SERVICE ?? "http://127.0.0.1:8080";

/** The head and top bar every page shares. Both languages are in the page; CSS shows one. */
const both = (zh: string, en: string) => `<span lang="zh-CN">${zh}</span><span lang="en">${en}</span>`;
const head = `
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="theme-color" content="#fdf4ea" />
    <meta name="description" content="带客来，佣金到。Send a customer, get 5% of the sale. Testnet, no real money. 测试网，非真实资金。" />
    <link rel="icon" href="/icon.svg" type="image/svg+xml" />
    <link rel="stylesheet" href="/src/style.css" />`;
const bar = (page: string) => {
  const link = (href: string, file: string, zh: string, en: string) => `<a href="${href}"${page.endsWith(file) ? ' aria-current="page"' : ""}>${both(zh, en)}</a>`;
  return `
    <header class="bar">
      <a class="brand" href="/"><img src="/icon.svg" alt="" width="34" height="34" />ShareCut</a>
      <nav aria-label="Main">${link("/", "/index.html", "店铺", "Shop")}${link("/promoter", "/promoter.html", "推广", "Promote")}${link("/receipts", "/receipts.html", "凭证", "Receipts")}</nav>
      <p class="testnet" role="note">${both("测试网，非真实资金", "Testnet, no real money")}</p>
      <button class="swap" type="button" aria-label="中文 / English">${both("EN", "中文")}</button>
    </header>
    <noscript>${both("本页需要 JavaScript。", "This page needs JavaScript.")}</noscript>`;
};

export default defineConfig({
  build: {
    target: "es2022",
    modulePreload: { polyfill: false },
    chunkSizeWarningLimit: 20_000, // the official Fiber node inlines its WASM
    rolldownOptions: { input: ["index.html", "promoter.html", "counter.html", "receipts.html", "print.html"] },
  },
  server: { headers: isolation, proxy: { "/api": service, "/ckb-rpc": service, "/r/": service } },
  plugins: [{
    name: "page-frame",
    transformIndexHtml: {
      order: "pre",
      handler: (html, { path }) => html.replace("<head>", () => `<head>${head}`).replace("</title>", () => `</title>\n    <script src="/lang.js"></script>`).replace(/<body[^>]*>/, (body) => body + bar(path)),
    },
  }, {
    // Compress once at build time: the Fiber node is 16 MB raw and about a third of that compressed.
    name: "precompress",
    apply: "build",
    closeBundle() {
      const dir = "dist/assets";
      for (const f of readdirSync(dir).filter((f) => /\.(js|css|svg|wasm)$/.test(f))) {
        const raw = readFileSync(join(dir, f));
        writeFileSync(join(dir, `${f}.gz`), gzipSync(raw, { level: 6 }));
        writeFileSync(join(dir, `${f}.br`), brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 6, [constants.BROTLI_PARAM_LGWIN]: 24 } }));
      }
    },
  }],
});
