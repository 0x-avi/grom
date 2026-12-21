import { describe, expect, it } from "vitest";
import {
  add,
  CONFIG,
  createWorld,
  createWorm,
  cross,
  decodeServerMessage,
  joinWorld,
  encodeInit,
  encodeSnapshot,
  MSG_INIT,
  MSG_SNAPSHOT,
  normalize,
  radiusFor,
  scale,
  step,
  type World,
} from "../src";

function emptyWorld(seed = 11): World {
  const w = createWorld(seed);
  w.pelletTarget = 0;
  w.holes = [];
  for (const p of [...w.pellets.all()]) w.pellets.remove(p.id);
  w.pellets.takeJournal();
  return w;
}

/** Place a worm at unit position `pos` heading `dir` (tangent). */
function place(world: World, id: number, pos: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, mass = 50) {
  const w = createWorm(id, normalize(pos), dir, mass, id / 10);
  world.worms.set(id, w);
  return w;
}

describe("collisions", () => {
  it("a head running into another worm's body dies, the body's owner survives", () => {
    const world = emptyWorld();
    // Victim at the north pole heading +x; blocker lies across its path, perpendicular.
    const victim = place(world, 1, { x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 });
    // Blocker's head is 40 units ahead of the victim, body trailing along -z → +z line.
    const ahead = normalize(add({ x: 0, y: CONFIG.planetRadius, z: 0 }, { x: 40, y: 0, z: 0 }));
    const blocker = place(world, 2, ahead, { x: 0, y: 0, z: -1 }, 120);
    blocker.input = { targetDir: null, boost: false };
    // Let the blocker move out of the way slightly; its tail still crosses the victim's path.
    for (let i = 0; i < 30 && victim.alive; i++) step(world);
    expect(victim.alive).toBe(false);
    expect(blocker.alive).toBe(true);
    const death = world.events.find((e) => e.type === "death");
    expect(death && death.type === "death" && death.killerId).toBe(2);
  });

  it("brushing the side of your head along a body is safe (only the tip kills)", () => {
    const world = emptyWorld();
    const R = CONFIG.planetRadius;
    const rv = radiusFor(50);
    const rb = radiusFor(120);
    // Two worms side by side, both heading +x, bodies overlapping sideways by a lot:
    // centre gap 0.7 × (rv + rb), which the old whole-head check counted as a hit.
    const gap = (rv + rb) * 0.7;
    const victim = place(world, 1, { x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, 50);
    const side = place(world, 2, normalize({ x: -30, y: R, z: gap }), { x: 1, y: 0, z: 0 }, 120);
    for (let i = 0; i < 20; i++) step(world);
    expect(victim.alive).toBe(true);
    expect(side.alive).toBe(true);
  });

  it("the tip of the head running into a body kills", () => {
    const world = emptyWorld();
    const R = CONFIG.planetRadius;
    const victim = place(world, 1, { x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, 50);
    // A body lying straight across the path, just ahead.
    const wall = place(world, 2, normalize({ x: 40, y: R, z: -60 }), { x: 0, y: 0, z: -1 }, 400); // body trails back through z = 0
    wall.input = { targetDir: null, boost: false };
    for (let i = 0; i < 15 && victim.alive; i++) step(world);
    expect(victim.alive).toBe(false);
    expect(wall.alive).toBe(true);
  });

  it("a worm never collides with its own body", () => {
    const world = emptyWorld();
    const w = place(world, 1, { x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, 300);
    // Turn hard in a tight circle for a while.
    for (let i = 0; i < CONFIG.tickRate * 6; i++) {
      const n = normalize(w.segments[0]);
      w.input = { targetDir: cross(n, w.heading), boost: false };
      step(world);
    }
    expect(w.alive).toBe(true);
  });

  it("head-on collision: only the smaller worm dies, and the bigger one gets the kill", () => {
    const world = emptyWorld();
    const R = CONFIG.planetRadius;
    const a = place(world, 1, { x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, 60);
    const posB = normalize(add({ x: 0, y: R, z: 0 }, { x: 30, y: 0, z: 0 }));
    const b = place(world, 2, posB, { x: -1, y: 0, z: 0 }, 90);
    for (let i = 0; i < 10 && a.alive && b.alive; i++) step(world);
    expect(a.alive).toBe(false);
    expect(b.alive).toBe(true);
    const death = world.events.find((e) => e.type === "death");
    expect(death && death.type === "death" && death.killerId).toBe(2);
  });

  it("head-on between equal worms still kills exactly one", () => {
    const world = emptyWorld();
    const R = CONFIG.planetRadius;
    const a = place(world, 1, { x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, 50);
    const posB = normalize(add({ x: 0, y: R, z: 0 }, { x: 30, y: 0, z: 0 }));
    const b = place(world, 2, posB, { x: -1, y: 0, z: 0 }, 50);
    for (let i = 0; i < 10 && a.alive && b.alive; i++) step(world);
    expect(Number(a.alive) + Number(b.alive)).toBe(1);
  });

  it("a collision spills the victim's mass", () => {
    const world = emptyWorld();
    const victim = place(world, 1, { x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, 77);
    const ahead = normalize(add({ x: 0, y: CONFIG.planetRadius, z: 0 }, { x: 40, y: 0, z: 0 }));
    const blocker = place(world, 2, ahead, { x: 0, y: 0, z: -1 }, 120);
    let spilled = 0;
    for (let i = 0; i < 30 && victim.alive; i++) {
      step(world);
      for (const e of world.events) if (e.type === "death" && e.wormId === 1) spilled = e.mass;
    }
    expect(victim.alive).toBe(false);
    expect(spilled).toBeCloseTo(77, 9);
    // Conservation: what's still on the ground + what the blocker already ate = 77.
    const onGround = [...world.pellets.all()].filter((p) => p.hue === victim.hue).reduce((s, p) => s + p.value, 0);
    expect(onGround + (blocker.mass - 120)).toBeCloseTo(77, 9);
  });
});

describe("protocol", () => {
  it("round-trips INIT", () => {
    const world = createWorld(5);
    joinWorld(world, 1, 500);
    const pellets = [...world.pellets.all()];
    const msg = decodeServerMessage(encodeInit(123, 77, world.holes, pellets));
    expect(msg.type).toBe(MSG_INIT);
    if (msg.type !== MSG_INIT) return;
    expect(msg.holes.length).toBe(world.holes.length);
    expect(msg.holes[0].dir.x).toBeCloseTo(world.holes[0].dir.x, 5);
    expect(msg.holes[0].angle).toBeCloseTo(world.holes[0].angle, 5);
    expect(msg.yourId).toBe(123);
    expect(msg.tick).toBe(77);
    expect(msg.pellets.length).toBe(pellets.length);
    const p0 = pellets[0];
    const q0 = msg.pellets.find((p) => p.id === p0.id)!;
    expect(Math.abs(q0.x - p0.x)).toBeLessThan(0.05);
    expect(q0.value).toBeCloseTo(p0.value, 5);
  });

  it("round-trips SNAPSHOT within quantisation error", () => {
    const world = emptyWorld();
    const a = place(world, 1, { x: 0.3, y: 0.8, z: -0.5 }, { x: 1, y: 0, z: 0 }, 140);
    a.boosting = true;
    for (let i = 0; i < 5; i++) step(world);
    const added = [world.pellets.add(10, 800, 3, 2.5, 0.4)];
    a.exitStartTick = world.tick;
    const worms = [...world.worms.values()].map((worm) => ({ worm, exitLeft: 123 }));
    const bytes = encodeSnapshot(world.tick, worms, added, [9, 10], [{ victimId: 3, killerId: 1, mass: 42 }], [{ wormId: 7, payout: 990 }], { vault: 5000, treasury: 12, paidOut: 990 });
    const msg = decodeServerMessage(bytes);
    expect(msg.type).toBe(MSG_SNAPSHOT);
    if (msg.type !== MSG_SNAPSHOT) return;
    expect(msg.tick).toBe(world.tick);
    const w = msg.worms[0];
    expect(w.id).toBe(1);
    expect(w.alive).toBe(true);
    expect(w.segments.length).toBe(a.segments.length);
    for (let i = 0; i < a.segments.length; i++) {
      expect(Math.hypot(w.segments[i].x - a.segments[i].x, w.segments[i].y - a.segments[i].y, w.segments[i].z - a.segments[i].z)).toBeLessThan(0.06);
    }
    expect(w.mass).toBeCloseTo(a.mass, 3);
    expect(msg.pelletsAdded[0].value).toBeCloseTo(2.5, 5);
    expect(msg.pelletsRemoved).toEqual([9, 10]);
    expect(msg.deaths).toEqual([{ victimId: 3, killerId: 1, mass: 42 }]);
    expect(msg.exits).toEqual([{ wormId: 7, payout: 990 }]);
    expect(msg.ledger).toEqual({ vault: 5000, treasury: 12, paidOut: 990 });
    expect(w.exiting).toBe(true);
    expect(w.exitLeft).toBe(123);
    expect(w.far).toBe(false);
    // Size sanity: ~6 bytes per segment.
    expect(bytes.byteLength).toBeLessThan(a.segments.length * 6 + 200);
  });

  it("interest culling: far worms are sent head-only", () => {
    const world = emptyWorld();
    const near = place(world, 1, { x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, 140);
    const far = place(world, 2, { x: 0, y: -1, z: 0 }, { x: 1, y: 0, z: 0 }, 140);
    const worms = [near, far].map((worm) => ({ worm, exitLeft: 0 }));
    const msg = decodeServerMessage(encodeSnapshot(1, worms, [], [], [], [], { vault: 0, treasury: 0, paidOut: 0 }, near.segments[0]));
    if (msg.type !== MSG_SNAPSHOT) throw new Error();
    expect(msg.worms[0].far).toBe(false);
    expect(msg.worms[0].segments.length).toBe(near.segments.length);
    expect(msg.worms[1].far).toBe(true);
    expect(msg.worms[1].segments.length).toBe(1);
  });

  it("pellet journal records adds and removes since last take", () => {
    const world = emptyWorld();
    const p = world.pellets.add(0, 850, 0, 1, 0);
    world.pellets.remove(p.id);
    const j = world.pellets.takeJournal();
    expect(j.added.map((x) => x.id)).toEqual([p.id]);
    expect(j.removed).toEqual([p.id]);
    expect(world.pellets.takeJournal()).toEqual({ added: [], removed: [] });
  });
});

void scale;
