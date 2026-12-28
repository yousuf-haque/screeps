import { describe, expect, it } from "vitest";
import { appendTelemetryRow, type TelemetryRow, type TelemetrySegmentPayload } from "../src/telemetry";

function makeRow(tick: number, sha = "abc1234"): TelemetryRow {
  return [tick, 1, tick * 10, 4, 6.5, 25, 45, 28, 2, 20, 0.42, sha];
}

describe("Segment 90 telemetry ring buffer", () => {
  it("initializes cleanly from empty or corrupted segment data", () => {
    const raw = appendTelemetryRow(undefined, "E57S45", makeRow(100));
    const parsed = JSON.parse(raw) as TelemetrySegmentPayload;
    expect(parsed.v).toBe(1);
    expect(parsed.room).toBe("E57S45");
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0][0]).toBe(100);

    const recovered = JSON.parse(appendTelemetryRow("{broken", "E57S45", makeRow(200))) as TelemetrySegmentPayload;
    expect(recovered.rows).toHaveLength(1);
    expect(recovered.rows[0][0]).toBe(200);
  });

  it("appends snapshots, deduplicates identical ticks, and trims oldest rows under byte cap", () => {
    let raw: string | undefined;
    for (let t = 100; t <= 1000; t += 100) {
      raw = appendTelemetryRow(raw, "E57S45", makeRow(t), 350, 100);
    }
    // Duplicate last tick should overwrite rather than duplicate
    raw = appendTelemetryRow(raw, "E57S45", makeRow(1000, "def5678"), 350, 100);

    expect(raw!.length).toBeLessThanOrEqual(350);
    const parsed = JSON.parse(raw!) as TelemetrySegmentPayload;
    expect(parsed.rows[parsed.rows.length - 1][0]).toBe(1000);
    expect(parsed.rows[parsed.rows.length - 1][11]).toBe("def5678");
    // Oldest rows were evicted to stay under the byte cap
    expect(parsed.rows[0][0]).toBeGreaterThan(100);
  });
});
