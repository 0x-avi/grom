import { CONFIG, INNER_RADIUS, MID_RADIUS, OUTER_RADIUS } from "./config";
import type { Rng } from "./rng";
import { add, cross, dot, len, normalize, scale, sub, type Vec3 } from "./vec3";

/**
 * A tunnel through the shell, centred on unit direction `dir`. `angle` is its angular radius
 * (for a circular hole) or a bound on its rims. When `outer`/`inner` rim polygons are given
 * (unit directions, in order), they are the exact opening on each surface.
 */
export interface Hole {
  dir: Vec3;
  angle: number;
  outer?: Vec3[];
  inner?: Vec3[];
}

export type Side = 1 | -1; // 1 = outer surface, −1 = inner surface

/** Which surface a point belongs to (tunnel points go to the nearer one). */
export function sideOf(p: Vec3): Side {
  return len(p) >= MID_RADIUS ? 1 : -1;
}

export function surfaceRadius(side: Side): number {
  return side === 1 ? OUTER_RADIUS : INNER_RADIUS;
}

/** Snap a point onto the nearer of the two surfaces (in place). */
export function snapToSurface(p: Vec3): Vec3 {
  const r = surfaceRadius(sideOf(p));
  const l = len(p) || 1;
  p.x = (p.x / l) * r;
  p.y = (p.y / l) * r;
  p.z = (p.z / l) * r;
  return p;
}

/** "Up" for a creature standing at p: away from the centre outside, toward it inside. */
export function upAt(p: Vec3): Vec3 {
  return scale(normalize(p), sideOf(p));
}

/** Is unit direction n inside the rim polygon? (Gnomonic projection onto the plane at the hole centre.) */
function insideRim(h: Hole, rim: Vec3[], n: Vec3): boolean {
  const d = h.dir;
  const e1 = normalize(cross(d, Math.abs(d.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 }));
  const e2 = cross(d, e1);
  const nd = dot(n, d);
  const px = dot(n, e1) / nd;
  const py = dot(n, e2) / nd;
  let inside = false;
  for (let i = 0, j = rim.length - 1; i < rim.length; j = i++) {
    const a = rim[i];
    const b = rim[j];
    const ad = dot(a, d);
    const bd = dot(b, d);
    const ax = dot(a, e1) / ad;
    const ay = dot(a, e2) / ad;
    const bx = dot(b, e1) / bd;
    const by = dot(b, e2) / bd;
    if (ay > py !== by > py && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

/**
 * Index of the hole containing unit direction `n`, or −1. With rim polygons, `side` picks the
 * surface's rim (outer or inner); without a side, either rim counts.
 */
export function holeAt(holes: Hole[], n: Vec3, side?: Side): number {
  for (let i = 0; i < holes.length; i++) {
    const h = holes[i];
    if (dot(n, h.dir) <= Math.cos(h.angle)) continue;
    if (!h.outer || !h.inner) return i;
    if (side !== -1 && insideRim(h, h.outer, n)) return i;
    if (side !== 1 && insideRim(h, h.inner, n)) return i;
  }
  return -1;
}

/** If p is over a hole, slide it (along the surface) just outside the rim. Keeps its radius. */
export function pushOutOfHoles(holes: Hole[], p: Vec3): Vec3 {
  const r = len(p);
  const side = sideOf(p);
  let n = normalize(p);
  for (let pass = 0; pass < 3; pass++) {
    const i = holeAt(holes, n, side);
    if (i < 0) break;
    const h = holes[i];
    // Direction from hole centre toward n, on the tangent plane at the hole centre.
    let away = sub(n, scale(h.dir, dot(n, h.dir)));
    if (len(away) < 1e-6) away = cross(h.dir, Math.abs(h.dir.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 });
    away = normalize(away);
    if (!h.outer) {
      const a = h.angle * 1.15;
      n = normalize(add(scale(h.dir, Math.cos(a)), scale(away, Math.sin(a))));
      continue;
    }
    // Irregular rim: walk outward from the centre along `away` until clear of it, plus a margin.
    let a = Math.acos(Math.max(-1, Math.min(1, dot(n, h.dir))));
    const step = 0.004;
    while (a < h.angle + 0.05) {
      a += step;
      const m = normalize(add(scale(h.dir, Math.cos(a)), scale(away, Math.sin(a))));
      if (holeAt([h], m, side) < 0) {
        a += 0.02; // keep pellets off the very lip
        break;
      }
    }
    n = normalize(add(scale(h.dir, Math.cos(a)), scale(away, Math.sin(a))));
  }
  return scale(n, r);
}

/** Random, well-separated holes. */
export function generateHoles(rng: Rng, count = CONFIG.holeCount): Hole[] {
  const angle = CONFIG.holeRadius / OUTER_RADIUS;
  const holes: Hole[] = [];
  let tries = 0;
  while (holes.length < count && tries++ < 2000) {
    const z = rng.range(-1, 1);
    const phi = rng.range(0, Math.PI * 2);
    const s = Math.sqrt(1 - z * z);
    const dir = { x: s * Math.cos(phi), y: z, z: s * Math.sin(phi) };
    if (holes.every((h) => dot(h.dir, dir) < Math.cos(angle * 5))) holes.push({ dir, angle });
  }
  return holes;
}
