import * as THREE from "three";
import { groundVersion, toGround } from "./ground";
import { CONFIG, MID_RADIUS } from "@worm/sim";

export interface RenderPellet {
  x: number;
  y: number;
  z: number;
  value: number;
  hue: number;
}

const MAX_PELLETS = 16000;

/** Pellets never move, so where one rests, which way is up and its colour are worked out once. */
interface Placed {
  version: number;
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  r: number;
  color: THREE.Color;
}

/** All pellets in one InstancedMesh: glowing, gently bobbing orbs sized by value. */
export class PelletRenderer {
  private mesh: THREE.InstancedMesh;
  private placed = new WeakMap<RenderPellet, Placed>();

  constructor(scene: THREE.Scene) {
    const geo = new THREE.SphereGeometry(1, 10, 8);
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.3, emissive: 0xffffff, emissiveIntensity: 0.35 });
    this.mesh = new THREE.InstancedMesh(geo, mat, MAX_PELLETS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false; // see WormRenderer: stale instance bounds would cull pellets
    scene.add(this.mesh);
  }

  private place(pel: RenderPellet): Placed {
    const len = Math.hypot(pel.x, pel.y, pel.z);
    const k = (len >= MID_RADIUS ? 1 : -1) / len;
    const g = toGround(pel, { x: 0, y: 0, z: 0 });
    const at: Placed = {
      version: groundVersion,
      ...g,
      nx: pel.x * k,
      ny: pel.y * k,
      nz: pel.z * k,
      r: CONFIG.pelletBaseRadius * (0.8 + Math.sqrt(pel.value) * 0.45),
      color: new THREE.Color().setHSL(pel.hue, 0.85, 0.6),
    };
    this.placed.set(pel, at);
    return at;
  }

  update(pellets: Iterable<RenderPellet>, time: number) {
    const m = this.mesh.instanceMatrix.array;
    let n = 0;
    for (const pel of pellets) {
      if (n >= MAX_PELLETS) break;
      let at = this.placed.get(pel);
      if (!at || at.version !== groundVersion) at = this.place(pel);
      const up = at.r + 2 + Math.sin(time * 3 + pel.hue * 50) * 1.5;
      // No rotation: the matrix is only a size and a position (its other cells start at zero).
      const o = n * 16;
      m[o] = m[o + 5] = m[o + 10] = at.r;
      m[o + 12] = at.x + at.nx * up;
      m[o + 13] = at.y + at.ny * up;
      m[o + 14] = at.z + at.nz * up;
      m[o + 15] = 1;
      this.mesh.setColorAt(n, at.color);
      n++;
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}
