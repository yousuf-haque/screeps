import { add, initWasm, sum_bytes } from "./wasm";

let initialized = false;

export function loop(): void {
  if (!initialized) {
    const startCpu = Game.cpu.getUsed();
    initWasm();
    initialized = true;

    const check = add(2, 3) === 5 && sum_bytes(new Uint8Array([10, 20, 30])) === 60;
    const initCpu = (Game.cpu.getUsed() - startCpu).toFixed(2);
    console.log(`[boot] WASM ready in ${initCpu} CPU (self-check: ${check ? "ok" : "FAILED"})`);
  }
}
