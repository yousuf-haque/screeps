import type { RoomSurvey, SourceSurvey } from "../room/survey";
import type { CreepActivityReport } from "../types";
import type { RoomBuffers } from "./buffers";
import { findBestDemand, needsContainerRepair } from "./demands";

/**
 * Picks the least-congested source relative to its physical `openSlots` capacity.
 */
function pickSource(survey: RoomSurvey, assignments: Map<Id<Source>, number>): SourceSurvey | undefined {
  let best: SourceSurvey | undefined;
  let bestRatio = Infinity;

  for (const source of survey.sources) {
    if (source.openSlots === 0) continue;
    const count = assignments.get(source.id) ?? 0;
    const ratio = count / source.openSlots;
    if (ratio < bestRatio) {
      bestRatio = ratio;
      best = source;
    }
  }
  return best;
}

/**
 * Runs all workers in `room` using a clean 2-state FSM (`harvest` <-> `work`).
 * - Once buffers exist, workers withdraw directly from the Controller Container (or nearest
 *   stocked Source Container), eliminating long mining commutes.
 * - Before containers exist (RCL 1 / cold-start), workers harvest directly from Sources.
 */
export function runWorkers(
  room: Room,
  survey: RoomSurvey,
  buffers: RoomBuffers,
  workers: Creep[],
  haulerCount: number,
  hasTowerMaintenance = false,
): CreepActivityReport[] {
  const assignments = new Map<Id<Source>, number>();
  let activeRepairOwner: string | undefined;

  for (const creep of workers) {
    if (creep.memory.sourceId) {
      assignments.set(creep.memory.sourceId, (assignments.get(creep.memory.sourceId) ?? 0) + 1);
    }
    // Validate existing single-worker repair lock (release once >= 95% HP or Tower takes over).
    if (creep.memory.repairTargetId) {
      const target = Game.getObjectById(creep.memory.repairTargetId);
      if (hasTowerMaintenance || !target || !needsContainerRepair(target.hits, target.hitsMax, true)) {
        delete creep.memory.repairTargetId;
      } else if (!activeRepairOwner) {
        activeRepairOwner = creep.name;
      } else {
        // Prevent thundering herd: never allow two workers to hold repair locks simultaneously.
        delete creep.memory.repairTargetId;
      }
    }
  }

  const reports: CreepActivityReport[] = [];

  for (const creep of workers) {
    if (creep.spawning) continue;

    if (!creep.memory.sourceId) {
      const chosen = pickSource(survey, assignments);
      if (chosen) {
        creep.memory.sourceId = chosen.id;
        assignments.set(chosen.id, (assignments.get(chosen.id) ?? 0) + 1);
      }
    }

    const state = creep.memory.state === "work" ? "work" : "harvest";
    if (state === "work" && creep.store.getUsedCapacity(RESOURCE_ENERGY) === 0) {
      creep.memory.state = "harvest";
    } else if (state === "harvest" && creep.store.getFreeCapacity(RESOURCE_ENERGY) === 0) {
      creep.memory.state = "work";
    }

    if (creep.memory.state === "harvest") {
      reports.push(runAcquireEnergy(room, buffers, creep, haulerCount));
    } else {
      const canRepair = !hasTowerMaintenance && (!activeRepairOwner || activeRepairOwner === creep.name);
      const result = runWorkState(room, buffers, creep, haulerCount, canRepair);
      if (creep.memory.repairTargetId && !activeRepairOwner) {
        activeRepairOwner = creep.name;
      }
      reports.push(result);
    }
  }

  return reports;
}

function runAcquireEnergy(room: Room, buffers: RoomBuffers, creep: Creep, haulerCount: number): CreepActivityReport {
  const hasSites = room.find(FIND_MY_CONSTRUCTION_SITES).length > 0;
  const storage = buffers.storage;
  const cc = buffers.controllerContainer;
  const cLink = buffers.controllerLink;

  // 0. Drain the RCL 5 Controller Link first so it stays ready for the next 800e teleport!
  if (!hasSites && cLink && cLink.store.getUsedCapacity(RESOURCE_ENERGY) >= 50) {
    return withdrawOrMove(creep, cLink);
  }

  // 1. If actively building near the base and Storage has energy, withdraw from the closer of Storage / CC.
  if (hasSites && storage && storage.store.getUsedCapacity(RESOURCE_ENERGY) >= 200) {
    if (!cc || creep.pos.getRangeTo(storage) <= creep.pos.getRangeTo(cc)) {
      return withdrawOrMove(creep, storage);
    }
  }

  // 2. Prefer the Controller Container buffer (zero commute for upgraders!).
  if (cc) {
    if (cc.store.getUsedCapacity(RESOURCE_ENERGY) >= 50) {
      return withdrawOrMove(creep, cc);
    }
    // When haulers are actively feeding the Controller Container, wait beside it instead of
    // starting a 74-tick round-trip walk to a Source Container!
    if (haulerCount > 0 && !creep.memory.repairTargetId && !hasSites) {
      if (!creep.pos.isNearTo(cc)) {
        creep.moveTo(cc, { reusePath: 5, visualizePathStyle: { stroke: "#f59e0b", opacity: 0.25 } });
        return { activity: "travel", energyHarvested: 0 };
      }
      return { activity: "idle", energyHarvested: 0 };
    }
  }

  // 3. Withdraw from Storage if available (hub-and-spoke buffer).
  if (storage && storage.store.getUsedCapacity(RESOURCE_ENERGY) >= 200) {
    return withdrawOrMove(creep, storage);
  }

  // 2. Otherwise withdraw from the nearest stocked Source Container.
  const stockedSources = [...buffers.sourceContainers.values()].filter(
    (c) => c.store.getUsedCapacity(RESOURCE_ENERGY) >= 50,
  );
  if (stockedSources.length > 0) {
    const nearest = creep.pos.findClosestByRange(stockedSources);
    if (nearest) return withdrawOrMove(creep, nearest);
  }

  // 3. Pick up nearby dropped energy piles if any.
  const drops = room.find(FIND_DROPPED_RESOURCES, {
    filter: (r) => r.resourceType === RESOURCE_ENERGY && r.amount >= 50,
  });
  if (drops.length > 0) {
    const nearest = creep.pos.findClosestByRange(drops);
    if (nearest) {
      const res = creep.pickup(nearest);
      if (res === OK) return { activity: "work", energyHarvested: 0 };
      if (res === ERR_NOT_IN_RANGE) {
        creep.moveTo(nearest, { reusePath: 5, visualizePathStyle: { stroke: "#f59e0b", opacity: 0.25 } });
        return { activity: "travel", energyHarvested: 0 };
      }
    }
  }

  // 4. Fallback: harvest directly from assigned Source (RCL 1 / pre-container operation).
  const source = creep.memory.sourceId ? Game.getObjectById(creep.memory.sourceId) : null;
  if (!source) {
    return { activity: "idle", energyHarvested: 0 };
  }

  const res = creep.harvest(source);
  if (res === OK) {
    const workParts = creep.getActiveBodyparts(WORK);
    return { activity: "harvest", energyHarvested: workParts * 2 };
  }
  if (res === ERR_NOT_IN_RANGE) {
    creep.moveTo(source, { reusePath: 5, visualizePathStyle: { stroke: "#f59e0b", opacity: 0.25 } });
    return { activity: "travel", energyHarvested: 0 };
  }
  return { activity: "idle", energyHarvested: 0 };
}

function withdrawOrMove(
  creep: Creep,
  container: StructureContainer | StructureStorage | StructureLink,
): CreepActivityReport {
  const res = creep.withdraw(container, RESOURCE_ENERGY);
  if (res === OK) return { activity: "work", energyHarvested: 0 };
  if (res === ERR_NOT_IN_RANGE) {
    creep.moveTo(container, { reusePath: 5, visualizePathStyle: { stroke: "#f59e0b", opacity: 0.25 } });
    return { activity: "travel", energyHarvested: 0 };
  }
  return { activity: "idle", energyHarvested: 0 };
}

function runWorkState(
  room: Room,
  buffers: RoomBuffers,
  creep: Creep,
  haulerCount: number,
  canRepair: boolean,
): CreepActivityReport {
  const demand = findBestDemand(room, creep, buffers.allContainers, {
    includeRefill: haulerCount === 0,
    includeRepair: canRepair,
    lockedRepairId: creep.memory.repairTargetId,
  });
  if (!demand) {
    return { activity: "idle", energyHarvested: 0 };
  }

  let res: number;
  if (demand.kind === "refill") {
    res = creep.transfer(demand.target, RESOURCE_ENERGY);
  } else if (demand.kind === "repair") {
    creep.memory.repairTargetId = demand.target.id;
    res = creep.repair(demand.target);
  } else if (demand.kind === "build") {
    res = creep.build(demand.target);
  } else {
    res = creep.upgradeController(demand.target);
  }

  if (res === OK) {
    return { activity: "work", energyHarvested: 0 };
  }
  if (res === ERR_NOT_IN_RANGE) {
    creep.moveTo(demand.target, { reusePath: 5, visualizePathStyle: { stroke: "#38bdf8", opacity: 0.25 } });
    return { activity: "travel", energyHarvested: 0 };
  }
  return { activity: "idle", energyHarvested: 0 };
}
