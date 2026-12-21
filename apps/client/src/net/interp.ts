import { CONFIG, type NetWorm, type Vec3 } from "@worm/sim";

const TICK_MS = 1000 / CONFIG.tickRate;
/** Render this many ticks behind the newest server state, so there are always two snapshots to blend. */
const DELAY_TICKS = 3;
const KEEP = 40;

interface Snap {
  tick: number;
  worms: Map<number, NetWorm>;
}

/**
 * Snapshot interpolation: everyone (including you) is drawn ~100 ms in the past,
 * blended between the two server snapshots around that moment. Smooth on any frame rate.
 */
export class Interpolator {
  private snaps: Snap[] = [];
  /** localTime − serverTickTime, estimated from the lowest-latency packets. */
  private offset: number | null = null;

  /** How far behind the newest snapshot this draws, in ms. */
  readonly delayMs = DELAY_TICKS * TICK_MS;

  reset() {
    this.snaps = [];
    this.offset = null;
  }

  push(tick: number, worms: NetWorm[]) {
    const sample = performance.now() - tick * TICK_MS;
    if (this.offset === null || sample < this.offset) this.offset = sample;
    else this.offset += (sample - this.offset) * 0.01; // follow slow drift upward
    this.snaps.push({ tick, worms: new Map(worms.map((w) => [w.id, w])) });
    if (this.snaps.length > KEEP) this.snaps.shift();
  }

  /** Interpolated worms for the current frame. */
  sample(now: number): NetWorm[] {
    const n = this.snaps.length;
    if (n === 0 || this.offset === null) return [];
    const renderTick = (now - this.offset) / TICK_MS - DELAY_TICKS;
    const last = this.snaps[n - 1];
    if (renderTick >= last.tick || n === 1) return [...last.worms.values()];
    if (renderTick <= this.snaps[0].tick) return [...this.snaps[0].worms.values()];

    let i = n - 2;
    while (i > 0 && this.snaps[i].tick > renderTick) i--;
    const a = this.snaps[i];
    const b = this.snaps[i + 1];
    const t = (renderTick - a.tick) / (b.tick - a.tick);

    const out: NetWorm[] = [];
    for (const wb of b.worms.values()) {
      const wa = a.worms.get(wb.id);
      out.push(wa && wa.alive && wb.alive ? blend(wa, wb, t) : wb);
    }
    return out;
  }
}

/** Blend two points, interpolating direction and radius separately (stays on the shell surfaces). */
function lerpOnSphere(a: Vec3, b: Vec3, t: number, radius?: number): Vec3 {
  const x = a.x + (b.x - a.x) * t;
  const y = a.y + (b.y - a.y) * t;
  const z = a.z + (b.z - a.z) * t;
  const ra = Math.hypot(a.x, a.y, a.z);
  const rb = Math.hypot(b.x, b.y, b.z);
  const r = radius ?? ra + (rb - ra) * t;
  const l = Math.hypot(x, y, z) || 1;
  return { x: (x / l) * r, y: (y / l) * r, z: (z / l) * r };
}

function blend(a: NetWorm, b: NetWorm, t: number): NetWorm {
  const segs: Vec3[] = new Array(b.segments.length);
  for (let i = 0; i < b.segments.length; i++) {
    segs[i] = i < a.segments.length ? lerpOnSphere(a.segments[i], b.segments[i], t) : b.segments[i];
  }
  return {
    ...b,
    mass: a.mass + (b.mass - a.mass) * t,
    heading: lerpOnSphere(a.heading, b.heading, t, 1),
    segments: segs,
  };
}
