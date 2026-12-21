import { ASHFALL_SCALE, INNER_RADIUS, OUTER_RADIUS, type Vec3 } from "@worm/sim";

/**
 * The real height of the Ashfall crust and interior in every direction, baked from the model by
 * scripts/bake-ashfall.py. The game itself walks on perfect spheres (OUTER_RADIUS / INNER_RADIUS);
 * this only moves what's drawn onto the actual rock, so worms and pellets sit in craters and on
 * ridges instead of floating or sinking up to ~50 units.
 */
let W = 0;
let H = 0;
let outer: Uint16Array | null = null;
let inner: Uint16Array | null = null;
const UNIT = ASHFALL_SCALE / 2000; // stored as model units × 2000

export function loadGround(): Promise<void> {
  return fetch(`${import.meta.env.BASE_URL}models/ashfall-ground.bin`)
    .then((r) => r.arrayBuffer())
    .then((buf) => {
      const head = new DataView(buf);
      if (String.fromCharCode(head.getUint8(0), head.getUint8(1), head.getUint8(2), head.getUint8(3)) !== "ASHG") throw new Error("bad ground file");
      W = head.getUint16(4, true);
      H = head.getUint16(6, true);
      outer = new Uint16Array(buf, 8, W * H);
      inner = new Uint16Array(buf, 8 + W * H * 2, W * H);
    });
}

/** Ground radius at unit direction (x, y, z) on one surface; `fallback` where unknown (an opening). */
function sample(grid: Uint16Array, x: number, y: number, z: number, fallback: number): number {
  const lat = Math.asin(Math.max(-1, Math.min(1, y)));
  const lon = Math.atan2(z, x);
  const u = ((lon + Math.PI) / (2 * Math.PI)) * W - 0.5;
  const v = (0.5 - lat / Math.PI) * H - 0.5;
  const x0 = Math.floor(u);
  const y0 = Math.floor(v);
  const fu = u - x0;
  const fv = v - y0;
  let sum = 0;
  let wsum = 0;
  for (let j = 0; j < 2; j++) {
    const row = Math.min(H - 1, Math.max(0, y0 + j));
    for (let i = 0; i < 2; i++) {
      const col = (((x0 + i) % W) + W) % W;
      const g = grid[row * W + col];
      if (!g) continue; // an opening: no rock to stand on
      const w = (i ? fu : 1 - fu) * (j ? fv : 1 - fv);
      sum += g * w;
      wsum += w;
    }
  }
  return wsum > 1e-6 ? (sum / wsum) * UNIT : fallback;
}

/**
 * Moves a game position onto the real ground: points on the outer or inner sphere are pushed to
 * the rock's actual radius there. Points in a tunnel (between the spheres) are left alone.
 */
export function toGround(p: Vec3, out: { x: number; y: number; z: number }) {
  const r = Math.hypot(p.x, p.y, p.z) || 1;
  let g = r;
  if (outer && inner) {
    const x = p.x / r;
    const y = p.y / r;
    const z = p.z / r;
    if (Math.abs(r - OUTER_RADIUS) < 2) g = sample(outer, x, y, z, r);
    else if (Math.abs(r - INNER_RADIUS) < 2) g = sample(inner, x, y, z, r);
  }
  const k = g / r;
  out.x = p.x * k;
  out.y = p.y * k;
  out.z = p.z * k;
  return out;
}
