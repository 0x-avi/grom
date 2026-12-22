import * as THREE from "three";
import { ASHFALL_HOLES, CONFIG, rockDistance, segmentTaper, surfaceUp, type Vec3 } from "@worm/sim";
import { glideAt, toGround } from "./ground";

/** Pieces this close along the body overlap by design; only farther ones can cross over each other. */
const NEIGHBOURS = 8;
/** Tallest pile of its own body a worm climbs, in body radii. */
const MAX_STACK = 3.4;
/** How high worms glide over a crater's lip and wall, in body radii. */
const GLIDE_HEIGHT = 0.6;

const BUCKETS = 4096;
/** Patches that share a bucket only cost an extra distance check. */
const bucket = (x: number, y: number, z: number) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & (BUCKETS - 1);

/** Works out where each piece of a worm is drawn: on the real rock, climbing over its own body. */
export class BodyLayout {
  readonly ground: Vec3[] = [];
  readonly ups: THREE.Vector3[] = [];
  /** 0 to 1 per piece: how much it's gliding (near and inside craters). */
  readonly glide = new Float32Array(CONFIG.maxSegments + 1);
  /** 0 to 1 per piece: its drawn size. Pieces buried under newer passes tuck in instead of poking through. */
  readonly fit = new Float32Array(CONFIG.maxSegments + 1).fill(1);
  private lift = new Float32Array(CONFIG.maxSegments + 1);
  /** Which pieces are in which patch of space: the newest in each bucket, and a chain through the rest. */
  private heads = new Int32Array(BUCKETS);
  private next = new Int32Array(CONFIG.maxSegments + 1);
  private rawLift = new Float32Array(CONFIG.maxSegments + 1);

  /** Fills `ground` (where each piece touches down) and `ups` for the first segs.length pieces. */
  place(segs: Vec3[], r: number) {
    const { ground, ups, lift, glide } = this;
    while (ground.length < segs.length) {
      ground.push({ x: 0, y: 0, z: 0 });
      ups.push(new THREE.Vector3());
    }
    for (let i = 0; i < segs.length; i++) {
      toGround(segs[i], ground[i], r * segmentTaper(i, segs.length));
      const u = surfaceUp(ASHFALL_HOLES, segs[i]);
      ups[i].set(u.x, u.y, u.z);
      glide[i] = glideAt(segs[i]);
    }
    this.stack(segs.length, r);
    for (let i = 0; i < segs.length; i++) lift[i] += glide[i] * GLIDE_HEIGHT * r * segmentTaper(i, segs.length);
    for (let i = 0; i < segs.length; i++) if (lift[i] > 0) lift[i] = this.room(i, r * segmentTaper(i, segs.length), lift[i]);
    for (let i = 0; i < segs.length; i++) {
      ground[i].x += ups[i].x * lift[i];
      ground[i].y += ups[i].y * lift[i];
      ground[i].z += ups[i].z * lift[i];
    }
    this.tuck(segs.length, r);
  }

  /**
   * A pile can only get so tall, and a crater has only so much room. Whatever still overlaps after
   * stacking is settled from the head back: the newest pass keeps its size, and each older piece
   * shrinks toward the ground until it just touches what lies over it.
   */
  private tuck(count: number, r: number) {
    const { ground, ups, fit } = this;
    const cell = r * 2.2;
    const { heads, next } = this;
    heads.fill(-1);
    for (let j = 0; j < count; j++) {
      const rj = r * segmentTaper(j, count);
      const g = ground[j];
      const up = ups[j];
      const kx = Math.floor((g.x + up.x * rj) / cell);
      const ky = Math.floor((g.y + up.y * rj) / cell);
      const kz = Math.floor((g.z + up.z * rj) / cell);
      let size = rj;
      for (let a = -1; a <= 1; a++)
        for (let b = -1; b <= 1; b++)
          for (let c = -1; c <= 1; c++)
            for (let i = heads[bucket(kx + a, ky + b, kz + c)]; i >= 0; i = next[i]) {
              if (j - i < NEIGHBOURS) continue;
              const ri = r * segmentTaper(i, count) * fit[i] * 0.96; // resting on each other, barely pressed in
              const vx = ground[i].x + ups[i].x * r * segmentTaper(i, count) * fit[i] - g.x;
              const vy = ground[i].y + ups[i].y * r * segmentTaper(i, count) * fit[i] - g.y;
              const vz = ground[i].z + ups[i].z * r * segmentTaper(i, count) * fit[i] - g.z;
              // The largest ball standing on this piece's ground that only just touches piece i.
              const facing = ri + vx * up.x + vy * up.y + vz * up.z;
              if (facing > 0) size = Math.min(size, Math.max(0, (vx * vx + vy * vy + vz * vz - ri * ri) / (2 * facing)));
            }
      // Too small to read as a body: gone entirely, so it takes no room either.
      fit[j] = size < rj * 0.3 ? 0 : size / rj;
      if (!fit[j]) continue;
      const k = bucket(kx, ky, kz);
      next[j] = heads[k];
      heads[k] = j;
    }
  }

  /** The most a piece of radius `ri` can be raised (up to `want`) before it would touch rock on the far side of a crater. */
  private room(i: number, ri: number, want: number): number {
    const g = this.ground[i];
    const u = this.ups[i];
    const fits = (l: number) => rockDistance(ASHFALL_HOLES, { x: g.x + u.x * (ri + l), y: g.y + u.y * (ri + l), z: g.z + u.z * (ri + l) }).d >= ri * 1.02;
    if (fits(want)) return want;
    let lo = 0;
    let hi = want;
    for (let k = 0; k < 6; k++) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  /**
   * Where a long worm's body crosses over itself (common at a crater it uses again and again), the
   * newer part climbs over the older one instead of passing through it. Fills `lift` with how far
   * each piece is raised off the ground, working from the tail (oldest) to the head.
   */
  private stack(count: number, r: number) {
    const { ground, ups, lift } = this;
    const cell = r * 2.2;
    const { heads, next } = this;
    heads.fill(-1);
    const raw = this.rawLift;
    for (let i = count - 1; i >= 0; i--) {
      const ri = r * segmentTaper(i, count);
      const g = ground[i];
      const up = ups[i];
      const cx = g.x + up.x * ri;
      const cy = g.y + up.y * ri;
      const cz = g.z + up.z * ri;
      const kx = Math.floor(cx / cell);
      const ky = Math.floor(cy / cell);
      const kz = Math.floor(cz / cell);
      let best = 0;
      for (let a = -1; a <= 1; a++)
        for (let b = -1; b <= 1; b++)
          for (let c = -1; c <= 1; c++)
            for (let j = heads[bucket(kx + a, ky + b, kz + c)]; j >= 0; j = next[j]) {
              if (j - i < NEIGHBOURS) continue;
              const uj = ups[j];
              if (up.x * uj.x + up.y * uj.y + up.z * uj.z < 0.4) continue; // across the gap, not underneath
              const rj = r * segmentTaper(j, count);
              const q = ground[j];
              const d = Math.hypot(cx - q.x - uj.x * rj, cy - q.y - uj.y * rj, cz - q.z - uj.z * rj);
              const touch = (ri + rj) * 0.92;
              if (d < touch) best = Math.max(best, raw[j] + Math.sqrt(touch * touch - d * d));
            }
      raw[i] = Math.min(best, r * MAX_STACK);
      const k = bucket(kx, ky, kz);
      next[i] = heads[k];
      heads[k] = i;
    }
    // Ease on and off the body underneath.
    for (let i = 0; i < count; i++) {
      let sum = 0;
      let ws = 0;
      for (let k = -4; k <= 4; k++) {
        const j = Math.max(0, Math.min(count - 1, i + k));
        const w = 5 - Math.abs(k);
        sum += raw[j] * w;
        ws += w;
      }
      lift[i] = Math.max(raw[i] * 0.9, sum / ws);
    }
  }
}
