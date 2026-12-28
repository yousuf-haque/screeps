import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import commonjs from "@rollup/plugin-commonjs";
import resolve from "@rollup/plugin-node-resolve";
import typescript from "@rollup/plugin-typescript";
import type { Plugin, RollupOptions } from "rollup";

const WASM_SRC = path.resolve("src/wasm/screeps_kernel_bg.wasm");
const WASM_MODULE_NAME = "screeps_kernel";
const BUILD_INFO_MODULE_NAME = "build_info";

function localIsoTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

function readGitInfo(): { sha: string; branch: string } {
  try {
    const sha = execFileSync("git", ["describe", "--always", "--dirty=-dirty", "--abbrev=7"], {
      encoding: "utf8",
    }).trim();
    const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      encoding: "utf8",
    }).trim();
    return { sha, branch };
  } catch {
    return { sha: "unknown", branch: "unknown" };
  }
}

/** Emits the compiled .wasm binary into dist/ as a standalone Screeps binary module. */
function emitWasmBinary(): Plugin {
  return {
    name: "emit-screeps-wasm",
    buildStart() {
      if (!fs.existsSync(WASM_SRC)) {
        this.error(`Missing compiled WASM binary at ${WASM_SRC}. Run "mise run build:wasm" first.`);
      }
      this.addWatchFile(WASM_SRC);
      this.emitFile({
        type: "asset",
        fileName: `${WASM_MODULE_NAME}.wasm`,
        source: fs.readFileSync(WASM_SRC),
      });
    },
  };
}

/** Emits dist/build_info.js with git short SHA (+ -dirty flag), branch, and build timestamp. */
function emitBuildInfo(): Plugin {
  return {
    name: "emit-build-info",
    buildStart() {
      const { sha, branch } = readGitInfo();
      const info = {
        sha,
        branch,
        builtAt: localIsoTimestamp(),
      };
      this.emitFile({
        type: "asset",
        fileName: `${BUILD_INFO_MODULE_NAME}.js`,
        source: `module.exports = ${JSON.stringify(info, null, 2)};\n`,
      });
    },
  };
}

const config: RollupOptions = {
  input: "src/main.ts",
  output: {
    dir: "dist",
    entryFileNames: "main.js",
    format: "cjs",
    sourcemap: true,
  },
  // Preserve runtime `require()` calls for standalone Screeps modules.
  external: [WASM_MODULE_NAME, BUILD_INFO_MODULE_NAME],
  plugins: [
    resolve({ extensions: [".ts", ".js"] }),
    commonjs({ ignore: [WASM_MODULE_NAME, BUILD_INFO_MODULE_NAME] }),
    typescript({ tsconfig: "./tsconfig.json" }),
    emitWasmBinary(),
    emitBuildInfo(),
  ],
};

export default config;
