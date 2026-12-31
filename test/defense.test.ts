import { describe, expect, it } from "vitest";
import { selectTowerTarget, towerDamageAtRange } from "../src/economy/tower";

describe("Tower falloff & anti-drain focus-fire defense", () => {
  it("computes exact Screeps Tower damage falloff across ranges", () => {
    expect(towerDamageAtRange(1)).toBe(600);
    expect(towerDamageAtRange(5)).toBe(600);
    expect(towerDamageAtRange(10)).toBe(450);
    expect(towerDamageAtRange(20)).toBe(150);
    expect(towerDamageAtRange(35)).toBe(150);
  });

  it("refuses to waste energy shooting unkillable border drain-tanks", () => {
    // One tower at (25, 30); drain-tank at (4, 30) (range 21 -> 150 tower dmg) with 240 heal/tick
    const target = selectTowerTarget(
      [{ id: "drain-tank", x: 4, y: 30, hits: 2000, healPower: 240, attackPower: 0, dismantlePower: 0 }],
      [{ x: 25, y: 30 }],
    );
    expect(target).toBeUndefined();
  });

  it("focus-fires killable healers ahead of melee attackers", () => {
    const target = selectTowerTarget(
      [
        { id: "attacker", x: 22, y: 30, hits: 1000, healPower: 0, attackPower: 300, dismantlePower: 0 },
        { id: "healer", x: 20, y: 30, hits: 1000, healPower: 120, attackPower: 0, dismantlePower: 0 },
      ],
      [{ x: 25, y: 30 }],
    );
    expect(target?.id).toBe("healer");
  });
});
