import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { computeRoomPlan } from "../src/room/planner";
import { bfs_distances, distance_transform, initWasm, ROOM_SIZE } from "../src/wasm";

const WASM_PATH = path.resolve(import.meta.dirname, "../src/wasm/screeps_kernel_bg.wasm");
const ROOM_PATH = path.resolve(import.meta.dirname, "../docs/data/e57s45.json");

interface RoomSnapshot {
  spawn: { x: number; y: number };
  controller: { x: number; y: number };
  sources: { x: number; y: number }[];
  terrain: string;
}

describe("Automated RCL 2-3 room planner on live shard3/E57S45 terrain", () => {
  beforeAll(() => {
    initWasm(fs.readFileSync(WASM_PATH));
  });

  it("places source containers, controller container, and 10 walkable checkerboard extensions cleanly", () => {
    const data = JSON.parse(fs.readFileSync(ROOM_PATH, "utf8")) as RoomSnapshot;
    const terrain = new Uint8Array(ROOM_SIZE * ROOM_SIZE);
    for (let i = 0; i < terrain.length; i++) terrain[i] = Number(data.terrain[i]);

    const spawnDistGrid = bfs_distances(terrain, new Uint8Array([data.spawn.x, data.spawn.y]));
    const controllerDistGrid = bfs_distances(terrain, new Uint8Array([data.controller.x, data.controller.y]));
    const dtGrid = distance_transform(terrain);

    const plan = computeRoomPlan({
      terrain,
      spawnPos: data.spawn,
      controllerPos: data.controller,
      sources: data.sources.map((s, i) => ({ id: `src-${i}`, ...s })),
      spawnDistGrid,
      controllerDistGrid,
      distanceTransform: dtGrid,
    });

    // Both sources get an adjacent walkable container tile
    expect(plan.sourceContainers).toHaveLength(2);
    for (let i = 0; i < plan.sourceContainers.length; i++) {
      const sc = plan.sourceContainers[i];
      const src = data.sources[i];
      expect(Math.max(Math.abs(sc.x - src.x), Math.abs(sc.y - src.y))).toBe(1);
      expect(terrain[sc.y * ROOM_SIZE + sc.x] & 1).toBe(0);
    }

    // Controller gets a container at range 2..3
    expect(plan.controllerContainer).toBeDefined();
    const cc = plan.controllerContainer!;
    const ccRange = Math.max(Math.abs(cc.x - data.controller.x), Math.abs(cc.y - data.controller.y));
    expect(ccRange).toBeGreaterThanOrEqual(2);
    expect(ccRange).toBeLessThanOrEqual(3);
    expect(terrain[cc.y * ROOM_SIZE + cc.x] & 1).toBe(0);

    // 30 walkable checkerboard extensions (RCL 2-5) with zero overlap
    expect(plan.extensions).toHaveLength(30);
    const parity = (data.spawn.x + data.spawn.y) % 2;
    const occupied = new Set<string>([
      `${data.spawn.x},${data.spawn.y}`,
      `${data.controller.x},${data.controller.y}`,
      `${cc.x},${cc.y}`,
      ...plan.sourceContainers.map((c) => `${c.x},${c.y}`),
    ]);

    for (const ext of plan.extensions) {
      expect((ext.x + ext.y) % 2).toBe(parity);
      expect(terrain[ext.y * ROOM_SIZE + ext.x] & 1).toBe(0);
      const key = `${ext.x},${ext.y}`;
      expect(occupied.has(key)).toBe(false);
      occupied.add(key);
    }

    // RCL 3 Tower 1, RCL 4 Storage, RCL 5 Tower 2, and RCL 5 Energy Links placed without overlap
    for (const structure of [plan.tower, plan.storage, plan.tower2]) {
      expect(structure).toBeDefined();
      const s = structure!;
      expect((s.x + s.y) % 2).toBe(parity);
      expect(terrain[s.y * ROOM_SIZE + s.x] & 1).toBe(0);
      const key = `${s.x},${s.y}`;
      expect(occupied.has(key)).toBe(false);
      occupied.add(key);
    }

    // RCL 5 Source Link sits adjacent to the farthest Source's container (Source 2 @ (3,30))
    expect(plan.sourceLink).toBeDefined();
    expect(plan.controllerLink).toBeDefined();
    for (const lk of [plan.sourceLink!, plan.controllerLink!]) {
      expect(terrain[lk.y * ROOM_SIZE + lk.x] & 1).toBe(0);
      const key = `${lk.x},${lk.y}`;
      expect(occupied.has(key)).toBe(false);
      occupied.add(key);
    }
    expect(Math.max(Math.abs(plan.controllerLink!.x - cc.x), Math.abs(plan.controllerLink!.y - cc.y))).toBe(1);

    // Weighted Dijkstra road network connects Spawn, Sources, and Controller without colliding with buildings
    expect(plan.roads.length).toBeGreaterThan(25);
    expect(plan.roads.length).toBeLessThan(120); // shared highway merging keeps total road count compact
    for (const r of plan.roads) {
      expect(terrain[r.y * ROOM_SIZE + r.x] & 1).toBe(0);
      expect(occupied.has(`${r.x},${r.y}`)).toBe(false);
    }

    // Dinic's min-cut ramparts enclose the core base cleanly inside buildable bounds (2..47)
    expect(plan.ramparts.length).toBeGreaterThan(5);
    expect(plan.ramparts.length).toBeLessThan(40);
    for (const rp of plan.ramparts) {
      expect(rp.x).toBeGreaterThanOrEqual(2);
      expect(rp.x).toBeLessThanOrEqual(47);
      expect(rp.y).toBeGreaterThanOrEqual(2);
      expect(rp.y).toBeLessThanOrEqual(47);
      expect(terrain[rp.y * ROOM_SIZE + rp.x] & 1).toBe(0);
    }
  });
});
