import { CONFIG, INNER_RADIUS, OUTER_RADIUS } from "./config";
import { sideOf, type Hole } from "./planet";
import { carry, craterAt, guide, steerNearCrater, surfaceUp, turnHeading, walk } from "./surface";
import { add, cross, dot, len, normalize, scale, tangent, type Vec3 } from "./vec3";

export interface WormInput {
  /**
   * Desired travel direction as a world-space vector (projected onto the surface at the head),
   * or null to keep going straight. The client converts screen-space WASD into this.
   */
  targetDir: Vec3 | null;
  boost: boolean;
  /**
   * The surface "up" `targetDir` was aimed on. Rounding a crater lip, the head's up can have moved
   * on by the time the input arrives; the direction is carried over so a held key keeps its meaning.
   */
  up?: Vec3;
}

export interface Worm {
  id: number;
  alive: boolean;
  /**
   * Body segments, head first. Derived every tick from `trail`, so the body follows
   * exactly where the head has been (loops coil up instead of cutting corners).
   */
  segments: Vec3[];
  /** Where the head has been, newest first (trail[0] is the head). Points lie on a surface. */
  trail: Vec3[];
  /** Current body length along the trail. Eases toward lengthFor(mass) when growing. */
  bodyLength: number;
  /** Unit tangent at the head: the direction of travel. */
  heading: Vec3;
  mass: number;
  /** Mass the worm entered the map with (money stake later). */
  startingMass: number;
  /** Total mass burned by boosting this life (stat only). */
  boostSpent: number;
  boosting: boolean;
  /** Fractional boost drain not yet charged (money moves in whole cents). Not money. */
  dropAccumulator: number;
  /** Tick the cash-out started, or −1. Survive CONFIG.exitSeconds to withdraw. */
  exitStartTick: number;
  /** Unit surface up at the head. */
  up: Vec3;
  /** The surface the head was last fully on: 1 outer, −1 inner (unchanged while in a crater). */
  side: 1 | -1;
  inCrater: boolean;
  input: WormInput;
  hue: number;
}

export function radiusFor(mass: number): number {
  return Math.min(CONFIG.maxRadius, CONFIG.baseRadius + CONFIG.radiusPerSqrtMass * Math.sqrt(mass));
}

export function segmentCountFor(mass: number): number {
  return Math.min(CONFIG.maxSegments, Math.round(CONFIG.baseSegments + mass / CONFIG.massPerSegment));
}

export function spacingFor(mass: number): number {
  return radiusFor(mass) * CONFIG.spacingFactor;
}

/** Target body length (along the trail) for a given mass. */
export function lengthFor(mass: number): number {
  return (segmentCountFor(mass) - 1) * spacingFor(mass);
}

/** Body thickness along the worm (1 at the head, tapering to 0.65 at the tail). Renderer and collisions share it. */
export function segmentTaper(i: number, count: number): number {
  return i === 0 ? 1.08 : 1 - Math.min(0.35, (i / Math.max(1, count)) * 0.35);
}

export function turnRateFor(mass: number): number {
  // Smoothly slows from turnRateMax toward turnRateMin as the worm grows.
  const t = Math.min(1, Math.sqrt(mass) / 40);
  return CONFIG.turnRateMax + (CONFIG.turnRateMin - CONFIG.turnRateMax) * t;
}

export function canBoost(w: Worm): boolean {
  return w.mass > CONFIG.minMass;
}

/** Unit surface "up" at the head (outward on the outer surface, inward on the inner, off the wall in a crater). */
export function headUp(w: Worm): Vec3 {
  return w.up;
}

/**
 * Move a point and its tangent along the great circle it is heading on.
 * `arc` is the distance along the surface; the radius is the point's own.
 */
function geodesicStep(p: Vec3, h: Vec3, arc: number): { p: Vec3; h: Vec3 } {
  const R = len(p);
  const n = normalize(p);
  const a = arc / R;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const np = normalize(add(scale(n, c), scale(h, s)));
  const nh = tangent(add(scale(h, c), scale(n, -s)), np);
  return { p: scale(np, R), h: nh };
}

/** Lay out a fresh worm on the outer surface at unit `pos`, facing `heading`, trailing behind. */
export function createWorm(id: number, pos: Vec3, heading: Vec3, mass: number, hue: number, radius: number = OUTER_RADIUS): Worm {
  const n = normalize(pos);
  const h = tangent(heading, n);
  const length = lengthFor(mass);
  const stepLen = CONFIG.baseSpeed / CONFIG.tickRate;
  const trail: Vec3[] = [];
  let cur = { p: scale(n, radius), h: scale(h, -1) };
  for (let d = 0; d <= length + stepLen * 2; d += stepLen) {
    trail.push(cur.p);
    cur = geodesicStep(cur.p, cur.h, stepLen);
  }
  const w: Worm = {
    id,
    alive: true,
    segments: [],
    trail,
    bodyLength: length,
    heading: h,
    mass,
    startingMass: mass,
    boostSpent: 0,
    boosting: false,
    dropAccumulator: 0,
    exitStartTick: -1,
    up: scale(normalize(pos), radius >= OUTER_RADIUS ? 1 : -1),
    side: radius >= OUTER_RADIUS ? 1 : -1,
    inCrater: false,
    input: { targetDir: null, boost: false },
    hue,
  };
  layoutSegments(w);
  return w;
}

/** Point at fraction t between a and b, with the radius interpolated too (handles tunnel drops). */
function lerpPoint(a: Vec3, b: Vec3, t: number): Vec3 {
  const x = a.x + (b.x - a.x) * t;
  const y = a.y + (b.y - a.y) * t;
  const z = a.z + (b.z - a.z) * t;
  const ra = len(a);
  const rb = len(b);
  const r = ra + (rb - ra) * t;
  const l = Math.hypot(x, y, z) || 1;
  return { x: (x / l) * r, y: (y / l) * r, z: (z / l) * r };
}

/** Place segments at fixed spacing along the trail, then drop trail history we no longer need. */
export function layoutSegments(w: Worm): void {
  const spacing = spacingFor(w.mass);
  const count = Math.max(2, Math.floor(w.bodyLength / spacing) + 1);
  const trail = w.trail;
  const segs: Vec3[] = [trail[0]];
  let walked = 0;
  let next = spacing;
  let i = 0;
  for (; i < trail.length - 1 && segs.length < count; i++) {
    const a = trail[i];
    const b = trail[i + 1];
    const d = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    while (d > 0 && walked + d >= next && segs.length < count) {
      segs.push(lerpPoint(a, b, (next - walked) / d));
      next += spacing;
    }
    walked += d;
  }
  // Trail too short (only right after a big instant growth): stack the rest on the oldest point.
  while (segs.length < count) segs.push({ ...trail[trail.length - 1] });
  w.segments = segs;
  // Keep a little history beyond the tail so growth has somewhere to extend into.
  const keep = Math.min(trail.length, i + 2 + Math.ceil(lengthFor(w.mass) / 4));
  if (trail.length > keep + 32) trail.length = keep;
}

/**
 * Steer, move the head along the surface (through craters too), then lay the body along the trail.
 * Returns true if the head came out on the other surface this tick.
 */
export function moveWorm(w: Worm, dt: number, holes: Hole[] = []): boolean {
  const { targetDir, up: aimedUp } = w.input;
  const aim = !targetDir ? w.heading : aimedUp ? carry(targetDir, aimedUp, w.up) : targetDir;
  const want = guide(holes, w.trail[0], w.up, aim);
  if (want !== w.heading) w.heading = turnHeading(w.heading, w.up, steerNearCrater(holes, w.trail[0], w.heading, w.up, want, turnRateFor(w.mass) * dt));
  w.boosting = w.input.boost && canBoost(w);
  const speed = w.boosting ? CONFIG.boostSpeed : CONFIG.baseSpeed;
  const moved = walk(holes, w.trail[0], w.heading, speed * dt);
  const newHead = moved.p;
  w.heading = moved.h;
  w.up = surfaceUp(holes, newHead);

  const inCrater = craterAt(holes, normalize(newHead)) >= 0;
  let switched = false;
  if (!inCrater) {
    const side = sideOf(newHead);
    switched = side !== w.side;
    w.side = side;
  }
  w.inCrater = inCrater;

  w.trail.unshift(newHead);

  // Grow smoothly (tail keeps moving); shrink immediately.
  const target = lengthFor(w.mass);
  if (target > w.bodyLength) w.bodyLength = Math.min(target, w.bodyLength + CONFIG.baseSpeed * CONFIG.growRateFactor * dt);
  else w.bodyLength = target;

  layoutSegments(w);
  return switched;
}

/**
 * Is the worm hiding in a ring of its own body? True when the last stretch of its body never gets
 * far from the head: it has gone all the way round and is lapping itself. (A quarter of its length,
 * where a full ring reaches a third, so doubling back through a crater doesn't count.)
 */
export function isCoiled(w: Worm): boolean {
  const reach = Math.min(w.bodyLength, CONFIG.coilWindow);
  const far = reach / 4;
  const [head] = w.trail;
  let walked = 0;
  for (let i = 1; i < w.trail.length && walked < reach; i++) {
    const a = w.trail[i - 1];
    const b = w.trail[i];
    walked += Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    if (Math.hypot(b.x - head.x, b.y - head.y, b.z - head.z) > far) return false;
  }
  return true;
}

export { INNER_RADIUS, OUTER_RADIUS };
