// Loads Playwright from this folder, or from a global install if there is one.
import { createRequire } from "node:module";
import type { Server } from "node:http";
import http from "node:http";
import { readFile } from "node:fs/promises";

export const { chromium } = createRequire(import.meta.url)("playwright");

/** Static server with the cross-origin isolation headers SharedArrayBuffer needs, plus a CKB RPC proxy. */
export function serve(port: number, files: Record<string, { type: string; path?: string; body?: string }>, ckbUrl: string): Promise<Server> {
  const server = http.createServer(async (req, res) => {
    const iso = { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" };
    if (req.url === "/ckb-rpc") {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const r = await fetch(ckbUrl, { method: "POST", headers: { "content-type": "application/json" }, body: Buffer.concat(chunks) });
      res.writeHead(r.status, { ...iso, "content-type": "application/json" });
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    const f = files[req.url ?? ""];
    if (!f) return res.writeHead(404, iso).end();
    res.writeHead(200, { ...iso, "content-type": f.type });
    res.end(f.path ? await readFile(f.path) : f.body);
  });
  return new Promise((r) => server.listen(port, "127.0.0.1", () => r(server)));
}
