/**
 * Pull-based Demand Ledger.
 *
 * Every energy consumer in the room posts a demand with an explicit economic priority tier:
 *   1. `refill`           — capital reproduction (spawns & extensions keep the workforce alive)
 *   2. `controller_guard` — prevents RCL downgrade loss when timer runs low
 *   3. `repair`           — capital upkeep using a Schmitt-trigger hysteresis band (50% -> 95% HP)
 *   4. `build`            — capital investment (towers, extensions, containers, roads)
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

/**
 * Schmitt-trigger hysteresis band for container maintenance:
 * - Start repairing only once a container falls below 50% HP (125,000 / 250,000).
 * - Keep repairing until it reaches 95% HP (237,500 / 250,000).
 *
 * Eliminates bang-bang "chattering" where a single 80% threshold caused all workers to walk
 * 74 tiles round-trip every ~100 ticks just to tap-repair 400 hits.
 */
export const REPAIR_START_THRESHOLD = 0.5;
export const REPAIR_STOP_THRESHOLD = 0.95;

/** Pure Schmitt-trigger predicate for container repair hysteresis. */
export function needsContainerRepair(hits: number, hitsMax: number, isActiveTarget: boolean): boolean {
  if (hitsMax <= 0) return false;
  const ratio = hits / hitsMax;
  return isActiveTarget ? ratio < REPAIR_STOP_THRESHOLD : ratio < REPAIR_START_THRESHOLD;
}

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
  /** Set false when an active Tower handles container repair remotely (or another worker owns the lock). */
  includeRepair?: boolean;
  /** If this worker already holds a repair lock, keep servicing it until 95% HP. */
  lockedRepairId?: Id<StructureContainer>;
}

/** Collects open energy demands in `room` and selects the best sink for `creep`. */
export function findBestDemand(
  room: Room,
  creep: Creep,
  containers: readonly StructureContainer[] = [],
  options: DemandOptions = {},
): RoomDemand | undefined {
  const { includeRefill = true, includeRepair = true, lockedRepairId } = options;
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

  if (includeRepair) {
    for (const container of containers) {
      const isLocked = lockedRepairId === container.id;
      if (needsContainerRepair(container.hits, container.hitsMax, isLocked)) {
        // Strongly prefer finishing our currently locked target before switching.
        const dist = isLocked ? -100 : creep.pos.getRangeTo(container);
        candidates.push({
          kind: "repair",
          distance: dist,
          target: { kind: "repair", target: container },
        });
      }
    }
  }

  for (const site of room.find(FIND_MY_CONSTRUCTION_SITES)) {
    // Prioritize Tower -> Storage -> Links -> Extensions -> Containers -> Roads/other.
    const typeBias =
      site.structureType === STRUCTURE_TOWER
        ? -60
        : site.structureType === STRUCTURE_STORAGE
          ? -55
          : site.structureType === STRUCTURE_LINK
            ? -50
            : site.structureType === STRUCTURE_EXTENSION
              ? -40
              : site.structureType === STRUCTURE_CONTAINER
                ? -20
                : 0;
    candidates.push({
      kind: "build",
      distance: creep.pos.getRangeTo(site) + typeBias,
      target: { kind: "build", target: site },
    });
  }

  return selectDemand(candidates)?.target;
}
