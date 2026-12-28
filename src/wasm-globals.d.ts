// Minimal ambient types for V8's built-in WebAssembly global (available in Screeps' Node 24
// isolated-vm runtime) without pulling browser DOM or Node stdlib globals into `src/`.
declare namespace WebAssembly {
  interface Memory {
    readonly buffer: ArrayBuffer;
    grow(delta: number): number;
  }

  interface Table {
    readonly length: number;
    get(index: number): unknown;
  }

  interface Module {}

  var Module: {
    prototype: Module;
    new (bytes: ArrayBufferView | ArrayBuffer): Module;
  };
}
