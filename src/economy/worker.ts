import type { RoomSurvey, SourceSurvey } from "../room/survey";
import { findBestDemand } from "./demands";

export type WorkerActivity = "harvest" | "travel" | "work" | "idle";

export interface WorkerTickReport {
  activity: WorkerActivity;
  energyHarvested: number;
}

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
 * Runs all generalist workers in `room` using a clean 2-state FSM (`harvest` <-> `work`).
 * Returns per-creep activity reports so telemetry can measure exact time splits.
 */
export function runWorkers(room: Room, survey: RoomSurvey, workers: Creep[]): WorkerTickReport[] {
  // Count current source assignments for load-balancing across open harvest slots.
  const assignments = new Map<Id<Source>, number>();
  for (const creep of workers) {
    if (creep.memory.sourceId) {
      assignments.set(creep.memory.sourceId, (assignments.get(creep.memory.sourceId) ?? 0) + 1);
    }
  }

  const reports: WorkerTickReport[] = [];

  for (const creep of workers) {
    if (creep.spawning) continue;

    // Assign a source once on first active tick.
    if (!creep.memory.sourceId) {
      const chosen = pickSource(survey, assignments);
      if (chosen) {
        creep.memory.sourceId = chosen.id;
        assignments.set(chosen.id, (assignments.get(chosen.id) ?? 0) + 1);
      }
    }

    // State transitions: flip when store hits empty or full.
    const state = creep.memory.state ?? "harvest";
    if (state === "work" && creep.store.getUsedCapacity(RESOURCE_ENERGY) === 0) {
      creep.memory.state = "harvest";
    } else if (state === "harvest" && creep.store.getFreeCapacity(RESOURCE_ENERGY) === 0) {
      creep.memory.state = "work";
    }

    if (creep.memory.state === "harvest") {
      reports.push(runHarvestState(creep));
    } else {
      reports.push(runWorkState(room, creep));
    }
  }

  return reports;
}

function runHarvestState(creep: Creep): WorkerTickReport {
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

function runWorkState(room: Room, creep: Creep): WorkerTickReport {
  const demand = findBestDemand(room, creep);
  if (!demand) {
    return { activity: "idle", energyHarvested: 0 };
  }

  let res: number;
  if (demand.kind === "refill") {
    res = creep.transfer(demand.target, RESOURCE_ENERGY);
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
