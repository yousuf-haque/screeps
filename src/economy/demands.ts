/**
 * Pull-based Demand Ledger.
 *
 * Every energy consumer in the room posts a demand with an explicit economic priority tier:
 *   1. `refill`           — capital reproduction (spawns & extensions keep the workforce alive)
 *   2. `controller_guard` — prevents RCL downgrade loss when timer runs low
 *   3. `repair`           — capital upkeep (containers decay 50 hits/tick; repair below 80% HP)
 *   4. `build`            — capital investment (extensions, containers, roads)
 *   5. `upgrade`          — growth / infinite surplus sink
 */
export type DemandKind = "refill" | "controller_guard" | "repair" | "build" | "upgrade";

export const DEMAND_PRIORITY: Record<DemandKind, number> = {
  refill: 1,
  controller_guard: 2,
  repair: 3,
  build: 4,
  upgrade: 5,
};

export const CONTROLLER_GUARD_TICKS = 3000;
export const CONTAINER_REPAIR_THRESHOLD = 0.8;

export interface DemandCandidate<T = unknown> {
  kind: DemandKind;
  /** Tie-breaker within the same priority tier (smaller = preferred, e.g., distance). */
  distance: number;
  target: T;
}

/** Pure selector: picks the highest-priority (lowest tier number), smallest-distance demand. */
export function selectDemand<T>(candidates: readonly DemandCandidate<T>[]): DemandCandidate<T> | undefined {
  let best: DemandCandidate<T> | undefined;
  for (const candidate of candidates) {
    if (!best) {
      best = candidate;
      continue;
    }
    const pDiff = DEMAND_PRIORITY[candidate.kind] - DEMAND_PRIORITY[best.kind];
    if (pDiff < 0 || (pDiff === 0 && candidate.distance < best.distance)) {
      best = candidate;
    }
  }
  return best;
}

export type RoomDemand =
  | { kind: "refill"; target: StructureSpawn | StructureExtension }
  | { kind: "controller_guard"; target: StructureController }
  | { kind: "repair"; target: StructureContainer }
  | { kind: "build"; target: ConstructionSite }
  | { kind: "upgrade"; target: StructureController };

export interface DemandOptions {
  /** Set false when dedicated haulers are handling spawn/extension refills. */
  includeRefill?: boolean;
}

/** Collects open energy demands in `room` and selects the best sink for `creep`. */
export function findBestDemand(
  room: Room,
  creep: Creep,
  containers: readonly StructureContainer[] = [],
  options: DemandOptions = {},
): RoomDemand | undefined {
  const { includeRefill = true } = options;
  const candidates: DemandCandidate<RoomDemand>[] = [];

  if (includeRefill) {
    const refills = room.find(FIND_MY_STRUCTURES, {
      filter: (s): s is StructureSpawn | StructureExtension =>
        (s.structureType === STRUCTURE_SPAWN || s.structureType === STRUCTURE_EXTENSION) &&
        s.store.getFreeCapacity(RESOURCE_ENERGY) > 0,
    });
    for (const structure of refills) {
      candidates.push({
        kind: "refill",
        distance: creep.pos.getRangeTo(structure),
        target: { kind: "refill", target: structure },
      });
    }
  }

  const controller = room.controller;
  if (controller?.my) {
    const range = creep.pos.getRangeTo(controller);
    if (controller.ticksToDowngrade < CONTROLLER_GUARD_TICKS) {
      candidates.push({
        kind: "controller_guard",
        distance: range,
        target: { kind: "controller_guard", target: controller },
      });
    }
    candidates.push({
      kind: "upgrade",
      distance: range,
      target: { kind: "upgrade", target: controller },
    });
  }

  for (const container of containers) {
    if (container.hits < container.hitsMax * CONTAINER_REPAIR_THRESHOLD) {
      candidates.push({
        kind: "repair",
        distance: creep.pos.getRangeTo(container),
        target: { kind: "repair", target: container },
      });
    }
  }

  for (const site of room.find(FIND_MY_CONSTRUCTION_SITES)) {
    // Prioritize Extensions (unlock 550e miners fast) -> Containers -> other structures.
    const typeBias =
      site.structureType === STRUCTURE_EXTENSION ? -40 : site.structureType === STRUCTURE_CONTAINER ? -20 : 0;
    candidates.push({
      kind: "build",
      distance: creep.pos.getRangeTo(site) + typeBias,
      target: { kind: "build", target: site },
    });
  }

  return selectDemand(candidates)?.target;
}
