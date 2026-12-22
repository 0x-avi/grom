import * as THREE from "three";
import { ASHFALL_HOLES, INNER_RADIUS, MID_RADIUS, OUTER_RADIUS, carry, cross, dot, normalize, rockDistance, scale, surfaceUp, tangent, walk, type Vec3 } from "@worm/sim";

/** Vertical field of view on open ground, in degrees. */
export const FOV = 50;
const WIDEST = 100;
/** The view turns with the ground averaged over this much path behind and ahead of the head. */
const SPAN = 200;
const STEP = 25;
/** Distance from the worm while passing through an opening. */
const CLOSE_UP = 150;
/** Keep at least this far from any rock. */
const MARGIN = 18;

/**
 * The chase camera, and the frame the steering keys are read in.
 *
 * Going through a crater turns the ground 180 degrees within a second. The camera spreads that turn
 * over the whole crossing: it starts to swing over the opening before the head reaches the lip,
 * drops through the middle of the hole while the worm goes down the wall, and settles behind
 * it on the far side. It always stays in open air with a clear line to the head.
 */
export class ChaseCamera {
  // ---- control frame: what the keys mean ----
  private ctrlUp: Vec3 = { x: 0, y: 1, z: 0 };
  private ctrlFwd: Vec3 = { x: 0, y: 0, z: -1 };
  // ---- camera ----
  readonly target = new THREE.Vector3(0, OUTER_RADIUS, 0);
  readonly forward = new THREE.Vector3();
  readonly up = new THREE.Vector3();
  private viewUp: Vec3 = this.ctrlUp;
  private height = 600;
  private dist = 600;
  /** Where the head has been: how far it moved to get there and the ground's up. Newest first. */
  private past: { d: number; up: Vec3 }[] = [];
  private last: Vec3 | null = null;

  constructor(private readonly camera: THREE.PerspectiveCamera) {}

  /** Smoothly follow a worm's head and zoom out as it grows. */
  readonly followCamera = (head: THREE.Vector3, wormRadius: number, dt: number, heading: Vec3) => {
    const p = arr(head);
    const up = surfaceUp(ASHFALL_HOLES, p);
    this.ctrlFwd = tangent(carry(this.ctrlFwd, this.ctrlUp, up), up);
    this.ctrlUp = up;
    if (this.last) this.past.unshift({ d: Math.hypot(p.x - this.last.x, p.y - this.last.y, p.z - this.last.z), up });
    this.last = p;

    const want = this.averageUp(p, up, tangent(heading, up));
    const angle = Math.acos(clamp(dot(this.viewUp, want)));
    if (angle > 1e-5) this.viewUp = rotate(this.viewUp, cross(this.viewUp, want), angle * (1 - Math.exp(-dt * 12)));

    // Aim at the worm's back rather than its belly, which keeps the sight line off the rock.
    this.target.set(up.x, up.y, up.z).multiplyScalar(wormRadius * 1.2).add(head);
    this.place(head, wormRadius, dt);
  };

  /**
   * The ground's up, averaged over the path just behind and ahead. Directions can't simply be summed
   * (either side of a crater they cancel out), so this adds up the turns between them instead.
   */
  private averageUp(p: Vec3, up: Vec3, heading: Vec3): Vec3 {
    let sum = { x: 0, y: 0, z: 0 };
    const add = (turn: Vec3, w: number) => (sum = { x: sum.x + turn.x * w, y: sum.y + turn.y * w, z: sum.z + turn.z * w });

    let at = { p, h: heading };
    let turn = { x: 0, y: 0, z: 0 };
    let from = up;
    for (let s = STEP; s <= SPAN; s += STEP) {
      at = walk(ASHFALL_HOLES, at.p, at.h, STEP);
      const next = surfaceUp(ASHFALL_HOLES, at.p);
      turn = plus(turn, turnBetween(from, next));
      from = next;
      add(turn, STEP);
    }
    turn = { x: 0, y: 0, z: 0 };
    from = up;
    let s = 0;
    let i = 0;
    for (; i < this.past.length && s < SPAN; i++) {
      const { d, up: before } = this.past[i];
      turn = plus(turn, turnBetween(from, before));
      from = before;
      add(turn, Math.min(d, SPAN - s));
      s += d;
    }
    this.past.length = i;
    add(turn, Math.max(0, SPAN - s)); // just spawned: assume level ground before that
    const v = scale(sum, 1 / (2 * SPAN));
    const angle = Math.hypot(v.x, v.y, v.z);
    return angle < 1e-6 ? up : rotate(up, v, angle);
  }

  /** How far the camera can back away from `from` along `dir` before it comes too close to rock. */
  private clearance(from: THREE.Vector3, dir: THREE.Vector3, max: number, skip: number) {
    let s = skip; // the worm's own height above the ground
    for (let i = 0; i < 64 && s < max; i++) {
      const d = rockDistance(ASHFALL_HOLES, arr(q.copy(from).addScaledVector(dir, s))).d - Math.min(MARGIN, s * 0.3);
      if (d < 0.5) return Math.max(skip, s);
      s += Math.max(d * 0.9, 1);
    }
    return Math.min(s, max);
  }

  private place(head: THREE.Vector3, wormRadius: number, dt: number) {
    const fwd = tangent(carry(this.ctrlFwd, this.ctrlUp, this.viewUp), this.viewUp);
    const f = this.forward.set(fwd.x, fwd.y, fwd.z);
    const u = this.up.set(this.viewUp.x, this.viewUp.y, this.viewUp.z);

    let wantHeight = 520 + wormRadius * 14;
    if (head.length() < MID_RADIUS) wantHeight = Math.min(wantHeight, INNER_RADIUS * 0.8); // stay inside the shell
    this.height += (wantHeight - this.height) * (1 - Math.exp(-dt * 2));

    // Come in close where the view is side-on to the planet, i.e. half way through an opening.
    const level = Math.abs(u.dot(this.target)) / this.target.length();
    const k = THREE.MathUtils.smoothstep(level, 0.1, 0.95);
    const full = this.height * Math.hypot(1, 0.42);
    const back = b.copy(u).addScaledVector(f, -0.42).normalize();
    const near = CLOSE_UP + wormRadius;
    const free = this.clearance(this.target, back, full, wormRadius * 0.5);
    const want = Math.min(near + (full - near) * k, free);
    this.dist += (want - this.dist) * (1 - Math.exp(-dt * (want < this.dist ? 14 : 6)));
    this.dist = Math.min(this.dist, free);
    this.camera.position.copy(this.target).addScaledVector(back, this.dist);
    // A wider lens makes up for the shorter distance, so you still see where you're going.
    const fov = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(2 * Math.atan((full * 0.26) / this.dist)), FOV, WIDEST);
    if (Math.abs(fov - this.camera.fov) > 0.01) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
    this.camera.up.copy(u);
    this.camera.lookAt(this.target);
  }

  /** Jump straight to a point, facing `forward` (used on spawn). */
  readonly snapCamera = (head: THREE.Vector3, forward: THREE.Vector3) => {
    this.target.copy(head);
    this.past = [];
    this.last = null;
    this.ctrlUp = surfaceUp(ASHFALL_HOLES, arr(head));
    this.ctrlFwd = tangent(arr(forward), this.ctrlUp);
    this.viewUp = this.averageUp(arr(head), this.ctrlUp, this.ctrlFwd);
    this.height = head.length() < MID_RADIUS ? INNER_RADIUS * 0.8 : 600;
    this.dist = this.height;
  };

  /** Turn a screen-space direction (dx right, dy down) into a world direction along the ground at your head. */
  readonly screenToWorld = (dx: number, dy: number): THREE.Vector3 => {
    const { ctrlFwd, ctrlUp } = this;
    const fwd = new THREE.Vector3(ctrlFwd.x, ctrlFwd.y, ctrlFwd.z);
    const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(ctrlUp.x, ctrlUp.y, ctrlUp.z)).normalize();
    return fwd.multiplyScalar(-dy).addScaledVector(right, dx).normalize();
  };

  /** The ground's up that screenToWorld's directions lie on. */
  readonly controlUp = (): Vec3 => this.ctrlUp;

  /** The control frame (for the radar): point under the camera, screen-up tangent, surface up. */
  readonly frame = () => ({
    target: this.target.clone(),
    forward: new THREE.Vector3(this.ctrlFwd.x, this.ctrlFwd.y, this.ctrlFwd.z),
    up: new THREE.Vector3(this.ctrlUp.x, this.ctrlUp.y, this.ctrlUp.z),
  });
}

const q = new THREE.Vector3();
const b = new THREE.Vector3();
const arr = (p: THREE.Vector3): Vec3 => ({ x: p.x, y: p.y, z: p.z });
const plus = (a: Vec3, c: Vec3): Vec3 => ({ x: a.x + c.x, y: a.y + c.y, z: a.z + c.z });
const clamp = (x: number) => Math.max(-1, Math.min(1, x));

/** The rotation from one unit direction to a nearby one, as axis × angle. */
function turnBetween(from: Vec3, to: Vec3): Vec3 {
  const axis = cross(from, to);
  const s = Math.hypot(axis.x, axis.y, axis.z);
  return s < 1e-9 ? axis : scale(axis, Math.atan2(s, dot(from, to)) / s);
}

function rotate(v: Vec3, axis: Vec3, angle: number): Vec3 {
  const l = Math.hypot(axis.x, axis.y, axis.z);
  if (l < 1e-9) return v;
  const a = scale(axis, 1 / l);
  const c = Math.cos(angle);
  return normalize(plus(plus(scale(v, c), scale(cross(a, v), Math.sin(angle))), scale(a, dot(a, v) * (1 - c))));
}
