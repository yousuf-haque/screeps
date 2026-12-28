export type WorkerState = "harvest" | "work";

export interface WorkerCreepMemory {
  role: "worker";
  state: WorkerState;
  sourceId?: Id<Source>;
}

declare global {
  interface CreepMemory {
    role?: "worker";
    state?: WorkerState;
    sourceId?: Id<Source>;
  }
}
