import { CONFIG, INNER_RADIUS, OUTER_RADIUS } from "./config";
import { PelletField, type Pellet } from "./pellets";
import { ASHFALL_HOLES } from "./ashfall";
import { holeAt, pushOutOfHoles, snapToSurface, type Hole } from "./planet";
import { createRng, type Rng } from "./rng";
import { craterAt } from "./surface";
import { SegmentGrid } from "./segments";
import { cross, dot, normalize, scale, add, type Vec3 } from "./vec3";
import { createWorm, isCoiled, lengthFor, moveWorm, radiusFor, type Worm, type WormInput } from "./worm";

export type DeathCause = "collision" | "debug" | "disconnect";

export type WorldEvent =
  | { type: "eat"; wormId: number; value: number; pos: Vec3 }
  | { type: "death"; wormId: number; killerId: number; cause: DeathCause; mass: number; pos: Vec3 }
  | { type: "tunnel"; wormId: number; side: 1 | -1 }
  | { type: "exit"; wormId: number; payout: number };

export interface World {
  tick: number;
  rng: Rng;
  /** Tunnels between the outer and inner surface. */
  holes: Hole[];
  worms: Map<number, Worm>;
  pellets: PelletField;
  /** All living bodies, rebuilt each tick (collisions, spawn safety, bot vision). */
  bodies: SegmentGrid;
  /** Events produced by the last step (and by kill() calls since). */
  events: WorldEvent[];
  /** Free refill target (0 in the money game). Free pellets are minted into the vault. */
  pelletTarget: number;
  /**
   * Money ledger, all integer cents. Invariant (checked by `ledgerError`):
   *   vault == Σ alive worm mass + Σ pellet value
   */
  vault: number;
  /** House fees (none for now), kept apart from gameplay money. */
  treasury: number;
  /** Total cashed out by successful exits. */
  paidOut: number;
}

export function createWorld(seed = 1): World {
  const rng = createRng(seed);
  const world: World = {
    tick: 0,
    rng,
    // The Ashfall planet's real openings (fixed by the model, the same every round).
    holes: ASHFALL_HOLES.map((h) => ({ dir: { ...h.dir }, angle: h.angle })),
    worms: new Map(),
    pellets: new PelletField(),
    bodies: new SegmentGrid(),
    events: [],
    pelletTarget: CONFIG.pelletTarget,
    vault: 0,
    treasury: 0,
    paidOut: 0,
  };
  topUpPellets(world);
  return world;
}

/** Uniformly random unit vector (uniform over the sphere's surface). */
export function randomUnit(rng: Rng): Vec3 {
  const z = rng.range(-1, 1);
  const phi = rng.range(0, Math.PI * 2);
  const r = Math.sqrt(1 - z * z);
  return { x: r * Math.cos(phi), y: z, z: r * Math.sin(phi) };
}

/** Uniformly random unit vector that is not over a hole (with a margin). */
function randomSolidUnit(world: World, margin = 20): Vec3 {
  for (;;) {
    const u = randomUnit(world.rng);
    if (craterAt(world.holes, u, margin) < 0) return u;
  }
}

/** Uniform random point in a disc of `radius` around p (on p's surface). */
function jitterOnSurface(rng: Rng, p: Vec3, radius: number): Vec3 {
  const n = normalize(p);
  const ref = Math.abs(n.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const t1 = normalize(cross(n, ref));
  const t2 = cross(n, t1);
  const a = rng.range(0, Math.PI * 2);
  const d = radius * Math.sqrt(rng.next()); // sqrt → uniform over the disc, no centre clump
  return add(p, add(scale(t1, Math.cos(a) * d), scale(t2, Math.sin(a) * d)));
}

/** Add a pellet on the nearer surface, nudged off any hole so nothing floats over a tunnel. */
export function dropPellet(world: World, at: Vec3, value: number, hue: number, ownerId = 0, lockedUntilTick = 0): Pellet {
  // Snap to the nearer surface first: a point from a body in a tunnel would otherwise float there.
  const p = pushOutOfHoles(world.holes, snapToSurface({ ...at }));
  return world.pellets.add(p.x, p.y, p.z, value, hue, ownerId, lockedUntilTick);
}

/** Placeholder until iteration 3: keep a constant pellet density on both surfaces (by area). */
function topUpPellets(world: World): void {
  const { rng } = world;
  const innerShare = (INNER_RADIUS * INNER_RADIUS) / (INNER_RADIUS * INNER_RADIUS + OUTER_RADIUS * OUTER_RADIUS);
  while (world.pellets.count < world.pelletTarget) {
    const u = randomSolidUnit(world);
    const r = rng.next() < innerShare ? INNER_RADIUS : OUTER_RADIUS;
    const v = rng.int(CONFIG.pelletValueMin, CONFIG.pelletValueMax);
    world.pellets.add(u.x * r, u.y * r, u.z * r, v, rng.next());
    world.vault += v;
  }
}

/** Scatter `amount` cents across the whole map (both surfaces) as 1–3¢ pellets. */
function scatter(world: World, amount: number, hue: number): void {
  const { rng } = world;
  const innerShare = (INNER_RADIUS * INNER_RADIUS) / (INNER_RADIUS * INNER_RADIUS + OUTER_RADIUS * OUTER_RADIUS);
  let left = Math.round(amount);
  while (left > 0) {
    const v = Math.min(left, rng.int(CONFIG.pelletValueMin, CONFIG.pelletValueMax));
    const u = randomSolidUnit(world);
    const r = rng.next() < innerShare ? INNER_RADIUS : OUTER_RADIUS;
    world.pellets.add(u.x * r, u.y * r, u.z * r, v, hue);
    left -= v;
  }
}

/** Puts money that already exists (left on the map before a server restart) back out as pellets. */
export function returnPellets(world: World, cents: number): void {
  world.vault += cents;
  scatter(world, cents, 0.12);
}

/** Split a stake (cents) per the rules: any fee first, then half the rest is the worm, half is scattered. */
export function splitStake(stake: number): { fee: number; worm: number; scatter: number } {
  const s = Math.floor(stake);
  const fee = Math.floor((s * CONFIG.feeBps) / 10_000);
  const net = s - fee;
  const worm = Math.ceil((net * CONFIG.wormShareBps) / 10_000);
  return { fee, worm, scatter: net - worm };
}

/**
 * A player pays `stake` cents to enter: the fee goes to the treasury, the rest into the vault,
 * half as their worm and half scattered over the map.
 */
/** `rng` places this player's worm and scattered pellets (on-chain rounds seed it from a VRF). */
export function joinWorld(world: World, id: number, stake: number, rng: Rng = world.rng): Worm {
  const { fee, worm, scatter: sc } = splitStake(stake);
  if (worm < CONFIG.minMass) throw new Error("stake too small");
  if (world.worms.get(id)?.alive) throw new Error("already playing");
  world.treasury += fee;
  world.vault += worm + sc;
  world.worms.delete(id);
  const own = world.rng;
  world.rng = rng;
  const w = spawnWorm(world, id, worm, false);
  scatter(world, sc, w.hue);
  world.rng = own;
  return w;
}

/** Press E: start the 30 s cash-out. Press again to cancel. */
export function toggleExit(world: World, id: number): void {
  const w = world.worms.get(id);
  if (!w || !w.alive) return;
  w.exitStartTick = w.exitStartTick < 0 ? world.tick : -1;
}

export function exitTicksLeft(world: World, w: Worm): number {
  if (w.exitStartTick < 0) return 0;
  return Math.max(0, w.exitStartTick + CONFIG.exitSeconds * CONFIG.tickRate - world.tick);
}

/** How far the money ledger is off (should always be 0). */
export function ledgerError(world: World): number {
  let held = world.pellets.totalValue;
  for (const w of world.worms.values()) if (w.alive) held += w.mass;
  return world.vault - held;
}

/** How far ahead of a new worm must be clear, so nobody dies before they have taken the controls. */
const SPAWN_AHEAD = CONFIG.baseSpeed * 1.5;

/** Where every live head is about to be if it holds its course, so nobody spawns across its path. */
function pathsAhead(world: World): Vec3[] {
  const out: Vec3[] = [];
  for (const w of world.worms.values()) {
    if (!w.alive || w.inCrater || w.side < 0) continue;
    const n = normalize(w.segments[0]);
    for (let d = 0; d <= SPAWN_AHEAD; d += CONFIG.spawnClearance / 2)
      out.push(scale(add(scale(n, Math.cos(d / OUTER_RADIUS)), scale(w.heading, Math.sin(d / OUTER_RADIUS))), OUTER_RADIUS));
  }
  return out;
}

/** Is there room for a new worm's whole body and the stretch it is about to crawl? */
function spawnIsClear(world: World, id: number, pos: Vec3, heading: Vec3, bodyLength: number, clearance: number, paths: Vec3[]): boolean {
  const stepLen = clearance / 2;
  for (let d = -bodyLength; d <= SPAWN_AHEAD; d += stepLen) {
    const a = d / OUTER_RADIUS;
    const n = normalize(add(scale(pos, Math.cos(a)), scale(heading, Math.sin(a))));
    if (holeAt(world.holes, n) >= 0) return false;
    const p = scale(n, OUTER_RADIUS);
    if (world.bodies.anyNear(p.x, p.y, p.z, clearance, id)) return false;
    for (const q of paths) if ((p.x - q.x) ** 2 + (p.y - q.y) ** 2 + (p.z - q.z) ** 2 < clearance * clearance) return false;
  }
  return true;
}

/** Spawn on the outer surface with a clear body and a clear run ahead (best effort when crowded). */
export function spawnWorm(world: World, id: number, mass: number = CONFIG.startMass, mint = true): Worm {
  if (mint) world.vault += mass; // test / free spawns create their money
  const { rng } = world;
  world.bodies.rebuild(world.worms.values());
  const bodyLength = lengthFor(mass);
  let pos = randomSolidUnit(world);
  let heading = normalize(cross(pos, randomUnit(rng))); // any tangent direction
  const tries = 200;
  const paths = pathsAhead(world);
  for (let attempt = 0; attempt < tries; attempt++) {
    // Ask for less room the longer it takes, so a crowded planet still gets its best available spot.
    if (spawnIsClear(world, id, pos, heading, bodyLength, CONFIG.spawnClearance * (1 - (0.7 * attempt) / tries), paths)) break;
    pos = randomSolidUnit(world);
    heading = normalize(cross(pos, randomUnit(rng)));
  }
  const worm = createWorm(id, pos, heading, mass, rng.next());
  world.worms.set(id, worm);
  return worm;
}

export function setInput(world: World, id: number, input: WormInput): void {
  const w = world.worms.get(id);
  if (w) w.input = input;
}

/** Advance the world by one fixed tick. */
export function step(world: World, dt: number = 1 / CONFIG.tickRate): void {
  world.events = [];
  world.tick++;

  // 1. Move everyone (and pay for boost).
  for (const w of world.worms.values()) {
    if (!w.alive) continue;
    if (moveWorm(w, dt, world.holes)) world.events.push({ type: "tunnel", wormId: w.id, side: w.side });
    if (w.boosting) applyBoostDrain(world, w, dt);
  }

  // 2. Collisions: the tip of a head running into any other worm's body dies (sides are safe).
  world.bodies.rebuild(world.worms.values());
  const hits = new Map<number, number>(); // victim → killer
  for (const w of world.worms.values()) {
    if (!w.alive) continue;
    const h = w.segments[0];
    const killer = world.bodies.tipHit(h, w.heading, radiusFor(w.mass), w.id);
    if (killer) hits.set(w.id, killer);
  }
  // Mutual hits (head-on, or both cutting each other at once): only the smaller one dies.
  for (const [a, b] of [...hits]) {
    if (a > b || hits.get(b) !== a) continue;
    const wa = world.worms.get(a)!;
    const wb = world.worms.get(b)!;
    const aLoses = wa.mass < wb.mass || (wa.mass === wb.mass && world.rng.next() < 0.5);
    hits.delete(aLoses ? b : a);
  }
  for (const [victim, killer] of hits) kill(world, world.worms.get(victim)!, "collision", killer);

  // 3. Survivors eat.
  for (const w of world.worms.values()) {
    if (w.alive) eatNearby(world, w, w.segments[0], radiusFor(w.mass));
  }

  // 4. Cash-outs that survived the full countdown leave with their money.
  for (const w of world.worms.values()) {
    if (w.alive && w.exitStartTick >= 0 && isCoiled(w)) w.exitStartTick++; // the clock stops while coiled up
    if (w.alive && w.exitStartTick >= 0 && exitTicksLeft(world, w) === 0) {
      const payout = w.mass;
      w.alive = false;
      w.mass = 0;
      w.exitStartTick = -1;
      world.vault -= payout;
      world.paidOut += payout;
      world.events.push({ type: "exit", wormId: w.id, payout });
    }
  }

  topUpPellets(world);
}

const scratch: Pellet[] = [];
function eatNearby(world: World, w: Worm, head: Vec3, r: number): void {
  scratch.length = 0;
  world.pellets.query(head.x, head.y, head.z, r + CONFIG.pelletBaseRadius + r * CONFIG.eatReach, scratch);
  for (const p of scratch) {
    // Stops "free boosting": you can't immediately re-eat what your own boost dropped.
    if (p.ownerId === w.id && world.tick < p.lockedUntilTick) continue;
    world.pellets.remove(p.id);
    w.mass += p.value;
    world.events.push({ type: "eat", wormId: w.id, value: p.value, pos: { x: p.x, y: p.y, z: p.z } });
  }
}

/**
 * Boost burns your own money (you get shorter) in whole cents, dropped as 1¢ pellets
 * behind the tail. Stops at the minimum size.
 */
function applyBoostDrain(world: World, w: Worm, dt: number): void {
  w.dropAccumulator += CONFIG.boostDrainPerSec * dt;
  while (w.dropAccumulator >= CONFIG.boostDropChunk && w.mass - CONFIG.boostDropChunk >= CONFIG.minMass) {
    w.mass -= CONFIG.boostDropChunk;
    w.boostSpent += CONFIG.boostDropChunk;
    w.dropAccumulator -= CONFIG.boostDropChunk;
    const at = jitterOnSurface(world.rng, w.segments[w.segments.length - 1], 6);
    dropPellet(world, at, CONFIG.boostDropChunk, w.hue, w.id, world.tick + Math.round(CONFIG.selfPickupLockSec * CONFIG.tickRate));
  }
  if (w.mass - CONFIG.boostDropChunk < CONFIG.minMass) w.dropAccumulator = 0;
}

/** Kill a worm and spill all its mass as pellets spread evenly along its body (rule R6). */
export function kill(world: World, w: Worm, cause: DeathCause, killerId = 0): void {
  if (!w.alive) return;
  w.alive = false;
  const total = w.mass; // dropAccumulator is not money (boost is charged in whole cents)
  world.events.push({ type: "death", wormId: w.id, killerId, cause, mass: total, pos: { ...w.segments[0] } });

  const count = Math.max(1, Math.ceil(total / CONFIG.deathPelletValue - 1e-9));
  const spread = Math.min(CONFIG.deathSpillRadius, radiusFor(w.mass) * 1.2 + 8);
  let remaining = total;
  for (let k = 0; k < count && remaining > 1e-9; k++) {
    const value = Math.min(CONFIG.deathPelletValue, remaining);
    // Evenly along the body, head to tail.
    const seg = w.segments[Math.min(w.segments.length - 1, Math.floor(((k + 0.5) / count) * w.segments.length))];
    dropPellet(world, jitterOnSurface(world.rng, seg, spread), value, w.hue);
    remaining -= value;
  }
  w.mass = 0;
  w.dropAccumulator = 0;
  w.exitStartTick = -1;
}

/** Remove a dead worm and spawn a fresh one under the same id. */
export function respawn(world: World, id: number, mass: number = CONFIG.startMass): Worm {
  world.worms.delete(id);
  return spawnWorm(world, id, mass);
}

/** Remove a dead or exited worm's record without spilling anything. */
export function forgetWorm(world: World, id: number): void {
  const w = world.worms.get(id);
  if (w && !w.alive) world.worms.delete(id);
}

/** Remove a worm entirely (e.g. on disconnect), spilling its mass if it was alive. */
export function removeWorm(world: World, id: number): void {
  const w = world.worms.get(id);
  if (!w) return;
  kill(world, w, "disconnect");
  world.worms.delete(id);
}

export { holeAt };
