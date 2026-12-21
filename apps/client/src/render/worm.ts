import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MID_RADIUS, radiusFor, segmentTaper, type NetWorm } from "@worm/sim";

/** The worm fields the renderer needs (server snapshots provide these). */
export type RenderWorm = Pick<NetWorm, "id" | "alive" | "boosting" | "exiting" | "far" | "mass" | "hue" | "heading" | "segments">;

const MAX_SEGMENTS = 4000;
/** Riftworm models: +X forward, +Y up, about 0.95 units in radius. */
const MODEL_RADIUS = 0.95;
/** Hue of the model's own pink, so heads can be shifted to each worm's hue. */
const BASE_HUE = 0.94;

/** Loads one GLB and returns its first mesh's geometry with node transforms baked in. */
async function loadGeometry(url: string): Promise<THREE.BufferGeometry> {
  const gltf = await new GLTFLoader().loadAsync(url);
  gltf.scene.updateMatrixWorld(true);
  let geo: THREE.BufferGeometry | null = null;
  gltf.scene.traverse((o) => {
    if (!geo && (o as THREE.Mesh).isMesh) {
      const mesh = o as THREE.Mesh;
      geo = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
    }
  });
  if (!geo) throw new Error(`no mesh in ${url}`);
  return geo;
}

/** Turns vertex colours into a brightness mask, so the per-instance colour paints the body. */
function toMask(geo: THREE.BufferGeometry) {
  const col = geo.getAttribute("color") as THREE.BufferAttribute;
  const lum: number[] = [];
  for (let i = 0; i < col.count; i++) lum.push(Math.max(col.getX(i), col.getY(i), col.getZ(i)));
  const top = Math.max(...lum);
  for (let i = 0; i < col.count; i++) {
    const v = Math.min(1, (lum[i] / top) * 1.15);
    col.setXYZ(i, v, v, v);
  }
  col.needsUpdate = true;
}

/** A head geometry recoloured for one worm: every vertex colour's hue is shifted to the worm's hue. */
function tintedHead(base: THREE.BufferGeometry, hue: number): THREE.BufferGeometry {
  const geo = base.clone();
  const col = geo.getAttribute("color") as THREE.BufferAttribute;
  const c = new THREE.Color();
  const hsl = { h: 0, s: 0, l: 0 };
  for (let i = 0; i < col.count; i++) {
    c.setRGB(col.getX(i), col.getY(i), col.getZ(i));
    c.getHSL(hsl);
    c.setHSL((hsl.h + hue - BASE_HUE + 2) % 1, hsl.s, hsl.l);
    col.setXYZ(i, c.r, c.g, c.b);
  }
  col.needsUpdate = true;
  return geo;
}

/** Draws worm bodies as one InstancedMesh of Riftworm segments, plus a Riftworm head per worm. */
export class WormRenderer {
  private body: THREE.InstancedMesh;
  private headBase: THREE.BufferGeometry | null = null;
  private heads = new Map<number, { mesh: THREE.Mesh; hue: number }>();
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
    // Plain white spheres until the model loads.
    const sphere = new THREE.SphereGeometry(MODEL_RADIUS, 16, 12);
    sphere.setAttribute("color", new THREE.Float32BufferAttribute(new Array(sphere.attributes.position.count * 3).fill(1), 3));
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.6, metalness: 0.05 });
    this.body = new THREE.InstancedMesh(sphere, mat, MAX_SEGMENTS);
    this.body.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.body.count = 0;
    // Instances move every frame; three's cached bounding sphere goes stale and would cull the worm.
    this.body.frustumCulled = false;
    scene.add(this.body);

    const base = import.meta.env.BASE_URL;
    loadGeometry(`${base}models/riftworm-segment.glb`)
      .then((geo) => {
        toMask(geo);
        this.body.geometry.dispose();
        this.body.geometry = geo;
      })
      .catch((e) => console.warn("segment model failed to load, keeping spheres", e));
    loadGeometry(`${base}models/riftworm-head.glb`)
      .then((geo) => {
        this.headBase = geo;
        // Rebuild heads made before the model arrived.
        for (const [id, h] of this.heads) {
          this.scene.remove(h.mesh);
          h.mesh.geometry.dispose();
          this.heads.delete(id);
        }
      })
      .catch((e) => console.warn("head model failed to load", e));
  }

  private headFor(w: RenderWorm): THREE.Mesh | null {
    if (!this.headBase) return null;
    const have = this.heads.get(w.id);
    if (have && have.hue === w.hue) return have.mesh;
    if (have) {
      this.scene.remove(have.mesh);
      have.mesh.geometry.dispose();
    }
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.55, metalness: 0.05, emissive: 0xffb020, emissiveIntensity: 0 });
    const mesh = new THREE.Mesh(tintedHead(this.headBase, w.hue), mat);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    this.heads.set(w.id, { mesh, hue: w.hue });
    return mesh;
  }

  /** Builds a rotation with local +X along `forward` and +Y along `up` (surface normal). */
  private orient(forward: THREE.Vector3, up: THREE.Vector3) {
    // Remove any part of forward along the normal so the piece lies flat on the surface.
    forward.addScaledVector(up, -forward.dot(up));
    if (forward.lengthSq() < 1e-8) forward.set(1, 0, 0).addScaledVector(up, -up.x);
    forward.normalize();
    this.fz.crossVectors(forward, up);
    this.m.makeBasis(forward, up, this.fz);
    this.q.setFromRotationMatrix(this.m);
  }

  private normalAt(x: number, y: number, z: number) {
    this.n.set(x, y, z);
    // Outward on the outer surface, inward on the inner one.
    this.n.multiplyScalar((this.n.length() >= MID_RADIUS ? 1 : -1) / this.n.length());
    return this.n;
  }

  update(worms: Iterable<RenderWorm>, time: number) {
    let n = 0;
    const seen = new Set<number>();
    for (const w of worms) {
      if (!w.alive || w.far || !w.segments.length) continue;
      seen.add(w.id);
      const r = radiusFor(w.mass);
      const segs = w.segments;
      // Draw tail → head so pieces nearer the head render on top where they overlap.
      for (let i = segs.length - 1; i >= 1 && n < MAX_SEGMENTS; i--) {
        const seg = segs[i];
        const rr = r * segmentTaper(i, segs.length);
        const up = this.normalAt(seg.x, seg.y, seg.z);
        const ahead = segs[i - 1];
        this.fx.set(ahead.x - seg.x, ahead.y - seg.y, ahead.z - seg.z);
        this.orient(this.fx, up);
        this.p.set(seg.x, seg.y, seg.z).addScaledVector(up, rr * 0.75);
        this.s.setScalar(rr / MODEL_RADIUS);
        this.m.compose(this.p, this.q, this.s);
        this.body.setMatrixAt(n, this.m);
        // Each player's colour, in slight bands; boost makes the body pulse brighter.
        const band = Math.floor(i / 3) % 2 === 0 ? 0.5 : 0.43;
        const glow = w.boosting ? 0.12 + 0.1 * Math.sin(time * 20 - i * 0.6) : 0;
        if (w.exiting) {
          // Cashing out: the whole body ripples gold so everyone can spot the money leaving.
          const wave = 0.5 + 0.5 * Math.sin(time * 6 - i * 0.35);
          this.c.setHSL(0.12, 0.95, 0.45 + 0.25 * wave);
        } else this.c.setHSL(w.hue, 0.85, band + glow);
        this.body.setColorAt(n, this.c);
        n++;
      }

      // Head: local +x = heading, +y = surface normal.
      const h0 = segs[0];
      const up = this.normalAt(h0.x, h0.y, h0.z);
      const head = this.headFor(w);
      if (head) {
        this.fx.set(w.heading.x, w.heading.y, w.heading.z);
        this.orient(this.fx, up);
        head.quaternion.copy(this.q);
        head.position.set(h0.x, h0.y, h0.z).addScaledVector(up, r * 1.08 * 0.75);
        head.scale.setScalar((r * 1.12) / MODEL_RADIUS);
        head.visible = true;
        const mat = head.material as THREE.MeshStandardMaterial;
        mat.emissiveIntensity = w.exiting ? 0.35 + 0.25 * Math.sin(time * 6) : w.boosting ? 0.15 : 0;
      }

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
        beam.quaternion.setFromUnitVectors(this.yAxis, up);
        const pulse = 1 + 0.25 * Math.sin(time * 6);
        beam.scale.set(r * 0.9 * pulse, 700, r * 0.9 * pulse);
      } else if (beam) beam.visible = false;
    }
    for (const [id, h] of this.heads) if (!seen.has(id)) h.mesh.visible = false;
    for (const [id, b] of this.beams) if (!seen.has(id)) b.visible = false;

    this.body.count = n;
    this.body.instanceMatrix.needsUpdate = true;
    if (this.body.instanceColor) this.body.instanceColor.needsUpdate = true;
  }
}
