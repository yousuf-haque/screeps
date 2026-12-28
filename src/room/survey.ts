import { bfs_distances, count_open_neighbors, distance_transform, ROOM_SIZE, UNREACHABLE } from "../wasm";

export interface SourceSurvey {
  id: Id<Source>;
  x: number;
  y: number;
  /** Walkable tiles adjacent to this source (physical concurrency cap). */
  openSlots: number;
  /** Shortest walking distance from the room's primary spawn to an adjacent harvest tile. */
  distToSpawn: number;
  /** Shortest walking distance from the room's controller to an adjacent harvest tile. */
  distToController: number;
}

export interface RoomSurvey {
  roomName: string;
  surveyedAt: number;
  terrain: Uint8Array;
  spawnPos?: { x: number; y: number };
  controllerPos?: { x: number; y: number };
  sources: SourceSurvey[];
  /** Distance from primary spawn to every tile (row-major `y * 50 + x`, `255` = unreachable). */
  spawnDistGrid: Uint8Array;
  /** Distance from room controller to every tile (row-major `y * 50 + x`, `255` = unreachable). */
  controllerDistGrid: Uint8Array;
  /** 2D Chebyshev distance transform (distance to nearest wall/border; `0` = wall/border). */
  distanceTransform: Uint8Array;
}

/**
 * Heap-only cache: room terrain and source positions never change, so computing BFS once per
 * global reset avoids paying `Memory` JSON parse overhead every tick.
 */
const surveyCache = new Map<string, RoomSurvey>();

/** Returns the minimum BFS distance among the 8 neighbors of `(x, y)`. */
export function minNeighborDistance(distGrid: Uint8Array, x: number, y: number): number {
  let best = UNREACHABLE;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= ROOM_SIZE || ny >= ROOM_SIZE) continue;
      const d = distGrid[ny * ROOM_SIZE + nx];
      if (d < best) {
        best = d;
      }
    }
  }
  return best;
}

/** Returns the cached room survey, computing terrain BFS via Rust/WASM on first access. */
export function surveyRoom(room: Room): RoomSurvey {
  const cached = surveyCache.get(room.name);
  if (cached) {
    return cached;
  }

  const terrain = room.getTerrain().getRawBuffer();
  const spawns = room.find(FIND_MY_SPAWNS);
  const primarySpawn = spawns[0];
  const controller = room.controller;

  const spawnDistGrid = primarySpawn
    ? bfs_distances(terrain, new Uint8Array([primarySpawn.pos.x, primarySpawn.pos.y]))
    : new Uint8Array(ROOM_SIZE * ROOM_SIZE).fill(UNREACHABLE);

  const controllerDistGrid = controller
    ? bfs_distances(terrain, new Uint8Array([controller.pos.x, controller.pos.y]))
    : new Uint8Array(ROOM_SIZE * ROOM_SIZE).fill(UNREACHABLE);

  const dtGrid = distance_transform(terrain);

  const sources: SourceSurvey[] = room.find(FIND_SOURCES).map((source) => {
    const { x, y } = source.pos;
    return {
      id: source.id,
      x,
      y,
      openSlots: count_open_neighbors(terrain, x, y),
      distToSpawn: minNeighborDistance(spawnDistGrid, x, y),
      distToController: minNeighborDistance(controllerDistGrid, x, y),
    };
  });

  // Sort deterministically by proximity to spawn so nearer supply nodes are staffed first.
  sources.sort((a, b) => a.distToSpawn - b.distToSpawn);

  const survey: RoomSurvey = {
    roomName: room.name,
    surveyedAt: Game.time,
    terrain,
    spawnPos: primarySpawn ? { x: primarySpawn.pos.x, y: primarySpawn.pos.y } : undefined,
    controllerPos: controller ? { x: controller.pos.x, y: controller.pos.y } : undefined,
    sources,
    spawnDistGrid,
    controllerDistGrid,
    distanceTransform: dtGrid,
  };

  surveyCache.set(room.name, survey);
  return survey;
}
