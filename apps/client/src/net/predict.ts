import {
  CONFIG,
  add,
  cross,
  dot,
  holeAt,
  normalize,
  scale,
  spacingFor,
  tangent,
  turnRateFor,
  type Hole,
  type NetWorm,
  type Vec3,
} from "@worm/sim";

const STEP = 1 / 60;
const MAX_LEAD = 0.35; // seconds

/**
 * Client-side prediction for your own worm.
 *
 * Everyone else is drawn ~100 ms in the past (interpolation). Your own worm instead starts from the
 * newest server state and runs your current input forward by (time since that snapshot + RTT),
 * using the same turn-rate and speed rules as the server. So a key press turns the head on the
 * very next frame. When the next snapshot arrives the prediction restarts from it; any error is
 * eased out over a few frames instead of snapping.
 */
interface Sim {
  p: Vec3;
  h: Vec3;
  path: Vec3[];
}

function simulate(b: NetWorm, lead: number, target: Vec3 | null, boost: boolean, holes: Hole[]): Sim {
  let p = b.segments[0];
  let h = b.heading;
  const R = Math.hypot(p.x, p.y, p.z);
  const side = R >= CONFIG.planetRadius - CONFIG.shellThickness / 2 ? 1 : -1;
  const speed = boost && b.mass > CONFIG.minMass ? CONFIG.boostSpeed : CONFIG.baseSpeed;
  const path: Vec3[] = [];
  for (let t = 0; t < lead; t += STEP) {
    const dt1 = Math.min(STEP, lead - t);
    const n = normalize(p);
    const up = scale(n, side);
    if (target) {
      const want = tangent(target, up);
      const diff = Math.atan2(dot(cross(h, want), up), dot(h, want));
      const max = turnRateFor(b.mass) * dt1;
      const a = Math.max(-max, Math.min(max, diff));
      h = tangent(add(scale(h, Math.cos(a)), scale(cross(up, h), Math.sin(a))), up);
    }
    const ang = (speed * dt1) / R;
    const np = normalize(add(scale(n, Math.cos(ang)), scale(h, Math.sin(ang))));
    if (holeAt(holes, np) >= 0) break; // don't guess through tunnels; wait for the server
    h = tangent(add(scale(h, Math.cos(ang)), scale(n, -Math.sin(ang))), np);
    p = scale(np, R);
    path.push(p);
  }
  return { p, h, path };
}

export class Predictor {
  private base: NetWorm | null = null;
  private baseAt = 0;
  private prev: NetWorm | null = null;
  private prevAt = 0;
  /** Visual correction applied to the head, eased to zero over a few frames. */
  private offset: Vec3 = { x: 0, y: 0, z: 0 };

  onSnapshot(me: NetWorm | undefined, now: number) {
    this.prev = this.base;
    this.prevAt = this.baseAt;
    this.base = me && me.alive && !me.far && me.segments.length ? me : null;
    this.baseAt = now;
    this.fresh = true;
  }
  private fresh = false;

  reset() {
    this.base = this.prev = null;
    this.offset = { x: 0, y: 0, z: 0 };
  }

  predict(now: number, rttMs: number, target: Vec3 | null, boost: boolean, holes: Hole[], dt: number): NetWorm | null {
    const b = this.base;
    if (!b) return null;
    const leadOf = (at: number) => Math.min(MAX_LEAD, Math.max(0, (now - at) / 1000 + rttMs / 1000));
    const sim = simulate(b, leadOf(this.baseAt), target, boost, holes);

    if (this.fresh) {
      this.fresh = false;
      // Where the old snapshot's prediction says we are now, vs the new one: carry the difference.
      if (this.prev) {
        const old = simulate(this.prev, leadOf(this.prevAt), target, boost, holes);
        const jump = { x: old.p.x + this.offset.x - sim.p.x, y: old.p.y + this.offset.y - sim.p.y, z: old.p.z + this.offset.z - sim.p.z };
        this.offset = Math.hypot(jump.x, jump.y, jump.z) < 40 ? jump : { x: 0, y: 0, z: 0 }; // big = respawn/tunnel: snap
      }
    }
    this.offset = scale(this.offset, Math.exp(-dt * 15));

    const shown = (q: Vec3, w: number) => {
      const x = q.x + this.offset.x * w;
      const y = q.y + this.offset.y * w;
      const z = q.z + this.offset.z * w;
      const l = Math.hypot(x, y, z) || 1;
      const r = Math.hypot(q.x, q.y, q.z);
      return { x: (x / l) * r, y: (y / l) * r, z: (z / l) * r };
    };

    // Body: predicted path (newest first) + the server body, resampled at segment spacing.
    const poly: Vec3[] = [...sim.path.reverse(), ...b.segments];
    const spacing = spacingFor(b.mass);
    const count = b.segments.length;
    const segs: Vec3[] = [shown(poly[0], 1)];
    let walked = 0;
    let next = spacing;
    for (let i = 0; i < poly.length - 1 && segs.length < count; i++) {
      const a = poly[i];
      const c = poly[i + 1];
      const d = Math.hypot(c.x - a.x, c.y - a.y, c.z - a.z);
      while (d > 0 && walked + d >= next && segs.length < count) {
        const t = (next - walked) / d;
        const q = { x: a.x + (c.x - a.x) * t, y: a.y + (c.y - a.y) * t, z: a.z + (c.z - a.z) * t };
        const ra = Math.hypot(a.x, a.y, a.z);
        const rc = Math.hypot(c.x, c.y, c.z);
        const l = Math.hypot(q.x, q.y, q.z) || 1;
        const r = ra + (rc - ra) * t;
        segs.push(shown({ x: (q.x / l) * r, y: (q.y / l) * r, z: (q.z / l) * r }, Math.max(0, 1 - segs.length / 6)));
        next += spacing;
      }
      walked += d;
    }
    while (segs.length < count) segs.push(b.segments[Math.min(segs.length, b.segments.length - 1)]);
    return { ...b, heading: sim.h, segments: segs };
  }
}
