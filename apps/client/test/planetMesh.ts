import { readFileSync } from "node:fs";
import * as THREE from "three";
import { buildAshfall } from "../src/render/planet";

/** Reads a GLB's mesh positions, without textures (Node has no image loader). */
function model(file: string): THREE.Object3D {
  const b = readFileSync(new URL(`../public/models/${file}`, import.meta.url));
  const n = b.readUInt32LE(12);
  const j = JSON.parse(b.subarray(20, 20 + n).toString());
  const bin = 20 + n + 8;
  const root = new THREE.Group();
  for (const p of j.meshes[0].primitives) {
    const a = j.accessors[p.attributes.POSITION];
    const v = j.bufferViews[a.bufferView];
    const at = bin + (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const stride = v.byteStride ?? 12;
    const pos = new Float32Array(a.count * 3);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < 3; k++) pos[i * 3 + k] = b.readFloatLE(at + i * stride + k * 4);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    root.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ name: j.materials[p.material].name })));
  }
  return root;
}

const CELL = 24;
const OFF = 1000;

/** Every triangle of the drawn planet, in a grid for fast distance and ray queries. */
export class PlanetMesh {
  readonly tri: Float64Array;
  private readonly cells = new Map<number, number[]>();
  /** Last query that looked at each triangle, so one spanning several cells is only tested once. */
  private readonly stamp: Int32Array;
  private query = 0;

  constructor() {
    const t: number[] = [];
    for (const m of buildAshfall(model("ashfall.glb")).children) {
      const g = (m as THREE.Mesh).geometry;
      const p = g.attributes.position;
      const idx = g.index;
      const count = idx ? idx.count : p.count;
      for (let i = 0; i < count; i++) {
        const k = idx ? idx.getX(i) : i;
        t.push(p.getX(k), p.getY(k), p.getZ(k));
      }
    }
    this.tri = new Float64Array(t);
    this.stamp = new Int32Array(t.length / 9);
    for (let i = 0; i < t.length; i += 9) {
      const lo = [0, 1, 2].map((k) => Math.floor((Math.min(t[i + k], t[i + 3 + k], t[i + 6 + k]) + OFF) / CELL));
      const hi = [0, 1, 2].map((k) => Math.floor((Math.max(t[i + k], t[i + 3 + k], t[i + 6 + k]) + OFF) / CELL));
      for (let x = lo[0]; x <= hi[0]; x++)
        for (let y = lo[1]; y <= hi[1]; y++)
          for (let z = lo[2]; z <= hi[2]; z++) {
            const key = (x * 128 + y) * 128 + z;
            const c = this.cells.get(key);
            if (c) c.push(i);
            else this.cells.set(key, [i]);
          }
    }
  }

  /** Distance to the nearest triangle, up to `max`. */
  distance(p: THREE.Vector3, max: number): number {
    const c = [p.x, p.y, p.z];
    const lo = c.map((v) => Math.floor((v - max + OFF) / CELL));
    const hi = c.map((v) => Math.floor((v + max + OFF) / CELL));
    let best = max * max;
    const q = ++this.query;
    const t = this.tri;
    for (let x = lo[0]; x <= hi[0]; x++)
      for (let y = lo[1]; y <= hi[1]; y++)
        for (let z = lo[2]; z <= hi[2]; z++)
          for (const i of this.cells.get((x * 128 + y) * 128 + z) ?? []) {
            if (this.stamp[i / 9] === q) continue;
            this.stamp[i / 9] = q;
            let far = 0; // quick reject by bounding box
            for (let k = 0; k < 3; k++) {
              const u = t[i + k];
              const v = t[i + 3 + k];
              const w = t[i + 6 + k];
              const e = Math.max(Math.min(u, v, w) - c[k], c[k] - Math.max(u, v, w), 0);
              far += e * e;
            }
            if (far < best) best = Math.min(best, this.triDist2(i, p));
          }
    return Math.sqrt(best);
  }

  private readonly T = new THREE.Triangle();
  private readonly o = new THREE.Vector3();
  private triDist2(i: number, p: THREE.Vector3) {
    const t = this.tri;
    this.T.a.set(t[i], t[i + 1], t[i + 2]);
    this.T.b.set(t[i + 3], t[i + 4], t[i + 5]);
    this.T.c.set(t[i + 6], t[i + 7], t[i + 8]);
    return this.T.closestPointToPoint(p, this.o).distanceToSquared(p);
  }

  /** Distance from a to the first triangle on the way to b, or Infinity. */
  ray(a: THREE.Vector3, b: THREE.Vector3): number {
    const d = [b.x - a.x, b.y - a.y, b.z - a.z];
    const L = Math.hypot(d[0], d[1], d[2]);
    for (let k = 0; k < 3; k++) d[k] /= L;
    const o = [a.x, a.y, a.z];
    const c = o.map((v) => Math.floor((v + OFF) / CELL));
    const step = d.map((v) => (v > 0 ? 1 : -1));
    const next = d.map((v, k) => (v === 0 ? Infinity : ((c[k] + (v > 0 ? 1 : 0)) * CELL - OFF - o[k]) / v));
    const del = d.map((v) => (v === 0 ? Infinity : CELL / Math.abs(v)));
    let best = L;
    let hit = false;
    const T = this.tri;
    for (let at = 0; at <= best; ) {
      for (const i of this.cells.get((c[0] * 128 + c[1]) * 128 + c[2]) ?? []) {
        const e1 = [T[i + 3] - T[i], T[i + 4] - T[i + 1], T[i + 5] - T[i + 2]];
        const e2 = [T[i + 6] - T[i], T[i + 7] - T[i + 1], T[i + 8] - T[i + 2]];
        const px = d[1] * e2[2] - d[2] * e2[1];
        const py = d[2] * e2[0] - d[0] * e2[2];
        const pz = d[0] * e2[1] - d[1] * e2[0];
        const det = e1[0] * px + e1[1] * py + e1[2] * pz;
        if (Math.abs(det) < 1e-9) continue;
        const sx = o[0] - T[i];
        const sy = o[1] - T[i + 1];
        const sz = o[2] - T[i + 2];
        const u = (sx * px + sy * py + sz * pz) / det;
        if (u < 0 || u > 1) continue;
        const qx = sy * e1[2] - sz * e1[1];
        const qy = sz * e1[0] - sx * e1[2];
        const qz = sx * e1[1] - sy * e1[0];
        const v = (d[0] * qx + d[1] * qy + d[2] * qz) / det;
        if (v < 0 || u + v > 1) continue;
        const t = (e2[0] * qx + e2[1] * qy + e2[2] * qz) / det;
        if (t > 1e-6 && t < best) {
          best = t;
          hit = true;
        }
      }
      const k = next[0] < next[1] ? (next[0] < next[2] ? 0 : 2) : next[1] < next[2] ? 1 : 2;
      at = next[k];
      next[k] += del[k];
      c[k] += step[k];
    }
    return hit ? best : Infinity;
  }
}
