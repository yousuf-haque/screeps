import type { CreepActivityReport } from "../types";
import type { RoomBuffers } from "./buffers";

/**
 * Dedicated Logistics (`hauler` — pure CARRY + MOVE, zero WORK parts):
 * Pulls energy from the fullest Source Container (or dropped energy pile) and delivers to:
 *   1. Spawn / Extensions needing energy (`refill`)
 *   2. Controller Container buffer
 *   3. Nearby workers with free carry capacity (smooth handoff before Controller Container finishes)
 */
export function runHaulers(room: Room, buffers: RoomBuffers, haulers: Creep[], workers: Creep[]): CreepActivityReport[] {
  const reports: CreepActivityReport[] = [];

  for (const creep of haulers) {
    if (creep.spawning) continue;

    const state = creep.memory.state === "deliver" ? "deliver" : "pickup";
    if (state === "deliver" && creep.store.getUsedCapacity(RESOURCE_ENERGY) === 0) {
      creep.memory.state = "pickup";
    } else if (state === "pickup" && creep.store.getFreeCapacity(RESOURCE_ENERGY) === 0) {
      creep.memory.state = "deliver";
    }

    if (creep.memory.state === "deliver") {
      reports.push(runDeliver(room, buffers, creep, workers));
    } else {
      reports.push(runPickup(room, buffers, creep));
    }
  }

  return reports;
}

function runPickup(room: Room, buffers: RoomBuffers, creep: Creep): CreepActivityReport {
  // 1. Pick up significant dropped energy piles first so they don't decay (1 e/t).
  const drops = room.find(FIND_DROPPED_RESOURCES, {
    filter: (r) => r.resourceType === RESOURCE_ENERGY && r.amount >= 50,
  });
  if (drops.length > 0) {
    drops.sort((a, b) => b.amount - a.amount);
    const pile = drops[0];
    const res = creep.pickup(pile);
    if (res === OK) return { activity: "work", energyHarvested: 0 };
    if (res === ERR_NOT_IN_RANGE) {
      creep.moveTo(pile, { reusePath: 5, visualizePathStyle: { stroke: "#10b981", opacity: 0.25 } });
      return { activity: "travel", energyHarvested: 0 };
    }
  }

  // 2. Pull from the fullest source container (weighted lightly by distance to prevent ping-pong).
  let bestContainer: StructureContainer | undefined;
  let bestScore = -Infinity;
  for (const container of buffers.sourceContainers.values()) {
    const energy = container.store.getUsedCapacity(RESOURCE_ENERGY);
    if (energy < 50) continue;
    const score = energy - creep.pos.getRangeTo(container) * 10;
    if (score > bestScore) {
      bestScore = score;
      bestContainer = container;
    }
  }

  if (bestContainer) {
    const res = creep.withdraw(bestContainer, RESOURCE_ENERGY);
    if (res === OK) return { activity: "work", energyHarvested: 0 };
    if (res === ERR_NOT_IN_RANGE) {
      creep.moveTo(bestContainer, { reusePath: 5, visualizePathStyle: { stroke: "#10b981", opacity: 0.25 } });
      return { activity: "travel", energyHarvested: 0 };
    }
  }

  // If carrying partial energy while sources are low, go deliver what we have.
  if (creep.store.getUsedCapacity(RESOURCE_ENERGY) > 0) {
    creep.memory.state = "deliver";
  }
  return { activity: "idle", energyHarvested: 0 };
}

function runDeliver(
  room: Room,
  buffers: RoomBuffers,
  creep: Creep,
  workers: Creep[],
): CreepActivityReport {
  // 1. Spawn & Extensions (capital reproduction)
  const refills = room.find(FIND_MY_STRUCTURES, {
    filter: (s): s is StructureSpawn | StructureExtension =>
      (s.structureType === STRUCTURE_SPAWN || s.structureType === STRUCTURE_EXTENSION) &&
      s.store.getFreeCapacity(RESOURCE_ENERGY) > 0,
  });
  if (refills.length > 0) {
    const target = creep.pos.findClosestByRange(refills);
    if (target) return transferOrMove(creep, target);
  }

  // 2. Towers below 75% energy (keeps defense & remote container upkeep funded)
  const towers = room.find(FIND_MY_STRUCTURES, {
    filter: (s): s is StructureTower =>
      s.structureType === STRUCTURE_TOWER && s.store.getFreeCapacity(RESOURCE_ENERGY) >= 250,
  });
  if (towers.length > 0) {
    const target = creep.pos.findClosestByRange(towers);
    if (target) return transferOrMove(creep, target);
  }

  // 3. Controller Container buffer
  const cc = buffers.controllerContainer;
  if (cc && cc.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
    return transferOrMove(creep, cc);
  }

  // 3. Direct handoff to a worker with free capacity (keeps builders/upgraders fed before CC is built)
  const hungryWorkers = workers.filter(
    (w) => !w.spawning && w.store.getFreeCapacity(RESOURCE_ENERGY) >= 25,
  );
  if (hungryWorkers.length > 0) {
    const target = creep.pos.findClosestByRange(hungryWorkers);
    if (target) return transferOrMove(creep, target);
  }

  return { activity: "idle", energyHarvested: 0 };
}

function transferOrMove(creep: Creep, target: AnyStructure | Creep): CreepActivityReport {
  const res = creep.transfer(target, RESOURCE_ENERGY);
  if (res === OK) return { activity: "work", energyHarvested: 0 };
  if (res === ERR_NOT_IN_RANGE) {
    creep.moveTo(target, { reusePath: 5, visualizePathStyle: { stroke: "#38bdf8", opacity: 0.25 } });
    return { activity: "travel", energyHarvested: 0 };
  }
  return { activity: "idle", energyHarvested: 0 };
}
