import { CONFIG, INNER_RADIUS, OUTER_RADIUS } from "./config";
import { holeAt, sideOf, surfaceRadius, type Hole } from "./planet";
import { add, cross, dot, len, normalize, scale, tangent, type Vec3 } from "./vec3";

export interface WormInput {
  /**
   * Desired travel direction as a world-space vector (projected onto the surface at the head),
   * or null to keep going straight. The client converts screen-space WASD into this.
   */
  targetDir: Vec3 | null;
  boost: boolean;
  /**
   * The surface the player's camera was on when this input was made. Right after a crossing the
   * camera and the server disagree for a moment; such an input is mirrored into the new frame.
   */
  side?: 1 | -1;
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
  /** Hole the head just came through; it can't use it again until it has left it. −1 = none. */
  holeLock: number;
  /** Heading just before the last crossing (its frame for mirroring stale inputs), and seconds since. */
  crossHeading: Vec3 | null;
  crossAge: number;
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

/** Unit surface "up" at the head (outward on the outer surface, inward on the inner). */
export function headUp(w: Worm): Vec3 {
  return scale(normalize(w.segments[0]), sideOf(w.segments[0]));
}

/** @deprecated use headUp; kept for callers that only need the radial direction. */
export function headNormal(w: Worm): Vec3 {
  return normalize(w.segments[0]);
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
export function createWorm(id: number, pos: Vec3, heading: Vec3, mass: number, hue: number, radius = OUTER_RADIUS): Worm {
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
    holeLock: -1,
    crossHeading: null,
    crossAge: 99,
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
 * Steer, move the head along its surface (diving through holes), then lay the body along the trail.
 * Returns true if the head switched surface this tick.
 */
export function moveWorm(w: Worm, dt: number, holes: Hole[] = []): boolean {
  const head = w.trail[0];
  const up = headUp(w);

  w.crossAge += dt;
  let steer = w.input.targetDir;
  if (steer && w.input.side && w.input.side !== sideOf(head)) {
    // The input was made in the other surface's camera frame: around a crossing, the camera's
    // forward flips while its right stays. Mirror the forward part so a held key keeps its meaning.
    const ref = w.crossHeading && w.crossAge < 1.5 ? w.crossHeading : w.heading;
    steer = add(steer, scale(ref, -2 * dot(steer, ref)));
  }
  if (steer) {
    const t = tangent(steer, up);
    // Signed angle from heading to target around the surface up.
    const diff = Math.atan2(dot(cross(w.heading, t), up), dot(w.heading, t));
    const maxTurn = turnRateFor(w.mass) * dt;
    const a = Math.max(-maxTurn, Math.min(maxTurn, diff));
    // Rotate heading about up (heading ⟂ up): h' = h cos a + (up × h) sin a
    w.heading = tangent(add(scale(w.heading, Math.cos(a)), scale(cross(up, w.heading), Math.sin(a))), up);
  }

  w.boosting = w.input.boost && canBoost(w);
  const speed = w.boosting ? CONFIG.boostSpeed : CONFIG.baseSpeed;

  const moved = geodesicStep(head, w.heading, speed * dt);
  let newHead = moved.p;
  w.heading = moved.h;

  // Holes: walking into one takes you over the lip onto the other surface, now heading
  // away from the hole (like walking off the edge of a sheet onto its underside).
  let switched = false;
  const hole = holeAt(holes, normalize(newHead), sideOf(newHead));
  if (hole < 0) {
    w.holeLock = -1;
  } else if (hole !== w.holeLock) {
    const toSide = sideOf(newHead) === 1 ? -1 : 1;
    newHead = scale(normalize(newHead), surfaceRadius(toSide));
    w.crossHeading = w.heading;
    w.crossAge = 0;
    w.heading = scale(w.heading, -1);
    w.holeLock = hole;
    switched = true;
  }

  w.trail.unshift(newHead);

  // Grow smoothly (tail keeps moving); shrink immediately.
  const target = lengthFor(w.mass);
  if (target > w.bodyLength) w.bodyLength = Math.min(target, w.bodyLength + CONFIG.baseSpeed * CONFIG.growRateFactor * dt);
  else w.bodyLength = target;

  layoutSegments(w);
  return switched;
}

export { INNER_RADIUS, OUTER_RADIUS };
