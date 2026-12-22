import * as THREE from "three";
import { MID_RADIUS, OUTER_RADIUS } from "@worm/sim";
import type { OrbitalSky } from "./orbitalSky";

type Sky = ReturnType<typeof OrbitalSky>;
type Arr = [number, number, number];

/** How much the sky's planets drift along with the view (1 = fixed on screen). They'd whip past otherwise. */
const FOLLOW = 0.85;
/** Seconds a planet may be out of sight before it forms again somewhere visible. */
const MISSING = 1;
/** Angular size of the two planets, radians (their drawn radius, rings included). */
const SIZE = [0.085, 0.055];

/**
 * Keeps the sky's show where you can see it. Our planet fills most of the screen, so the sky's
 * two planets would nearly always be hidden behind it. When one is, it forms again in open sky,
 * hangs there a few seconds, shatters, and re-forms.
 */
export class SkyShow {
  private readonly was = new THREE.Quaternion();
  private readonly missing = [9, 8];
  private readonly breakAt = [Infinity, Infinity];
  private last = 0;
  private started = false;
  private readonly v = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();

  constructor(private readonly sky: Sky) {}

  update(t: number, camera: THREE.PerspectiveCamera) {
    const dt = Math.min(0.1, Math.max(0, t - this.last));
    this.last = t;
    const now = camera.quaternion;
    if (this.started) {
      this.q.copy(now).multiply(this.was.invert());
      this.q.slerp(new THREE.Quaternion(), 1 - FOLLOW);
      for (const id of [0, 1]) this.sky.bodies[id + 1] = this.sky.bodies[id + 1].map((a) => this.v.fromArray(a).applyQuaternion(this.q).normalize().toArray() as Arr) as [Arr, Arr];
    }
    this.was.copy(now);
    this.started = true;
    if (camera.position.length() < MID_RADIUS) return; // inside the shell: sky only shows through craters

    for (const id of [0, 1]) {
      this.v.fromArray(this.sky.bodies[id + 1][0]);
      this.missing[id] = this.room(this.v, camera) > -SIZE[id] * 0.5 ? 0 : this.missing[id] + dt;
      if (this.missing[id] > MISSING) {
        const d = this.openSky(id, camera);
        if (!d) continue;
        const side = new THREE.Vector3(1, 0, 0).applyQuaternion(now);
        side.addScaledVector(d, -side.dot(d)).normalize();
        this.sky.form(id, t, d.toArray() as Arr, side.toArray() as Arr);
        this.missing[id] = 0;
        this.breakAt[id] = t + 4 + Math.random() * 3;
      } else if (t >= this.breakAt[id]) {
        this.sky.breakPlanet(id as 0 | 1, t);
        this.breakAt[id] = t + 15 + Math.random() * 8;
      }
    }
  }

  /** Radians of clear sky between a direction and the nearest thing hiding it: our planet or the screen's edge. */
  private room(d: THREE.Vector3, camera: THREE.PerspectiveCamera): number {
    const toCentre = camera.position.clone().negate();
    const far = toCentre.length();
    const ground = d.angleTo(toCentre) - Math.asin(Math.min(1, (OUTER_RADIUS * 1.03) / far));
    const p = d.clone().applyQuaternion(camera.quaternion.clone().invert());
    if (p.z >= -0.05) return -1;
    const h = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect);
    const v = THREE.MathUtils.degToRad(camera.fov / 2);
    const x = Math.abs(Math.atan2(p.x, -p.z));
    const y = Math.atan2(p.y, -p.z);
    return Math.min(ground, h - x, v - Math.abs(y));
  }

  /** The clearest of a handful of random spots on screen, away from the other planet. */
  private openSky(id: number, camera: THREE.PerspectiveCamera): THREE.Vector3 | null {
    const other = new THREE.Vector3().fromArray(this.sky.bodies[2 - id][0]);
    const panels = Array.from(document.querySelectorAll(".hud.panel, #lobby .panel")).map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0);
    const pad = (SIZE[id] / THREE.MathUtils.degToRad(camera.fov)) * window.innerHeight * 1.4;
    let best: THREE.Vector3 | null = null;
    let score = -0.5;
    for (let i = 0; i < 120; i++) {
      const nx = Math.random() * 1.9 - 0.95;
      const ny = Math.random() * 1.3 - 0.35;
      const d = new THREE.Vector3(nx, ny, 0.5).unproject(camera).sub(camera.position).normalize();
      const room = this.room(d, camera);
      if (room < 0) continue;
      const px = ((nx + 1) / 2) * window.innerWidth;
      const py = ((1 - ny) / 2) * window.innerHeight;
      // Behind a panel counts against a spot, but is better than nothing in a small window.
      const covered = panels.some((r) => px > r.left - pad && px < r.right + pad && py > r.top - pad && py < r.bottom + pad);
      const s = Math.min(room, SIZE[id]) - (covered ? 0.1 : 0) - Math.max(0, 0.35 - d.angleTo(other)) + Math.random() * 0.01;
      if (s > score) [best, score] = [d, s];
    }
    return best;
  }
}
