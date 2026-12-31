import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const ROOT = path.resolve(".");
const PORT = Number(process.env.PORT ?? 4173);
const ARCHIVE_PATH = path.resolve(".telemetry-history.json");
const TELEMETRY_SEGMENT = 90;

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

type TelemetryRow = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  string,
];

interface ArchiveFile {
  v: 1;
  shard: string;
  room: string;
  rows: TelemetryRow[];
}

function readArchive(shard: string): ArchiveFile {
  if (fs.existsSync(ARCHIVE_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(ARCHIVE_PATH, "utf8")) as ArchiveFile;
      if (parsed && parsed.v === 1 && Array.isArray(parsed.rows)) {
        return parsed;
      }
    } catch {
      // Fall through to empty archive.
    }
  }
  return { v: 1, shard, room: "E57S45", rows: [] };
}

function mergeRows(existing: TelemetryRow[], incoming: TelemetryRow[]): TelemetryRow[] {
  const byTick = new Map<number, TelemetryRow>();
  for (const r of existing) byTick.set(r[0], r);
  for (const r of incoming) byTick.set(r[0], r);
  return [...byTick.values()].sort((a, b) => a[0] - b[0]);
}

async function handleTelemetryApi(res: http.ServerResponse): Promise<void> {
  const shard = process.env.SCREEPS_SHARD ?? "shard3";
  const host = process.env.SCREEPS_HOST ?? "screeps.com";
  const basePath = (process.env.SCREEPS_PATH ?? "/").replace(/\/$/, "");
  const token = process.env.SCREEPS_TOKEN;

  const archive = readArchive(shard);
  let liveRows: TelemetryRow[] = [];
  let room = archive.room;
  let warning: string | undefined;

  if (!token) {
    warning = "SCREEPS_TOKEN not set in .env — showing locally archived data only.";
  } else {
    try {
      const url = `https://${host}${basePath}/api/user/memory-segment?segment=${TELEMETRY_SEGMENT}&shard=${encodeURIComponent(shard)}`;
      const apiRes = await fetch(url, { headers: { "X-Token": token } });
      const body = (await apiRes.json()) as { ok?: number; data?: string; error?: string };

      if (!apiRes.ok || body.error) {
        warning = `Screeps API error (${apiRes.status}): ${body.error ?? apiRes.statusText}`;
      } else if (body.data) {
        const parsed = JSON.parse(body.data) as { v?: number; room?: string; rows?: TelemetryRow[] };
        if (parsed.v === 1 && Array.isArray(parsed.rows)) {
          liveRows = parsed.rows;
          if (parsed.room) room = parsed.room;
        }
      }
    } catch (err) {
      warning = `Failed to reach Screeps API: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  const merged = mergeRows(archive.rows, liveRows);
  if (liveRows.length > 0) {
    const updated: ArchiveFile = { v: 1, shard, room, rows: merged };
    fs.writeFileSync(ARCHIVE_PATH, JSON.stringify(updated) + "\n");
  }

  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(
    JSON.stringify({
      shard,
      room,
      segment: TELEMETRY_SEGMENT,
      liveCount: liveRows.length,
      totalCount: merged.length,
      fetchedAt: new Date().toISOString(),
      warning,
      rows: merged,
    }),
  );
}

const server = http.createServer((req, res) => {
  const rawUrl = req.url ?? "/";
  const pathname = decodeURIComponent(rawUrl.split("?")[0]);

  if (pathname === "/api/telemetry") {
    void handleTelemetryApi(res);
    return;
  }

  if (pathname === "/" || pathname === "/docs") {
    res.writeHead(302, { Location: "/docs/index.html" });
    res.end();
    return;
  }

  // Map `/docs/wasm/*` -> `src/wasm/*` so `./wasm/screeps_kernel.js` works identically locally and on GitHub Pages.
  const mappedPath = pathname.startsWith("/docs/wasm/")
    ? `/src/wasm/${pathname.slice("/docs/wasm/".length)}`
    : pathname;

  const normalized = path.normalize(mappedPath).replace(/^(\.\.(\/|\\|$))+/, "");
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
  console.log(`Docs & telemetry dashboard running at http://127.0.0.1:${PORT}/docs/`);
  console.log("Press Ctrl+C to stop.");
});
