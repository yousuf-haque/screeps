import { areRoadsReady, type RoomPlan } from "../room/planner";
import type { RoomSurvey, SourceSurvey } from "../room/survey";
import { UNREACHABLE } from "../wasm";
import type { RoomBuffers } from "./buffers";

const PART_COST = {
  work: 100,
  carry: 50,
  move: 50,
} as const;

export const SOURCE_ENERGY_PER_TICK = 10; // 3,000 energy regenerated every 300 ticks
const MAX_GENERALIST_WORKERS = 10;
const MAX_HAULERS = 8;
const MAX_HAULER_CARRY_PARTS = 40;

export interface BodySpec {
  parts: BodyPartConstant[];
  cost: number;
  workParts: number;
  carryParts: number;
  moveParts: number;
}

/**
 * Designs a generalist worker body (used at RCL 1 and before containers come online).
 * - Cold-start floor (200-249e): `[WORK, CARRY, MOVE]` (200e)
 * - Normal (250e+): scales full-speed `[WORK, CARRY, MOVE, MOVE]` units (250e each)
 */
export function designGeneralistBody(energyBudget: number): BodySpec | undefined {
  if (energyBudget < 200) return undefined;
  if (energyBudget < 250) {
    return { parts: ["work", "carry", "move"], cost: 200, workParts: 1, carryParts: 1, moveParts: 1 };
  }

  const units = Math.min(Math.floor(energyBudget / 250), 4);
  const parts: BodyPartConstant[] = [];
  for (let i = 0; i < units; i++) {
    parts.push("work", "carry", "move", "move");
  }
  return {
    parts,
    cost: units * (PART_COST.work + PART_COST.carry + 2 * PART_COST.move),
    workParts: units,
    carryParts: units,
    moveParts: units * 2,
  };
}

/**
 * Designs a stationary extractor (`miner`) body:
 * - Standard (container drop): pure `WORK` + minimal `MOVE`, 0 `CARRY` (`[5xWORK, 1-2xMOVE]`).
 * - Linked (`hasLink = true`, RCL 5+): adds `2xCARRY` (`[5xWORK, 2xCARRY, 3xMOVE]` = 750e) so the
 *   miner loads harvested energy straight into its adjacent teleport Link with zero lost ticks!
 */
export function designMinerBody(energyBudget: number, hasLink = false): BodySpec | undefined {
  if (hasLink && energyBudget >= 750) {
    return {
      parts: ["work", "work", "work", "work", "work", "carry", "carry", "move", "move", "move"],
      cost: 750,
      workParts: 5,
      carryParts: 2,
      moveParts: 3,
    };
  }
  if (energyBudget < 250) return undefined;
  const moveParts = energyBudget >= 600 ? 2 : 1;
  const workParts = Math.min(5, Math.floor((energyBudget - moveParts * PART_COST.move) / PART_COST.work));
  if (workParts < 2) return undefined;

  const parts: BodyPartConstant[] = [];
  for (let i = 0; i < workParts; i++) parts.push("work");
  for (let i = 0; i < moveParts; i++) parts.push("move");

  return {
    parts,
    cost: workParts * PART_COST.work + moveParts * PART_COST.move,
    workParts,
    carryParts: 0,
    moveParts,
  };
}

/**
 * Designs a dedicated `hauler` body (zero expensive `WORK` parts):
 * - Unpaved plains (`roadsReady = false`): `[CARRY, MOVE]` units (100e per 50 carry; 1 tile/tick loaded).
 * - Paved highways (`roadsReady = true`): `[CARRY, CARRY, MOVE]` units (150e per 100 carry = 75e per 50 carry;
 *   33% more cargo per spawn energy because roads halve movement fatigue!).
 */
export function designHaulerBody(energyBudget: number, roadsReady = false): BodySpec | undefined {
  if (roadsReady && energyBudget >= 150) {
    const units = Math.min(Math.floor(energyBudget / 150), 8); // up to 16 CARRY + 8 MOVE (1,200e)
    const parts: BodyPartConstant[] = [];
    for (let i = 0; i < units; i++) {
      parts.push("carry", "carry", "move");
    }
    return {
      parts,
      cost: units * (2 * PART_COST.carry + PART_COST.move),
      workParts: 0,
      carryParts: units * 2,
      moveParts: units,
    };
  }

  const units = Math.min(Math.floor(energyBudget / 100), 8);
  if (units < 1) return undefined;

  const parts: BodyPartConstant[] = [];
  for (let i = 0; i < units; i++) {
    parts.push("carry", "move");
  }
  return {
    parts,
    cost: units * (PART_COST.carry + PART_COST.move),
    workParts: 0,
    carryParts: units,
    moveParts: units,
  };
}

/**
 * Designs a specialized consumer (`worker` = upgrader/builder) fed by containers & haulers.
 * Scales cleanly from RCL 2 (550e) through RCL 4 (1,300e) and RCL 5 (1,800e) with high WORK density
 * so fewer creeps drain the room's full surplus at lower CPU cost.
 */
export function designSpecialistWorkerBody(energyBudget: number): BodySpec | undefined {
  if (energyBudget < 350) return designGeneralistBody(energyBudget);

  if (energyBudget >= 1300) {
    // RCL 4-5 powerhouse: 8 WORK (8 e/t upgrade / 40 build/t), 4 CARRY (200e), 6 MOVE = 1,300e
    return {
      parts: [
        "work", "work", "work", "work", "work", "work", "work", "work",
        "carry", "carry", "carry", "carry",
        "move", "move", "move", "move", "move", "move",
      ],
      cost: 1300,
      workParts: 8,
      carryParts: 4,
      moveParts: 6,
    };
  }
  if (energyBudget >= 1050) {
    return {
      parts: [
        "work", "work", "work", "work", "work", "work",
        "carry", "carry", "carry", "carry",
        "move", "move", "move", "move", "move",
      ],
      cost: 1050,
      workParts: 6,
      carryParts: 4,
      moveParts: 5,
    };
  }
  if (energyBudget >= 750) {
    return {
      parts: ["work", "work", "work", "work", "carry", "carry", "carry", "move", "move", "move", "move"],
      cost: 750,
      workParts: 4,
      carryParts: 3,
      moveParts: 4,
    };
  }
  if (energyBudget >= 550) {
    return {
      parts: ["work", "work", "work", "carry", "carry", "move", "move", "move"],
      cost: 550,
      workParts: 3,
      carryParts: 2,
      moveParts: 3,
    };
  }
  return {
    parts: ["work", "work", "carry", "move", "move"],
    cost: 350,
    workParts: 2,
    carryParts: 1,
    moveParts: 2,
  };
}

/**
 * Estimates one full harvest -> deliver -> return cycle for a generalist worker using BFS distance.
 */
export function estimateCycleTicks(
  body: BodySpec,
  oneWayDist: number,
): { harvestTicks: number; travelTicks: number; spendTicks: number; totalTicks: number } {
  const carryCapacity = body.carryParts * 50;
  const harvestRate = body.workParts * 2;
  const spendRate = body.workParts;

  const loadedTicksPerTile = Math.ceil((body.workParts + body.carryParts) / body.moveParts);
  const emptyTicksPerTile = Math.ceil(body.workParts / body.moveParts);

  const harvestTicks = Math.ceil(carryCapacity / harvestRate);
  const travelTicks = oneWayDist * (loadedTicksPerTile + emptyTicksPerTile);
  const spendTicks = Math.ceil(carryCapacity / spendRate);
  const totalTicks = harvestTicks + travelTicks + spendTicks;

  return { harvestTicks, travelTicks, spendTicks, totalTicks };
}

/**
 * Little's Law (`L = lambda * W`) generalist sizing (used at RCL 1 before containers are built).
 */
export function computeTargetWorkers(
  sources: readonly Pick<SourceSurvey, "openSlots" | "distToSpawn" | "distToController">[],
  body: BodySpec,
): number {
  let totalTarget = 0;

  for (const source of sources) {
    if (source.openSlots === 0) continue;
    const dSpawn = source.distToSpawn < UNREACHABLE ? source.distToSpawn : 15;
    const dCtrl = source.distToController < UNREACHABLE ? source.distToController : dSpawn;
    const avgDist = Math.max(1, Math.round((dSpawn + dCtrl) / 2));

    const cycle = estimateCycleTicks(body, avgDist);
    const energyPerWorkerTick = (body.carryParts * 50) / cycle.totalTicks;
    const supplyDemand = Math.ceil(SOURCE_ENERGY_PER_TICK / energyPerWorkerTick);
    const slotFraction = cycle.harvestTicks / cycle.totalTicks;
    const slotCap = Math.max(source.openSlots, Math.floor(source.openSlots / slotFraction));

    totalTarget += Math.min(supplyDemand, slotCap);
  }

  return Math.max(2, Math.min(totalTarget, MAX_GENERALIST_WORKERS));
}

/**
 * Transport capacity physics for dedicated haulers:
 * ~85% of harvested energy travels all the way to the Controller (and ~15% to Spawn/Extensions).
 * Sustaining `10 e/t` across round-trip distance `2 * d` (at 1 tile/tick) requires `20 * d` energy
 * in transit = `ceil(20 * d / 50)` CARRY parts (with a 15% buffer for pickup/dropoff ticks).
 */
export function computeNeededHaulerCarry(
  sources: readonly Pick<SourceSurvey, "distToSpawn" | "distToController">[],
): number {
  let totalCarry = 0;
  for (const s of sources) {
    const dSpawn = s.distToSpawn < UNREACHABLE ? s.distToSpawn : 15;
    const dCtrl = s.distToController < UNREACHABLE ? s.distToController : dSpawn;
    const effectiveDist = Math.max(5, Math.round(dCtrl * 0.85 + dSpawn * 0.15));
    const rawCarry = Math.ceil((SOURCE_ENERGY_PER_TICK * 2 * effectiveDist * 1.15) / 50);
    totalCarry += rawCarry;
  }
  return Math.min(MAX_HAULER_CARRY_PARTS, totalCarry);
}

/**
 * Supply-chain lead time for replacing a static miner before it expires so source uptime stays 100%:
 * `leadTime = spawnTicks + walkInTicks + safetyMargin`.
 */
export function minerReplacementLeadTime(body: BodySpec, distToSpawn: number): number {
  const spawnTicks = body.parts.length * 3;
  const ticksPerTile = Math.ceil(body.workParts / body.moveParts);
  return spawnTicks + distToSpawn * ticksPerTile + 5;
}

export interface FleetSnapshot {
  miners: Creep[];
  haulers: Creep[];
  workers: Creep[];
}

/**
 * Capital allocation (spawning) supporting seamless RCL 1 generalist -> RCL 2+ specialized
 * transition and deadlock-proof cold-start recovery.
 */
export function runSpawner(
  room: Room,
  survey: RoomSurvey,
  plan: RoomPlan,
  buffers: RoomBuffers,
  fleet: FleetSnapshot,
): boolean {
  const spawn = room.find(FIND_MY_SPAWNS)[0];
  if (!spawn) return false;
  if (spawn.spawning) return true;

  const totalCreeps = fleet.miners.length + fleet.haulers.length + fleet.workers.length;
  const specializedSources = survey.sources.filter((s) => buffers.sourceContainers.has(s.id));

  // 1. Total crash recovery: if 0 creeps exist, spawn an affordable generalist immediately.
  if (totalCreeps === 0) {
    const body = designGeneralistBody(room.energyAvailable);
    if (!body) return false;
    return spawn.spawnCreep(body.parts, `w-${Game.time}`, {
      memory: { role: "worker", state: "harvest" },
    }) === OK;
  }

  // 2. Logistics deadlock guard: if specialized miners/containers exist but 0 haulers are alive,
  // immediately spawn an affordable hauler with whatever energy is available right now.
  if (specializedSources.length > 0 && fleet.haulers.length === 0) {
    const body = designHaulerBody(room.energyAvailable);
    if (body && room.energyAvailable >= body.cost) {
      return spawn.spawnCreep(body.parts, `h-${Game.time}`, {
        memory: { role: "hauler", state: "pickup" },
      }) === OK;
    }
    return false;
  }

  const capBudget = room.energyCapacityAvailable;

  // 3. Static Miners (with lead-time pre-spawning; link-equipped sources get CARRY-equipped miners)
  if (specializedSources.length > 0) {
    for (const src of specializedSources) {
      const container = buffers.sourceContainers.get(src.id)!;
      const isLinked = buffers.sourceLinks.has(src.id) && buffers.controllerLink !== undefined;
      const minerBody = designMinerBody(capBudget, isLinked);
      if (!minerBody) continue;

      const dSpawn = src.distToSpawn < UNREACHABLE ? src.distToSpawn : 15;
      const leadTime = minerReplacementLeadTime(minerBody, dSpawn);

      const hasHealthyMiner = fleet.miners.some(
        (m) =>
          m.memory.sourceId === src.id &&
          (!isLinked || m.getActiveBodyparts(CARRY) > 0) &&
          (m.spawning || (m.ticksToLive ?? 1500) > leadTime),
      );
      if (!hasHealthyMiner) {
        if (room.energyAvailable < minerBody.cost) return false;
        return spawn.spawnCreep(minerBody.parts, `m-${Game.time}`, {
          memory: {
            role: "miner",
            sourceId: src.id,
            containerPos: { x: container.pos.x, y: container.pos.y },
          },
        }) === OK;
      }
    }
  }

  // 4. Dedicated Haulers (sized from unlinked sources' haul distance; linked sources teleport via Links!)
  if (specializedSources.length > 0) {
    const unlinkedSources = specializedSources.filter(
      (s) => !(buffers.sourceLinks.has(s.id) && buffers.controllerLink !== undefined),
    );
    // Keep at least 6 CARRY parts even if all sources are linked so Spawn/Towers/Storage stay serviced.
    const targetCarry = Math.max(6, computeNeededHaulerCarry(unlinkedSources));
    const activeCarry = fleet.haulers.reduce((sum, h) => sum + h.getActiveBodyparts(CARRY), 0);
    if (activeCarry < targetCarry && fleet.haulers.length < MAX_HAULERS) {
      const roadsReady = areRoadsReady(room, plan);
      const haulerBody = designHaulerBody(capBudget, roadsReady);
      if (!haulerBody || room.energyAvailable < haulerBody.cost) return false;
      return spawn.spawnCreep(haulerBody.parts, `h-${Game.time}`, {
        memory: { role: "hauler", state: "pickup" },
      }) === OK;
    }
  }

  // 5. Workers:
  //    - Before any containers are built: Milestone 1 Little's Law generalist sizing.
  //    - Once specialized: consumer workers sized to absorb the room's surplus energy flow.
  const allSpecialized = specializedSources.length === survey.sources.length && specializedSources.length > 0;
  const workerBody = allSpecialized
    ? designSpecialistWorkerBody(capBudget)
    : designGeneralistBody(capBudget);
  if (!workerBody) return false;

  let targetWorkers: number;
  if (allSpecialized) {
    const storageEnergy = buffers.storage?.store.getUsedCapacity(RESOURCE_ENERGY);
    const surplusEnergyPerTick = specializedSources.length * SOURCE_ENERGY_PER_TICK * 0.85;
    let base = Math.max(2, Math.min(4, Math.ceil(surplusEnergyPerTick / workerBody.workParts)));
    // Macro inventory feedback: spend down large Storage surplus faster, or conserve if low.
    if (storageEnergy !== undefined) {
      if (storageEnergy > 50_000) base = Math.min(4, base + 1);
      else if (storageEnergy < 5_000 && room.find(FIND_MY_CONSTRUCTION_SITES).length === 0) base = Math.min(base, 2);
    }
    targetWorkers = base;
  } else {
    const unspecialized = survey.sources.filter((s) => !buffers.sourceContainers.has(s.id));
    const genCount = unspecialized.length > 0 ? computeTargetWorkers(unspecialized, workerBody) : 0;
    const specCount = specializedSources.length > 0 ? 2 : 0;
    targetWorkers = Math.min(MAX_GENERALIST_WORKERS, genCount + specCount);
  }

  if (fleet.workers.length >= targetWorkers) {
    return false;
  }
  if (room.energyAvailable < workerBody.cost) {
    return false;
  }

  // Avoid unused parameter warning while keeping plan available for future spawn-queue extensions.
  void plan;

  return spawn.spawnCreep(workerBody.parts, `w-${Game.time}`, {
    memory: { role: "worker", state: "harvest" },
  }) === OK;
}
