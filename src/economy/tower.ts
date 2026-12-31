import { needsContainerRepair } from "./demands";

/** Reserve energy kept in Towers for instant combat response before spending on remote repairs. */
const TOWER_REPAIR_MIN_ENERGY = 300;
const TOWER_ROAD_REPAIR_MIN_ENERGY = 500;

/** Heap-tracked Schmitt-trigger repair locks for Towers (50% -> 95% HP). */
const activeTowerRepairs = new Set<Id<StructureContainer | StructureRoad>>();

/**
 * Runs all owned Towers in `room`:
 *   1. Defense: attack closest hostile creep.
 *   2. Healing: heal any injured friendly creep.
 *   3. Remote capital upkeep: repair decaying containers via Schmitt-trigger hysteresis
 *      (eliminating worker commuting entirely once an RCL 3 Tower is online).
 *
 * Returns the count of Towers currently stocked enough (`>= 300` energy) to handle repairs.
 */
export function runTowers(room: Room, containers: readonly StructureContainer[]): number {
  const towers = room.find(FIND_MY_STRUCTURES, {
    filter: (s): s is StructureTower => s.structureType === STRUCTURE_TOWER,
  });
  if (towers.length === 0) return 0;

  const hostiles = room.find(FIND_HOSTILE_CREEPS);
  const injured = room.find(FIND_MY_CREEPS, { filter: (c) => c.hits < c.hitsMax });

  // Update Schmitt-trigger repair set once per tick (containers first, then paved roads).
  let repairTarget: StructureContainer | StructureRoad | undefined;
  let lowestRatio = Infinity;
  for (const c of containers) {
    const isLocked = activeTowerRepairs.has(c.id);
    if (needsContainerRepair(c.hits, c.hitsMax, isLocked)) {
      activeTowerRepairs.add(c.id);
      const ratio = c.hits / c.hitsMax;
      if (ratio < lowestRatio) {
        lowestRatio = ratio;
        repairTarget = c;
      }
    } else if (isLocked) {
      activeTowerRepairs.delete(c.id);
    }
  }

  let roadRepairTarget: StructureRoad | undefined;
  if (!repairTarget) {
    let lowestRoadRatio = Infinity;
    const roads = room.find(FIND_STRUCTURES, {
      filter: (s): s is StructureRoad => s.structureType === STRUCTURE_ROAD,
    });
    for (const r of roads) {
      const isLocked = activeTowerRepairs.has(r.id);
      if (needsContainerRepair(r.hits, r.hitsMax, isLocked)) {
        activeTowerRepairs.add(r.id);
        const ratio = r.hits / r.hitsMax;
        if (ratio < lowestRoadRatio) {
          lowestRoadRatio = ratio;
          roadRepairTarget = r;
        }
      } else if (isLocked) {
        activeTowerRepairs.delete(r.id);
      }
    }
  }

  let maintenanceReadyTowers = 0;

  for (const tower of towers) {
    const energy = tower.store.getUsedCapacity(RESOURCE_ENERGY);
    if (energy >= TOWER_REPAIR_MIN_ENERGY) {
      maintenanceReadyTowers++;
    }

    if (hostiles.length > 0) {
      const target = tower.pos.findClosestByRange(hostiles);
      if (target) {
        tower.attack(target);
        continue;
      }
    }

    if (injured.length > 0) {
      injured.sort((a, b) => a.hits / a.hitsMax - b.hits / b.hitsMax);
      tower.heal(injured[0]);
      continue;
    }

    if (repairTarget && energy >= TOWER_REPAIR_MIN_ENERGY) {
      tower.repair(repairTarget);
    } else if (roadRepairTarget && energy >= TOWER_ROAD_REPAIR_MIN_ENERGY) {
      tower.repair(roadRepairTarget);
    }
  }

  return maintenanceReadyTowers;
}
