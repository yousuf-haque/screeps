import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { minNeighborDistance } from "../src/room/survey";
import {
  bfs_distances,
  count_open_neighbors,
  distance_transform,
  initWasm,
  min_cut_ramparts,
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

  it("computes an exact leak-proof min-cut rampart perimeter on live E57S45 terrain", () => {
    const roomData = JSON.parse(
      fs.readFileSync(path.resolve(import.meta.dirname, "../docs/data/e57s45.json"), "utf8"),
    ) as { spawn: { x: number; y: number }; terrain: string };
    const terrain = new Uint8Array(ROOM_SIZE * ROOM_SIZE);
    for (let i = 0; i < terrain.length; i++) terrain[i] = Number(roomData.terrain[i]);

    // Protect a 9x9 box around Spawn1 (24,33)
    const protect = new Uint8Array(ROOM_SIZE * ROOM_SIZE);
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const idx = (roomData.spawn.y + dy) * ROOM_SIZE + (roomData.spawn.x + dx);
        if ((terrain[idx] & 1) === 0) protect[idx] = 1;
      }
    }

    const cut = min_cut_ramparts(terrain, protect);
    const tileCount = cut.length / 2;
    expect(tileCount).toBeGreaterThan(0);
    // Should be far smaller than naive 35 exit tiles or 40-tile box perimeter!
    expect(tileCount).toBeLessThan(35);

    // Proof of leak-proofness: walling off the cut tiles makes Spawn1 completely unreachable from EVERY room exit!
    const sealed = new Uint8Array(terrain);
    for (let i = 0; i < cut.length; i += 2) {
      const x = cut[i];
      const y = cut[i + 1];
      expect(x).toBeGreaterThanOrEqual(2);
      expect(x).toBeLessThanOrEqual(47);
      expect(y).toBeGreaterThanOrEqual(2);
      expect(y).toBeLessThanOrEqual(47);
      sealed[y * ROOM_SIZE + x] = 1;
    }

    const exitSeeds: number[] = [];
    for (let i = 0; i < ROOM_SIZE; i++) {
      if ((terrain[i] & 1) === 0) exitSeeds.push(i, 0);
      if ((terrain[49 * ROOM_SIZE + i] & 1) === 0) exitSeeds.push(i, 49);
      if ((terrain[i * ROOM_SIZE] & 1) === 0) exitSeeds.push(0, i);
      if ((terrain[i * ROOM_SIZE + 49] & 1) === 0) exitSeeds.push(49, i);
    }
    const distFromExits = bfs_distances(sealed, new Uint8Array(exitSeeds));
    expect(distFromExits[roomData.spawn.y * ROOM_SIZE + roomData.spawn.x]).toBe(UNREACHABLE);
  });
});
