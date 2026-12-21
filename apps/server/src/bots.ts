import {
  add,
  CONFIG,
  cross,
  headUp,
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
}

/**
 * Simple bots so the planet isn't empty while testing:
 * 1. if a body is ahead, swerve toward the clearer side;
 * 2. else chase the best nearby pellet;
 * 3. else wander. Occasionally boost when big enough.
 */
export class Bots {
  private brains = new Map<number, Brain>();
  private scratch: Pellet[] = [];

  constructor(private rng: Rng) {}

  forget(id: number) {
    this.brains.delete(id);
  }

  think(world: World, w: Worm): WormInput {
    const now = world.tick;
    let brain = this.brains.get(w.id);
    if (!brain) {
      brain = { wander: w.heading, wanderUntil: 0, boostUntil: 0 };
      this.brains.set(w.id, brain);
    }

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
