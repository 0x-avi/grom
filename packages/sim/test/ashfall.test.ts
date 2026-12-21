import { describe, expect, it } from "vitest";
import { ASHFALL_HOLES, OUTER_RADIUS, INNER_RADIUS, add, createWorm, dot, holeAt, normalize, scale, cross, tangent } from "../src";
import { moveWorm } from "../src/worm";

describe("ashfall openings", () => {
  it("every opening's centre is inside its own rim, on both surfaces", () => {
    ASHFALL_HOLES.forEach((h, i) => {
      expect(holeAt(ASHFALL_HOLES, h.dir, 1)).toBe(i);
      expect(holeAt(ASHFALL_HOLES, h.dir, -1)).toBe(i);
    });
  });

  it("just past an opening's widest rim point is solid ground", () => {
    for (const h of ASHFALL_HOLES) {
      const away = normalize(cross(h.dir, Math.abs(h.dir.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 }));
      const a = h.angle + 0.02;
      const p = normalize(add(scale(h.dir, Math.cos(a)), scale(away, Math.sin(a))));
      expect(holeAt([h], p, 1)).toBe(-1);
    }
  });

  it("a held 'forward' from the old camera keeps the worm going straight after a crossing", () => {
    const h = ASHFALL_HOLES[0];
    // Start a little outside the rim, heading straight at the opening's centre.
    const side = normalize(cross(h.dir, { x: 0, y: 1, z: 0 }));
    const a = h.angle + 0.05;
    const start = normalize(add(scale(h.dir, Math.cos(a)), scale(side, Math.sin(a))));
    const heading = tangent(scale(side, -1), start);
    const w = createWorm(1, scale(start, OUTER_RADIUS), heading, 400, 0);
    let crossed = false;
    for (let i = 0; i < 300 && !crossed; i++) {
      // The camera still thinks it's outside: "forward" is the old heading direction.
      w.input = { targetDir: tangent(scale(side, -1), normalize(w.trail[0])), boost: false, side: 1 };
      crossed = moveWorm(w, 1 / 30, ASHFALL_HOLES);
    }
    expect(crossed).toBe(true);
    const after = { ...w.heading };
    for (let i = 0; i < 10; i++) {
      w.input = { targetDir: w.crossHeading, boost: false, side: 1 };
      moveWorm(w, 1 / 30, ASHFALL_HOLES);
    }
    expect(Math.hypot(...[w.trail[0].x, w.trail[0].y, w.trail[0].z]) - INNER_RADIUS).toBeCloseTo(0, 3);
    // Without mirroring, that input would U-turn the worm; with it, it keeps its post-crossing course.
    expect(dot(normalize(w.heading), normalize(after))).toBeGreaterThan(0.95);
  });
});
