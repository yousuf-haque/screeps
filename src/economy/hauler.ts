import type { CreepActivityReport } from "../types";
import type { RoomBuffers } from "./buffers";

export interface PickupOption<T = string> {
  id: T;
  /** Energy currently sitting at this pickup point. */
  energy: number;
  /** Energy already claimed by other haulers heading to this pickup point. */
  claimed: number;
  /** Range from the hauler to this pickup point. */
  range: number;
  /** Slight preference for decaying dropped piles over stable containers. */
  isDrop: boolean;
}

/**
 * Pure selector for hauler pickup reservation:
 * Scores each source by *unclaimed* available energy minus a distance penalty so multiple empty
 * haulers spread cleanly across sources instead of double-booking the same container.
 */
export function selectBestPickup<T>(options: readonly PickupOption<T>[]): PickupOption<T> | undefined {
  let best: PickupOption<T> | undefined;
  let bestScore = -Infinity;

  for (const opt of options) {
    const unclaimed = opt.energy - opt.claimed;
    if (unclaimed < 50) continue;
    const dropBonus = opt.isDrop ? 150 : 0;
    const score = unclaimed + dropBonus - opt.range * 10;
    if (score > bestScore) {
      bestScore = score;
      best = opt;
    }
  }
  return best;
}

/**
 * Dedicated Logistics (`hauler` — pure CARRY + MOVE, zero WORK parts):
 * Pulls energy from unclaimed dropped piles / Source Containers and delivers to:
 *   1. Spawn / Extensions needing energy (`refill`)
 *   2. Towers below 75% energy
 *   3. Controller Container buffer
 *   4. Nearby workers with free carry capacity (smooth handoff before Controller Container finishes)
 */
export function runHaulers(room: Room, buffers: RoomBuffers, haulers: Creep[], workers: Creep[]): CreepActivityReport[] {
  const reports: CreepActivityReport[] = [];

  // Track how much energy is already claimed at each pickup target across all haulers this tick.
  const claimedByTarget = new Map<string, number>();
  for (const h of haulers) {
    if (h.spawning) continue;
    if (h.memory.state !== "deliver" && h.memory.pickupTargetId) {
      const cap = h.store.getFreeCapacity(RESOURCE_ENERGY);
      claimedByTarget.set(h.memory.pickupTargetId, (claimedByTarget.get(h.memory.pickupTargetId) ?? 0) + cap);
    }
  }

  for (const creep of haulers) {
    if (creep.spawning) continue;

    const state = creep.memory.state === "deliver" ? "deliver" : "pickup";
    if (state === "deliver" && creep.store.getUsedCapacity(RESOURCE_ENERGY) === 0) {
      creep.memory.state = "pickup";
      delete creep.memory.pickupTargetId;
      delete creep.memory.fromStorage;
    } else if (state === "pickup" && creep.store.getFreeCapacity(RESOURCE_ENERGY) === 0) {
      creep.memory.state = "deliver";
      delete creep.memory.pickupTargetId;
    }

    if (creep.memory.state === "deliver") {
      reports.push(runDeliver(room, buffers, creep, workers));
    } else {
      reports.push(runPickup(room, buffers, creep, claimedByTarget));
    }
  }

  return reports;
}

function runPickup(
  room: Room,
  buffers: RoomBuffers,
  creep: Creep,
  claimedByTarget: Map<string, number>,
): CreepActivityReport {
  const freeCap = creep.store.getFreeCapacity(RESOURCE_ENERGY);

  // Check if our previously reserved target still has enough energy; if so, stay locked to it.
  if (creep.memory.pickupTargetId) {
    const existing = Game.getObjectById(creep.memory.pickupTargetId);
    const stillValid =
      existing &&
      ("amount" in existing
        ? existing.amount >= 50
        : existing.store.getUsedCapacity(RESOURCE_ENERGY) >= 50);
    if (!stillValid) {
      const prevId = creep.memory.pickupTargetId;
      claimedByTarget.set(prevId, Math.max(0, (claimedByTarget.get(prevId) ?? 0) - freeCap));
      delete creep.memory.pickupTargetId;
    }
  }

  if (!creep.memory.pickupTargetId) {
    const options: PickupOption<Id<StructureContainer | StructureStorage | Resource>>[] = [];

    for (const r of room.find(FIND_DROPPED_RESOURCES)) {
      if (r.resourceType !== RESOURCE_ENERGY || r.amount < 50) continue;
      options.push({
        id: r.id,
        energy: r.amount,
        claimed: claimedByTarget.get(r.id) ?? 0,
        range: creep.pos.getRangeTo(r),
        isDrop: true,
      });
    }

    for (const c of buffers.sourceContainers.values()) {
      const energy = c.store.getUsedCapacity(RESOURCE_ENERGY);
      if (energy < 50) continue;
      options.push({
        id: c.id,
        energy,
        claimed: claimedByTarget.get(c.id) ?? 0,
        range: creep.pos.getRangeTo(c),
        isDrop: false,
      });
    }

    // If every source is fully claimed, fall back to ignoring claims; if sources are dry and
    // Storage has reserves + a downstream sink needs energy, pull from Storage (hub-and-spoke!).
    let chosen =
      selectBestPickup(options) ??
      selectBestPickup(options.map((o) => ({ ...o, claimed: 0 })));

    if (!chosen && buffers.storage && buffers.storage.store.getUsedCapacity(RESOURCE_ENERGY) >= 200) {
      const needsEnergy =
        room.energyAvailable < room.energyCapacityAvailable ||
        (buffers.controllerContainer && buffers.controllerContainer.store.getUsedCapacity(RESOURCE_ENERGY) < 1200) ||
        room.find(FIND_MY_STRUCTURES, {
          filter: (s): s is StructureTower =>
            s.structureType === STRUCTURE_TOWER && s.store.getFreeCapacity(RESOURCE_ENERGY) >= 250,
        }).length > 0;

      if (needsEnergy) {
        chosen = {
          id: buffers.storage.id,
          energy: buffers.storage.store.getUsedCapacity(RESOURCE_ENERGY),
          claimed: 0,
          range: creep.pos.getRangeTo(buffers.storage),
          isDrop: false,
        };
      }
    }

    if (chosen) {
      creep.memory.pickupTargetId = chosen.id;
      claimedByTarget.set(chosen.id, (claimedByTarget.get(chosen.id) ?? 0) + freeCap);
    }
  }

  if (creep.memory.pickupTargetId) {
    const target = Game.getObjectById(creep.memory.pickupTargetId);
    if (target) {
      const res = "amount" in target ? creep.pickup(target) : creep.withdraw(target, RESOURCE_ENERGY);
      if (res === OK) {
        creep.memory.fromStorage = buffers.storage !== undefined && target.id === buffers.storage.id;
        delete creep.memory.pickupTargetId;
        return { activity: "work", energyHarvested: 0 };
      }
      if (res === ERR_NOT_IN_RANGE) {
        creep.moveTo(target, { reusePath: 5, visualizePathStyle: { stroke: "#10b981", opacity: 0.25 } });
        return { activity: "travel", energyHarvested: 0 };
      }
    }
    delete creep.memory.pickupTargetId;
  }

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

  // 3. Controller Container buffer (prioritize keeping upgraders fed)
  const cc = buffers.controllerContainer;
  if (cc && cc.store.getFreeCapacity(RESOURCE_ENERGY) >= 200) {
    return transferOrMove(creep, cc);
  }

  // 4. Central Storage warehouse (absorbs all surplus so 0 energy decays on the floor!).
  //    Guard: never dump energy we just withdrew from Storage straight back into Storage.
  const storage = buffers.storage;
  if (!creep.memory.fromStorage && storage && storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
    return transferOrMove(creep, storage);
  }

  // Top off Controller Container's last <200 free capacity if Storage isn't built yet
  if (cc && cc.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
    return transferOrMove(creep, cc);
  }

  // 5. Direct handoff to a worker with free capacity (before Storage/CC are built)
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
