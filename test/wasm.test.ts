import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { minNeighborDistance } from "../src/room/survey";
import {
  bfs_distances,
  count_open_neighbors,
  distance_transform,
  initWasm,
  ROOM_SIZE,
  UNREACHABLE,
  weighted_shortest_path,
} from "../src/wasm";

const WASM_PATH = path.resolve(import.meta.dirname, "../src/wasm/screeps_kernel_bg.wasm");

function makeEmptyTerrain(): Uint8Array {
  return new Uint8Array(ROOM_SIZE * ROOM_SIZE);
}

describe("Rust/WASM terrain BFS kernel", () => {
  beforeAll(() => {
    initWasm(fs.readFileSync(WASM_PATH));
  });

  it("computes Chebyshev distances around walls across the 50x50 grid", () => {
    const terrain = makeEmptyTerrain();
    // Vertical wall at x = 10 with a single doorway at y = 15
    for (let y = 0; y < ROOM_SIZE; y++) {
      if (y !== 15) terrain[y * ROOM_SIZE + 10] = 1;
    }

    const dist = bfs_distances(terrain, new Uint8Array([9, 10]));
    expect(dist[10 * ROOM_SIZE + 9]).toBe(0);
    expect(dist[10 * ROOM_SIZE + 10]).toBe(UNREACHABLE);
    // Must walk down 5 tiles to doorway (10,15) and back up 5 tiles to (11,10) = 10 steps
    expect(dist[10 * ROOM_SIZE + 11]).toBe(10);
  });

  it("counts open harvest slots and finds minimum adjacent distance", () => {
    const terrain = makeEmptyTerrain();
    // Put walls on 5 of the 8 neighbors around (20, 20), leaving 3 open slots
    const walls: [number, number][] = [
      [19, 19],
      [20, 19],
      [21, 19],
      [19, 20],
      [19, 21],
    ];
    for (const [x, y] of walls) {
      terrain[y * ROOM_SIZE + x] = 1;
    }

    expect(count_open_neighbors(terrain, 20, 20)).toBe(3);

    const distFromSpawn = bfs_distances(terrain, new Uint8Array([25, 20]));
    // Nearest open neighbor of (20, 20) from (25, 20) is (21, 20) at distance 4
    expect(minNeighborDistance(distFromSpawn, 20, 20)).toBe(4);
  });

  it("computes exact 2D Chebyshev distance transform over a 50x50 grid", () => {
    const terrain = makeEmptyTerrain();
    // Place a pillar right at the center (25, 25)
    terrain[25 * ROOM_SIZE + 25] = 1;

    const dt = distance_transform(terrain);
    expect(dt[0]).toBe(0); // border
    expect(dt[25 * ROOM_SIZE + 25]).toBe(0); // wall pillar
    expect(dt[25 * ROOM_SIZE + 26]).toBe(1); // adjacent to pillar
    expect(dt[12 * ROOM_SIZE + 12]).toBe(12); // 12 away from top/left borders, 13 from pillar
  });

  it("computes swamp-avoiding weighted Dijkstra shortest paths in WASM", () => {
    const terrain = makeEmptyTerrain();
    const roadMask = new Uint8Array(ROOM_SIZE * ROOM_SIZE);
    for (let x = 10; x <= 14; x++) terrain[10 * ROOM_SIZE + x] = 2; // swamp barrier

    const path = weighted_shortest_path(terrain, roadMask, 8, 10, 16, 10);
    expect(path.length).toBeGreaterThanOrEqual(4);
    expect([path[0], path[1]]).toEqual([8, 10]);
    expect([path[path.length - 2], path[path.length - 1]]).toEqual([16, 10]);
    for (let i = 0; i < path.length; i += 2) {
      expect(terrain[path[i + 1] * ROOM_SIZE + path[i]] & 2).toBe(0);
    }
  });
});
