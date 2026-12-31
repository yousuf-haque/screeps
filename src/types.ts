export type CreepRole = "miner" | "hauler" | "worker";
export type WorkerState = "harvest" | "work";
export type HaulerState = "pickup" | "deliver";

export interface CreepActivityReport {
  activity: "harvest" | "travel" | "work" | "idle";
  energyHarvested: number;
}

declare global {
  interface CreepMemory {
    role?: CreepRole;
    state?: WorkerState | HaulerState;
    sourceId?: Id<Source>;
    containerPos?: { x: number; y: number };
    repairTargetId?: Id<StructureContainer>;
    pickupTargetId?: Id<StructureContainer | StructureStorage | Resource>;
    /** Prevents hub-and-spoke haulers from depositing Storage energy straight back into Storage. */
    fromStorage?: boolean;
  }
}
