import { initSync, type InitOutput } from "./wasm/screeps_kernel.js";

type WasmBytes = ArrayBufferView | ArrayBuffer;

// Screeps loads uploaded `.wasm` binary modules synchronously via `require()`.
declare const require: (id: string) => WasmBytes;

let instance: InitOutput | undefined;

/**
 * Synchronously initialize the Rust/WASM kernel once per global reset.
 * - In Screeps: call with no arguments (`initWasm()`).
 * - In local Node/Vitest tests: pass the `.wasm` bytes directly.
 */
export function initWasm(bytes?: WasmBytes | WebAssembly.Module): InitOutput {
  if (instance) {
    return instance;
  }

  const source = bytes ?? require("screeps_kernel");
  const module = source instanceof WebAssembly.Module ? source : new WebAssembly.Module(source);
  instance = initSync({ module });
  return instance;
}

export { add, sum_bytes } from "./wasm/screeps_kernel.js";
