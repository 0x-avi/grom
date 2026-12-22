import { ASHFALL_HOLES, INNER_RADIUS, LIP, MID_RADIUS, OUTER_RADIUS, craterAt, dot, holeCoords, wallAt, type Vec3 } from "@worm/sim";

/**
 * How far the visible rock sits above or below the game's surface, per direction. The game walks on
 * smooth spheres joined by craters; the model's crust has ridges and dips. This only moves what's
 * drawn, so worms and pellets rest on the rock. Craters are drawn exactly, so there it is zero.
 */
const W = 512;
const H = 256;
const outer = new Float32Array(W * H);
const inner = new Float32Array(W * H);

/** Goes up whenever the heights change, so anything placed on the ground knows to look again. */
export let groundVersion = 0;

/** Records a surface mesh's height (triangle soup, game units) for each direction of the grid. */
export function bakeGround(pos: Float32Array, base: number) {
  rolled = null;
  groundVersion++;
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

/**
 * The same heights for something round: how high a ball of a given radius rests above the rock,
 * so the sides of a thick worm don't cut into a slope its middle clears. Worked out once per size.
 */
const BALLS = [12, 26, 40];
let rolled: { outer: Float32Array; inner: Float32Array }[] | null = null;

function roll(grid: Float32Array, base: number, ball: number): Float32Array {
  const out = new Float32Array(W * H);
  // On the inside "up" is toward the centre, so heights flip.
  const sign = base === OUTER_RADIUS ? 1 : -1;
  const cell = (Math.PI * base) / H;
  const reach = Math.ceil(ball / cell);
  for (let row = 0; row < H; row++) {
    const lat = (0.5 - (row + 0.5) / H) * Math.PI;
    const squeeze = Math.max(0.05, Math.cos(lat));
    const across = Math.min(W >> 2, Math.ceil(ball / (cell * squeeze)));
    const skip = Math.max(1, Math.floor(across / 6));
    for (let col = 0; col < W; col++) {
      const own = grid[row * W + col] * sign;
      const lon = -Math.PI + ((col + 0.5) / W) * 2 * Math.PI;
      const n = { x: Math.cos(lat) * Math.cos(lon), y: Math.sin(lat), z: Math.cos(lat) * Math.sin(lon) };
      let fade = 1; // to nothing at a crater's lip, which is drawn exactly
      for (const h of ASHFALL_HOLES) {
        if (dot(n, h.dir) < 0.9) continue;
        const { dist, angle } = holeCoords(h, n);
        fade = Math.min(fade, Math.max(0, (dist - wallAt(h, angle) - LIP + 4) / 8));
      }
      let best = own + 1.5; // a hair of cushion: the grid is coarser than the rock
      if (fade > 0)
        for (let j = -reach; j <= reach; j++) {
          const r = row + j;
          if (r < 0 || r >= H) continue;
          for (let i = -across; i <= across; i += skip) {
            const d2 = (j * cell) ** 2 + (i * cell * squeeze) ** 2;
            if (d2 >= ball * ball) continue;
            best = Math.max(best, grid[r * W + ((col + i + W) % W)] * sign + Math.sqrt(ball * ball - d2) - ball);
          }
        }
      out[row * W + col] = (own + (best - own) * fade) * sign;
    }
  }
  return out;
}

function height(outside: boolean, n: Vec3, ball: number): number {
  const raw = outside ? outer : inner;
  if (ball < BALLS[0] / 2) return sample(raw, n.x, n.y, n.z);
  rolled ??= BALLS.map((b) => ({ outer: roll(outer, OUTER_RADIUS, b), inner: roll(inner, INNER_RADIUS, b) }));
  let k = 0;
  while (k < BALLS.length - 2 && ball > BALLS[k + 1]) k++;
  const t = Math.max(0, Math.min(1, (ball - BALLS[k]) / (BALLS[k + 1] - BALLS[k])));
  const at = (g: { outer: Float32Array; inner: Float32Array }) => sample(outside ? g.outer : g.inner, n.x, n.y, n.z);
  return at(rolled[k]) * (1 - t) + at(rolled[k + 1]) * t;
}

/**
 * Where a crater's exact lip meets the rough crust, the rock rises faster than the height grid can
 * follow. A few units of lift, easing in and out on both sides of that seam, keep worms clear of it.
 */
function lipCushion(n: Vec3): number {
  for (const h of ASHFALL_HOLES) {
    if (dot(n, h.dir) < 0.95) continue;
    const { dist, angle } = holeCoords(h, n);
    const e = dist - wallAt(h, angle) - LIP;
    if (e < -16 || e > 26) continue;
    const t = e < 0 ? 1 + e / 16 : e < 8 ? 1 : 1 - (e - 8) / 18;
    return 4 * t * t * (3 - 2 * t);
  }
  return 0;
}

/** How far from a crater's lip worms begin to lift off. */
const GLIDE_REACH = 75;

/** 0 on open ground, rising smoothly to 1 at a crater's lip and all the way down its wall. */
export function glideAt(p: Vec3): number {
  const r = Math.hypot(p.x, p.y, p.z) || 1;
  const n = { x: p.x / r, y: p.y / r, z: p.z / r };
  let g = 0;
  for (const h of ASHFALL_HOLES) {
    if (dot(n, h.dir) < 0.9) continue;
    const { dist, angle } = holeCoords(h, n);
    const t = Math.max(0, Math.min(1, 1 - (dist - wallAt(h, angle) - LIP) / GLIDE_REACH));
    g = Math.max(g, t * t * (3 - 2 * t));
  }
  return g;
}

/** Moves a game position onto the visible rock; `ball` is the radius of what rests there. */
export function toGround(p: Vec3, out: { x: number; y: number; z: number }, ball = 0) {
  const r = Math.hypot(p.x, p.y, p.z) || 1;
  const n = { x: p.x / r, y: p.y / r, z: p.z / r };
  const outside = r >= MID_RADIUS;
  const base = outside ? OUTER_RADIUS : INNER_RADIUS;
  let up = 0;
  if (Math.abs(r - base) < 0.5 && craterAt(ASHFALL_HOLES, n) < 0) up = height(outside, n, ball);
  if (ball > 0 && Math.abs(r - base) < 8) up += lipCushion(n) * (outside ? 1 : -1);
  const k = (r + up) / r;
  out.x = p.x * k;
  out.y = p.y * k;
  out.z = p.z * k;
  return out;
}
