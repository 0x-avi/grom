import { describe, expect, it } from "vitest";
import {
  ASHFALL_HOLES, CONFIG, INNER_RADIUS, LIP, OUTER_RADIUS, add, craterAt, createWorld, createWorm, cross, dot,
  holePoint, kill, len, normalize, rockDistance, scale, step, sub, surfaceUp, tangent, wallAt, type Vec3,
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

  it("a key held through a crossing on a laggy connection barely turns the worm, in any crater", () => {
    const ends: number[] = [];
    for (const h of HOLES)
      for (const angle of [0, 1, 2.1, 3.2, 4.3, 5.4]) {
        const w = approach(h, angle, 0);
        const free = approach(h, angle, 0); // the same worm with no key held
        // What the player's camera thinks is "forward": the heading and up of 5 ticks (170 ms) ago.
        const history: { h: Vec3; up: Vec3 }[] = [];
        for (let t = 0; t < CONFIG.tickRate * 3; t++) {
          history.push({ h: w.heading, up: w.up });
          const seen = history[Math.max(0, history.length - 6)];
          w.input = { targetDir: seen.h, up: seen.up, boost: false };
          moveWorm(w, DT, HOLES);
          moveWorm(free, DT, HOLES);
        }
        ends.push(Math.acos(Math.max(-1, Math.min(1, dot(free.heading, w.heading)))));
      }
    // Now and then the pull tips a worm round the other side of a rib in the wall, so not every single one.
    ends.sort((a, b) => a - b);
    expect(ends[ends.length >> 1]).toBeLessThan(0.05); // typical: under 3°
    expect(ends[Math.floor(ends.length * 0.9)]).toBeLessThan(0.25); // 9 in 10: under 15°
  });

  it("coming out of a crater, there is room to turn back before going far", () => {
    // Even a fat worm that holds "back the way I came" on reaching the far side turns round close to the lip.
    const far = (mass: number) => {
      const w = approach(HOLES[0], 1, 0, mass);
      while (!moveWorm(w, DT, HOLES));
      const out = w.trail[0];
      const away = w.heading;
      let reach = 0;
      for (let t = 0; t < CONFIG.tickRate * 3 && dot(w.heading, away) > -0.9; t++) {
        w.input = { targetDir: add(scale(away, -1), scale(cross(w.up, away), 0.05)), boost: false };
        moveWorm(w, DT, HOLES);
        reach = Math.max(reach, dot(sub(w.trail[0], out), away));
      }
      expect(dot(w.heading, away)).toBeLessThan(-0.8);
      return reach;
    };
    expect(far(100)).toBeLessThan(40);
    expect(far(5000)).toBeLessThan(75);
  });

  it("crossing gives no invincibility: running into a body right after coming out kills", () => {
    const world = createWorld(5);
    const w = approach(HOLES[0], 1, 0, 100);
    world.worms.set(1, w);
    while (!moveWorm(w, DT, HOLES));
    const ahead = add(w.trail[0], scale(w.heading, 45));
    const side = cross(w.up, w.heading);
    const wall = createWorm(2, scale(normalize(add(ahead, scale(side, 60))), INNER_RADIUS), side, 400, 0, INNER_RADIUS);
    world.worms.set(2, wall);
    for (let t = 0; t < 20 && w.alive; t++) step(world);
    expect(w.alive).toBe(false);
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
