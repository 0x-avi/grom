import {
  add,
  CONFIG,
  cross,
  dot,
  headUp,
  INNER_RADIUS,
  normalize,
  OUTER_RADIUS,
  radiusFor,
  scale,
  sub,
  type Pellet,
  type Rng,
  type Vec3,
  type World,
  type Worm,
  type WormInput,
} from "@worm/sim";

interface Brain {
  wander: Vec3;
  wanderUntil: number;
  boostUntil: number;
  /** The player this bot is after, if any. */
  prey: number;
}

/** How bots go after people: one at a time, and two once someone is cashing out. */
const HUNT = {
  /** Bots after each player, and how far away they come from (units). */
  calm: { bots: 1, from: 450 },
  exiting: { bots: 2, from: 1000 },
  /** New players are left alone this long (seconds). */
  grace: 10,
};

/** Straight-line distance between two heads. */
const gap = (a: Worm, b: Worm) => Math.hypot(a.segments[0].x - b.segments[0].x, a.segments[0].y - b.segments[0].y, a.segments[0].z - b.segments[0].z);

/**
 * Simple bots so the planet isn't empty while testing:
 * 1. if a body is ahead, swerve toward the clearer side;
 * 2. else chase the best nearby pellet;
 * 3. else wander. Occasionally boost when big enough.
 * Some are sent after players (`hunt`): they race to cut across in front, so the player hits their body.
 */
export class Bots {
  private brains = new Map<number, Brain>();
  private scratch: Pellet[] = [];
  /** When each player was first seen this round (tick). */
  private met = new Map<number, number>();

  constructor(private rng: Rng) {}

  forget(id: number) {
    this.brains.delete(id);
  }

  private brainOf(w: Worm): Brain {
    let brain = this.brains.get(w.id);
    if (!brain) this.brains.set(w.id, (brain = { wander: w.heading, wanderUntil: 0, boostUntil: 0, prey: 0 }));
    return brain;
  }

  /** Shares the bots out among the people playing. Call every tick; it reassigns twice a second. */
  hunt(world: World, bots: Iterable<number>, people: Iterable<number>) {
    const now = world.tick;
    if (now % Math.round(CONFIG.tickRate / 2)) return;
    const free = new Map<Worm, Brain>();
    for (const id of bots) {
      const w = world.worms.get(id);
      if (!w?.alive) continue;
      const brain = this.brainOf(w);
      if (w.exitStartTick < 0) free.set(w, brain); // one that is cashing out runs instead
      else brain.prey = 0;
    }
    for (const id of people) {
      const prey = world.worms.get(id);
      if (!prey?.alive) {
        this.met.delete(id);
        continue;
      }
      if (!this.met.has(id)) this.met.set(id, now);
      if (now - this.met.get(id)! < HUNT.grace * CONFIG.tickRate) continue;
      const pack = prey.exitStartTick >= 0 ? HUNT.exiting : HUNT.calm;
      const nearest = [...free.entries()]
        // Whoever is already on the trail stays on it unless someone is much closer.
        .map(([w, brain]) => ({ w, brain, d: gap(w, prey) * (brain.prey === id ? 0.7 : 1) }))
        .filter((x) => x.d < pack.from)
        .sort((a, b) => a.d - b.d)
        .slice(0, pack.bots);
      for (const { w, brain } of nearest) {
        brain.prey = id;
        free.delete(w);
      }
    }
    for (const brain of free.values()) brain.prey = 0;
  }

  /** The way to cut a player off, or null when there is nobody to chase. */
  private chase(world: World, w: Worm, brain: Brain): WormInput | null {
    const prey = brain.prey ? world.worms.get(brain.prey) : undefined;
    if (!prey?.alive) return null;
    const head = w.segments[0];
    const spare = w.mass > 40;
    if (w.side !== prey.side) {
      if (w.inCrater) return { targetDir: w.heading, boost: false };
      // They're on the other surface: take the opening that is least out of the way.
      const [a, b] = [normalize(head), normalize(prey.segments[0])];
      let best = -Infinity;
      let way: Vec3 | null = null;
      for (const h of world.holes) {
        const score = Math.min(dot(a, h.dir), dot(b, h.dir)) + 0.5 * dot(a, h.dir);
        if (score > best) [best, way] = [score, h.dir];
      }
      return way && { targetDir: sub(scale(way, w.side > 0 ? OUTER_RADIUS : INNER_RADIUS), head), boost: spare && prey.exitStartTick >= 0 };
    }
    const d = gap(w, prey);
    // Aim for where they are about to be, a little beyond their nose.
    const lead = Math.max(90, Math.min(380, d * 0.6));
    const at = add(prey.segments[0], scale(prey.heading, lead));
    return { targetDir: sub(at, head), boost: spare && d > 90 && d < (prey.exitStartTick >= 0 ? 600 : 300) };
  }

  think(world: World, w: Worm): WormInput {
    const now = world.tick;
    const brain = this.brainOf(w);

    const head = w.segments[0];
    const n = headUp(w);
    const r = radiusFor(w.mass);
    const left = cross(n, w.heading);
    const right = scale(left, -1);

    // 1. Danger ahead?
    const probe = (dir: Vec3, dist: number) => {
      const p = add(head, scale(dir, dist));
      return world.bodies.anyNear(p.x, p.y, p.z, r * 1.6 + 8, w.id);
    };
    const look = r * 3 + 45;
    if (probe(w.heading, look) || probe(w.heading, look * 0.5)) {
      const leftBlocked = probe(left, look);
      const rightBlocked = probe(right, look);
      const dir = leftBlocked && !rightBlocked ? right : !leftBlocked && rightBlocked ? left : this.rng.next() < 0.5 ? left : right;
      return { targetDir: dir, boost: false };
    }

    const chase = this.chase(world, w, brain);
    if (chase) return chase;

    // 2. Chase food.
    this.scratch.length = 0;
    world.pellets.query(head.x, head.y, head.z, 260, this.scratch);
    let best: Pellet | null = null;
    let bestScore = -Infinity;
    for (const p of this.scratch) {
      if (p.ownerId === w.id && now < p.lockedUntilTick) continue;
      const d = Math.hypot(p.x - head.x, p.y - head.y, p.z - head.z);
      const score = p.value / (d + 20);
      if (score > bestScore) {
        bestScore = score;
        best = p;
      }
    }

    if (now > brain.boostUntil && w.mass > 40 && this.rng.next() < 0.004) {
      brain.boostUntil = now + Math.round(CONFIG.tickRate * this.rng.range(0.6, 1.5));
    }
    const boost = now < brain.boostUntil;

    if (best) return { targetDir: sub(best, head), boost };

    // 3. Wander.
    if (now > brain.wanderUntil) {
      const a = this.rng.range(-1.2, 1.2);
      brain.wander = add(scale(w.heading, Math.cos(a)), scale(left, Math.sin(a)));
      brain.wanderUntil = now + Math.round(CONFIG.tickRate * this.rng.range(1, 3));
    }
    return { targetDir: brain.wander, boost };
  }
}
