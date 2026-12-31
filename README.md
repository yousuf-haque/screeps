# screeps

TypeScript-first Screeps bot with Rust/WASM compute kernels, orchestrated with [`mise`](https://mise.jdx.dev/).

## Quick Start

1. Install [mise](https://mise.jdx.dev/installing-mise.html) (`brew install mise`), then install pinned toolchains and JS dependencies:

   ```sh
   mise trust
   mise install
   pnpm install
   ```

2. Run the full test suite (native Rust tests + Vitest TS↔WASM interop tests) and build:

   ```sh
   mise run test
   mise run build
   ```

3. Deploy to Screeps (defaults to a Screeps branch matching your current git branch):

   **Option A — Local Steam client sync** (mirrors `dist/` via `rsync -ac --delete` to `~/Library/Application Support/Screeps/scripts/screeps.com/<git-branch>/`):
   ```sh
   mise run deploy          # or: mise run push
   mise run deploy default  # override target Screeps branch
   mise run watch           # rebuild + deploy on changes
   ```

   **Option B — Atomic HTTP API upload** (`POST /api/user/code`, uploads JS, sourcemaps, and `.wasm` in one request without needing the Steam client open):
   ```sh
   cp .env.example .env
   # Add your Screeps World auth token to .env
   mise run deploy:api           # uploads to current git branch
   mise run deploy:api default   # override target Screeps branch
   mise run deploy:api --dry-run # inspect payload without uploading
   ```

   **Option C — Auto-deploy via GitHub Actions:**
   Push to `main` automatically runs `mise run test` and `mise run deploy:api` via `.github/workflows/deploy.yml` once you add `SCREEPS_TOKEN` under **GitHub Repo → Settings → Secrets and variables → Actions**.

## Layout

- `mise.toml` & `rust-toolchain.toml` — pinned Node 24, pnpm, Rust (`wasm32-unknown-unknown`), and `wasm-pack`, plus incremental task DAG.
- `crates/kernel/` — pure Rust compute crate compiled via `wasm-pack --target web` into `src/wasm/` (gitignored).
- `src/` — TypeScript bot code (`src/wasm.ts` wraps synchronous WASM loading via Screeps' native binary `require()`).
- `docs/` — interactive HTML Evergreen Notes & WASM labs (`mise run docs` locally at `http://127.0.0.1:4173/docs/`, and auto-published to GitHub Pages at `https://yousuf-haque.github.io/screeps/` via `.github/workflows/pages.yml`).
- `rollup.config.ts` — bundles `src/main.ts` → `dist/main.js` (+ sourcemap) and emits `dist/screeps_kernel.wasm`.
- `scripts/upload.ts` — zero-dep Node 24 uploader for atomic `POST /api/user/code` deploys (JS, sourcemaps, `.wasm` binary modules).
- `test/` — Vitest integration tests exercising the compiled `.wasm` binary directly in Node 24.
