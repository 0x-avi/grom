import { CONFIG, INNER_RADIUS, MID_RADIUS, OUTER_RADIUS } from "./config";
import type { Rng } from "./rng";
import { add, cross, dot, len, normalize, scale, sub, type Vec3 } from "./vec3";

/** A tunnel through the shell, centred on unit direction `dir`, with angular radius `angle`. */
export interface Hole {
  dir: Vec3;
  angle: number;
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

/** Index of the hole containing unit direction `n`, or −1. */
export function holeAt(holes: Hole[], n: Vec3): number {
  for (let i = 0; i < holes.length; i++) {
    if (dot(n, holes[i].dir) > Math.cos(holes[i].angle)) return i;
  }
  return -1;
}

/** If p is over a hole, slide it (along the surface) just outside the rim. Keeps its radius. */
export function pushOutOfHoles(holes: Hole[], p: Vec3): Vec3 {
  const r = len(p);
  let n = normalize(p);
  for (let pass = 0; pass < 2; pass++) {
    const i = holeAt(holes, n);
    if (i < 0) break;
    const h = holes[i];
    // Direction from hole centre toward n, on the tangent plane at the hole centre.
    let away = sub(n, scale(h.dir, dot(n, h.dir)));
    if (len(away) < 1e-6) away = cross(h.dir, Math.abs(h.dir.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 });
    away = normalize(away);
    const a = h.angle * 1.15;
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
