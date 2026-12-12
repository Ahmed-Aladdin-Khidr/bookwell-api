import http from "node:http";
import { Readable } from "node:stream";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.mjs";
// Node and Workers share the same domain handler; only HTTP adaptation differs.
export function createNodeServer(handle = createApp()) {
  const server = http.createServer(async (req, res) => {
    try {
      const address = server.address();
      const base = "http://127.0.0.1:" + address.port;
      const options = { method: req.method, headers: req.headers };
      if (!["GET", "HEAD"].includes(req.method)) {
        options.body = Readable.toWeb(req);
        options.duplex = "half";
      }
      const request = new Request(base + req.url, options);
      const result = await handle(request);
      res.writeHead(result.status, Object.fromEntries(result.headers));
      res.end(await result.text());
    } catch {
      if (!res.headersSent)
        res.writeHead(400, {
          "content-type": "application/json",
          "cache-control": "no-store",
        });
      res.end(JSON.stringify({ code: "invalid_request" }));
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  return server;
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  createNodeServer().listen(Number(process.env.PORT || 8787), "127.0.0.1");
