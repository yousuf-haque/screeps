import type { RoomPlan } from "../room/planner";

export interface RoomBuffers {
  /** Built containers positioned at each Source (keyed by Source ID). */
  sourceContainers: Map<Id<Source>, StructureContainer>;
  /** Built container near the Room Controller for upgraders/builders. */
  controllerContainer?: StructureContainer;
  /** Central RCL 4+ Storage warehouse (1,000,000 capacity). */
  storage?: StructureStorage;
  /** All built containers in the room (used for decay maintenance). */
  allContainers: StructureContainer[];
}

/** Discovers built container buffers matching our room plan. */
export function findRoomBuffers(room: Room, plan: RoomPlan): RoomBuffers {
  const allContainers = room.find(FIND_STRUCTURES, {
    filter: (s): s is StructureContainer => s.structureType === STRUCTURE_CONTAINER,
  });

  const sourceContainers = new Map<Id<Source>, StructureContainer>();
  const usedIds = new Set<Id<StructureContainer>>();

  for (const planned of plan.sourceContainers) {
    const match = allContainers.find((c) => c.pos.x === planned.x && c.pos.y === planned.y);
    if (match) {
      sourceContainers.set(planned.sourceId as Id<Source>, match);
      usedIds.add(match.id);
    }
  }

  let controllerContainer: StructureContainer | undefined;
  if (plan.controllerContainer) {
    const { x, y } = plan.controllerContainer;
    controllerContainer = allContainers.find((c) => !usedIds.has(c.id) && c.pos.x === x && c.pos.y === y);
  }

  return { sourceContainers, controllerContainer, storage: room.storage, allContainers };
}
