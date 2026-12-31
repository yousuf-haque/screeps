import { describe, expect, it } from "vitest";
import { needsContainerRepair, selectDemand } from "../src/economy/demands";
import { selectBestPickup } from "../src/economy/hauler";
import { shouldTransferLink } from "../src/economy/link";
import {
  computeNeededHaulerCarry,
  computeTargetWorkers,
  designGeneralistBody,
  designHaulerBody,
  designMinerBody,
  designSpecialistWorkerBody,
  estimateCycleTicks,
  minerReplacementLeadTime,
} from "../src/economy/spawner";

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

describe("Milestone 2 specialized roles & transport economics", () => {
  it("prioritizes container repair above building/upgrading and below refill/guard", () => {
    const picked = selectDemand([
      { kind: "upgrade", distance: 1, target: "ctrl" },
      { kind: "build", distance: 2, target: "site" },
      { kind: "repair", distance: 12, target: "container" },
    ]);
    expect(picked?.target).toBe("container");
  });

  it("designs 5-WORK 550e static miners, full-speed haulers, and WORK-heavy specialist workers", () => {
    const miner550 = designMinerBody(550)!;
    expect(miner550.workParts).toBe(5);
    expect(miner550.carryParts).toBe(0);
    expect(miner550.moveParts).toBe(1);
    expect(miner550.cost).toBe(550);

    const hauler550 = designHaulerBody(550)!;
    expect(hauler550.workParts).toBe(0);
    expect(hauler550.carryParts).toBe(5);
    expect(hauler550.moveParts).toBe(5);
    expect(hauler550.cost).toBe(500);

    // On paved highways (`roadsReady = true`), 2:1 CARRY:MOVE carries 33% more per energy!
    const roadHauler800 = designHaulerBody(800, true)!;
    expect(roadHauler800.carryParts).toBe(10);
    expect(roadHauler800.moveParts).toBe(5);
    expect(roadHauler800.cost).toBe(750);

    const worker550 = designSpecialistWorkerBody(550)!;
    expect(worker550.workParts).toBe(3);
    expect(worker550.carryParts).toBe(2);
    expect(worker550.cost).toBe(550);

    // RCL 4 (1,300e) scales up to 8-WORK powerhouse upgraders
    const worker1300 = designSpecialistWorkerBody(1300)!;
    expect(worker1300.workParts).toBe(8);
    expect(worker1300.cost).toBe(1300);
  });

  it("sizes hauler carry parts from true controller-weighted distance and computes miner lead time", () => {
    // E57S45 sources: S1 (13 sp / 28 ct -> ~26 eff), S2 (20 sp / 37 ct -> ~34 eff)
    const carry = computeNeededHaulerCarry([
      { distToSpawn: 13, distToController: 28 },
      { distToSpawn: 20, distToController: 37 },
    ]);
    // Exceeds the 26 CARRY physical minimum so transport never starves upgraders
    expect(carry).toBeGreaterThanOrEqual(28);
    expect(carry).toBeLessThanOrEqual(40);

    const miner550 = designMinerBody(550)!;
    // 6 parts * 3 = 18 spawn ticks + 20 tiles * 5 ticks/tile + 5 safety = 123 ticks
    expect(minerReplacementLeadTime(miner550, 20)).toBe(123);
  });

  it("spreads haulers across containers via pickup reservations instead of double-booking", () => {
    // Spreads haulers across containers via pickup reservations instead of double-booking
    const chosen = selectBestPickup([
      { id: "src1", energy: 400, claimed: 400, range: 5, isDrop: false },
      { id: "src2", energy: 400, claimed: 0, range: 15, isDrop: false },
    ]);
    expect(chosen?.id).toBe("src2");
  });

  it("designs CARRY-equipped link miners and fires RCL 5 teleport transfers cleanly", () => {
    const linkMiner = designMinerBody(1300, true)!;
    expect(linkMiner.workParts).toBe(5);
    expect(linkMiner.carryParts).toBe(2);
    expect(linkMiner.moveParts).toBe(3);
    expect(linkMiner.cost).toBe(750);

    // Link transfer rules: respects cooldown & receiver space, fires at >=700 or >=400 when receiver nearly empty
    expect(shouldTransferLink(800, 1, 800)).toBe(false); // on cooldown
    expect(shouldTransferLink(800, 0, 100)).toBe(false); // receiver almost full
    expect(shouldTransferLink(700, 0, 400)).toBe(true); // full batch ready
    expect(shouldTransferLink(400, 0, 700)).toBe(true); // receiver nearly empty
    expect(shouldTransferLink(300, 0, 800)).toBe(false); // wait to batch
  });

  it("enforces Schmitt-trigger hysteresis (50% start -> 95% stop) to prevent repair chattering", () => {
    const max = 250_000;
    // Descending without lock: stays OFF until strictly below 50%
    expect(needsContainerRepair(max * 0.9, max, false)).toBe(false);
    expect(needsContainerRepair(max * 0.8, max, false)).toBe(false);
    expect(needsContainerRepair(max * 0.5, max, false)).toBe(false);
    expect(needsContainerRepair(max * 0.49, max, false)).toBe(true);

    // Ascending with active lock: stays ON through the entire deadband until >= 95%
    expect(needsContainerRepair(max * 0.5, max, true)).toBe(true);
    expect(needsContainerRepair(max * 0.8, max, true)).toBe(true);
    expect(needsContainerRepair(max * 0.94, max, true)).toBe(true);
    expect(needsContainerRepair(max * 0.95, max, true)).toBe(false);

    // Once released at 95%, stays OFF at 94% (no chattering!)
    expect(needsContainerRepair(max * 0.94, max, false)).toBe(false);
  });
});
