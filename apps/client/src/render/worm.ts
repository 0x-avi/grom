import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { radiusFor, segmentTaper, type NetWorm } from "@worm/sim";
import { BodyLayout } from "./layout";

/** The worm fields the renderer needs (server snapshots provide these). */
export type RenderWorm = Pick<NetWorm, "id" | "alive" | "boosting" | "exiting" | "far" | "mass" | "hue" | "heading" | "segments">;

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
const SWELL = 0.07;
/** The model's poses, in morph-target order: 0 and 1 are Eat's (head) or Wind's (body), then these two. */
const STREAMLINE = 2;
const FLOAT = 3;
/** Wind trails round a boosting worm: lines per worm, pieces they cover, and room for everyone's. */
const STRANDS = 5;
const TRAIL_PIECES = 60;
/** Streaks flying off a boosting worm. */
const SPARKS = 56;
/** Two triangles per stretch of ribbon and per streak. */
/** The corners of a streak's two triangles: which end, and which side. */
const CORNERS = [[0, -1], [0, 1], [1, -1], [1, -1], [0, 1], [1, 1]];
const TRAIL_VERTS = 6 * (STRANDS * TRAIL_PIECES + SPARKS) * 20;

/** Boost and Glide, layered on the body's own motion; `boost` and `glide` run 0 to 1. The flutter rolls toward the tail. */
function flightPose(out: number[], time: number, i: number, boost: number, glide: number) {
  const phase = ((time - 0.029 * i) * Math.PI * 2) / 0.6;
  const rest = Math.max(0, 1 - out[0] - out[1]); // a bite wins over both
  out[STREAMLINE] = rest * boost * (0.89 + 0.075 * Math.cos(2 * phase) + 0.035 * Math.cos(5 * phase));
  out[FLOAT] = rest * (1 - boost) * glide * (0.94 + 0.06 * Math.cos(phase * 0.5));
}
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
  private fx = new THREE.Vector3();
  private fz = new THREE.Vector3();
  private c = new THREE.Color();
  private u = new THREE.Vector3();
  private lastUp = new THREE.Vector3(0, 1, 0);
  private lastFwd = new THREE.Vector3(1, 0, 0);
  private layout = new BodyLayout();
  private weights = [0, 0, 0, 0];
  /** 0 to 1 per worm, eased, so boosting starts and stops smoothly. */
  private boosts = new Map<number, number>();
  private trails: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private trailVerts = 0;
  private a = new THREE.Vector3();
  private b = new THREE.Vector3();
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
    const lines = new THREE.BufferGeometry();
    for (const name of ["position", "color"]) lines.setAttribute(name, new THREE.BufferAttribute(new Float32Array(TRAIL_VERTS * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.trails = new THREE.Mesh(lines, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }));
    this.trails.frustumCulled = false;
    scene.add(this.trails);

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

  /** One glowing quad from `a` to `b`, turned to face the camera. */
  private streak(a: THREE.Vector3, b: THREE.Vector3, width: number, eye: THREE.Vector3, from: number, to: number) {
    if (this.trailVerts + 6 > TRAIL_VERTS || from + to < 0.01) return;
    const pos = this.trails.geometry.getAttribute("position") as THREE.BufferAttribute;
    const rgb = this.trails.geometry.getAttribute("color") as THREE.BufferAttribute;
    const wide = this.u.subVectors(b, a).cross(this.p.subVectors(eye, b)).setLength(width / 2);
    const { r, g, b: blue } = this.c;
    for (const [end, sign] of CORNERS) {
      const at = end ? b : a;
      const k = end ? to : from;
      pos.setXYZ(this.trailVerts, at.x + wide.x * sign, at.y + wide.y * sign, at.z + wide.z * sign);
      rgb.setXYZ(this.trailVerts++, r * k, g * k, blue * k);
    }
  }

  /** Boost: ribbons of wind over the body with bright pulses running to the tail, and streaks torn off its sides. */
  private trail(count: number, r: number, boost: number, time: number, hue: number, eye: THREE.Vector3) {
    const { ground, ups, fit } = this.layout;
    const pieces = Math.min(count - 1, TRAIL_PIECES);
    if (pieces < 2) return;
    /** A point `out` from the middle of piece i, `angle` round from its top; leaves the piece's forward in `fx`. */
    const around = (i: number, angle: number, out: number, to: THREE.Vector3) => {
      const g = ground[i];
      const near = ground[i ? i - 1 : 1];
      this.fx.set(near.x - g.x, near.y - g.y, near.z - g.z).multiplyScalar(i ? 1 : -1).normalize();
      this.fz.crossVectors(this.fx, ups[i]).normalize();
      return to.set(g.x, g.y, g.z).addScaledVector(ups[i], r * segmentTaper(i, count) + Math.cos(angle) * out).addScaledVector(this.fz, Math.sin(angle) * out);
    };
    for (let k = 0; k < STRANDS; k++) {
      const side = k - (STRANDS - 1) / 2;
      this.c.setHSL(k % 2 ? 0.52 : hue, 1, 0.62);
      let was = 0;
      for (let i = 0; i <= pieces; i++) {
        const ri = r * segmentTaper(i, count);
        around(i, side * 0.62 + 0.08 * Math.sin(i - time * 12 + k), ri * (1.35 + 0.1 * Math.cos(i * 1.5 - time * 9)), this.b);
        const power = fit[i] < 1 ? 0 : boost * Math.sin((Math.PI * (i + 1)) / (pieces + 2)) * (0.22 + 1.1 * Math.max(0, Math.cos(i * 0.7 - time * 18 + k * 2)) ** 3);
        if (i) this.streak(this.a, this.b, ri * 0.2, eye, was, power);
        was = power;
        this.a.copy(this.b);
      }
    }
    for (let k = 0; k < SPARKS; k++) {
      const seed = (k * 0.618034) % 1;
      const age = (time * (1.7 + seed) + k * 0.37) % 1;
      const i = Math.min(pieces, Math.floor(((k * 0.754877) % 1) * pieces));
      if (fit[i] < 1) continue;
      around(i, (seed - 0.5) * 3.4, r * (1.15 + age * 1.9), this.a);
      this.a.addScaledVector(this.fx, -age * r * 4);
      this.b.copy(this.a).addScaledVector(this.fx, -r * (0.7 + 1.3 * (1 - age)));
      this.c.setHSL(k % 3 ? hue : 0.52, 1, 0.68);
      this.streak(this.a, this.b, r * 0.11, eye, boost * (1 - age) * 1.3, 0);
    }
  }

  update(worms: Iterable<RenderWorm>, time: number, eye: THREE.Vector3) {
    const dt = Math.max(0, Math.min(0.1, time - this.lastTime));
    this.lastTime = time;
    let n = 0;
    const seen = new Set<number>();
    const wind = this.wind;
    this.trailVerts = 0;
    for (const w of worms) {
      if (!w.alive || w.far || !w.segments.length) continue;
      seen.add(w.id);
      const r = radiusFor(w.mass);
      const segs = w.segments;
      // The wave runs faster while boosting.
      const windTime = time * (w.boosting ? 2 : 1);
      this.layout.place(segs, r);
      const { ground: gp, ups, glide } = this.layout;
      let boost = this.boosts.get(w.id) ?? 0;
      boost += ((w.boosting ? 1 : 0) - boost) * (1 - Math.exp(-dt * 9));
      this.boosts.set(w.id, boost);
      if (boost > 0.015) this.trail(segs.length, r, boost, time, w.hue, eye);
      this.lastUp.copy(ups[segs.length - 1]);
      // Draw tail → head so pieces nearer the head render on top where they overlap.
      for (let i = segs.length - 1; i >= 1 && n < MAX_SEGMENTS; i--) {
        const rr = r * segmentTaper(i, segs.length) * this.layout.fit[i];
        if (!rr) continue; // buried under newer passes of its own body
        // Wind phase for this piece: the wave rolls from head to tail.
        const d = wind ? wind.duration : 2.4;
        const phase = (((windTime - i * WIND_DELAY) % d) + d) % d;
        const swell = 1 + SWELL * Math.sin((phase / d) * Math.PI * 2);
        const scale = (rr / SEGMENT_RADIUS) * swell;
        const g = gp[i];
        const ahead = gp[i - 1];
        this.fx.set(ahead.x - g.x, ahead.y - g.y, ahead.z - g.z);
        this.orientAlong(this.fx, ups[i]);
        this.p.set(g.x, g.y, g.z).addScaledVector(ups[i], SEGMENT_LIFT * scale);
        // In a tight crater a body can pass right by the camera: leave out what would fill the lens.
        if (this.p.distanceTo(eye) < rr * 2.2) continue;
        this.s.setScalar(scale);
        this.m.compose(this.p, this.q, this.s);
        this.body.setMatrixAt(n, this.m);
        if (wind) {
          wind.sample(phase, this.weights);
          // The idle sway gives way to flying.
          const calm = (1 - boost) * (1 - glide[i]);
          for (let k = 0; k < STREAMLINE; k++) this.weights[k] *= WIND_GAIN * calm;
          const [sweep, relax] = this.weights;
          this.weights[0] = this.weights[1] = 0;
          flightPose(this.weights, time, i, boost, glide[i]);
          this.weights[0] = sweep;
          this.weights[1] = relax;
          this.body.setMorphAt(n, this.morphProbe);
        }
        // Each player's colour, in slight bands; boost makes the body pulse brighter.
        const band = Math.floor(i / 3) % 2 === 0 ? 0.5 : 0.43;
        const glow = boost * (0.12 + 0.3 * Math.max(0, Math.cos(i * 0.55 - time * 22)) ** 4);
        if (w.exiting) {
          // Cashing out: the whole body ripples gold so everyone can spot the money leaving.
          const wave = 0.5 + 0.5 * Math.sin(time * 6 - i * 0.35);
          this.c.setHSL(0.12, 0.95, 0.45 + 0.25 * wave);
        } else this.c.setHSL(w.hue, 0.85, band + glow);
        this.body.setColorAt(n, this.c);
        n++;
      }

      // Head: local +x = heading, +y = up. In a tunnel it faces along the wall, the way it moves.
      const h0 = segs[0];
      const up = ups[0];
      const head = this.headFor(w);
      if (head) {
        const mesh = head.mesh;
        const scale = r / SEGMENT_RADIUS;
        const hg = gp[0];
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
        flightPose(this.weights, time, 0, boost, glide[0]);
        for (let k = 0; k < infl.length; k++) infl[k] = this.weights[k] ?? 0;
        const mat = mesh.material as THREE.MeshStandardMaterial;
        mat.emissiveIntensity = w.exiting ? 0.35 + 0.25 * Math.sin(time * 6) : 0.6 * boost;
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
    for (const id of this.boosts.keys()) if (!seen.has(id)) this.boosts.delete(id);
    for (const [id, h] of this.heads) if (!seen.has(id)) h.mesh.visible = false;
    for (const [id, b] of this.beams) if (!seen.has(id)) b.visible = false;

    this.trails.geometry.setDrawRange(0, this.trailVerts);
    for (const name of ["position", "color"]) this.trails.geometry.getAttribute(name).needsUpdate = this.trailVerts > 0;
    this.body.count = n;
    this.body.instanceMatrix.needsUpdate = true;
    if (this.body.instanceColor) this.body.instanceColor.needsUpdate = true;
    if (this.body.morphTexture) this.body.morphTexture.needsUpdate = true;
  }
}
