import * as THREE from "three";
import { toGround } from "./ground";
import { CONFIG, MID_RADIUS } from "@worm/sim";

export interface RenderPellet {
  x: number;
  y: number;
  z: number;
  value: number;
  hue: number;
}

const MAX_PELLETS = 16000;

/** All pellets in one InstancedMesh: glowing, gently bobbing orbs sized by value. */
export class PelletRenderer {
  private mesh: THREE.InstancedMesh;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private s = new THREE.Vector3();
  private p = new THREE.Vector3();
  private n = new THREE.Vector3();
  private c = new THREE.Color();

  constructor(scene: THREE.Scene) {
    const geo = new THREE.SphereGeometry(1, 10, 8);
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.3, emissive: 0xffffff, emissiveIntensity: 0.35 });
    this.mesh = new THREE.InstancedMesh(geo, mat, MAX_PELLETS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false; // see WormRenderer: stale instance bounds would cull pellets
    scene.add(this.mesh);
  }

  private g = { x: 0, y: 0, z: 0 };

  update(pellets: Iterable<RenderPellet>, time: number) {
    let n = 0;
    for (const pel of pellets) {
      if (n >= MAX_PELLETS) break;
      const r = CONFIG.pelletBaseRadius * (0.8 + Math.sqrt(pel.value) * 0.45);
      const bob = Math.sin(time * 3 + pel.hue * 50) * 1.5;
      this.n.set(pel.x, pel.y, pel.z);
      this.n.multiplyScalar((this.n.length() >= MID_RADIUS ? 1 : -1) / this.n.length());
      toGround(pel, this.g);
      this.p.set(this.g.x, this.g.y, this.g.z).addScaledVector(this.n, r + 2 + bob);
      this.s.setScalar(r);
      this.m.compose(this.p, this.q, this.s);
      this.mesh.setMatrixAt(n, this.m);
      this.c.setHSL(pel.hue, 0.85, 0.6);
      this.mesh.setColorAt(n, this.c);
      n++;
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}
