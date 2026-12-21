import {
  CONFIG,
  INNER_RADIUS,
  OUTER_RADIUS,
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
  /** The camera's surface when the input was made. */
  side?: 1 | -1;
}

/** Where the simulated head is: its surface, and the heading it had going into its last crossing. */
interface SimState {
  side: 1 | -1;
  crossHeading: Vec3 | null;
  crossAge: number;
}

/** Turn decision for one step: angle to rotate the heading by (radians, about the surface up). */
type Steer = (time: number, h: Vec3, up: Vec3, dt: number, st: SimState) => { turn: number; boost: boolean };

/**
 * Runs a worm's head forward, like the server's moveWorm: geodesic steps on its surface, and
 * through an opening onto the other surface (heading reversed) exactly as the server would.
 */
function run(start: NetWorm, lead: number, steer: Steer, holes: Hole[]) {
  let p = start.segments[0];
  let h = start.heading;
  const st: SimState = { side: Math.hypot(p.x, p.y, p.z) >= CONFIG.planetRadius - CONFIG.shellThickness / 2 ? 1 : -1, crossHeading: null, crossAge: 99 };
  let R = st.side === 1 ? OUTER_RADIUS : INNER_RADIUS;
  // Already inside an opening's rim: that's the one just come through (the server's holeLock).
  let lock = holeAt(holes, normalize(p), st.side);
  const path: Vec3[] = [];
  for (let t = 0; t < lead; t += STEP) {
    const dt1 = Math.min(STEP, lead - t);
    st.crossAge += dt1;
    const n = normalize(p);
    const up = scale(n, st.side);
    const s = steer(t, h, up, dt1, st);
    if (s.turn) h = tangent(add(scale(h, Math.cos(s.turn)), scale(cross(up, h), Math.sin(s.turn))), up);
    const speed = s.boost && start.mass > CONFIG.minMass ? CONFIG.boostSpeed : CONFIG.baseSpeed;
    const ang = (speed * dt1) / R;
    const np = normalize(add(scale(n, Math.cos(ang)), scale(h, Math.sin(ang))));
    h = tangent(add(scale(h, Math.cos(ang)), scale(n, -Math.sin(ang))), np);
    const hole = holeAt(holes, np, st.side);
    if (hole < 0) lock = -1;
    else if (hole !== lock) {
      st.side = st.side === 1 ? -1 : 1;
      R = st.side === 1 ? OUTER_RADIUS : INNER_RADIUS;
      st.crossHeading = h;
      st.crossAge = 0;
      h = scale(h, -1);
      lock = hole;
    }
    p = scale(np, R);
    path.push(p);
  }
  return { p, h, path, side: st.side };
}

/** An input made on the other surface's camera: mirror its forward part (the server does the same). */
function inFrame(target: Vec3 | null, inputSide: 1 | -1 | undefined, st: SimState, h: Vec3): Vec3 | null {
  if (!target || !inputSide || inputSide === st.side) return target;
  const ref = st.crossHeading && st.crossAge < 1.5 ? st.crossHeading : h;
  return add(target, scale(ref, -2 * dot(target, ref)));
}

/** Steer toward a target direction at most at the worm's turn rate (same rule as the server). */
function turnToward(target: Vec3, h: Vec3, up: Vec3, maxTurn: number): number {
  const want = tangent(target, up);
  const diff = Math.atan2(dot(cross(h, want), up), dot(h, want));
  return Math.max(-maxTurn, Math.min(maxTurn, diff));
}

/** Prepends a projected path to a worm's body and resamples it at segment spacing. */
function rebuild(b: NetWorm, sim: { h: Vec3; path: Vec3[] }, offset: Vec3 | null): NetWorm {
  const shown = (q: Vec3, w: number) => {
    if (!offset || w === 0) return q;
    const x = q.x + offset.x * w;
    const y = q.y + offset.y * w;
    const z = q.z + offset.z * w;
    const l = Math.hypot(x, y, z) || 1;
    const r = Math.hypot(q.x, q.y, q.z);
    return { x: (x / l) * r, y: (y / l) * r, z: (z / l) * r };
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
  recordInput(at: number, target: Vec3 | null, boost: boolean, side?: 1 | -1) {
    this.inputs.push({ at, target, boost, side });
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
    const maxRate = turnRateFor(b.mass);
    return run(
      b,
      lead,
      (t, h, up, dt, st) => {
        const serverTime = from + t * 1000;
        // Inputs already sent use their real arrival time; the current one counts from now.
        const inp = serverTime >= now + half ? live : this.inputAt(serverTime, half, first);
        const target = inFrame(inp.target, inp.side, st, h);
        return { turn: target ? turnToward(target, h, up, maxRate * dt) : 0, boost: inp.boost };
      },
      holes,
    );
  }

  predict(now: number, rttMs: number, target: Vec3 | null, boost: boolean, holes: Hole[], dt: number, side?: 1 | -1): NetWorm | null {
    const b = this.base;
    if (!b) return null;
    const live: InputRec = { at: now, target, boost, side };
    const sim = this.replay(b, this.baseAt, now, rttMs, live, holes);

    if (this.fresh) {
      this.fresh = false;
      // Where the old snapshot's prediction says we are now, vs the new one: carry the difference.
      if (this.prev) {
        const old = this.replay(this.prev, this.prevAt, now, rttMs, live, holes);
        const jump = { x: old.p.x + this.offset.x - sim.p.x, y: old.p.y + this.offset.y - sim.p.y, z: old.p.z + this.offset.z - sim.p.z };
        // Big = respawn, or the two predictions disagree on a crossing: snap rather than smear.
        this.offset = Math.hypot(jump.x, jump.y, jump.z) < 40 && old.side === sim.side ? jump : { x: 0, y: 0, z: 0 };
      }
    }
    this.offset = scale(this.offset, Math.exp(-dt * 10));
    return rebuild(b, sim, this.offset);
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
      const up = scale(normalize(p), Math.hypot(p.x, p.y, p.z) >= CONFIG.planetRadius - CONFIG.shellThickness / 2 ? 1 : -1);
      // Turn rate (rad/s) from how the interpolated heading changed since last frame, smoothed.
      const prev = this.last.get(w.id);
      let rate = 0;
      if (prev && now > prev.at) {
        const d = Math.atan2(dot(cross(prev.h, w.heading), up), dot(prev.h, w.heading));
        const inst = d / ((now - prev.at) / 1000);
        rate = prev.rate + (inst - prev.rate) * 0.2;
      }
      const max = turnRateFor(w.mass);
      rate = Math.max(-max, Math.min(max, rate));
      this.last.set(w.id, { h: w.heading, at: now, rate });
      if (lead === 0) return w;
      // Don't assume a full-lock turn lasts the whole lead: ease it off.
      const sim = run(w, lead, (t, _h, _up, dt, _st) => ({ turn: rate * dt * Math.max(0, 1 - t / 0.5), boost: w.boosting }), holes);
      return rebuild(w, sim, null);
    });
    for (const id of this.last.keys()) if (!seen.has(id)) this.last.delete(id);
    return out;
  }
}
