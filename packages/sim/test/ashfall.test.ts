import { describe, expect, it } from "vitest";
import {
  ASHFALL_HOLES, CONFIG, INNER_RADIUS, LIP, OUTER_RADIUS, add, craterAt, createWorld, createWorm, cross, dot,
  holePoint, kill, len, normalize, rockDistance, scale, sub, surfaceUp, tangent, wallAt, type Vec3,
} from "../src";
import { moveWorm } from "../src/worm";

const HOLES = ASHFALL_HOLES;
const DT = 1 / CONFIG.tickRate;

/** A worm on flat ground 60 units from the lip of opening h, at `angle` around it, aimed `skew` rad off its centre. */
function approach(h: (typeof HOLES)[0], angle: number, skew: number, mass = 100) {
  const at = holePoint(h, wallAt(h, angle) + LIP + 60, angle);
  const toward = tangent(sub(h.dir, at), at);
  const heading = add(scale(toward, Math.cos(skew)), scale(cross(at, toward), Math.sin(skew)));
  return createWorm(1, at, heading, mass, 0);
}

describe("craters", () => {
  it("a worm going straight in rolls smoothly through every crater and out the other side", () => {
    for (const h of HOLES)
      for (const angle of [0, 1.3, 2.6, 3.9, 5.2])
        for (const skew of [0, 0.25, 0.5]) {
          const w = approach(h, angle, skew);
          let prev = w.trail[0];
          let up = w.up;
          let out = false;
          for (let t = 0; t < CONFIG.tickRate * 6 && !out; t++) {
            out = moveWorm(w, DT, HOLES);
            const p = w.trail[0];
            expect(Math.abs(rockDistance(HOLES, p).d)).toBeLessThan(0.01); // never floats or sinks
            const moved = len(sub(p, prev));
            expect(moved).toBeLessThan(CONFIG.baseSpeed * DT * 1.05); // never jumps
            expect(moved).toBeGreaterThan(CONFIG.baseSpeed * DT * 0.85); // never stalls
            expect(dot(up, w.up)).toBeGreaterThan(Math.cos(0.45)); // never flips
            expect(Math.abs(dot(w.heading, w.up))).toBeLessThan(1e-6);
            prev = p;
            up = w.up;
          }
          expect(out).toBe(true);
          expect(len(w.trail[0])).toBeCloseTo(INNER_RADIUS, 3);
        }
  });

  it("the fattest worm's body stays clear of the rock over both lips and down the wall", () => {
    const r = CONFIG.maxRadius;
    for (const h of HOLES) {
      const w = approach(h, 2, 0, 5000);
      for (let t = 0; t < CONFIG.tickRate * 3; t++) {
        moveWorm(w, DT, HOLES);
        const centre = add(w.trail[0], scale(w.up, r));
        expect(rockDistance(HOLES, centre).d).toBeGreaterThan(r * 0.97);
      }
    }
  });

  it("you can steer inside: turning round on the wall takes you back out where you came from", () => {
    const h = HOLES[0];
    const w = approach(h, 1, 0);
    while (!w.inCrater || dot(w.up, normalize(w.trail[0])) > 0.2) moveWorm(w, DT, HOLES);
    let crossed = false;
    for (let t = 0; t < CONFIG.tickRate * 3 && w.inCrater; t++) {
      w.input = { targetDir: normalize(w.trail[0]), boost: false }; // back up the wall
      crossed = moveWorm(w, DT, HOLES) || crossed;
      if (len(w.trail[0]) > OUTER_RADIUS - 5) w.input = { targetDir: null, boost: false };
    }
    expect(crossed).toBe(false);
    expect(len(w.trail[0])).toBeCloseTo(OUTER_RADIUS, 3);
  });

  it("a key held through the whole crossing on a laggy connection doesn't turn the worm", () => {
    const w = approach(HOLES[0], 1, 0);
    // What the player's camera thinks is "forward": the heading and up of 5 ticks (170 ms) ago.
    const history: { h: Vec3; up: Vec3 }[] = [];
    let turned = 0;
    for (let t = 0; t < CONFIG.tickRate * 3; t++) {
      history.push({ h: w.heading, up: w.up });
      const seen = history[Math.max(0, history.length - 6)];
      w.input = { targetDir: seen.h, up: seen.up, boost: false };
      const free = { ...w, input: { targetDir: null, boost: false }, trail: [...w.trail], segments: [...w.segments] };
      moveWorm(free, DT, HOLES);
      moveWorm(w, DT, HOLES);
      turned = Math.max(turned, Math.acos(Math.min(1, dot(free.heading, w.heading))));
    }
    expect(w.side).toBe(-1);
    expect(turned).toBeLessThan(0.08);
  });

  it("shields the head through a crater and for a moment after, but not on repeat", () => {
    const w = approach(HOLES[0], 1, 0);
    expect(w.shield).toBe(0);
    let out = false;
    while (!out) {
      out = moveWorm(w, DT, HOLES);
      if (w.inCrater) expect(w.shield).toBeGreaterThan(0);
    }
    expect(w.shield).toBeCloseTo(CONFIG.crossShieldAfter, 1);
    // Straight back in: the cooldown is still running.
    for (let t = 0; t < CONFIG.tickRate * 6 && !(w.inCrater && w.shield === 0); t++) {
      w.input = { targetDir: sub(scale(HOLES[0].dir, INNER_RADIUS), w.trail[0]), boost: false };
      moveWorm(w, DT, HOLES);
    }
    expect(w.inCrater).toBe(true);
  });

  it("a worm killed inside a crater spills every pellet onto flat ground", () => {
    const world = createWorld(9);
    const w = approach(HOLES[0], 1, 0, 3000);
    world.worms.set(1, w);
    while (!(w.inCrater && len(w.trail[0]) < OUTER_RADIUS - 60)) moveWorm(w, DT, HOLES);
    const before = world.pellets.count;
    kill(world, w, "debug");
    for (const p of world.pellets.all()) {
      expect(Math.min(Math.abs(len(p) - OUTER_RADIUS), Math.abs(len(p) - INNER_RADIUS))).toBeLessThan(1e-6);
      expect(craterAt(world.holes, normalize(p))).toBe(-1);
    }
    expect(world.pellets.count).toBeGreaterThan(before);
  });

  it("'up' is the true gradient of the surface", () => {
    for (const h of HOLES.slice(0, 6))
      for (const [d, r] of [[LIP * 0.5, 845], [2, 800], [LIP * 0.6, 716]]) {
        const p = scale(holePoint(h, wallAt(h, 2) + d, 2), r);
        const g = rockDistance(HOLES, p).g;
        const e = 0.01;
        const num = (["x", "y", "z"] as const).map((k) => (rockDistance(HOLES, { ...p, [k]: p[k] + e }).d - rockDistance(HOLES, { ...p, [k]: p[k] - e }).d) / (2 * e));
        expect(Math.hypot(num[0] - g.x, num[1] - g.y, num[2] - g.z)).toBeLessThan(0.02);
        expect(len(surfaceUp(HOLES, p))).toBeCloseTo(1, 9);
      }
  });
});
