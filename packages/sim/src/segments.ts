import { CONFIG } from "./config";
import type { Vec3 } from "./vec3";
import { radiusFor, segmentTaper, type Worm } from "./worm";

export interface SegRef {
  wormId: number;
  index: number;
  x: number;
  y: number;
  z: number;
  r: number;
}

/**
 * Every living worm's body segments, in a sparse 3D spatial hash.
 * Rebuilt once per tick; used for head-vs-body collisions, spawn safety, and bot vision.
 */
export class SegmentGrid {
  private cells = new Map<number, SegRef[]>();

  constructor(readonly cellSize = 64) {}

  private key(cx: number, cy: number, cz: number) {
    return ((cx + 512) * 1024 + (cy + 512)) * 1024 + (cz + 512);
  }

  rebuild(worms: Iterable<Worm>) {
    this.cells = new Map();
    const s = this.cellSize;
    for (const w of worms) {
      if (!w.alive) continue;
      const r = radiusFor(w.mass);
      for (let i = 0; i < w.segments.length; i++) {
        const p = w.segments[i];
        const k = this.key(Math.floor(p.x / s), Math.floor(p.y / s), Math.floor(p.z / s));
        let list = this.cells.get(k);
        if (!list) this.cells.set(k, (list = []));
        list.push({ wormId: w.id, index: i, x: p.x, y: p.y, z: p.z, r: r * segmentTaper(i, w.segments.length) });
      }
    }
  }

  /** Calls `fn` for each segment whose centre is within `reach` of the point. Return true to stop. */
  forEachNear(x: number, y: number, z: number, reach: number, fn: (ref: SegRef, d: number) => boolean | void) {
    const s = this.cellSize;
    const x0 = Math.floor((x - reach) / s), x1 = Math.floor((x + reach) / s);
    const y0 = Math.floor((y - reach) / s), y1 = Math.floor((y + reach) / s);
    const z0 = Math.floor((z - reach) / s), z1 = Math.floor((z + reach) / s);
    for (let cx = x0; cx <= x1; cx++)
      for (let cy = y0; cy <= y1; cy++)
        for (let cz = z0; cz <= z1; cz++) {
          const list = this.cells.get(this.key(cx, cy, cz));
          if (!list) continue;
          for (const ref of list) {
            const d = Math.hypot(ref.x - x, ref.y - y, ref.z - z);
            if (d <= reach && fn(ref, d) === true) return;
          }
        }
  }

  /**
   * Id of the worm whose body the TIP of this head runs into, or 0.
   * The tip is a small circle just in front of the head centre, and only body that is ahead of the
   * head centre counts, so brushing the side of your head against a body is safe.
   * Heads count as body too: two tips meeting is a head-on (the bigger worm survives, see step()).
   */
  tipHit(head: Vec3, heading: Vec3, r: number, selfId: number): number {
    const tx = head.x + heading.x * r * CONFIG.tipForward;
    const ty = head.y + heading.y * r * CONFIG.tipForward;
    const tz = head.z + heading.z * r * CONFIG.tipForward;
    const tipR = r * CONFIG.tipRadius;
    let hit = 0;
    this.forEachNear(tx, ty, tz, tipR + CONFIG.maxRadius * 1.1, (ref, d) => {
      if (ref.wormId === selfId) return;
      if (d >= tipR + ref.r * CONFIG.collisionFactor) return;
      // Must be in front of the head centre, not beside or behind it.
      const ahead = (ref.x - head.x) * heading.x + (ref.y - head.y) * heading.y + (ref.z - head.z) * heading.z;
      if (ahead <= 0) return;
      hit = ref.wormId;
      return true;
    });
    return hit;
  }

  /** Id of a worm (other than `selfId`) whose body a circle of radius `r` at the point touches, or 0. */
  firstHit(x: number, y: number, z: number, r: number, selfId: number): number {
    let hit = 0;
    this.forEachNear(x, y, z, r + CONFIG.maxRadius, (ref, d) => {
      if (ref.wormId !== selfId && d < (r + ref.r) * CONFIG.collisionFactor) {
        hit = ref.wormId;
        return true;
      }
    });
    return hit;
  }

  /** True if any body other than `selfId` is within `reach` of the point (ignores body radii). */
  anyNear(x: number, y: number, z: number, reach: number, selfId: number): boolean {
    let found = false;
    this.forEachNear(x, y, z, reach + CONFIG.maxRadius, (ref, d) => {
      if (ref.wormId !== selfId && d < reach + ref.r) {
        found = true;
        return true;
      }
    });
    return found;
  }
}
