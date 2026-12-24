import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "vite";

const isolation = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };
const service = process.env.SHARECUT_SERVICE ?? "http://127.0.0.1:8080";

export default defineConfig({
  build: {
    target: "es2022",
    modulePreload: { polyfill: false },
    chunkSizeWarningLimit: 20_000, // the official Fiber node inlines its WASM
    rolldownOptions: { input: ["index.html", "promoter.html", "counter.html", "receipts.html", "print.html"] },
  },
  server: { headers: isolation, proxy: { "/api": service, "/ckb-rpc": service, "/r/": service } },
  plugins: [{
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
