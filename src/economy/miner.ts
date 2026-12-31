import type { CreepActivityReport } from "../types";
import type { RoomBuffers } from "./buffers";

/**
 * Static Extractor (`miner`):
 * Walks once onto its assigned Source Container, stands directly on top of it, and harvests
 * continuously with 0% walking overhead.
 * - Without a Link: energy drops straight into the container underneath (`0 CARRY` parts).
 * - With an adjacent RCL 5 Source Link + `CARRY` parts: transfers harvested energy straight into
 *   the Link on the same tick as `harvest()` (0 lost ticks!) so it teleports 37 tiles to Controller!
 */
export function runMiners(miners: Creep[], buffers: RoomBuffers): CreepActivityReport[] {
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

    const workParts = creep.getActiveBodyparts(WORK);
    const sourceLink = buffers.sourceLinks.get(source.id);

    // If linked and carrying near-full energy, transfer into the Link on the SAME tick as harvest().
    if (sourceLink && creep.store.getCapacity(RESOURCE_ENERGY) > 0) {
      const used = creep.store.getUsedCapacity(RESOURCE_ENERGY);
      const free = creep.store.getFreeCapacity(RESOURCE_ENERGY);
      if (used > 0 && free <= workParts * 2 && sourceLink.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
        creep.transfer(sourceLink, RESOURCE_ENERGY);
      }
    }

    const res = creep.harvest(source);
    if (res === OK) {
      reports.push({ activity: "harvest", energyHarvested: workParts * 2 });
    } else {
      reports.push({ activity: "idle", energyHarvested: 0 });
    }
  }

  return reports;
}
