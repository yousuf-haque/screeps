import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { add, initWasm, sum_bytes } from "../src/wasm";

const WASM_PATH = path.resolve(import.meta.dirname, "../src/wasm/screeps_kernel_bg.wasm");

describe("Rust/WASM interop", () => {
  beforeAll(() => {
    const bytes = fs.readFileSync(WASM_PATH);
    initWasm(bytes);
  });

  it("calls scalar Rust functions", () => {
    expect(add(2, 3)).toBe(5);
    expect(add(-10, 42)).toBe(32);
  });

  it("passes Uint8Array slices across the WASM boundary", () => {
    const buf = new Uint8Array([1, 2, 3, 250]);
    expect(sum_bytes(buf)).toBe(256);
  });
});
