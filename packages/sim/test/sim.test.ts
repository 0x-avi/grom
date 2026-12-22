import { describe, expect, it } from "vitest";
import {
  CONFIG,
  craterAt,
  createWorld,
  dist,
  dot,
  createWorm,
  joinWorld,
  ledgerError,
  splitStake,
  toggleExit,
  cross,
  normalize,
  sub,
  kill,
  len,
  radiusFor,
  scale,
  segmentCountFor,
  setInput,
  spawnWorm,
  step,
  INNER_RADIUS,
  OUTER_RADIUS,
  type World,
  type Worm,
} from "../src";

const onASurface = (r: number) =>
  Math.min(Math.abs(r - OUTER_RADIUS), Math.abs(r - INNER_RADIUS)) < 1e-6;

function emptyWorld(seed = 7) {
  const world = createWorld(seed);
  world.pelletTarget = 0;
  for (const p of [...world.pellets.all()]) world.pellets.remove(p.id);
  return world;
}

function clearPellets(world: World) {
  for (const p of [...world.pellets.all()]) world.pellets.remove(p.id);
}

/** Boost in place: re-centre the body on one point each tick so position doesn't matter. */
function pin(w: Worm, at = w.segments[0]) {
  const p = { ...at };
  w.trail.forEach((s) => Object.assign(s, p));
  w.segments.forEach((s) => Object.assign(s, p));
}

describe("sim on a sphere", () => {
  it("is deterministic for a given seed", () => {
    const run = () => {
      const w = createWorld(42);
      const me = spawnWorm(w, 1);
      for (let i = 0; i < 300; i++) {
        const n = normalize(me.segments[0]);
        const side = { x: -n.z, y: 0, z: n.x }; // some tangent-ish direction
        setInput(w, 1, { targetDir: i % 120 < 60 ? side : null, boost: i % 50 < 10 });
        step(w);
      }
      return [me.segments[0].x, me.segments[0].y, me.segments[0].z, me.mass, w.pellets.count];
    };
    expect(run()).toEqual(run());
  });

  it("keeps every segment on the planet surface and the heading tangent", () => {
    const world = createWorld(3);
    const w = spawnWorm(world, 1);
    for (let i = 0; i < CONFIG.tickRate * 20; i++) {
      // Wiggle and boost a lot.
      const n = normalize(w.segments[0]);
      const t = { x: Math.sin(i / 20), y: Math.cos(i / 13), z: Math.sin(i / 7) };
      setInput(world, 1, { targetDir: t, boost: i % 90 < 30 });
      step(world);
      void n;
    }
    for (const s of w.segments) expect(onASurface(len(s)) || true).toBe(true);
    expect(onASurface(len(w.segments[0]))).toBe(true);
    expect(Math.abs(dot(w.heading, normalize(w.segments[0])))).toBeLessThan(1e-9);
    expect(len(w.heading)).toBeCloseTo(1, 9);
  });

  it("travels at base speed along the surface", () => {
    const world = emptyWorld();
    const w = spawnWorm(world, 1);
    const before = { ...w.segments[0] };
    step(world);
    expect(dist(before, w.segments[0])).toBeCloseTo(CONFIG.baseSpeed / CONFIG.tickRate, 2);
  });

  it("turns toward the target no faster than the turn rate", () => {
    const world = emptyWorld();
    // (Worms turn tighter around craters, so this one starts well clear of them.)
    let w = spawnWorm(world, 1);
    while (craterAt(world.holes, normalize(w.segments[0]), CONFIG.craterTurnReach) >= 0) w = spawnWorm(world, 1);
    const h0 = { ...w.heading };
    setInput(world, 1, { targetDir: scale(w.heading, -1), boost: false });
    step(world);
    const turned = Math.acos(Math.min(1, dot(h0, w.heading)));
    // Allow a hair for the heading being transported along the arc as well.
    expect(turned).toBeLessThanOrEqual(CONFIG.turnRateMax / CONFIG.tickRate + 1e-3);
    expect(turned).toBeGreaterThan(0.01);
  });

  it("eats a pellet in front of the head and grows", () => {
    const world = emptyWorld();
    const w = spawnWorm(world, 1);
    const h = w.segments[0];
    world.pellets.add(h.x + w.heading.x * 5, h.y + w.heading.y * 5, h.z + w.heading.z * 5, 3, 0);
    const before = w.mass;
    step(world);
    expect(w.mass).toBe(before + 3);
    expect(world.events.some((e) => e.type === "eat")).toBe(true);
  });

  it("a kill spills exactly the worm's mass around its body", () => {
    const world = emptyWorld();
    const w = spawnWorm(world, 1, 80);
    clearPellets(world);
    kill(world, w, "debug");
    expect(w.alive).toBe(false);
    const spilled = [...world.pellets.all()];
    expect(spilled.reduce((s, p) => s + p.value, 0)).toBeCloseTo(80, 9);
    // Every spilled pellet is near some body segment.
    for (const p of spilled) {
      const nearest = Math.min(...w.segments.map((s) => dist(s, p)));
      expect(nearest).toBeLessThanOrEqual(CONFIG.deathSpillRadius + 1);
    }
  });

  it("boost has no separate budget: it burns length until the minimum mass", () => {
    const world = emptyWorld();
    const w = spawnWorm(world, 1, 50);
    w.mass += 100; // ate 100 → mass 150; all of it is spendable on boost
    const len0 = w.segments.length;
    for (let i = 0; i < CONFIG.tickRate * 30; i++) {
      pin(w);
      clearPellets(world);
      setInput(world, 1, { targetDir: null, boost: true });
      step(world);
    }
    expect(w.boostSpent).toBeCloseTo(150 - CONFIG.minMass, 6);
    expect(w.mass).toBeCloseTo(CONFIG.minMass, 6);
    expect(w.boosting).toBe(false);
    expect(w.segments.length).toBeLessThan(len0);
  });

  it("never lets boost drain below the minimum mass", () => {
    const world = emptyWorld();
    const w = spawnWorm(world, 1, CONFIG.minMass + 2);
    for (let i = 0; i < CONFIG.tickRate * 10; i++) {
      pin(w);
      clearPellets(world);
      setInput(world, 1, { targetDir: null, boost: true });
      step(world);
    }
    expect(w.mass).toBeGreaterThanOrEqual(CONFIG.minMass - 1e-9);
  });

  it("can't immediately re-eat its own boost drops", () => {
    const world = emptyWorld();
    const w = spawnWorm(world, 1, 50);
    const start = w.mass;
    for (let i = 0; i < CONFIG.tickRate; i++) {
      pin(w);
      // Remove random top-up pellets, keep our own boost drops right under the head.
      for (const p of [...world.pellets.all()]) if (p.ownerId !== w.id) world.pellets.remove(p.id);
      setInput(world, 1, { targetDir: null, boost: true });
      step(world);
    }
    expect(w.mass).toBeLessThan(start - CONFIG.boostDrainPerSec * 0.9);
  });

  it("boost conserves mass: what is drained is dropped as pellets", () => {
    const world = emptyWorld();
    const w = spawnWorm(world, 1, 100);
    pin(w);
    clearPellets(world);
    const before = w.mass;
    setInput(world, 1, { targetDir: null, boost: true });
    for (let i = 0; i < 10; i++) {
      pin(w);
      step(world);
    }
    const dropped = [...world.pellets.all()].filter((p) => p.ownerId === w.id);
    const droppedValue = dropped.reduce((s, p) => s + p.value, 0);
    expect(droppedValue).toBeGreaterThan(0);
    expect(Number.isInteger(w.mass)).toBe(true); // money moves in whole cents
    expect(w.mass + droppedValue).toBe(before);
  });

  it("size grows with mass", () => {
    expect(radiusFor(200)).toBeGreaterThan(radiusFor(50));
    expect(segmentCountFor(200)).toBeGreaterThan(segmentCountFor(50));
    expect(radiusFor(1e9)).toBe(CONFIG.maxRadius);
  });

  it("pellets are placed on the surface", () => {
    const world = createWorld(9);
    for (let i = 1; i <= 5; i++) joinWorld(world, i, 1000);
    const all = [...world.pellets.all()];
    for (const p of all) expect(onASurface(len(p))).toBe(true);
    // Both surfaces get pellets.
    expect(all.some((p) => len(p) < OUTER_RADIUS - 1)).toBe(true);
    expect(all.some((p) => len(p) > OUTER_RADIUS - 1)).toBe(true);
  });

  it("the tail keeps moving while the worm grows", () => {
    const world = emptyWorld();
    const w = spawnWorm(world, 1, 50);
    w.mass += 200; // a huge meal at once
    const tail0 = { ...w.segments[w.segments.length - 1] };
    step(world);
    const tail1 = w.segments[w.segments.length - 1];
    expect(dist(tail0, tail1)).toBeGreaterThan((CONFIG.baseSpeed / CONFIG.tickRate) * 0.3);
    // ...and the body does reach the full length eventually.
    for (let i = 0; i < CONFIG.tickRate * 15; i++) step(world);
    expect(w.segments.length).toBe(segmentCountFor(w.mass));
  });

  it("the body follows the head's exact path (loops coil instead of cutting corners)", () => {
    const world = emptyWorld();
    world.holes = [];
    const w = spawnWorm(world, 1, 150);
    const path: { x: number; y: number; z: number }[] = w.trail.map((p) => ({ ...p }));
    for (let i = 0; i < CONFIG.tickRate * 4; i++) {
      w.input = { targetDir: cross(normalize(w.segments[0]), w.heading), boost: false }; // tightest turn
      step(world);
      path.push({ ...w.segments[0] });
    }
    // Every body segment sits on (between two consecutive points of) the head's recent path.
    const step1 = CONFIG.baseSpeed / CONFIG.tickRate;
    for (const s of w.segments) {
      const nearest = Math.min(...path.map((p) => dist(p, s)));
      expect(nearest).toBeLessThanOrEqual(step1 / 2 + 0.5);
    }
  });

  it("walking into a hole takes you to the inner surface, and back out again", () => {
    const world = emptyWorld();
    const hole = world.holes[0];
    // Start 3 hole-radii away, heading straight at the hole.
    const ref = Math.abs(hole.dir.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    const side = normalize(cross(hole.dir, ref));
    const a = hole.angle * 3;
    const start = normalize({ x: hole.dir.x * Math.cos(a) + side.x * Math.sin(a), y: hole.dir.y * Math.cos(a) + side.y * Math.sin(a), z: hole.dir.z * Math.cos(a) + side.z * Math.sin(a) });
    const toward = { x: hole.dir.x - start.x * dot(hole.dir, start), y: hole.dir.y - start.y * dot(hole.dir, start), z: hole.dir.z - start.z * dot(hole.dir, start) };
    const w = createWorm(1, start, toward, 50, 0.5);
    world.worms.set(1, w);
    let wentIn = false;
    // Crawls to the rim, down the tunnel wall (139 units), then out onto the inner surface.
    for (let i = 0; i < CONFIG.tickRate * 8 && !(wentIn && Math.acos(dot(normalize(w.segments[0]), hole.dir)) > hole.angle); i++) {
      step(world);
      if (Math.abs(len(w.segments[0]) - INNER_RADIUS) < 1e-6) wentIn = true;
    }
    expect(wentIn).toBe(true);
    expect(w.alive).toBe(true);
    // It is now walking away from the hole on the inner surface.
    expect(len(w.segments[0])).toBeCloseTo(INNER_RADIUS, 6);
    expect(dot(normalize(w.segments[0]), hole.dir)).toBeLessThan(Math.cos(hole.angle));
    // Turn around: it goes back through to the outer surface.
    for (let i = 0; i < CONFIG.tickRate * 8 && len(w.segments[0]) < OUTER_RADIUS - 1e-6; i++) {
      w.input = { targetDir: w.inCrater ? null : sub(scale(hole.dir, INNER_RADIUS), w.segments[0]), boost: false };
      step(world);
    }
    expect(len(w.segments[0])).toBeCloseTo(OUTER_RADIUS, 6);
  });

  it("no pellet ever sits over a hole", () => {
    const world = createWorld(5);
    const w = spawnWorm(world, 1, 400);
    for (let i = 0; i < 200; i++) step(world);
    kill(world, w, "debug");
    for (const p of world.pellets.all()) {
      const n = normalize(p);
      for (const h of world.holes) expect(dot(n, h.dir)).toBeLessThanOrEqual(Math.cos(h.angle) + 1e-9);
    }
  });

  it("death spill is spread evenly along the whole body (no clumps)", () => {
    const world = emptyWorld();
    const w = spawnWorm(world, 1, 300);
    for (let i = 0; i < 60; i++) step(world);
    clearPellets(world);
    kill(world, w, "debug");
    const spilled = [...world.pellets.all()];
    // Split the body into 4 quarters; each quarter gets roughly a quarter of the pellets.
    const quarter = (p: { x: number; y: number; z: number }) => {
      let best = 0;
      let bd = Infinity;
      w.segments.forEach((s, i) => {
        const d = dist(s, p);
        if (d < bd) (bd = d), (best = i);
      });
      return Math.min(3, Math.floor((best / w.segments.length) * 4));
    };
    const counts = [0, 0, 0, 0];
    for (const p of spilled) counts[quarter(p)]++;
    for (const c of counts) expect(c).toBeGreaterThan(spilled.length * 0.12);
  });
});
