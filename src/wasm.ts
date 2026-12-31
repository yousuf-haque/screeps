import { initSync, type InitOutput } from "./wasm/screeps_kernel.js";

export const ROOM_SIZE = 50;
export const UNREACHABLE = 255;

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

export {
  bfs_distances,
  count_open_neighbors,
  distance_transform,
  min_cut_ramparts,
  weighted_shortest_path,
} from "./wasm/screeps_kernel.js";
