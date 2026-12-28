import type { RoomSurvey, SourceSurvey } from "../room/survey";
import { UNREACHABLE } from "../wasm";

const PART_COST = {
  work: 100,
  carry: 50,
  move: 50,
} as const;

export const SOURCE_ENERGY_PER_TICK = 10; // 3,000 energy regenerated every 300 ticks
const MAX_GENERALIST_WORKERS = 10;

export interface BodySpec {
  parts: BodyPartConstant[];
  cost: number;
  workParts: number;
  carryParts: number;
  moveParts: number;
}

/**
 * Designs a generalist worker body for a given energy budget.
 *
 * Fatigue economics on plains:
 * - Each non-MOVE part adds 2 fatigue/tile on plains; each MOVE removes 2 fatigue/tick.
 * - `[WORK, CARRY, MOVE]` (200e): 1:2 move ratio -> moves every 2 ticks when loaded (cold-start floor).
 * - `[WORK, CARRY, MOVE, MOVE]` (250e): 1:1 move ratio -> moves 1 tile/tick even when loaded!
 * - Larger RCL 2+ budgets scale balanced `[WORK, CARRY, MOVE, MOVE]` units up to 50 parts.
 */
export function designGeneralistBody(energyBudget: number): BodySpec | undefined {
  if (energyBudget < 200) {
    return undefined;
  }

  // Emergency cold-start floor when only 200-249 energy is available.
  if (energyBudget < 250) {
    return {
      parts: ["work", "carry", "move"],
      cost: 200,
      workParts: 1,
      carryParts: 1,
      moveParts: 1,
    };
  }

  // Scale full-speed `[work, carry, move, move]` units (250 energy each), capped at 4 units (1,000e)
  // so workers stay agile and finish spawning quickly during early RCLs.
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
 * Estimates one full harvest -> deliver -> return cycle for a generalist worker using BFS distance.
 */
export function estimateCycleTicks(
  body: BodySpec,
  oneWayDist: number,
): { harvestTicks: number; travelTicks: number; spendTicks: number; totalTicks: number } {
  const carryCapacity = body.carryParts * 50;
  const harvestRate = body.workParts * 2; // 2 energy/tick per WORK part
  const spendRate = body.workParts; // 1 energy/tick per WORK part when upgrading

  // Plains ticks per tile: loaded = ceil((work + carry) / move), empty = ceil(work / move).
  const loadedTicksPerTile = Math.ceil((body.workParts + body.carryParts) / body.moveParts);
  const emptyTicksPerTile = Math.ceil(body.workParts / body.moveParts);

  const harvestTicks = Math.ceil(carryCapacity / harvestRate);
  const travelTicks = oneWayDist * (loadedTicksPerTile + emptyTicksPerTile);
  const spendTicks = Math.ceil(carryCapacity / spendRate);
  const totalTicks = harvestTicks + travelTicks + spendTicks;

  return { harvestTicks, travelTicks, spendTicks, totalTicks };
}

/**
 * Uses Little's Law (`L = lambda * W`) + physical harvest-slot limits to derive target workers.
 *
 * Each worker only occupies a harvest slot for `harvestTicks / totalTicks` of its cycle.
 * Knowing the real BFS distance to each source lets us size concurrency to match the source's
 * 10 energy/tick regeneration rate without creating deadlocked queues at narrow 1-slot sources.
 */
export function computeTargetWorkers(
  sources: readonly Pick<SourceSurvey, "openSlots" | "distToSpawn" | "distToController">[],
  body: BodySpec,
): number {
  let totalTarget = 0;

  for (const source of sources) {
    if (source.openSlots === 0) continue;

    // Average sink distance between spawn and controller (fallback to 15 if unreachable).
    const dSpawn = source.distToSpawn < UNREACHABLE ? source.distToSpawn : 15;
    const dCtrl = source.distToController < UNREACHABLE ? source.distToController : dSpawn;
    const avgDist = Math.max(1, Math.round((dSpawn + dCtrl) / 2));

    const cycle = estimateCycleTicks(body, avgDist);
    const energyPerWorkerTick = (body.carryParts * 50) / cycle.totalTicks;

    // Workers needed to absorb the source's 10 energy/tick supply rate.
    const supplyDemand = Math.ceil(SOURCE_ENERGY_PER_TICK / energyPerWorkerTick);

    // Concurrency cap from Little's Law: keep average slot occupancy <= openSlots.
    const slotFraction = cycle.harvestTicks / cycle.totalTicks;
    const slotCap = Math.max(source.openSlots, Math.floor(source.openSlots / slotFraction));

    totalTarget += Math.min(supplyDemand, slotCap);
  }

  return Math.max(2, Math.min(totalTarget, MAX_GENERALIST_WORKERS));
}

/** Runs capital allocation (spawning) for a room, including cold-start recovery if workers = 0. */
export function runSpawner(room: Room, survey: RoomSurvey, activeWorkers: number): boolean {
  const spawn = room.find(FIND_MY_SPAWNS)[0];
  if (!spawn) return false;
  if (spawn.spawning) return true;

  // Cold-start recovery: if the economy crashed to 0 creeps, spawn with whatever energy we have now
  // instead of waiting forever for `energyCapacityAvailable` to fill.
  const budget = activeWorkers === 0 ? room.energyAvailable : room.energyCapacityAvailable;
  const body = designGeneralistBody(budget);
  if (!body) return false;

  const targetWorkers = computeTargetWorkers(survey.sources, body);
  if (activeWorkers >= targetWorkers) {
    return false;
  }

  if (room.energyAvailable < body.cost) {
    return false;
  }

  const name = `w-${Game.time}`;
  const result = spawn.spawnCreep(body.parts, name, {
    memory: { role: "worker", state: "harvest" },
  });

  return result === OK;
}
