import { getBuildInfo } from "./buildInfo";
import type { RoomSurvey } from "./room/survey";
import type { CreepActivityReport } from "./types";

const WINDOW_TICKS = 100;
export const TELEMETRY_SEGMENT = 90;
const FLUSH_INTERVAL = 100;
const INITIAL_FLUSH_SAMPLES = 10;
const MAX_SEGMENT_CHARS = 95_000;
const MAX_STORED_ROWS = 1500;

interface TickSample {
  harvest: number;
  travel: number;
  work: number;
  idle: number;
  energyHarvested: number;
  spawning: number;
  cpu: number;
}

/**
 * Compact tuple persisted in `RawMemory.segments[90]` (~60 bytes/row -> ~6 days at 100t cadence):
 * `[tick, rcl, rclProgress, workers, harvestRate, mine%, walk%, work%, idle%, spawnUtil%, cpuAvg, sha]`
 */
export type TelemetryRow = [
  tick: number,
  rcl: number,
  rclProgress: number,
  workers: number,
  harvestRate: number,
  minePct: number,
  walkPct: number,
  workPct: number,
  idlePct: number,
  spawnUtil: number,
  cpuAvg: number,
  sha: string,
];

export interface TelemetrySegmentPayload {
  v: 1;
  room: string;
  rows: TelemetryRow[];
}

interface RollingSummary {
  harvestRate: number;
  minePct: number;
  walkPct: number;
  workPct: number;
  idlePct: number;
  spawnUtil: number;
  cpuAvg: number;
}

const roomSamples = new Map<string, TickSample[]>();

// Segment flush state (lives in heap; only activates Segment 90 on flush ticks -> 0 CPU otherwise).
let pendingFlush: { roomName: string; row: TelemetryRow } | undefined;
let hasFlushedOnce = false;

/** Pure helper: parses existing segment JSON, appends `row` (deduped by tick), and trims to cap. */
export function appendTelemetryRow(
  rawSegment: string | undefined,
  roomName: string,
  row: TelemetryRow,
  maxChars = MAX_SEGMENT_CHARS,
  maxRows = MAX_STORED_ROWS,
): string {
  let rows: TelemetryRow[] = [];

  if (rawSegment) {
    try {
      const parsed = JSON.parse(rawSegment) as Partial<TelemetrySegmentPayload>;
      if (parsed && parsed.v === 1 && Array.isArray(parsed.rows)) {
        rows = parsed.rows;
      }
    } catch {
      rows = [];
    }
  }

  // Replace if same tick already present, otherwise append.
  if (rows.length > 0 && rows[rows.length - 1][0] === row[0]) {
    rows[rows.length - 1] = row;
  } else {
    rows.push(row);
  }

  if (rows.length > maxRows) {
    rows = rows.slice(rows.length - maxRows);
  }

  const payload: TelemetrySegmentPayload = { v: 1, room: roomName, rows };
  let serialized = JSON.stringify(payload);

  while (serialized.length > maxChars && rows.length > 1) {
    // Drop oldest 5% in batches so trimming stays fast even near the cap.
    const drop = Math.max(1, Math.floor(rows.length * 0.05));
    rows.splice(0, drop);
    serialized = JSON.stringify(payload);
  }

  return serialized;
}

function summarizeHistory(history: readonly TickSample[]): RollingSummary {
  const n = Math.max(1, history.length);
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
  const round2 = (x: number) => Math.round(x * 100) / 100;

  return {
    harvestRate: round2(energy / n),
    minePct: Math.round((harvest / totalActions) * 100),
    walkPct: Math.round((travel / totalActions) * 100),
    workPct: Math.round((work / totalActions) * 100),
    idlePct: Math.round((idle / totalActions) * 100),
    spawnUtil: Math.round((spawnTicks / n) * 100),
    cpuAvg: round2(cpuSum / n),
  };
}

/**
 * Completes a pending Segment 90 flush if one was requested on the previous tick.
 * Call once per tick near the start of `loop()` (after `RawMemory.segments[90]` is loaded).
 */
export function flushTelemetrySegment(): void {
  if (!pendingFlush) return;

  const { roomName, row } = pendingFlush;
  const existing = RawMemory.segments[TELEMETRY_SEGMENT];
  RawMemory.segments[TELEMETRY_SEGMENT] = appendTelemetryRow(existing, roomName, row);
  RawMemory.setActiveSegments([]);
  pendingFlush = undefined;
  hasFlushedOnce = true;
}

export interface RoleCounts {
  miners: number;
  haulers: number;
  workers: number;
}

/**
 * Records a tick's supply-chain telemetry in a rolling 100-tick heap window, schedules periodic
 * Segment 90 snapshots, and renders a compact HUD + source annotations onto the room.
 */
export function recordAndDrawTelemetry(
  room: Room,
  survey: RoomSurvey,
  reports: readonly CreepActivityReport[],
  roles: RoleCounts,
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

  const summary = summarizeHistory(history);
  const build = getBuildInfo();

  const shouldFlush =
    !pendingFlush &&
    (Game.time % FLUSH_INTERVAL === 0 || (!hasFlushedOnce && history.length >= INITIAL_FLUSH_SAMPLES));

  if (shouldFlush) {
    pendingFlush = {
      roomName: room.name,
      row: [
        Game.time,
        room.controller?.level ?? 0,
        room.controller?.progress ?? 0,
        reports.length,
        summary.harvestRate,
        summary.minePct,
        summary.walkPct,
        summary.workPct,
        summary.idlePct,
        summary.spawnUtil,
        summary.cpuAvg,
        build.sha,
      ],
    };
    // Request Segment 90 so it is available to read + append on the very next tick.
    RawMemory.setActiveSegments([TELEMETRY_SEGMENT]);
  }

  drawHud(room, survey, summary, history.length, roles, build.sha, build.builtAt);
}

function drawHud(
  room: Room,
  survey: RoomSurvey,
  s: RollingSummary,
  windowLen: number,
  roles: RoleCounts,
  sha: string,
  builtAt: string,
): void {
  const v = room.visual;

  const lines = [
    `RCL ${room.controller?.level ?? 0} | ${sha} | M:${roles.miners} H:${roles.haulers} W:${roles.workers} | E: ${room.energyAvailable}/${room.energyCapacityAvailable}`,
    `Harvest: ${s.harvestRate.toFixed(1)} e/t | Spawn util: ${s.spawnUtil}%`,
    `Time: mine ${s.minePct}% · walk ${s.walkPct}% · work ${s.workPct}% · idle ${s.idlePct}%`,
    `CPU avg: ${s.cpuAvg.toFixed(2)} (${windowLen}t) · built ${builtAt}`,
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
