import "./types";
import { getBuildInfo } from "./buildInfo";
import { findRoomBuffers } from "./economy/buffers";
import { runHaulers } from "./economy/hauler";
import { runLinks } from "./economy/link";
import { runMiners } from "./economy/miner";
import { runSpawner } from "./economy/spawner";
import { runTowers } from "./economy/tower";
import { runWorkers } from "./economy/worker";
import { drawPlanBlueprints, ensureConstructionSites, getRoomPlan } from "./room/planner";
import { surveyRoom } from "./room/survey";
import { flushTelemetrySegment, recordAndDrawTelemetry } from "./telemetry";
import { initWasm } from "./wasm";

let booted = false;

function cleanupDeadCreeps(): void {
  if (!Memory.creeps) return;
  for (const name of Object.keys(Memory.creeps)) {
    if (!Game.creeps[name]) {
      delete Memory.creeps[name];
    }
  }
}

export function loop(): void {
  const tickStart = Game.cpu.getUsed();

  if (!booted) {
    initWasm();
    booted = true;
    const build = getBuildInfo();
    const initCpu = (Game.cpu.getUsed() - tickStart).toFixed(2);
    console.log(`[boot] ${build.sha} (${build.builtAt}) · WASM kernel ready in ${initCpu} CPU (tick ${Game.time})`);
  }

  cleanupDeadCreeps();
  flushTelemetrySegment();

  for (const room of Object.values(Game.rooms)) {
    if (!room.controller?.my) continue;

    const survey = surveyRoom(room);
    const plan = getRoomPlan(room, survey);
    ensureConstructionSites(room, plan);
    drawPlanBlueprints(room, plan);

    const buffers = findRoomBuffers(room, plan);
    const myCreeps = room.find(FIND_MY_CREEPS);
    const miners = myCreeps.filter((c) => c.memory.role === "miner");
    const haulers = myCreeps.filter((c) => c.memory.role === "hauler");
    const workers = myCreeps.filter((c) => !c.memory.role || c.memory.role === "worker");

    runLinks(buffers);
    const maintenanceTowers = runTowers(room, buffers.allContainers);
    const isSpawning = runSpawner(room, survey, plan, buffers, { miners, haulers, workers });
    const reports = [
      ...runMiners(miners, buffers),
      ...runHaulers(room, buffers, haulers, workers),
      ...runWorkers(room, survey, buffers, workers, haulers.length, maintenanceTowers > 0),
    ];

    recordAndDrawTelemetry(
      room,
      survey,
      reports,
      { miners: miners.length, haulers: haulers.length, workers: workers.length },
      isSpawning,
      Game.cpu.getUsed() - tickStart,
    );
  }
}
