import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { ASHFALL_HOLES, CONFIG, radiusFor, segmentTaper, surfaceUp, type NetWorm } from "@worm/sim";
import { toGround } from "./ground";

/** The worm fields the renderer needs (server snapshots provide these). */
export type RenderWorm = Pick<NetWorm, "id" | "alive" | "boosting" | "exiting" | "far" | "shielded" | "mass" | "hue" | "heading" | "segments">;

const MAX_SEGMENTS = 4000;
/**
 * Riftworm "Surface motion" models: +X forward, +Y away from the planet, morph-target animated.
 * A segment's body is SEGMENT_RADIUS units round; its pivot sits SEGMENT_LIFT above the ground,
 * the head's HEAD_LIFT above it (the 17° resting pitch is already in the head geometry).
 */
const SEGMENT_RADIUS = 0.915;
const SEGMENT_LIFT = 0.915;
const HEAD_LIFT = 1.08;
/** The Wind wave runs toward the tail with this delay per piece (seconds). */
const WIND_DELAY = 0.14;
/**
 * The game packs pieces about twice as tightly as the model's 1.07 pitch, hiding most of each
 * piece's spikes, so Wind (a 0.13-unit sweep) is amplified and given a matching swell to read.
 */
const WIND_GAIN = 2.2;
/** Pieces this close along the body overlap by design; only farther ones can cross over each other. */
const NEIGHBOURS = 8;
/** Tallest pile of its own body a worm climbs, in body radii. */
const MAX_STACK = 3.4;
const SWELL = 0.07;
/** Hue of the model's own pink, so heads can be shifted to each worm's hue. */
const BASE_HUE = 0.94;

/** Morph-weight keyframes of a glTF clip, sampled linearly. */
class WeightClip {
  constructor(
    private times: Float32Array,
    private values: Float32Array,
    private n: number,
    readonly duration: number,
  ) {}
  static from(clip: THREE.AnimationClip): WeightClip {
    const track = clip.tracks.find((t) => t.name.endsWith(".morphTargetInfluences"))!;
    const n = track.values.length / track.times.length;
    return new WeightClip(track.times as Float32Array, track.values as Float32Array, n, clip.duration);
  }
  sample(t: number, out: number[]) {
    const { times, values, n } = this;
    if (t <= times[0]) {
      for (let k = 0; k < n; k++) out[k] = values[k];
      return out;
    }
    const last = times.length - 1;
    if (t >= times[last]) {
      for (let k = 0; k < n; k++) out[k] = values[last * n + k];
      return out;
    }
    let i = 0;
    while (times[i + 1] < t) i++;
    const f = (t - times[i]) / (times[i + 1] - times[i]);
    for (let k = 0; k < n; k++) out[k] = values[i * n + k] + (values[(i + 1) * n + k] - values[i * n + k]) * f;
    return out;
  }
}

interface Loaded {
  geometry: THREE.BufferGeometry;
  clip: WeightClip;
}

/** Loads a GLB's first mesh (node transforms baked in) and its first animation's morph weights. */
async function loadModel(url: string): Promise<Loaded> {
  const gltf = await new GLTFLoader().loadAsync(url);
  gltf.scene.updateMatrixWorld(true);
  let geometry: THREE.BufferGeometry | null = null;
  gltf.scene.traverse((o) => {
    if (!geometry && (o as THREE.Mesh).isMesh) {
      const mesh = o as THREE.Mesh;
      geometry = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
    }
  });
  if (!geometry) throw new Error(`no mesh in ${url}`);
  return { geometry, clip: WeightClip.from(gltf.animations[0]) };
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

interface Head {
  mesh: THREE.Mesh;
  hue: number;
  lastMass: number;
  /** Seconds into the Eat clip, or -1 when not biting. */
  bite: number;
}

/**
 * Worm bodies: one InstancedMesh of Riftworm segments with per-instance morph weights (the Wind
 * wave rolling toward the tail). Heads: one mesh per worm, recoloured, playing Eat each time it picks up a pellet.
 */
export class WormRenderer {
  private body: THREE.InstancedMesh;
  private headModel: Loaded | null = null;
  private wind: WeightClip | null = null;
  private heads = new Map<number, Head>();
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
  private u = new THREE.Vector3();
  private lastUp = new THREE.Vector3(0, 1, 0);
  private lastFwd = new THREE.Vector3(1, 0, 0);
  /** Where each piece is drawn: the game position moved onto the real rock. */
  private ups: THREE.Vector3[] = [];
  private lift = new Float32Array(CONFIG.maxSegments + 1);
  private rawLift = new Float32Array(CONFIG.maxSegments + 1);
  private ground: { x: number; y: number; z: number }[] = [];
  private weights = [0, 0];
  /** Stand-in object whose morph weights InstancedMesh.setMorphAt copies. */
  private morphProbe = new THREE.Mesh();
  private lastTime = 0;

  constructor(private scene: THREE.Scene) {
    // Plain white spheres until the model loads.
    const sphere = new THREE.SphereGeometry(SEGMENT_RADIUS, 16, 12);
    sphere.setAttribute("color", new THREE.Float32BufferAttribute(new Array(sphere.attributes.position.count * 3).fill(1), 3));
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.6, metalness: 0.05 });
    this.body = new THREE.InstancedMesh(sphere, mat, MAX_SEGMENTS);
    this.body.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.body.count = 0;
    // Instances move every frame; three's cached bounding sphere goes stale and would cull the worm.
    this.body.frustumCulled = false;
    scene.add(this.body);
    this.morphProbe.morphTargetInfluences = this.weights;

    const base = import.meta.env.BASE_URL;
    loadModel(`${base}models/riftworm-segment.glb`)
      .then(({ geometry, clip }) => {
        toMask(geometry);
        this.body.geometry.dispose();
        this.body.geometry = geometry;
        this.body.updateMorphTargets();
        // Sized for every possible instance: setMorphAt would size it by the current count.
        const stride = geometry.morphAttributes.position.length + 1; // base influence + each target
        this.body.morphTexture = new THREE.DataTexture(new Float32Array(stride * MAX_SEGMENTS), stride, MAX_SEGMENTS, THREE.RedFormat, THREE.FloatType);
        (this.body.material as THREE.Material).needsUpdate = true;
        this.wind = clip;
      })
      .catch((e) => console.warn("segment model failed to load, keeping spheres", e));
    loadModel(`${base}models/riftworm-head.glb`)
      .then((m) => (this.headModel = m))
      .catch((e) => console.warn("head model failed to load", e));
  }

  private headFor(w: RenderWorm): Head | null {
    const model = this.headModel;
    if (!model) return null;
    const have = this.heads.get(w.id);
    if (have && have.hue === w.hue) return have;
    if (have) {
      this.scene.remove(have.mesh);
      have.mesh.geometry.dispose();
    }
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.55, metalness: 0.05, emissive: 0xffb020, emissiveIntensity: 0 });
    const mesh = new THREE.Mesh(tintedHead(model.geometry, w.hue), mat);
    mesh.updateMorphTargets();
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    const head: Head = { mesh, hue: w.hue, lastMass: w.mass, bite: -1 };
    this.heads.set(w.id, head);
    return head;
  }

  /**
   * Rotation for a body piece from its real 3D direction of travel (`forward`, toward the head)
   * and a preferred up. In a tunnel forward runs along the radius, so up comes from the
   * neighbouring piece instead of the surface: the body dives through without twisting.
   */
  private orientAlong(forward: THREE.Vector3, up: THREE.Vector3) {
    if (forward.lengthSq() < 1e-8) forward.copy(this.lastFwd);
    forward.normalize();
    this.u.copy(up).addScaledVector(forward, -up.dot(forward));
    if (this.u.lengthSq() < 0.05) this.u.copy(this.lastUp).addScaledVector(forward, -this.lastUp.dot(forward));
    if (this.u.lengthSq() < 1e-8) this.u.set(0, 1, 0).addScaledVector(forward, -forward.y);
    this.u.normalize();
    this.lastUp.copy(this.u);
    this.lastFwd.copy(forward);
    this.fz.crossVectors(forward, this.u);
    this.m.makeBasis(forward, this.u, this.fz);
    this.q.setFromRotationMatrix(this.m);
  }

  private upAt(p: { x: number; y: number; z: number }) {
    const u = surfaceUp(ASHFALL_HOLES, p);
    return this.n.set(u.x, u.y, u.z);
  }

  /**
   * Where a long worm's body crosses over itself (common at a crater it uses again and again), the
   * newer part climbs over the older one instead of passing through it. Fills `lift` with how far
   * each piece is raised off the ground, working from the tail (oldest) to the head.
   */
  private stack(count: number, r: number) {
    const { ground, ups, lift } = this;
    const cell = r * 2.2;
    const key = (x: number, y: number, z: number) => ((x + 512) * 1024 + (y + 512)) * 1024 + (z + 512);
    const cells = new Map<number, number[]>();
    const raw = this.rawLift;
    for (let i = count - 1; i >= 0; i--) {
      const ri = r * segmentTaper(i, count);
      const g = ground[i];
      const up = ups[i];
      const cx = g.x + up.x * ri;
      const cy = g.y + up.y * ri;
      const cz = g.z + up.z * ri;
      const kx = Math.floor(cx / cell);
      const ky = Math.floor(cy / cell);
      const kz = Math.floor(cz / cell);
      let best = 0;
      for (let a = -1; a <= 1; a++)
        for (let b = -1; b <= 1; b++)
          for (let c = -1; c <= 1; c++)
            for (const j of cells.get(key(kx + a, ky + b, kz + c)) ?? []) {
              if (j - i < NEIGHBOURS) continue;
              const uj = ups[j];
              if (up.x * uj.x + up.y * uj.y + up.z * uj.z < 0.4) continue; // across the gap, not underneath
              const rj = r * segmentTaper(j, count);
              const q = ground[j];
              const d = Math.hypot(cx - q.x - uj.x * rj, cy - q.y - uj.y * rj, cz - q.z - uj.z * rj);
              const touch = (ri + rj) * 0.92;
              if (d < touch) best = Math.max(best, raw[j] + Math.sqrt(touch * touch - d * d));
            }
      raw[i] = Math.min(best, r * MAX_STACK);
      const k = key(kx, ky, kz);
      const list = cells.get(k);
      if (list) list.push(i);
      else cells.set(k, [i]);
    }
    // Ease on and off the body underneath.
    for (let i = 0; i < count; i++) {
      let sum = 0;
      let ws = 0;
      for (let k = -4; k <= 4; k++) {
        const j = Math.max(0, Math.min(count - 1, i + k));
        const w = 5 - Math.abs(k);
        sum += raw[j] * w;
        ws += w;
      }
      lift[i] = Math.max(raw[i] * 0.9, sum / ws);
    }
  }

  update(worms: Iterable<RenderWorm>, time: number) {
    const dt = Math.max(0, Math.min(0.1, time - this.lastTime));
    this.lastTime = time;
    let n = 0;
    const seen = new Set<number>();
    const wind = this.wind;
    for (const w of worms) {
      if (!w.alive || w.far || !w.segments.length) continue;
      seen.add(w.id);
      const r = radiusFor(w.mass);
      const segs = w.segments;
      // The wave runs faster while boosting.
      const windTime = time * (w.boosting ? 2 : 1);
      while (this.ground.length < segs.length) {
        this.ground.push({ x: 0, y: 0, z: 0 });
        this.ups.push(new THREE.Vector3());
      }
      for (let i = 0; i < segs.length; i++) {
        toGround(segs[i], this.ground[i]);
        this.ups[i].copy(this.upAt(segs[i]));
      }
      this.stack(segs.length, r);
      const gp = this.ground;
      for (let i = 0; i < segs.length; i++) {
        const l = this.lift[i];
        gp[i].x += this.ups[i].x * l;
        gp[i].y += this.ups[i].y * l;
        gp[i].z += this.ups[i].z * l;
      }
      this.lastUp.copy(this.ups[segs.length - 1]);
      // Draw tail → head so pieces nearer the head render on top where they overlap.
      for (let i = segs.length - 1; i >= 1 && n < MAX_SEGMENTS; i--) {
        const rr = r * segmentTaper(i, segs.length);
        // Wind phase for this piece: the wave rolls from head to tail.
        const d = wind ? wind.duration : 2.4;
        const phase = (((windTime - i * WIND_DELAY) % d) + d) % d;
        const swell = 1 + SWELL * Math.sin((phase / d) * Math.PI * 2);
        const scale = (rr / SEGMENT_RADIUS) * swell;
        const g = gp[i];
        const ahead = gp[i - 1];
        this.fx.set(ahead.x - g.x, ahead.y - g.y, ahead.z - g.z);
        this.orientAlong(this.fx, this.ups[i]);
        this.p.set(g.x, g.y, g.z).addScaledVector(this.ups[i], SEGMENT_LIFT * scale);
        this.s.setScalar(scale);
        this.m.compose(this.p, this.q, this.s);
        this.body.setMatrixAt(n, this.m);
        if (wind) {
          wind.sample(phase, this.weights);
          for (let k = 0; k < this.weights.length; k++) this.weights[k] *= WIND_GAIN;
          this.body.setMorphAt(n, this.morphProbe);
        }
        // Each player's colour, in slight bands; boost makes the body pulse brighter.
        const band = Math.floor(i / 3) % 2 === 0 ? 0.5 : 0.43;
        const glow = w.boosting ? 0.12 + 0.1 * Math.sin(time * 20 - i * 0.6) : 0;
        if (w.exiting) {
          // Cashing out: the whole body ripples gold so everyone can spot the money leaving.
          const wave = 0.5 + 0.5 * Math.sin(time * 6 - i * 0.35);
          this.c.setHSL(0.12, 0.95, 0.45 + 0.25 * wave);
        } else if (w.shielded) this.c.setHSL(w.hue, 0.55, 0.62 + 0.14 * Math.sin(time * 10 - i * 0.4)); // can't be killed right now
        else this.c.setHSL(w.hue, 0.85, band + glow);
        this.body.setColorAt(n, this.c);
        n++;
      }

      // Head: local +x = heading, +y = up. In a tunnel it faces along the wall, the way it moves.
      const h0 = segs[0];
      const up = this.ups[0];
      const head = this.headFor(w);
      if (head) {
        const mesh = head.mesh;
        const scale = r / SEGMENT_RADIUS;
        const hg = this.ground[0];
        this.fx.set(w.heading.x, w.heading.y, w.heading.z);
        this.orientAlong(this.fx, up);
        mesh.quaternion.copy(this.q);
        mesh.position.set(hg.x, hg.y, hg.z).addScaledVector(up, HEAD_LIFT * scale);
        mesh.scale.setScalar(scale);
        mesh.visible = true;
        // Bite only when the worm actually picks up a pellet: the server shows its money going up.
        if (w.mass > head.lastMass && head.bite < 0) head.bite = 0;
        head.lastMass = w.mass;
        const eat = this.headModel!.clip;
        const infl = mesh.morphTargetInfluences!;
        if (head.bite >= 0) {
          eat.sample(head.bite, this.weights);
          head.bite += dt;
          if (head.bite > eat.duration) head.bite = -1;
        } else this.weights.fill(0);
        for (let k = 0; k < infl.length; k++) infl[k] = this.weights[k] ?? 0;
        const mat = mesh.material as THREE.MeshStandardMaterial;
        mat.emissiveIntensity = w.exiting ? 0.35 + 0.25 * Math.sin(time * 6) : w.shielded ? 0.3 + 0.2 * Math.sin(time * 10) : w.boosting ? 0.15 : 0;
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
    if (this.body.morphTexture) this.body.morphTexture.needsUpdate = true;
  }
}
