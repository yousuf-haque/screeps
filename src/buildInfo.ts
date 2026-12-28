export interface BuildInfo {
  sha: string;
  branch: string;
  builtAt: string;
}

declare const require: (id: string) => BuildInfo;

let cached: BuildInfo | undefined;

/** Loads the generated `build_info` module emitted alongside `main.js` at build time. */
export function getBuildInfo(): BuildInfo {
  if (cached) {
    return cached;
  }
  try {
    cached = require("build_info");
  } catch {
    cached = { sha: "dev", branch: "local", builtAt: "unknown" };
  }
  return cached;
}
