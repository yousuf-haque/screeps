import { count_open_neighbors, min_cut_ramparts, ROOM_SIZE, UNREACHABLE, weighted_shortest_path } from "../wasm";
import type { RoomSurvey } from "./survey";

export interface GridPoint {
  x: number;
  y: number;
}

export interface SourceContainerPlan extends GridPoint {
  sourceId: string;
}

export interface RoomPlan {
  sourceContainers: SourceContainerPlan[];
  controllerContainer?: GridPoint;
  /** Central RCL 3 Tower near Spawn (defense + zero-commute maintenance). */
  tower?: GridPoint;
  /** Second Tower unlocked at RCL 5. */
  tower2?: GridPoint;
  /** Central RCL 4 Storage warehouse (1M energy hub-and-spoke buffer). */
  storage?: GridPoint;
  /** RCL 5 Sender Link adjacent to the farthest Source's container (eliminates longest haul!). */
  sourceLink?: SourceContainerPlan;
  /** RCL 5 Receiver Link adjacent to the Controller Container for zero-walk upgrading. */
  controllerLink?: GridPoint;
  /** Up to 30 checkerboard extension slots for RCL 2-5, sorted nearest/most open first. */
  extensions: GridPoint[];
  /** Shared trunk highways computed via Rust/WASM Weighted Dijkstra (avoids swamps, merges legs). */
  roads: GridPoint[];
  /** Exact mathematically minimum Rampart perimeter computed via Rust/WASM Dinic's Max-Flow/Min-Cut. */
  ramparts: GridPoint[];
}

export interface RoomPlanInput {
  terrain: Uint8Array;
  spawnPos?: GridPoint;
  controllerPos?: GridPoint;
  sources: readonly { id: string; x: number; y: number }[];
  spawnDistGrid: Uint8Array;
  controllerDistGrid: Uint8Array;
  distanceTransform: Uint8Array;
}

const PLAN_INITIAL_EXTENSIONS = 10;
const PLAN_MAX_EXTENSIONS = 30;
const PLACE_INTERVAL_TICKS = 20;

const planCache = new Map<string, RoomPlan>();
const lastPlacedTick = new Map<string, number>();

function keyOf(x: number, y: number): number {
  return y * ROOM_SIZE + x;
}

function isBuildable(terrain: Uint8Array, x: number, y: number): boolean {
  if (x <= 1 || y <= 1 || x >= ROOM_SIZE - 2 || y >= ROOM_SIZE - 2) return false;
  return (terrain[keyOf(x, y)] & 1) === 0;
}

function chebyshev(a: GridPoint, b: GridPoint): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

/**
 * Pure spatial planner using our Rust/WASM BFS grids and 2D Distance Transform:
 *  1. Source Containers: each Source's buildable neighbor with minimum BFS distance to Spawn.
 *  2. Controller Container: buildable tile at range 2 from Controller minimizing haul distance
 *     while preferring open neighbors so multiple upgraders can share it.
 *  3. Extensions: walkable checkerboard (`(x + y) % 2 === parity`) near Spawn, scored by BFS
 *     distance + Distance Transform clearing depth so creeps never get trapped.
 */
export function computeRoomPlan(input: RoomPlanInput): RoomPlan {
  const { terrain, spawnPos, controllerPos, sources, spawnDistGrid, controllerDistGrid, distanceTransform } = input;
  const reserved = new Set<number>();

  if (spawnPos) reserved.add(keyOf(spawnPos.x, spawnPos.y));
  if (controllerPos) reserved.add(keyOf(controllerPos.x, controllerPos.y));
  for (const s of sources) reserved.add(keyOf(s.x, s.y));

  // 1. Source Containers
  const sourceContainers: SourceContainerPlan[] = [];
  for (const src of sources) {
    let best: GridPoint | undefined;
    let bestScore = Infinity;

    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = src.x + dx;
        const ny = src.y + dy;
        if (!isBuildable(terrain, nx, ny)) continue;
        const idx = keyOf(nx, ny);
        if (reserved.has(idx)) continue;

        const dSpawn = spawnDistGrid[idx];
        if (dSpawn >= UNREACHABLE) continue;
        const dCtrl = controllerDistGrid[idx];
        const isSwamp = (terrain[idx] & 2) !== 0 ? 0.5 : 0;
        const score = dSpawn * 10 + dCtrl * 0.1 + isSwamp;

        if (score < bestScore) {
          bestScore = score;
          best = { x: nx, y: ny };
        }
      }
    }

    if (best) {
      sourceContainers.push({ sourceId: src.id, x: best.x, y: best.y });
      reserved.add(keyOf(best.x, best.y));
    }
  }

  // 2. Controller Container (prefer range 2 from Controller so up to 8 upgraders can stand around it)
  let controllerContainer: GridPoint | undefined;
  if (controllerPos) {
    let bestScore = Infinity;
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const range = Math.max(Math.abs(dx), Math.abs(dy));
        if (range < 2 || range > 3) continue;
        const nx = controllerPos.x + dx;
        const ny = controllerPos.y + dy;
        if (!isBuildable(terrain, nx, ny)) continue;
        const idx = keyOf(nx, ny);
        if (reserved.has(idx)) continue;

        const dSpawn = spawnDistGrid[idx];
        if (dSpawn >= UNREACHABLE) continue;
        const openN = count_open_neighbors(terrain, nx, ny);
        const rangePenalty = range === 2 ? 0 : 4;
        const score = dSpawn + rangePenalty - openN * 0.6;

        if (score < bestScore) {
          bestScore = score;
          controllerContainer = { x: nx, y: ny };
        }
      }
    }
    if (controllerContainer) {
      reserved.add(keyOf(controllerContainer.x, controllerContainer.y));
    }
  }

  // 3. Checkerboard Extensions around Spawn using Distance Transform clearing depth
  const extensions: GridPoint[] = [];
  if (spawnPos) {
    const parity = (spawnPos.x + spawnPos.y) % 2;
    const candidates: { x: number; y: number; score: number }[] = [];

    for (let y = 2; y < ROOM_SIZE - 2; y++) {
      for (let x = 2; x < ROOM_SIZE - 2; x++) {
        if ((x + y) % 2 !== parity) continue;
        if (!isBuildable(terrain, x, y)) continue;
        const idx = keyOf(x, y);
        if (reserved.has(idx)) continue;

        const dSpawn = spawnDistGrid[idx];
        if (dSpawn < 2 || dSpawn > 14 || dSpawn >= UNREACHABLE) continue;

        // Keep breathing room around Sources and Controller so mining/upgrading lanes stay clear.
        const pos = { x, y };
        if (sources.some((s) => chebyshev(pos, s) <= 2)) continue;
        if (controllerPos && chebyshev(pos, controllerPos) <= 2) continue;

        const dt = distanceTransform[idx];
        const swampPenalty = (terrain[idx] & 2) !== 0 ? 3 : 0;
        // Prefer close to Spawn inside open clearings (higher `dt` = deeper inside an open plain).
        const score = dSpawn * 2 - Math.min(dt, 6) * 0.75 + swampPenalty;
        candidates.push({ x, y, score });
      }
    }

    candidates.sort((a, b) => a.score - b.score || a.y - b.y || a.x - b.x);
    // Reserve the first 10 extensions first so existing RCL 2-3 coordinates stay 100% stable.
    for (const c of candidates.slice(0, PLAN_INITIAL_EXTENSIONS)) {
      extensions.push({ x: c.x, y: c.y });
      reserved.add(keyOf(c.x, c.y));
    }
  }

  // Helper to pick the next best unreserved checkerboard tile near Spawn.
  const pickNextCoreTile = (maxRange: number): GridPoint | undefined => {
    if (!spawnPos) return undefined;
    const parity = (spawnPos.x + spawnPos.y) % 2;
    let best: GridPoint | undefined;
    let bestScore = Infinity;
    for (let y = 2; y < ROOM_SIZE - 2; y++) {
      for (let x = 2; x < ROOM_SIZE - 2; x++) {
        if ((x + y) % 2 !== parity || !isBuildable(terrain, x, y)) continue;
        const idx = keyOf(x, y);
        if (reserved.has(idx)) continue;
        const dSpawn = spawnDistGrid[idx];
        if (dSpawn < 2 || dSpawn > maxRange || dSpawn >= UNREACHABLE) continue;
        const pos = { x, y };
        if (sources.some((s) => chebyshev(pos, s) <= 2)) continue;
        if (controllerPos && chebyshev(pos, controllerPos) <= 2) continue;
        const dt = distanceTransform[idx];
        const score = dSpawn * 2 - Math.min(dt, 6) * 0.8 + ((terrain[idx] & 2) !== 0 ? 3 : 0);
        if (score < bestScore) {
          bestScore = score;
          best = pos;
        }
      }
    }
    if (best) reserved.add(keyOf(best.x, best.y));
    return best;
  };

  // 4. RCL 3 Tower 1, RCL 4 Storage, RCL 5 Tower 2
  const tower = pickNextCoreTile(8);
  const storage = pickNextCoreTile(8);
  const tower2 = pickNextCoreTile(10);

  // 5. Remaining RCL 4-5 Extensions (11..30) on the same walkable checkerboard
  if (spawnPos) {
    const parity = (spawnPos.x + spawnPos.y) % 2;
    const extra: { x: number; y: number; score: number }[] = [];
    for (let y = 2; y < ROOM_SIZE - 2; y++) {
      for (let x = 2; x < ROOM_SIZE - 2; x++) {
        if ((x + y) % 2 !== parity || !isBuildable(terrain, x, y)) continue;
        const idx = keyOf(x, y);
        if (reserved.has(idx)) continue;
        const dSpawn = spawnDistGrid[idx];
        if (dSpawn < 2 || dSpawn > 18 || dSpawn >= UNREACHABLE) continue;
        const pos = { x, y };
        if (sources.some((s) => chebyshev(pos, s) <= 2)) continue;
        if (controllerPos && chebyshev(pos, controllerPos) <= 2) continue;
        const dt = distanceTransform[idx];
        const score = dSpawn * 2 - Math.min(dt, 6) * 0.75 + ((terrain[idx] & 2) !== 0 ? 3 : 0);
        extra.push({ x, y, score });
      }
    }
    extra.sort((a, b) => a.score - b.score || a.y - b.y || a.x - b.x);
    for (const c of extra.slice(0, PLAN_MAX_EXTENSIONS - extensions.length)) {
      extensions.push({ x: c.x, y: c.y });
      reserved.add(keyOf(c.x, c.y));
    }
  }

  // 5b. RCL 5 Energy Teleport Links:
  //     - Sender Link next to the FARTHEST Source's container (saves the most hauler CARRY!).
  //     - Receiver Link adjacent to the Controller Container (range <= 3 from Controller).
  let sourceLink: SourceContainerPlan | undefined;
  if (sourceContainers.length > 0) {
    // Pick the source container with the longest distance to Controller (ties broken by Spawn dist).
    let farthest = sourceContainers[0];
    let maxDist = -1;
    for (const sc of sourceContainers) {
      const idx = keyOf(sc.x, sc.y);
      const d = controllerDistGrid[idx] < UNREACHABLE ? controllerDistGrid[idx] : spawnDistGrid[idx];
      if (d > maxDist) {
        maxDist = d;
        farthest = sc;
      }
    }
    let bestTile: GridPoint | undefined;
    let bestScore = Infinity;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = farthest.x + dx;
        const ny = farthest.y + dy;
        if (!isBuildable(terrain, nx, ny)) continue;
        const idx = keyOf(nx, ny);
        if (reserved.has(idx)) continue;
        const openN = count_open_neighbors(terrain, nx, ny);
        // Prefer tiles with fewer open neighbors so we don't block a wide mining lane.
        const score = openN + ((terrain[idx] & 2) !== 0 ? 1 : 0);
        if (score < bestScore) {
          bestScore = score;
          bestTile = { x: nx, y: ny };
        }
      }
    }
    if (bestTile) {
      sourceLink = { sourceId: farthest.sourceId, x: bestTile.x, y: bestTile.y };
      reserved.add(keyOf(bestTile.x, bestTile.y));
    }
  }

  let controllerLink: GridPoint | undefined;
  if (controllerContainer && controllerPos) {
    let bestScore = Infinity;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = controllerContainer.x + dx;
        const ny = controllerContainer.y + dy;
        if (!isBuildable(terrain, nx, ny)) continue;
        const idx = keyOf(nx, ny);
        if (reserved.has(idx)) continue;
        const rangeToCtrl = chebyshev({ x: nx, y: ny }, controllerPos);
        if (rangeToCtrl > 3) continue;
        const score = rangeToCtrl * 5 + spawnDistGrid[idx] * 0.2;
        if (score < bestScore) {
          bestScore = score;
          controllerLink = { x: nx, y: ny };
        }
      }
    }
    if (controllerLink) reserved.add(keyOf(controllerLink.x, controllerLink.y));
  }

  // 6. Weighted Dijkstra Road Network: connect Hub (Spawn/Storage) <-> Source Containers <-> Controller Container.
  const roadMask = new Uint8Array(ROOM_SIZE * ROOM_SIZE);
  const roadTerrain = new Uint8Array(terrain);
  for (const ext of extensions) roadTerrain[keyOf(ext.x, ext.y)] = 1;
  if (tower) roadTerrain[keyOf(tower.x, tower.y)] = 1;
  if (tower2) roadTerrain[keyOf(tower2.x, tower2.y)] = 1;
  if (storage) roadTerrain[keyOf(storage.x, storage.y)] = 1;
  if (sourceLink) roadTerrain[keyOf(sourceLink.x, sourceLink.y)] = 1;
  if (controllerLink) roadTerrain[keyOf(controllerLink.x, controllerLink.y)] = 1;

  const roadLegs: [GridPoint, GridPoint][] = [];
  const hub = storage ?? spawnPos;
  if (spawnPos) {
    for (const sc of sourceContainers) roadLegs.push([spawnPos, sc]);
    if (controllerContainer) roadLegs.push([spawnPos, controllerContainer]);
  }
  if (hub && spawnPos && (hub.x !== spawnPos.x || hub.y !== spawnPos.y)) {
    roadLegs.push([spawnPos, hub]);
  }
  if (controllerContainer) {
    for (const sc of sourceContainers) roadLegs.push([sc, controllerContainer]);
  }

  const roads: GridPoint[] = [];
  const roadSeen = new Set<number>();
  for (const [from, to] of roadLegs) {
    const packed = weighted_shortest_path(roadTerrain, roadMask, from.x, from.y, to.x, to.y);
    for (let i = 0; i + 1 < packed.length; i += 2) {
      const rx = packed[i];
      const ry = packed[i + 1];
      const idx = keyOf(rx, ry);
      roadMask[idx] = 1;
      if (reserved.has(idx) || roadSeen.has(idx)) continue;
      roadSeen.add(idx);
      roads.push({ x: rx, y: ry });
    }
  }

  // 7. Dinic's Max-Flow / Min-Cut Rampart Perimeter protecting core structures with a 3-tile
  //    anti-ranged buffer (`RANGED_ATTACK` shoots up to range 3).
  const protectMask = new Uint8Array(ROOM_SIZE * ROOM_SIZE);
  const coreTargets: GridPoint[] = [...extensions];
  if (spawnPos) coreTargets.push(spawnPos);
  if (storage) coreTargets.push(storage);
  if (tower) coreTargets.push(tower);
  if (tower2) coreTargets.push(tower2);

  for (const pt of coreTargets) {
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const nx = pt.x + dx;
        const ny = pt.y + dy;
        if (nx <= 2 || ny <= 2 || nx >= ROOM_SIZE - 3 || ny >= ROOM_SIZE - 3) continue;
        const idx = keyOf(nx, ny);
        if ((terrain[idx] & 1) === 0) protectMask[idx] = 1;
      }
    }
  }

  const cutPacked = min_cut_ramparts(terrain, protectMask);
  const ramparts: GridPoint[] = [];
  for (let i = 0; i + 1 < cutPacked.length; i += 2) {
    ramparts.push({ x: cutPacked[i], y: cutPacked[i + 1] });
  }

  return {
    sourceContainers,
    controllerContainer,
    tower,
    tower2,
    storage,
    sourceLink,
    controllerLink,
    extensions,
    roads,
    ramparts,
  };
}

/** Heap-cached room plan computed once per global reset. */
export function getRoomPlan(room: Room, survey: RoomSurvey): RoomPlan {
  const cached = planCache.get(room.name);
  if (cached) return cached;

  const plan = computeRoomPlan({
    terrain: survey.terrain,
    spawnPos: survey.spawnPos,
    controllerPos: survey.controllerPos,
    sources: survey.sources,
    spawnDistGrid: survey.spawnDistGrid,
    controllerDistGrid: survey.controllerDistGrid,
    distanceTransform: survey.distanceTransform,
  });

  planCache.set(room.name, plan);
  return plan;
}

function hasStructureOrSite(room: Room, x: number, y: number, type: BuildableStructureConstant): boolean {
  const structures = room.lookForAt(LOOK_STRUCTURES, x, y);
  if (structures.some((s) => s.structureType === type)) return true;
  const sites = room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y);
  return sites.some((s) => s.structureType === type);
}

/**
 * Throttled construction-site placement in strict economic order:
 *  Stage 1: Extensions (fast 600e each; raising capacity 300 -> 550 unlocks 5-WORK miners!)
 *  Stage 2: Source Containers (once RCL 2 Extensions are built)
 *  Stage 3: Controller Container (once Source Containers are built)
 */
export function ensureConstructionSites(room: Room, plan: RoomPlan): void {
  const last = lastPlacedTick.get(room.name);
  if (last !== undefined && Game.time - last < PLACE_INTERVAL_TICKS) {
    return;
  }
  lastPlacedTick.set(room.name, Game.time);

  const rcl = room.controller?.level ?? 0;
  if (rcl < 2) return;

  const maxExtensions = CONTROLLER_STRUCTURES[STRUCTURE_EXTENSION][rcl] ?? 0;
  const extTargets = plan.extensions.slice(0, maxExtensions);

  // Stage 1: Place first 5 Extensions (RCL 2 fast capacity boost -> 550e)
  let builtExtensions = 0;
  let activeExtSites = room.find(FIND_MY_CONSTRUCTION_SITES, {
    filter: (s) => s.structureType === STRUCTURE_EXTENSION,
  }).length;
  for (const pos of extTargets.slice(0, 5)) {
    const built = room.lookForAt(LOOK_STRUCTURES, pos.x, pos.y).some((s) => s.structureType === STRUCTURE_EXTENSION);
    if (built) {
      builtExtensions++;
      continue;
    }
    if (!hasStructureOrSite(room, pos.x, pos.y, STRUCTURE_EXTENSION)) {
      if (room.createConstructionSite(pos.x, pos.y, STRUCTURE_EXTENSION) === OK) activeExtSites++;
    }
  }

  // Wait until the first 5 Extensions are built before starting 5,000e Containers.
  if (builtExtensions < Math.min(5, extTargets.length)) {
    return;
  }

  // Stage 2: Source Containers
  let builtSourceContainers = 0;
  for (const sc of plan.sourceContainers) {
    const built = room.lookForAt(LOOK_STRUCTURES, sc.x, sc.y).some((s) => s.structureType === STRUCTURE_CONTAINER);
    if (built) {
      builtSourceContainers++;
      continue;
    }
    if (!hasStructureOrSite(room, sc.x, sc.y, STRUCTURE_CONTAINER)) {
      room.createConstructionSite(sc.x, sc.y, STRUCTURE_CONTAINER);
    }
  }

  if (builtSourceContainers < plan.sourceContainers.length) {
    return;
  }

  // Stage 3: Controller Container
  if (plan.controllerContainer) {
    const cc = plan.controllerContainer;
    if (!hasStructureOrSite(room, cc.x, cc.y, STRUCTURE_CONTAINER)) {
      room.createConstructionSite(cc.x, cc.y, STRUCTURE_CONTAINER);
    }
  }

  // Stage 4 (RCL 3+): Tower 1 (and Tower 2 at RCL 5+)
  if (rcl >= 3 && plan.tower) {
    const t = plan.tower;
    const towerBuilt = room.lookForAt(LOOK_STRUCTURES, t.x, t.y).some((s) => s.structureType === STRUCTURE_TOWER);
    if (!towerBuilt) {
      if (!hasStructureOrSite(room, t.x, t.y, STRUCTURE_TOWER)) {
        room.createConstructionSite(t.x, t.y, STRUCTURE_TOWER);
      }
      return;
    }
  }
  if (rcl >= 5 && plan.tower2) {
    const t2 = plan.tower2;
    if (!hasStructureOrSite(room, t2.x, t2.y, STRUCTURE_TOWER)) {
      room.createConstructionSite(t2.x, t2.y, STRUCTURE_TOWER);
    }
  }

  // Stage 5 (RCL 4+): Storage (1M hub warehouse) + RCL 5 Energy Links + remaining Extensions (batched 5)
  if (rcl >= 4 && plan.storage && !room.storage) {
    const st = plan.storage;
    if (!hasStructureOrSite(room, st.x, st.y, STRUCTURE_STORAGE)) {
      room.createConstructionSite(st.x, st.y, STRUCTURE_STORAGE);
    }
  }

  if (rcl >= 5 && room.storage) {
    for (const linkPos of [plan.sourceLink, plan.controllerLink]) {
      if (!linkPos) continue;
      if (!hasStructureOrSite(room, linkPos.x, linkPos.y, STRUCTURE_LINK)) {
        room.createConstructionSite(linkPos.x, linkPos.y, STRUCTURE_LINK);
      }
    }
  }

  let extBudget = Math.max(0, 5 - activeExtSites);
  for (const pos of extTargets.slice(5)) {
    if (extBudget <= 0) break;
    if (!hasStructureOrSite(room, pos.x, pos.y, STRUCTURE_EXTENSION)) {
      if (room.createConstructionSite(pos.x, pos.y, STRUCTURE_EXTENSION) === OK) {
        extBudget--;
      }
    }
  }

  // Stage 6 (RCL 3+ once Tower 1 is up, and Storage is built if RCL >= 4): pave Weighted Dijkstra highways
  if (rcl >= 3 && (rcl < 4 || room.storage)) {
    const activeRoadSites = room.find(FIND_MY_CONSTRUCTION_SITES, {
      filter: (s) => s.structureType === STRUCTURE_ROAD,
    }).length;
    let remainingBudget = Math.max(0, 5 - activeRoadSites);
    for (const r of plan.roads) {
      if (remainingBudget <= 0) break;
      if (!hasStructureOrSite(room, r.x, r.y, STRUCTURE_ROAD)) {
        if (room.createConstructionSite(r.x, r.y, STRUCTURE_ROAD) === OK) {
          remainingBudget--;
        }
      }
    }
  }

  // Stage 7 (RCL 4+ once Storage & Tower 1 are online): build Dinic's min-cut Ramparts in small
  // batches of 3 so Towers can fortify newly built 1-HP ramparts before they decay!
  if (rcl >= 4 && room.storage && plan.ramparts.length > 0) {
    const activeRampartSites = room.find(FIND_MY_CONSTRUCTION_SITES, {
      filter: (s) => s.structureType === STRUCTURE_RAMPART,
    }).length;
    let rampartBudget = Math.max(0, 3 - activeRampartSites);
    for (const rp of plan.ramparts) {
      if (rampartBudget <= 0) break;
      if (!hasStructureOrSite(room, rp.x, rp.y, STRUCTURE_RAMPART)) {
        if (room.createConstructionSite(rp.x, rp.y, STRUCTURE_RAMPART) === OK) {
          rampartBudget--;
        }
      }
    }
  }
}

/** Returns true once at least 60% of planned road tiles are built (enabling 2:1 CARRY:MOVE haulers). */
export function areRoadsReady(room: Room, plan: RoomPlan): boolean {
  if (plan.roads.length === 0) return false;
  let built = 0;
  for (const r of plan.roads) {
    if (room.lookForAt(LOOK_STRUCTURES, r.x, r.y).some((s) => s.structureType === STRUCTURE_ROAD)) {
      built++;
    }
  }
  return built / plan.roads.length >= 0.6;
}

/** Draws subtle blueprint markers on `RoomVisual` for planned-but-unbuilt structures. */
export function drawPlanBlueprints(room: Room, plan: RoomPlan): void {
  const v = room.visual;
  for (const r of plan.roads) {
    v.circle(r.x, r.y, { radius: 0.1, fill: "#94a3b8", opacity: 0.28 });
  }
  for (const ext of plan.extensions) {
    v.circle(ext.x, ext.y, { radius: 0.25, fill: "transparent", stroke: "#eab308", opacity: 0.35, strokeWidth: 0.06 });
  }
  for (const sc of plan.sourceContainers) {
    v.rect(sc.x - 0.3, sc.y - 0.35, 0.6, 0.7, {
      fill: "transparent",
      stroke: "#38bdf8",
      opacity: 0.55,
      strokeWidth: 0.07,
    });
  }
  if (plan.controllerContainer) {
    const cc = plan.controllerContainer;
    v.rect(cc.x - 0.3, cc.y - 0.35, 0.6, 0.7, {
      fill: "transparent",
      stroke: "#a78bfa",
      opacity: 0.55,
      strokeWidth: 0.07,
    });
  }
  for (const t of [plan.tower, plan.tower2]) {
    if (!t) continue;
    v.circle(t.x, t.y, {
      radius: 0.38,
      fill: "transparent",
      stroke: "#f43f5e",
      opacity: 0.65,
      strokeWidth: 0.08,
    });
  }
  if (plan.storage) {
    v.rect(plan.storage.x - 0.38, plan.storage.y - 0.38, 0.76, 0.76, {
      fill: "transparent",
      stroke: "#10b981",
      opacity: 0.7,
      strokeWidth: 0.09,
    });
  }
  for (const lk of [plan.sourceLink, plan.controllerLink]) {
    if (!lk) continue;
    v.circle(lk.x, lk.y, {
      radius: 0.32,
      fill: "transparent",
      stroke: "#06b6d4",
      opacity: 0.7,
      strokeWidth: 0.08,
    });
  }
  for (const rp of plan.ramparts) {
    v.rect(rp.x - 0.44, rp.y - 0.44, 0.88, 0.88, {
      fill: "transparent",
      stroke: "#22c55e",
      opacity: 0.45,
      strokeWidth: 0.07,
    });
  }
}
