import { CONFIG, INNER_RADIUS, MID_RADIUS, OUTER_RADIUS } from "./config";
import type { Rng } from "./rng";
import { craterAt, holeCoords, holePoint, LIP, wallAt } from "./surface";
import { dot, len, normalize, scale, type Vec3 } from "./vec3";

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

/** Index of the opening (its gap or rounded lip) that unit direction `n` falls in, or −1. */
export function holeAt(holes: Hole[], n: Vec3): number {
  return craterAt(holes, n);
}

/** If p is over an opening or its lip, slide it along the surface to flat ground. Keeps its radius. */
export function pushOutOfHoles(holes: Hole[], p: Vec3): Vec3 {
  const r = len(p);
  let n = normalize(p);
  for (let pass = 0; pass < 3; pass++) {
    const i = craterAt(holes, n, 4);
    if (i < 0) break;
    const { angle } = holeCoords(holes[i], n);
    n = holePoint(holes[i], wallAt(holes[i], angle) + LIP + 14, angle);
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
