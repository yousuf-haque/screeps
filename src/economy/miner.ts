import type { CreepActivityReport } from "../types";

/**
 * Static Extractor (`miner`):
 * Walks once onto its assigned Source Container, stands directly on top of it, and harvests
 * continuously with 0% walking overhead. Energy drops straight into the container underneath
 * (no `CARRY` parts needed).
 */
export function runMiners(miners: Creep[]): CreepActivityReport[] {
  const reports: CreepActivityReport[] = [];

  for (const creep of miners) {
    if (creep.spawning) continue;

    const targetPos = creep.memory.containerPos;
    const source = creep.memory.sourceId ? Game.getObjectById(creep.memory.sourceId) : null;
    if (!targetPos || !source) {
      reports.push({ activity: "idle", energyHarvested: 0 });
      continue;
    }

    if (creep.pos.x !== targetPos.x || creep.pos.y !== targetPos.y) {
      creep.moveTo(targetPos.x, targetPos.y, {
        reusePath: 10,
        visualizePathStyle: { stroke: "#f59e0b", opacity: 0.25 },
      });
      reports.push({ activity: "travel", energyHarvested: 0 });
      continue;
    }

    const res = creep.harvest(source);
    if (res === OK) {
      const workParts = creep.getActiveBodyparts(WORK);
      reports.push({ activity: "harvest", energyHarvested: workParts * 2 });
    } else {
      // Source temporarily at 0 energy waiting for its 300-tick regen.
      reports.push({ activity: "idle", energyHarvested: 0 });
    }
  }

  return reports;
}
