import fs from "node:fs";
import path from "node:path";
import commonjs from "@rollup/plugin-commonjs";
import resolve from "@rollup/plugin-node-resolve";
import typescript from "@rollup/plugin-typescript";
import type { Plugin, RollupOptions } from "rollup";

const WASM_SRC = path.resolve("src/wasm/screeps_kernel_bg.wasm");
const WASM_MODULE_NAME = "screeps_kernel";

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

const config: RollupOptions = {
  input: "src/main.ts",
  output: {
    dir: "dist",
    entryFileNames: "main.js",
    format: "cjs",
    sourcemap: true,
  },
  // Preserve `require("screeps_kernel")` so Screeps loads the native binary module at runtime.
  external: [WASM_MODULE_NAME],
  plugins: [
    resolve({ extensions: [".ts", ".js"] }),
    commonjs({ ignore: [WASM_MODULE_NAME] }),
    typescript({ tsconfig: "./tsconfig.json" }),
    emitWasmBinary(),
  ],
};

export default config;
