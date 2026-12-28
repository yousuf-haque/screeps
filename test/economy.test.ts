import { describe, expect, it } from "vitest";
import { selectDemand } from "../src/economy/demands";
import { computeTargetWorkers, designGeneralistBody, estimateCycleTicks } from "../src/economy/spawner";

describe("Demand ledger priority ordering", () => {
  it("prioritizes refill > controller_guard > build > upgrade", () => {
    const picked = selectDemand([
      { kind: "upgrade", distance: 1, target: "ctrl" },
      { kind: "build", distance: 2, target: "site" },
      { kind: "controller_guard", distance: 10, target: "ctrl-guard" },
      { kind: "refill", distance: 25, target: "spawn" },
    ]);
    expect(picked?.target).toBe("spawn");

    const withoutRefill = selectDemand([
      { kind: "upgrade", distance: 1, target: "ctrl" },
      { kind: "build", distance: 2, target: "site" },
      { kind: "controller_guard", distance: 10, target: "ctrl-guard" },
    ]);
    expect(withoutRefill?.target).toBe("ctrl-guard");
  });

  it("breaks ties within the same priority tier by shortest distance", () => {
    const picked = selectDemand([
      { kind: "build", distance: 14, target: "far-site" },
      { kind: "build", distance: 4, target: "near-site" },
      { kind: "build", distance: 9, target: "mid-site" },
    ]);
    expect(picked?.target).toBe("near-site");
  });
});

describe("Generalist capital allocation & Little's Law sizing", () => {
  it("uses 200e cold-start floor and scales full-speed 250e units", () => {
    expect(designGeneralistBody(150)).toBeUndefined();
    expect(designGeneralistBody(200)?.parts).toEqual(["work", "carry", "move"]);
    expect(designGeneralistBody(300)?.parts).toEqual(["work", "carry", "move", "move"]);
    expect(designGeneralistBody(550)?.cost).toBe(500); // 2 x 250e units at RCL 2
  });

  it("quantifies travel overhead and respects source harvest-slot caps", () => {
    const body = designGeneralistBody(300)!;
    const nearCycle = estimateCycleTicks(body, 5);
    const farCycle = estimateCycleTicks(body, 25);

    expect(farCycle.travelTicks).toBeGreaterThan(nearCycle.travelTicks);
    expect(farCycle.totalTicks).toBeGreaterThan(nearCycle.totalTicks);

    // Narrow 1-slot near source needs fewer workers than wide multi-source room
    const narrow = computeTargetWorkers([{ openSlots: 1, distToSpawn: 5, distToController: 5 }], body);
    const wide = computeTargetWorkers(
      [
        { openSlots: 3, distToSpawn: 15, distToController: 20 },
        { openSlots: 3, distToSpawn: 20, distToController: 25 },
      ],
      body,
    );
    expect(wide).toBeGreaterThan(narrow);
    expect(wide).toBeLessThanOrEqual(10);
  });
});
