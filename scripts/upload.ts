import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

type ScreepsModule = string | { binary: string };

interface ApiResponse {
  ok?: number;
  error?: string;
}

const DIST_DIR = path.resolve("dist");
const MAX_CODE_BYTES = 5 * 1024 * 1024;

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run") || process.env.DRY_RUN === "1";
const branchArg = args.find((a) => !a.startsWith("-"));

const branch =
  branchArg ??
  process.env.SCREEPS_BRANCH ??
  execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" }).trim();

if (!fs.existsSync(DIST_DIR)) {
  console.error('Missing dist/. Run "mise run build" first.');
  process.exit(1);
}

const modules: Record<string, ScreepsModule> = {};
for (const file of fs.readdirSync(DIST_DIR).sort()) {
  const fullPath = path.join(DIST_DIR, file);
  if (!fs.statSync(fullPath).isFile()) continue;

  if (file.endsWith(".js")) {
    modules[file.slice(0, -3)] = fs.readFileSync(fullPath, "utf8");
  } else if (file.endsWith(".js.map")) {
    modules[file] = `module.exports = ${fs.readFileSync(fullPath, "utf8")};`;
  } else if (file.endsWith(".wasm")) {
    modules[file.slice(0, -5)] = { binary: fs.readFileSync(fullPath).toString("base64") };
  }
}

const payload = JSON.stringify({ branch, modules });
const payloadBytes = Buffer.byteLength(payload, "utf8");
const sizeKb = (payloadBytes / 1024).toFixed(1);

if (payloadBytes > MAX_CODE_BYTES) {
  console.error(`Payload is ${sizeKb} KiB, exceeding Screeps' 5 MiB limit.`);
  process.exit(1);
}

const host = process.env.SCREEPS_HOST ?? "screeps.com";
const basePath = (process.env.SCREEPS_PATH ?? "/").replace(/\/$/, "");
const url = `https://${host}${basePath}/api/user/code`;

if (dryRun) {
  console.log(`[dry-run] POST ${url} (branch "${branch}") — modules: ${Object.keys(modules).join(", ")} (${sizeKb} KiB)`);
  process.exit(0);
}

const token = process.env.SCREEPS_TOKEN;
if (!token) {
  console.error("Missing SCREEPS_TOKEN. Copy .env.example to .env and add your Screeps World auth token.");
  process.exit(1);
}

const res = await fetch(url, {
  method: "POST",
  headers: {
    "Content-Type": "application/json; charset=utf-8",
    "X-Token": token,
  },
  body: payload,
});

const body = (await res.json().catch(() => ({}))) as ApiResponse;
if (!res.ok || body.error) {
  console.error(`Upload failed (${res.status}):`, body.error ?? res.statusText);
  process.exit(1);
}

console.log(`Uploaded to ${host} (branch "${branch}") — modules: ${Object.keys(modules).join(", ")} (${sizeKb} KiB)`);
