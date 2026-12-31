import type { GridPoint } from "../room/planner";
import { needsContainerRepair } from "./demands";

/** Reserve energy kept in Towers for instant combat response before spending on remote repairs. */
const TOWER_REPAIR_MIN_ENERGY = 300;
const TOWER_NONCRITICAL_MIN_ENERGY = 500;

/** Rampart fortification Schmitt-trigger band (RCL 4-5 target = 100k HP; emergency < 5k HP). */
export const RAMPART_EMERGENCY_HITS = 5_000;
export const RAMPART_START_HITS = 50_000;
export const RAMPART_STOP_HITS = 100_000;
const STORAGE_FORTIFY_MIN_ENERGY = 10_000;

/** Heap-tracked Schmitt-trigger repair locks for Towers. */
const activeTowerRepairs = new Set<Id<StructureContainer | StructureRoad | StructureRampart>>();

export interface HostileThreat<T = string> {
  id: T;
  x: number;
  y: number;
  hits: number;
  healPower: number;
  attackPower: number;
  dismantlePower: number;
}

/** Exact Screeps Tower damage falloff: 600 at range <= 5, linearly falling to 150 at range >= 20. */
export function towerDamageAtRange(range: number): number {
  if (range <= 5) return 600;
  if (range >= 20) return 150;
  return Math.floor(600 - ((range - 5) / 15) * 450);
}

/**
 * Game-theoretic focus-fire target selector:
 * - Sums combined damage from all active Towers at each hostile's coordinates.
 * - Rejects unkillable border drain-tanks (`netDamage <= 0`) so Towers never waste energy on bait.
 * - Prioritizes killable healers first (removes enemy sustain), then combat/dismantle threats,
 *   then highest net damage / lowest HP.
 */
export function selectTowerTarget<T>(
  hostiles: readonly HostileThreat<T>[],
  towerPositions: readonly GridPoint[],
): HostileThreat<T> | undefined {
  if (hostiles.length === 0 || towerPositions.length === 0) return undefined;

  let best: HostileThreat<T> | undefined;
  let bestScore = -Infinity;

  for (const h of hostiles) {
    let totalDamage = 0;
    for (const tp of towerPositions) {
      const range = Math.max(Math.abs(h.x - tp.x), Math.abs(h.y - tp.y));
      totalDamage += towerDamageAtRange(range);
    }

    const netDamage = totalDamage - h.healPower;
    // Ignore unkillable drain-bait sitting at range 20+ out-healing our Towers.
    if (netDamage <= 0) continue;

    const healerBonus = h.healPower > 0 ? 10_000 : 0;
    const threatBonus = (h.attackPower + h.dismantlePower) * 10;
    const finishBonus = Math.max(0, 2000 - h.hits);
    const score = healerBonus + threatBonus + netDamage * 5 + finishBonus;

    if (score > bestScore) {
      bestScore = score;
      best = h;
    }
  }

  return best;
}

/**
 * Runs all owned Towers in `room`:
 *   1. Defense: threat-aware, anti-drain focus fire (`selectTowerTarget`).
 *   2. Healing: heal most damaged friendly creep.
 *   3. Emergency rampart save (< 5,000 HP so newly built 1-HP ramparts never decay to 0).
 *   4. Container upkeep (50% -> 95% Schmitt trigger).
 *   5. Rampart fortification (50k -> 100k HP Schmitt trigger, when Storage >= 10k energy).
 *   6. Road upkeep (50% -> 95% Schmitt trigger).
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

  // 1. Focus-fire target calculation across all active Towers
  let focusTarget: Creep | undefined;
  if (hostiles.length > 0) {
    const activeTowerPositions = towers
      .filter((t) => t.store.getUsedCapacity(RESOURCE_ENERGY) >= 10)
      .map((t) => ({ x: t.pos.x, y: t.pos.y }));

    const threats: HostileThreat<Creep>[] = hostiles.map((c) => ({
      id: c,
      x: c.pos.x,
      y: c.pos.y,
      hits: c.hits,
      healPower: c.getActiveBodyparts(HEAL) * 12,
      attackPower: c.getActiveBodyparts(ATTACK) * 30 + c.getActiveBodyparts(RANGED_ATTACK) * 10,
      dismantlePower: c.getActiveBodyparts(WORK) * 50,
    }));
    focusTarget = selectTowerTarget(threats, activeTowerPositions)?.id;
  }

  // 2. Maintenance targets (Schmitt-trigger hysteresis)
  const ramparts = room.find(FIND_MY_STRUCTURES, {
    filter: (s): s is StructureRampart => s.structureType === STRUCTURE_RAMPART,
  });

  let emergencyRampart: StructureRampart | undefined;
  let fortifyRampart: StructureRampart | undefined;
  let lowestFortifyHits = Infinity;
  for (const rp of ramparts) {
    if (rp.hits < RAMPART_EMERGENCY_HITS) {
      if (!emergencyRampart || rp.hits < emergencyRampart.hits) {
        emergencyRampart = rp;
      }
      activeTowerRepairs.add(rp.id);
      continue;
    }
    const isLocked = activeTowerRepairs.has(rp.id);
    const needsFortify = isLocked ? rp.hits < RAMPART_STOP_HITS : rp.hits < RAMPART_START_HITS;
    if (needsFortify) {
      activeTowerRepairs.add(rp.id);
      if (rp.hits < lowestFortifyHits) {
        lowestFortifyHits = rp.hits;
        fortifyRampart = rp;
      }
    } else if (isLocked) {
      activeTowerRepairs.delete(rp.id);
    }
  }

  let containerTarget: StructureContainer | undefined;
  let lowestContainerRatio = Infinity;
  for (const c of containers) {
    const isLocked = activeTowerRepairs.has(c.id);
    if (needsContainerRepair(c.hits, c.hitsMax, isLocked)) {
      activeTowerRepairs.add(c.id);
      const ratio = c.hits / c.hitsMax;
      if (ratio < lowestContainerRatio) {
        lowestContainerRatio = ratio;
        containerTarget = c;
      }
    } else if (isLocked) {
      activeTowerRepairs.delete(c.id);
    }
  }

  let roadTarget: StructureRoad | undefined;
  if (!emergencyRampart && !containerTarget) {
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
          roadTarget = r;
        }
      } else if (isLocked) {
        activeTowerRepairs.delete(r.id);
      }
    }
  }

  const canFortify = (room.storage?.store.getUsedCapacity(RESOURCE_ENERGY) ?? 0) >= STORAGE_FORTIFY_MIN_ENERGY;
  let maintenanceReadyTowers = 0;

  for (const tower of towers) {
    const energy = tower.store.getUsedCapacity(RESOURCE_ENERGY);
    if (energy >= TOWER_REPAIR_MIN_ENERGY) {
      maintenanceReadyTowers++;
    }

    if (focusTarget) {
      tower.attack(focusTarget);
      continue;
    }

    if (injured.length > 0) {
      injured.sort((a, b) => a.hits / a.hitsMax - b.hits / b.hitsMax);
      tower.heal(injured[0]);
      continue;
    }

    if (emergencyRampart && energy >= TOWER_REPAIR_MIN_ENERGY) {
      tower.repair(emergencyRampart);
    } else if (containerTarget && energy >= TOWER_REPAIR_MIN_ENERGY) {
      tower.repair(containerTarget);
    } else if (canFortify && fortifyRampart && energy >= TOWER_NONCRITICAL_MIN_ENERGY) {
      tower.repair(fortifyRampart);
    } else if (roadTarget && energy >= TOWER_NONCRITICAL_MIN_ENERGY) {
      tower.repair(roadTarget);
    }
  }

  return maintenanceReadyTowers;
}
