import { getBuildInfo } from "./buildInfo";
import type { WorkerTickReport } from "./economy/worker";
import type { RoomSurvey } from "./room/survey";

const WINDOW_TICKS = 100;

interface TickSample {
  harvest: number;
  travel: number;
  work: number;
  idle: number;
  energyHarvested: number;
  spawning: number;
  cpu: number;
}

const roomSamples = new Map<string, TickSample[]>();

/**
 * Records a tick's supply-chain telemetry in a rolling 100-tick heap window and renders
 * a compact HUD + source annotations directly onto the room via `RoomVisual`.
 */
export function recordAndDrawTelemetry(
  room: Room,
  survey: RoomSurvey,
  reports: readonly WorkerTickReport[],
  isSpawning: boolean,
  cpuUsed: number,
): void {
  const sample: TickSample = {
    harvest: 0,
    travel: 0,
    work: 0,
    idle: 0,
    energyHarvested: 0,
    spawning: isSpawning ? 1 : 0,
    cpu: cpuUsed,
  };

  for (const r of reports) {
    sample[r.activity] += 1;
    sample.energyHarvested += r.energyHarvested;
  }

  let history = roomSamples.get(room.name);
  if (!history) {
    history = [];
    roomSamples.set(room.name, history);
  }
  history.push(sample);
  if (history.length > WINDOW_TICKS) {
    history.shift();
  }

  drawHud(room, survey, history, reports.length);
}

function drawHud(room: Room, survey: RoomSurvey, history: readonly TickSample[], workerCount: number): void {
  const v = room.visual;
  const n = history.length;

  let harvest = 0;
  let travel = 0;
  let work = 0;
  let idle = 0;
  let energy = 0;
  let spawnTicks = 0;
  let cpuSum = 0;

  for (const s of history) {
    harvest += s.harvest;
    travel += s.travel;
    work += s.work;
    idle += s.idle;
    energy += s.energyHarvested;
    spawnTicks += s.spawning;
    cpuSum += s.cpu;
  }

  const totalActions = Math.max(1, harvest + travel + work + idle);
  const pct = (x: number) => `${Math.round((x / totalActions) * 100)}%`;

  const build = getBuildInfo();
  const lines = [
    `RCL ${room.controller?.level ?? 0} | ${build.sha} | Workers: ${workerCount} | E: ${room.energyAvailable}/${room.energyCapacityAvailable}`,
    `Harvest: ${(energy / n).toFixed(1)} e/t | Spawn util: ${Math.round((spawnTicks / n) * 100)}%`,
    `Time: mine ${pct(harvest)} · walk ${pct(travel)} · work ${pct(work)} · idle ${pct(idle)}`,
    `CPU avg: ${(cpuSum / n).toFixed(2)} (${n}t) · built ${build.builtAt}`,
  ];

  v.rect(0.5, 0.5, 19.5, lines.length * 0.9 + 0.6, {
    fill: "#0f172a",
    opacity: 0.78,
    stroke: "#334155",
    strokeWidth: 0.08,
  });

  lines.forEach((line, i) => {
    v.text(line, 1.0, 1.4 + i * 0.9, {
      align: "left",
      color: i === 0 ? "#f8fafc" : "#cbd5e1",
      font: "0.65 monospace",
    });
  });

  // Annotate each source with its WASM BFS distances & open slot count.
  for (const src of survey.sources) {
    v.text(`slots:${src.openSlots} sp:${src.distToSpawn} ct:${src.distToController}`, src.x, src.y - 0.8, {
      align: "center",
      color: "#fde68a",
      backgroundColor: "#0f172a",
      backgroundPadding: 0.15,
      font: "0.55 monospace",
    });
  }
}
