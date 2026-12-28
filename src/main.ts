import "./types";
import { getBuildInfo } from "./buildInfo";
import { runSpawner } from "./economy/spawner";
import { runWorkers } from "./economy/worker";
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
    const workers = room.find(FIND_MY_CREEPS, {
      filter: (c) => c.memory.role === "worker",
    });

    const isSpawning = runSpawner(room, survey, workers.length);
    const reports = runWorkers(room, survey, workers);
    recordAndDrawTelemetry(room, survey, reports, isSpawning, Game.cpu.getUsed() - tickStart);
  }
}
