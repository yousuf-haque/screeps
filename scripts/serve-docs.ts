import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const ROOT = path.resolve(".");
const PORT = Number(process.env.PORT ?? 4173);

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ts": "text/plain; charset=utf-8",
  ".rs": "text/plain; charset=utf-8",
};

const server = http.createServer((req, res) => {
  const rawUrl = req.url ?? "/";
  const pathname = decodeURIComponent(rawUrl.split("?")[0]);

  if (pathname === "/" || pathname === "/docs") {
    res.writeHead(302, { Location: "/docs/index.html" });
    res.end();
    return;
  }

  const normalized = path.normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, "");
  let filePath = path.join(ROOT, normalized);

  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
    filePath = path.join(filePath, "index.html");
  }

  if (!filePath.startsWith(ROOT) || !fs.existsSync(filePath)) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(`Not found: ${pathname}`);
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
    "Cache-Control": "no-store",
  });
  fs.createReadStream(filePath).pipe(res);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Docs server running at http://127.0.0.1:${PORT}/docs/`);
  console.log("Press Ctrl+C to stop.");
});
