import * as THREE from "three";
import { MID_RADIUS, radiusFor, segmentTaper, type NetWorm } from "@worm/sim";

/** The worm fields the renderer needs (server snapshots provide these). */
export type RenderWorm = Pick<NetWorm, "id" | "alive" | "boosting" | "exiting" | "far" | "mass" | "hue" | "heading" | "segments">;

const MAX_SEGMENTS = 4000;

/** Draws every worm's body with one InstancedMesh of spheres, plus a head with eyes per worm. */
export class WormRenderer {
  private body: THREE.InstancedMesh;
  private heads = new Map<number, THREE.Group>();
  /** Gold light beams over worms that are cashing out, visible from far away. */
  private beams = new Map<number, THREE.Mesh>();
  private beamGeo = new THREE.CylinderGeometry(1, 1, 1, 16, 1, true).translate(0, 0.5, 0);
  private beamMat = new THREE.MeshBasicMaterial({ color: 0xffc83c, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  private yAxis = new THREE.Vector3(0, 1, 0);
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private s = new THREE.Vector3();
  private p = new THREE.Vector3();
  private n = new THREE.Vector3();
  private fx = new THREE.Vector3();
  private fz = new THREE.Vector3();
  private c = new THREE.Color();

  constructor(private scene: THREE.Scene) {
    const geo = new THREE.SphereGeometry(1, 16, 12);
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.45, metalness: 0.05 });
    this.body = new THREE.InstancedMesh(geo, mat, MAX_SEGMENTS);
    this.body.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.body.count = 0;
    // Instances move every frame; three's cached bounding sphere goes stale and would cull the worm.
    this.body.frustumCulled = false;
    scene.add(this.body);
  }

  private headFor(w: RenderWorm): THREE.Group {
    let g = this.heads.get(w.id);
    if (g) return g;
    g = new THREE.Group();
    const white = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 });
    const black = new THREE.MeshBasicMaterial({ color: 0x0a0a0a });
    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.38, 12, 10), white);
      eye.position.set(0.72, 0.4, side * 0.42);
      const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.2, 10, 8), black);
      pupil.position.set(0.98, 0.46, side * 0.45);
      g.add(eye, pupil);
    }
    this.scene.add(g);
    this.heads.set(w.id, g);
    return g;
  }

  update(worms: Iterable<RenderWorm>, time: number) {
    let n = 0;
    const seen = new Set<number>();
    for (const w of worms) {
      if (!w.alive || w.far || !w.segments.length) continue;
      seen.add(w.id);
      const r = radiusFor(w.mass);
      const segs = w.segments;
      // Draw tail → head so the head renders on top where spheres overlap.
      for (let i = segs.length - 1; i >= 0 && n < MAX_SEGMENTS; i--) {
        const seg = segs[i];
        const taper = segmentTaper(i, segs.length);
        const rr = r * taper;
        // Lift each segment off its surface (outward outside, inward inside the shell).
        this.n.set(seg.x, seg.y, seg.z);
        this.n.multiplyScalar((this.n.length() >= MID_RADIUS ? 1 : -1) / this.n.length());
        this.p.set(seg.x, seg.y, seg.z).addScaledVector(this.n, rr * 0.75);
        this.s.setScalar(rr);
        this.m.compose(this.p, this.q, this.s);
        this.body.setMatrixAt(n, this.m);
        // Placeholder stripes; boost makes the body pulse brighter.
        const stripe = Math.floor(i / 3) % 2 === 0 ? 0.55 : 0.45;
        const glow = w.boosting ? 0.15 + 0.1 * Math.sin(time * 20 - i * 0.6) : 0;
        if (w.exiting) {
          // Cashing out: the whole body ripples gold so everyone can spot the money leaving.
          const wave = 0.5 + 0.5 * Math.sin(time * 6 - i * 0.35);
          this.c.setHSL(0.12, 0.95, 0.45 + 0.25 * wave);
        } else this.c.setHSL(w.hue, 0.75, stripe + glow);
        this.body.setColorAt(n, this.c);
        n++;
      }

      // Head: local +x = heading, +y = surface normal.
      const head = this.headFor(w);
      const h0 = segs[0];
      this.n.set(h0.x, h0.y, h0.z);
      this.n.multiplyScalar((this.n.length() >= MID_RADIUS ? 1 : -1) / this.n.length());
      this.fx.set(w.heading.x, w.heading.y, w.heading.z);
      this.fz.crossVectors(this.fx, this.n);
      this.m.makeBasis(this.fx, this.n, this.fz);
      head.quaternion.setFromRotationMatrix(this.m);
      head.position.set(h0.x, h0.y, h0.z).addScaledVector(this.n, r * 1.08 * 0.75);
      head.scale.setScalar(r * 1.08);
      head.visible = true;

      let beam = this.beams.get(w.id);
      if (w.exiting) {
        if (!beam) {
          beam = new THREE.Mesh(this.beamGeo, this.beamMat);
          beam.frustumCulled = false;
          this.scene.add(beam);
          this.beams.set(w.id, beam);
        }
        beam.visible = true;
        beam.position.set(h0.x, h0.y, h0.z);
        beam.quaternion.setFromUnitVectors(this.yAxis, this.n);
        const pulse = 1 + 0.25 * Math.sin(time * 6);
        beam.scale.set(r * 0.9 * pulse, 700, r * 0.9 * pulse);
      } else if (beam) beam.visible = false;
    }
    for (const [id, g] of this.heads) if (!seen.has(id)) g.visible = false;
    for (const [id, b] of this.beams) if (!seen.has(id)) b.visible = false;

    this.body.count = n;
    this.body.instanceMatrix.needsUpdate = true;
    if (this.body.instanceColor) this.body.instanceColor.needsUpdate = true;
  }
}
