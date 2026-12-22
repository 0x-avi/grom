import {
  CONFIG,
  carry,
  cross,
  dot,
  guide,
  scale,
  spacingFor,
  steerNearCrater,
  surfaceUp,
  toSurface,
  turnHeading,
  turnRateFor,
  walk,
  type Hole,
  type NetWorm,
  type Vec3,
} from "@worm/sim";

const STEP = 1 / 60;
/** Never run anything further ahead than this (seconds), however bad the ping. */
const MAX_LEAD = 0.6;

/**
 * Lag handling. Everything on screen is shown at the same moment: the server time at which an
 * input you press now will arrive (now + half the ping).
 *
 * - Your own worm starts from the newest server snapshot and replays the inputs you sent since,
 *   each from the moment the server will have received it. That's exactly what the server does,
 *   so predictions match and there is little to correct, even while turning at high ping.
 * - Other worms are drawn ~100 ms + half a ping in the past (interpolation). They are projected
 *   forward to the same moment as you, carrying on along their current curve, so what you see
 *   near your head is where they really are when your input lands.
 */

interface InputRec {
  at: number;
  target: Vec3 | null;
  boost: boolean;
  /** The surface up the player was steering on when the input was made. */
  up?: Vec3;
}

/** Decides one step: a direction to steer toward (or none), or a fixed turn; and whether it boosts. */
type Steer = (time: number, up: Vec3, dt: number) => { want: Vec3 | null; turn?: number; boost: boolean };

/** Runs a worm's head forward with the server's own movement (see moveWorm), craters and all. */
function run(start: NetWorm, lead: number, steer: Steer, holes: Hole[]) {
  let p = start.segments[0];
  let h = start.heading;
  let up = surfaceUp(holes, p);
  const maxRate = turnRateFor(start.mass);
  const path: Vec3[] = [];
  for (let t = 0; t < lead; t += STEP) {
    const dt = Math.min(STEP, lead - t);
    const s = steer(t, up, dt);
    if (s.turn) h = turnHeading(h, up, s.turn);
    const want = guide(holes, p, up, s.want ?? h);
    if (want !== h) h = turnHeading(h, up, steerNearCrater(holes, p, h, up, want, maxRate * dt));
    const speed = s.boost && start.mass > CONFIG.minMass ? CONFIG.boostSpeed : CONFIG.baseSpeed;
    ({ p, h } = walk(holes, p, h, speed * dt));
    up = surfaceUp(holes, p);
    path.push(p);
  }
  return { p, h, path };
}

/** Prepends a projected path to a worm's body and resamples it at segment spacing. */
function rebuild(b: NetWorm, sim: { h: Vec3; path: Vec3[] }, offset: Vec3 | null, holes: Hole[]): NetWorm {
  const shown = (q: Vec3, w: number) => {
    if (!offset || w === 0) return q;
    const x = q.x + offset.x * w;
    const y = q.y + offset.y * w;
    const z = q.z + offset.z * w;
    return toSurface(holes, { x, y, z });
  };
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

export class Predictor {
  private base: NetWorm | null = null;
  private baseAt = 0;
  private prev: NetWorm | null = null;
  private prevAt = 0;
  private fresh = false;
  /** Inputs sent to the server, oldest first, with the local time each was sent. */
  private inputs: InputRec[] = [];
  /** Visual correction applied to the head, eased to zero over a few frames. */
  private offset: Vec3 = { x: 0, y: 0, z: 0 };

  /** Call whenever an input message is sent. */
  recordInput(at: number, target: Vec3 | null, boost: boolean, up?: Vec3) {
    this.inputs.push({ at, target, boost, up });
    // Keep a second of history, plus the input in force at its start.
    while (this.inputs.length > 2 && this.inputs[1].at < at - 1000) this.inputs.shift();
  }

  onSnapshot(me: NetWorm | undefined, now: number) {
    this.prev = this.base;
    this.prevAt = this.baseAt;
    this.base = me && me.alive && !me.far && me.segments.length ? me : null;
    this.baseAt = now;
    this.fresh = true;
  }

  reset() {
    this.base = this.prev = null;
    this.offset = { x: 0, y: 0, z: 0 };
  }

  /** The input the server is using at a given (local-clock) moment: the latest one to have arrived. */
  private inputAt(serverTime: number, halfRtt: number, fallback: InputRec): InputRec {
    let cur = fallback;
    for (const r of this.inputs) {
      if (r.at + halfRtt <= serverTime) cur = r;
      else break;
    }
    return cur;
  }

  /** Replays inputs from a snapshot (received at `at`) up to now + half a ping. */
  private replay(b: NetWorm, at: number, now: number, rttMs: number, live: InputRec, holes: Hole[]) {
    const half = rttMs / 2;
    const from = at - half; // server time of the snapshot, on our clock
    const lead = Math.min(MAX_LEAD, Math.max(0, (now + half - from) / 1000));
    const first = this.inputs.length ? this.inputs[0] : live;
    return run(
      b,
      lead,
      (t, up) => {
        const serverTime = from + t * 1000;
        // Inputs already sent use their real arrival time; the current one counts from now.
        const inp = serverTime >= now + half ? live : this.inputAt(serverTime, half, first);
        return { want: inp.target && inp.up ? carry(inp.target, inp.up, up) : inp.target, boost: inp.boost };
      },
      holes,
    );
  }

  predict(now: number, rttMs: number, target: Vec3 | null, boost: boolean, holes: Hole[], dt: number, up?: Vec3): NetWorm | null {
    const b = this.base;
    if (!b) return null;
    const live: InputRec = { at: now, target, boost, up };
    const sim = this.replay(b, this.baseAt, now, rttMs, live, holes);

    if (this.fresh) {
      this.fresh = false;
      // Where the old snapshot's prediction says we are now, vs the new one: carry the difference.
      if (this.prev) {
        const old = this.replay(this.prev, this.prevAt, now, rttMs, live, holes);
        const jump = { x: old.p.x + this.offset.x - sim.p.x, y: old.p.y + this.offset.y - sim.p.y, z: old.p.z + this.offset.z - sim.p.z };
        // Big = respawn: snap rather than smear.
        this.offset = Math.hypot(jump.x, jump.y, jump.z) < 40 ? jump : { x: 0, y: 0, z: 0 };
      }
    }
    this.offset = scale(this.offset, Math.exp(-dt * 10));
    return rebuild(b, sim, this.offset, holes);
  }
}

/**
 * Projects other worms forward from where interpolation draws them to "now + half a ping",
 * curving at the rate each one is currently turning.
 */
export class Extrapolator {
  private last = new Map<number, { h: Vec3; at: number; rate: number }>();

  apply(worms: NetWorm[], skipId: number, leadSec: number, holes: Hole[], now: number): NetWorm[] {
    const lead = Math.min(MAX_LEAD, Math.max(0, leadSec));
    const seen = new Set<number>();
    const out = worms.map((w) => {
      if (w.id === skipId || !w.alive || w.far || !w.segments.length) return w;
      seen.add(w.id);
      const p = w.segments[0];
      const up = surfaceUp(holes, p);
      // Turn rate (rad/s) from how the interpolated heading changed since last frame, smoothed.
      const prev = this.last.get(w.id);
      let rate = 0;
      if (prev && now > prev.at) {
        const d = Math.atan2(dot(cross(prev.h, w.heading), up), dot(prev.h, w.heading));
        const inst = d / ((now - prev.at) / 1000);
        rate = prev.rate + (inst - prev.rate) * 0.2;
      }
      const max = turnRateFor(w.mass) * CONFIG.craterTurn;
      rate = Math.max(-max, Math.min(max, rate));
      this.last.set(w.id, { h: w.heading, at: now, rate });
      if (lead === 0) return w;
      // Don't assume a full-lock turn lasts the whole lead: ease it off.
      const sim = run(w, lead, (t, _up, dt) => ({ want: null, turn: rate * dt * Math.max(0, 1 - t / 0.5), boost: w.boosting }), holes);
      return rebuild(w, sim, null, holes);
    });
    for (const id of this.last.keys()) if (!seen.has(id)) this.last.delete(id);
    return out;
  }
}
