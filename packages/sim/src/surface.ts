import { CONFIG, INNER_RADIUS, MID_RADIUS, OUTER_RADIUS } from "./config";
import type { Hole } from "./planet";
import { add, cross, dot, len, normalize, scale, sub, type Vec3 } from "./vec3";

/**
 * The planet as ONE smooth walkable surface.
 *
 * The rock is a shell (INNER_RADIUS..OUTER_RADIUS) with openings cut through it and every edge
 * rounded off with radius LIP. `rockDistance` is its signed distance (0 on the surface), and its
 * gradient is "up". A worm just walks along that surface: over the lip, down the wall, round the
 * other lip and out, steering the whole way. There is no special case for crossing. The client
 * builds the visible crater rims from these same functions, so what you see is what you collide with.
 */

/** Rounding radius of the crater lips. */
export const LIP = 40;
/** No opening is narrower than this (radius): the fattest worm fits even on top of its own body, and so does the camera. */
export const MIN_HOLE = 90;
/** The lip eats this much into the solid ground around the original rim; the rest narrows the hole. */
const LIP_OUTSIDE = 22;
const HALF = (OUTER_RADIUS - INNER_RADIUS) / 2;
const N = 128;

/** An opening's shape: wall distance from its axis, measured along the outer surface, by angle. */
export interface HoleShape {
  e1: Vec3;
  e2: Vec3;
  /** Smoothed wall distance at N angles. */
  wall: Float64Array;
  /** The model's original (jagged) rim at the same angles. */
  rim: Float64Array;
  /** cos of the angle beyond which this opening has no effect. */
  cosReach: number;
}

/** Worked out once and kept on the opening itself (hidden from copies and JSON): this is asked for constantly. */
const SHAPE = Symbol("shape");
type Shaped = Hole & { [SHAPE]?: HoleShape };

export function holeShape(h: Hole): HoleShape {
  return (h as Shaped)[SHAPE] ?? makeShape(h);
}

function makeShape(h: Hole): HoleShape {
  const d = h.dir;
  const e1 = normalize(cross(d, Math.abs(d.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 }));
  const e2 = cross(d, e1);
  const rim = new Float64Array(N).fill(h.angle * OUTER_RADIUS);
  if (h.outer) {
    // The rim is a polygon around the axis: where does a ray at each angle leave it?
    const pts = h.outer.map((q) => {
      const c = dot(q, d);
      return [dot(q, e1) / c, dot(q, e2) / c];
    });
    for (let k = 0; k < N; k++) {
      const a = (k / N) * 2 * Math.PI;
      const cx = Math.cos(a);
      const cy = Math.sin(a);
      let best = 0;
      for (let i = 0; i < pts.length; i++) {
        const [ax, ay] = pts[i];
        const [bx, by] = pts[(i + 1) % pts.length];
        const det = cx * (by - ay) - cy * (bx - ax);
        if (Math.abs(det) < 1e-12) continue;
        const t = (ax * (by - ay) - ay * (bx - ax)) / det;
        const s = (ax * cy - ay * cx) / det;
        if (t > 0 && s >= -1e-9 && s <= 1 + 1e-9) best = Math.max(best, t);
      }
      rim[k] = Math.atan(best) * OUTER_RADIUS;
    }
  }
  let wall = rim.map((r) => Math.max(MIN_HOLE, r - (LIP - LIP_OUTSIDE)));
  if (h.outer)
    for (let pass = 0; pass < 10; pass++)
      wall = wall.map((r, i) => (r * 2 + wall[(i + N - 2) % N] + wall[(i + 2) % N]) / 4);
  const shape: HoleShape = { e1, e2, wall, rim, cosReach: Math.cos((Math.max(...wall) + LIP + 1) / OUTER_RADIUS) };
  Object.defineProperty(h, SHAPE, { value: shape });
  return shape;
}

/** Smooth periodic lookup (Catmull-Rom); returns [value, d/dangle]. */
function lookup(table: Float64Array, a: number): [number, number] {
  const u = ((a / (2 * Math.PI)) % 1 + 1) % 1 * N;
  const i = Math.floor(u);
  const t = u - i;
  const p0 = table[(i + N - 1) % N];
  const p1 = table[i % N];
  const p2 = table[(i + 1) % N];
  const p3 = table[(i + 2) % N];
  const a1 = (p2 - p0) / 2;
  const a2 = p0 - 2.5 * p1 + 2 * p2 - p3 / 2;
  const a3 = (3 * (p1 - p2) + p3 - p0) / 2;
  return [p1 + t * (a1 + t * (a2 + t * a3)), ((a1 + t * (2 * a2 + 3 * t * a3)) * N) / (2 * Math.PI)];
}

/** Where direction n is relative to an opening: distance from its axis and angle around it. */
export function holeCoords(h: Hole, n: Vec3): { dist: number; angle: number } {
  const s = holeShape(h);
  return { dist: Math.acos(Math.max(-1, Math.min(1, dot(n, h.dir)))) * OUTER_RADIUS, angle: Math.atan2(dot(n, s.e2), dot(n, s.e1)) };
}

/** The unit direction at a distance from an opening's axis, at an angle around it. */
export function holePoint(h: Hole, dist: number, angle: number): Vec3 {
  const s = holeShape(h);
  const t = dist / OUTER_RADIUS;
  return add(scale(h.dir, Math.cos(t)), add(scale(s.e1, Math.sin(t) * Math.cos(angle)), scale(s.e2, Math.sin(t) * Math.sin(angle))));
}

export const wallAt = (h: Hole, angle: number) => lookup(holeShape(h).wall, angle)[0];
export const rimAt = (h: Hole, angle: number) => lookup(holeShape(h).rim, angle)[0];

/** The opening whose lip, wall or gap a direction falls in (plus `margin` units around it), or −1. */
export function craterAt(holes: Hole[], n: Vec3, margin = 0): number {
  for (let i = 0; i < holes.length; i++) {
    const h = holes[i];
    const c = dot(n, h.dir);
    const { cosReach } = holeShape(h);
    if (c < cosReach && (margin === 0 || Math.acos(Math.min(1, c)) - Math.acos(cosReach) > margin / OUTER_RADIUS)) continue;
    const { dist, angle } = holeCoords(h, n);
    if (dist < wallAt(h, angle) + LIP + margin) return i;
  }
  return -1;
}

/** Signed distance to the rounded rock (negative inside it) and its gradient. */
export function rockDistance(holes: Hole[], p: Vec3): { d: number; g: Vec3 } {
  const r = len(p) || 1;
  const n = scale(p, 1 / r);
  const sign = r >= MID_RADIUS ? 1 : -1;
  const shell = Math.abs(r - MID_RADIUS) - HALF;
  const gShell = scale(n, sign);
  for (const h of holes) {
    const c = dot(n, h.dir);
    const s = holeShape(h);
    if (c < s.cosReach) continue;
    const theta = Math.acos(Math.min(1, c));
    const angle = Math.atan2(dot(n, s.e2), dot(n, s.e1));
    const [R, dR] = lookup(s.wall, angle);
    const side = R - theta * OUTER_RADIUS; // > 0 in the gap, < 0 in the rock around it
    const x = shell + LIP;
    const y = side + LIP;
    if (y <= 0) continue;
    const sin = Math.max(1e-6, Math.sin(theta));
    // Unit directions away from the axis, and around it.
    const out = normalize(sub(scale(n, c), h.dir));
    const around = cross(h.dir, out);
    const gSide = add(scale(out, -OUTER_RADIUS / r), scale(around, dR / (r * sin)));
    if (x <= 0) return { d: side, g: gSide };
    const q = Math.hypot(x, y);
    return { d: q - LIP, g: scale(add(scale(gShell, x), scale(gSide, y)), 1 / q) };
  }
  return { d: shell, g: gShell };
}

/** "Up" at a surface point: straight out of the rock. */
export function surfaceUp(holes: Hole[], p: Vec3): Vec3 {
  return normalize(rockDistance(holes, p).g);
}

/** The nearest surface point (for a point already close to it). */
export function toSurface(holes: Hole[], p: Vec3): Vec3 {
  for (let k = 0; k < 8; k++) {
    const { d, g } = rockDistance(holes, p);
    if (Math.abs(d) < 1e-9) break;
    p = sub(p, scale(g, d / dot(g, g)));
  }
  return p;
}

/** Re-expresses a direction that was tangent at up `from` in the frame of up `to` (shortest rotation). */
export function carry(v: Vec3, from: Vec3, to: Vec3): Vec3 {
  const c = dot(from, to);
  if (c > 0.999999 || c < -0.999) return v;
  const axis = cross(from, to);
  return add(add(scale(v, c), cross(axis, v)), scale(axis, dot(axis, v) / (1 + c)));
}

const STEP = 5;

/** Walks `dist` along the surface from p, heading h (a unit tangent). */
export function walk(holes: Hole[], p: Vec3, h: Vec3, dist: number): { p: Vec3; h: Vec3 } {
  const steps = Math.max(1, Math.ceil(dist / STEP));
  const ds = dist / steps;
  let up = surfaceUp(holes, p);
  for (let i = 0; i < steps; i++) {
    p = toSurface(holes, add(p, scale(h, ds)));
    const next = surfaceUp(holes, p);
    h = carry(h, up, next);
    h = normalize(sub(h, scale(next, dot(h, next))));
    up = next;
  }
  return { p, h };
}

/** Rotates tangent h about up by `a` radians. */
export function turnHeading(h: Vec3, up: Vec3, a: number): Vec3 {
  return normalize(add(scale(h, Math.cos(a)), scale(cross(up, h), Math.sin(a))));
}

/** The turn (radians, at most ±maxTurn) that steers heading h toward direction `want`. */
export function steerTurn(h: Vec3, up: Vec3, want: Vec3, maxTurn: number): number {
  const t = sub(want, scale(up, dot(want, up)));
  if (len(t) < 0.05 * len(want)) return 0; // pointing straight into or out of the ground: no opinion
  const diff = Math.atan2(dot(cross(h, t), up), dot(h, t));
  return Math.max(-maxTurn, Math.min(maxTurn, diff));
}

/** How strongly a crater bends your aim toward straight through it (relative to your own steering). */
const GUIDE = 1.6;

/**
 * Bends the direction a worm wants to go so that inside a crater it runs cleanly along the wall:
 * straight through if it is heading in, straight back out if it is heading out. Without this, going
 * in at an angle curls you round the wall and out of the top, like a marble in a funnel.
 * Does nothing on flat ground, and builds up as the ground tilts.
 */
export function guide(holes: Hole[], p: Vec3, up: Vec3, want: Vec3): Vec3 {
  const n = normalize(p);
  const i = craterAt(holes, n);
  if (i < 0) return want;
  const tilt = Math.sqrt(Math.max(0, 1 - dot(up, n) ** 2));
  const around = cross(holes[i].dir, n);
  // Along the crater's profile, toward the nearer way out.
  const flip = dot(cross(around, up), n) * (len(p) - MID_RADIUS) >= 0 ? 1 : -1;
  const along = scale(normalize(cross(around, up)), flip);
  const w = normalize(want);
  // Running exactly sideways counts as leaving, so a worm grazing the lip can't circle it forever.
  return add(w, scale(along, GUIDE * tilt * (dot(w, along) >= -0.15 ? 1 : -1)));
}

/** How much tighter than usual a worm can turn here: CONFIG.craterTurn in a crater, easing to 1 on open ground. */
function craterTurn(holes: Hole[], p: Vec3): number {
  const n = normalize(p);
  const i = craterAt(holes, n, CONFIG.craterTurnReach);
  if (i < 0) return 1;
  const { dist, angle } = holeCoords(holes[i], n);
  const outside = Math.max(0, dist - wallAt(holes[i], angle) - LIP);
  return 1 + (CONFIG.craterTurn - 1) * Math.max(0, 1 - outside / CONFIG.craterTurnReach);
}

/**
 * steerTurn, but with room to swerve around craters: sharp, deliberate turns there get up to
 * CONFIG.craterTurn times the usual rate. Small corrections don't, so holding straight stays steady.
 */
export function steerNearCrater(holes: Hole[], p: Vec3, h: Vec3, up: Vec3, want: Vec3, maxTurn: number): number {
  const all = steerTurn(h, up, want, Math.PI);
  const sharp = Math.max(0, Math.min(1, (Math.abs(all) - 0.3) / 0.5));
  if (Math.abs(all) <= maxTurn || !sharp) return steerTurn(h, up, want, maxTurn);
  return steerTurn(h, up, want, maxTurn * (1 + (craterTurn(holes, p) - 1) * sharp));
}
