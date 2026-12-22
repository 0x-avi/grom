import { ASHFALL_HOLES, INNER_RADIUS, MID_RADIUS, OUTER_RADIUS, craterAt, type Vec3 } from "@worm/sim";

/**
 * How far the visible rock sits above or below the game's surface, per direction. The game walks on
 * smooth spheres joined by craters; the model's crust has ridges and dips. This only moves what's
 * drawn, so worms and pellets rest on the rock. Craters are drawn exactly, so there it is zero.
 */
const W = 512;
const H = 256;
const outer = new Float32Array(W * H);
const inner = new Float32Array(W * H);

/** Records a surface mesh's height (triangle soup, game units) for each direction of the grid. */
export function bakeGround(pos: Float32Array, base: number) {
  const grid = base === OUTER_RADIUS ? outer : inner;
  const colOf = (lon: number) => ((lon + Math.PI) / (2 * Math.PI)) * W - 0.5;
  const rowOf = (lat: number) => (0.5 - lat / Math.PI) * H - 0.5;
  for (let t = 0; t < pos.length; t += 9) {
    const v = [0, 3, 6].map((k) => [pos[t + k], pos[t + k + 1], pos[t + k + 2]]);
    const lat = v.map(([x, y, z]) => Math.asin(y / Math.hypot(x, y, z)));
    const lon = v.map(([x, , z]) => Math.atan2(z, x));
    if (Math.max(...lon) - Math.min(...lon) > Math.PI) for (let k = 0; k < 3; k++) if (lon[k] < 0) lon[k] += 2 * Math.PI;
    const nearPole = Math.max(...lat.map(Math.abs)) > 1.35;
    const c0 = nearPole ? 0 : Math.floor(Math.min(...lon.map(colOf))) - 1;
    const c1 = nearPole ? W - 1 : Math.ceil(Math.max(...lon.map(colOf))) + 1;
    // Great-circle edges bulge poleward of their corners.
    const r0 = Math.max(0, Math.floor(rowOf(Math.max(...lat))) - 3);
    const r1 = Math.min(H - 1, Math.ceil(rowOf(Math.min(...lat))) + 3);
    // Plane and edge tests for a ray from the centre.
    const [a, b, c] = v;
    const cross = (p: number[], q: number[]) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
    const n = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
    const plane = n[0] * a[0] + n[1] * a[1] + n[2] * a[2];
    const edges = [cross(a, b), cross(b, c), cross(c, a)];
    for (let row = r0; row <= r1; row++) {
      const la = (0.5 - (row + 0.5) / H) * Math.PI;
      for (let col = c0; col <= c1; col++) {
        const lo = -Math.PI + ((col + 0.5) / W) * 2 * Math.PI;
        const x = Math.cos(la) * Math.cos(lo);
        const y = Math.sin(la);
        const z = Math.cos(la) * Math.sin(lo);
        const s = edges.map((e) => e[0] * x + e[1] * y + e[2] * z);
        if (!(s[0] >= 0 && s[1] >= 0 && s[2] >= 0) && !(s[0] <= 0 && s[1] <= 0 && s[2] <= 0)) continue;
        const r = plane / (n[0] * x + n[1] * y + n[2] * z);
        if (r > 0) grid[row * W + ((col % W) + W) % W] = r - base;
      }
    }
  }
}

function sample(grid: Float32Array, x: number, y: number, z: number): number {
  const u = ((Math.atan2(z, x) + Math.PI) / (2 * Math.PI)) * W - 0.5;
  const v = (0.5 - Math.asin(Math.max(-1, Math.min(1, y))) / Math.PI) * H - 0.5;
  const x0 = Math.floor(u);
  const y0 = Math.floor(v);
  const fu = u - x0;
  const fv = v - y0;
  const at = (i: number, j: number) => grid[Math.min(H - 1, Math.max(0, j)) * W + (((i % W) + W) % W)];
  return (at(x0, y0) * (1 - fu) + at(x0 + 1, y0) * fu) * (1 - fv) + (at(x0, y0 + 1) * (1 - fu) + at(x0 + 1, y0 + 1) * fu) * fv;
}

/** Moves a game position onto the visible rock. */
export function toGround(p: Vec3, out: { x: number; y: number; z: number }) {
  const r = Math.hypot(p.x, p.y, p.z) || 1;
  const n = { x: p.x / r, y: p.y / r, z: p.z / r };
  const outside = r >= MID_RADIUS;
  let k = 1;
  if (Math.abs(r - (outside ? OUTER_RADIUS : INNER_RADIUS)) < 0.5 && craterAt(ASHFALL_HOLES, n) < 0)
    k = (r + sample(outside ? outer : inner, n.x, n.y, n.z)) / r;
  out.x = p.x * k;
  out.y = p.y * k;
  out.z = p.z * k;
  return out;
}
