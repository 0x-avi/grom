import * as THREE from "three";
import { INNER_RADIUS, OUTER_RADIUS, type Hole } from "@worm/sim";

/**
 * Hollow low-poly planet: an outer shell, an inner shell (seen from inside),
 * tube walls joining them at every hole, and a glowing portal ring on each hole rim.
 */
export function buildHollowPlanet(holes: Hole[]): THREE.Group {
  const group = new THREE.Group();
  const base = new THREE.IcosahedronGeometry(1, 40); // non-indexed: 3 verts per face
  const src = base.getAttribute("position");
  const cosA = holes.map((h) => Math.cos(h.angle));
  const inHole = (x: number, y: number, z: number) => {
    const l = Math.hypot(x, y, z);
    for (let i = 0; i < holes.length; i++) {
      const d = holes[i].dir;
      if ((x * d.x + y * d.y + z * d.z) / l > cosA[i]) return true;
    }
    return false;
  };

  const outerPos: number[] = [];
  const outerCol: number[] = [];
  const innerPos: number[] = [];
  const innerCol: number[] = [];
  const outerBase = new THREE.Color(0x1c2a3a);
  const innerBase = new THREE.Color(0x2b1d3d);
  const c = new THREE.Color();

  for (let f = 0; f < src.count; f += 3) {
    const cx = src.getX(f) + src.getX(f + 1) + src.getX(f + 2);
    const cy = src.getY(f) + src.getY(f + 1) + src.getY(f + 2);
    const cz = src.getZ(f) + src.getZ(f + 1) + src.getZ(f + 2);
    if (inHole(cx, cy, cz)) continue;
    const h = Math.sin(cx * 12.9898 + cy * 78.233 + cz * 37.719) * 43758.5453;
    const shade = (h - Math.floor(h) - 0.5) * 0.05;

    c.copy(outerBase).offsetHSL(0, 0, shade);
    for (const v of [0, 1, 2]) {
      outerPos.push(src.getX(f + v) * OUTER_RADIUS, src.getY(f + v) * OUTER_RADIUS, src.getZ(f + v) * OUTER_RADIUS);
      outerCol.push(c.r, c.g, c.b);
    }
    // Inner shell: reversed winding so its front faces point inward.
    c.copy(innerBase).offsetHSL(0, 0, shade);
    for (const v of [0, 2, 1]) {
      innerPos.push(src.getX(f + v) * INNER_RADIUS, src.getY(f + v) * INNER_RADIUS, src.getZ(f + v) * INNER_RADIUS);
      innerCol.push(c.r, c.g, c.b);
    }
  }
  base.dispose();

  const shellMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.95 });
  group.add(meshFrom(outerPos, outerCol, shellMat));
  group.add(meshFrom(innerPos, innerCol, shellMat));

  const tubeMat = new THREE.MeshStandardMaterial({ color: 0x3b2f6b, roughness: 0.8, side: THREE.DoubleSide, flatShading: true });
  const ringMat = new THREE.MeshBasicMaterial({ color: 0x5ee7ff });
  for (const hole of holes) {
    group.add(tunnelWall(hole, tubeMat));
    group.add(portalRing(hole, OUTER_RADIUS, ringMat));
    group.add(portalRing(hole, INNER_RADIUS, ringMat));
  }
  return group;
}

function meshFrom(pos: number[], col: number[], mat: THREE.Material): THREE.Mesh {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return new THREE.Mesh(g, mat);
}

function holeBasis(hole: Hole) {
  const d = new THREE.Vector3(hole.dir.x, hole.dir.y, hole.dir.z).normalize();
  const ref = Math.abs(d.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(d, ref).normalize();
  const t2 = new THREE.Vector3().crossVectors(d, t1);
  return { d, t1, t2 };
}

/** Open tube between the outer and inner rim of a hole. */
function tunnelWall(hole: Hole, mat: THREE.Material): THREE.Mesh {
  const { d, t1, t2 } = holeBasis(hole);
  const K = 48;
  const pos: number[] = [];
  const rim = (phi: number) =>
    d.clone().multiplyScalar(Math.cos(hole.angle))
      .addScaledVector(t1, Math.sin(hole.angle) * Math.cos(phi))
      .addScaledVector(t2, Math.sin(hole.angle) * Math.sin(phi));
  for (let k = 0; k < K; k++) {
    const a = rim((k / K) * Math.PI * 2);
    const b = rim(((k + 1) / K) * Math.PI * 2);
    const ao = a.clone().multiplyScalar(OUTER_RADIUS), bo = b.clone().multiplyScalar(OUTER_RADIUS);
    const ai = a.clone().multiplyScalar(INNER_RADIUS), bi = b.clone().multiplyScalar(INNER_RADIUS);
    pos.push(...ao.toArray(), ...ai.toArray(), ...bo.toArray(), ...bo.toArray(), ...ai.toArray(), ...bi.toArray());
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return new THREE.Mesh(g, mat);
}

/** Thin glowing ring on the rim so holes read clearly from a distance. */
function portalRing(hole: Hole, radius: number, mat: THREE.Material): THREE.Mesh {
  const { d } = holeBasis(hole);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(Math.sin(hole.angle) * radius, 2.2, 8, 64), mat);
  ring.position.copy(d).multiplyScalar(Math.cos(hole.angle) * radius);
  ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), d);
  return ring;
}
