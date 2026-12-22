import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { ASHFALL_HOLES, ASHFALL_SCALE, INNER_RADIUS, LIP, OUTER_RADIUS, holeCoords, holePoint, holeShape, normalize, rimAt, toSurface, wallAt, type Hole } from "@worm/sim";
import { bakeGround } from "./ground";

/** How far around a crater the model's rock is reshaped to meet the game surface (more where the opening is widened a lot). */
const BLEND = 77;
const BLEND_SPARE = 28;

/**
 * The Ashfall planet, with its craters rebuilt from the game's own surface.
 *
 * The model's crust and interior keep their look, but around each opening the rock is moved so it
 * meets the crater's rounded lip exactly, and the lips and walls themselves are generated from the
 * same functions the worms walk on (packages/sim surface.ts). What you see is what you collide with.
 */
export function loadAshfall(): Promise<THREE.Group> {
  return new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}models/ashfall.glb`).then((gltf) => buildAshfall(gltf.scene));
}

/** Builds the drawn planet from the model's scene (separate from loading, so the crater test can run it too). */
export function buildAshfall(model: THREE.Object3D): THREE.Group {
  const planet = new THREE.Group();
  model.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mat = mesh.material as THREE.MeshStandardMaterial;
    mat.side = THREE.DoubleSide;
    if (mat.name === "Eroded strata") {
      mat.vertexColors = true;
      mat.flatShading = true;
      if (mat.map) mat.map.wrapS = mat.map.wrapT = THREE.RepeatWrapping;
      planet.add(new THREE.Mesh(craterGeometry(), mat));
      return;
    }
    const base = mat.name === "Oxidised crust" ? OUTER_RADIUS : INNER_RADIUS;
    const geo = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
    fitToCraters(geo, base);
    planet.add(new THREE.Mesh(geo, mat));
    bakeGround(geo.attributes.position.array as Float32Array, base);
  });
  return planet;
}

/** Scales the model up to game size and moves the rock around each opening to meet its lip. */
function fitToCraters(geo: THREE.BufferGeometry, base: number) {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const q = { x: pos.getX(i), y: pos.getY(i), z: pos.getZ(i) };
    let r = Math.hypot(q.x, q.y, q.z) * ASHFALL_SCALE;
    let n = normalize(q);
    // The nearest opening shapes this bit of rock.
    let best: { h: Hole; angle: number; d: number } | null = null;
    for (const h of ASHFALL_HOLES) {
      const { dist, angle } = holeCoords(h, n);
      if (dist > h.angle * OUTER_RADIUS + 200) continue;
      const d = dist - rimAt(h, angle); // distance outside the model's own rim
      if (!best || d < best.d) best = { h, angle, d };
    }
    if (best) {
      const { h, angle } = best;
      const d = best.d < 6 ? 0 : best.d; // under 6: a rim corner
      const lip = wallAt(h, angle) + LIP;
      const shift = lip - rimAt(h, angle);
      const blend = Math.max(BLEND, shift + BLEND_SPARE);
      if (d < blend) {
        n = holePoint(h, lip + (d * (blend - shift)) / blend, angle);
        const k = d / blend;
        const e = k * k * (3 - 2 * k);
        // Level with the lip where they meet; inside the shell a little deeper, as flat triangles bulge into the hollow.
        r = base + (r - base) * e + (base === INNER_RADIUS ? 5 * (1 - e) : 0);
      }
    }
    pos.setXYZ(i, n.x * r, n.y * r, n.z * r);
  }
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
}

/** Every crater's outer lip, wall and inner lip, laid exactly on the game surface. */
function craterGeometry(): THREE.BufferGeometry {
  const AROUND = 56;
  const LIP_STEPS = 7;
  // The profile: distance outside the wall, and radius from the planet's centre.
  const profile: [number, number][] = [[LIP + 14, OUTER_RADIUS - 5]]; // tucked under the crust
  for (let k = 0; k <= LIP_STEPS; k++) {
    const a = (k / LIP_STEPS) * (Math.PI / 2);
    profile.push([LIP - LIP * Math.sin(a), OUTER_RADIUS - LIP + LIP * Math.cos(a)]);
  }
  profile.push([0, (OUTER_RADIUS + INNER_RADIUS) / 2]);
  for (let k = LIP_STEPS; k >= 0; k--) {
    const a = (k / LIP_STEPS) * (Math.PI / 2);
    profile.push([LIP - LIP * Math.sin(a), INNER_RADIUS + LIP - LIP * Math.cos(a)]);
  }
  profile.push([LIP + 14, INNER_RADIUS + 9]);

  const pos: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const index: number[] = [];
  const add = (h: Hole) => {
    const start = pos.length / 3;
    const mean = holeShape(h).wall.reduce((s, x) => s + x, 0) / holeShape(h).wall.length;
    const repeat = Math.max(2, Math.round((mean * 2 * Math.PI) / 230));
    for (let j = 0; j < profile.length; j++) {
      const [out, r] = profile[j];
      const hidden = j === 0 || j === profile.length - 1;
      for (let i = 0; i <= AROUND; i++) {
        const a = (i / AROUND) * 2 * Math.PI;
        const n = holePoint(h, wallAt(h, a) + out, a);
        let p = { x: n.x * r, y: n.y * r, z: n.z * r };
        if (!hidden) p = toSurface(ASHFALL_HOLES, p);
        pos.push(p.x, p.y, p.z);
        uv.push((i / AROUND) * repeat, j / (profile.length - 1));
        const deep = 1 - 0.35 * Math.sin((j / (profile.length - 1)) * Math.PI);
        col.push(deep, deep, deep);
        if (j < profile.length - 1 && i < AROUND) {
          const v = start + j * (AROUND + 1) + i;
          index.push(v, v + AROUND + 1, v + 1, v + 1, v + AROUND + 1, v + AROUND + 2);
        }
      }
    }
  };
  for (const h of ASHFALL_HOLES) add(h);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return geo;
}
