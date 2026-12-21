import * as THREE from "three";
import { INNER_RADIUS, MID_RADIUS, OUTER_RADIUS, type Hole } from "@worm/sim";
import { buildHollowPlanet } from "./planet";

const FLIP_SECONDS = 0.7;

/**
 * Stage: the hollow planet, a soft atmosphere, stars, and a chase camera.
 *
 * The camera keeps its own "screen-up" tangent (camForward) and carries it along the surface,
 * so WASD stays consistent anywhere. When the worm dives through a hole onto the other surface,
 * the camera pitches over the lip with it (forward and up both flip), so W still means "keep going".
 */
export function createStage(container: HTMLElement) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x05070b);

  const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 2, 12000);

  // Soft ambient + a "headlamp" sun that follows the camera (lights the inside too).
  scene.add(new THREE.AmbientLight(0x8aa4c8, 0.9));
  const sun = new THREE.DirectionalLight(0xffffff, 1.8);
  scene.add(sun, sun.target);

  let planet: THREE.Group | null = null;
  scene.add(makeAtmosphere());
  scene.add(makeStars());

  window.addEventListener("resize", () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  function setHoles(holes: Hole[]) {
    if (planet) scene.remove(planet);
    planet = buildHollowPlanet(holes);
    scene.add(planet);
  }

  // ---- camera state ----
  const camTarget = new THREE.Vector3(0, OUTER_RADIUS, 0);
  const camForward = new THREE.Vector3(0, 0, -1);
  const normal = new THREE.Vector3();
  let side: 1 | -1 = 1;
  let camHeight = 600;
  const flip = { active: false, t: 0, f0: new THREE.Vector3(), u0: new THREE.Vector3() };
  const f = new THREE.Vector3();
  const u = new THREE.Vector3();

  const sideOf = (p: THREE.Vector3): 1 | -1 => (p.length() >= MID_RADIUS ? 1 : -1);

  function keepForwardTangent() {
    normal.copy(camTarget).normalize();
    camForward.addScaledVector(normal, -camForward.dot(normal));
    if (camForward.lengthSq() < 1e-8) camForward.set(1, 0, 0).addScaledVector(normal, -normal.x);
    camForward.normalize();
  }

  /** Smoothly follow a surface point and zoom out as the worm grows. */
  function followCamera(head: THREE.Vector3, wormRadius: number, dt: number) {
    const k = 1 - Math.exp(-dt * 7);
    const wantLen = head.length();
    const curLen = camTarget.length();
    camTarget.lerp(head, k).setLength(curLen + (wantLen - curLen) * Math.min(1, k * 2));
    keepForwardTangent();

    // Dived through a hole? Pitch over the lip with the worm.
    const headSide = sideOf(head);
    if (headSide !== side && !flip.active) {
      flip.active = true;
      flip.t = 0;
      flip.f0.copy(camForward);
      flip.u0.copy(normal).multiplyScalar(side);
      side = headSide;
    }

    if (flip.active) {
      flip.t = Math.min(1, flip.t + dt / FLIP_SECONDS);
      const s = flip.t * flip.t * (3 - 2 * flip.t); // smoothstep
      const th = s * Math.PI;
      f.copy(flip.f0).multiplyScalar(Math.cos(th)).addScaledVector(flip.u0, -Math.sin(th));
      u.copy(flip.u0).multiplyScalar(Math.cos(th)).addScaledVector(flip.f0, Math.sin(th));
      if (flip.t >= 1) {
        flip.active = false;
        camForward.copy(flip.f0).negate();
        keepForwardTangent();
      }
    } else {
      f.copy(camForward);
      u.copy(normal).multiplyScalar(side);
    }

    let wantHeight = 520 + wormRadius * 14;
    if (side === -1) wantHeight = Math.min(wantHeight, INNER_RADIUS * 0.8); // stay inside the shell
    camHeight += (wantHeight - camHeight) * (1 - Math.exp(-dt * 2));

    // Above the target, pulled back for the tilted look.
    camera.position.copy(camTarget).addScaledVector(u, camHeight).addScaledVector(f, -camHeight * 0.42);
    camera.up.copy(u);
    camera.lookAt(camTarget);

    sun.position.copy(camera.position).addScaledVector(f, 300).addScaledVector(u, 200);
    sun.target.position.copy(camTarget);
  }

  /** Jump straight to a point, facing `forward` (used on spawn). */
  function snapCamera(head: THREE.Vector3, forward: THREE.Vector3) {
    camTarget.copy(head);
    camForward.copy(forward);
    side = sideOf(head);
    flip.active = false;
    keepForwardTangent();
  }

  /**
   * Turn a screen-space direction (dx right, dy down) into a world-space direction
   * tangent to the surface under the camera. Uses the post-flip frame while flipping.
   */
  function screenToWorld(dx: number, dy: number): THREE.Vector3 {
    const fwd = flip.active ? flip.f0.clone().negate() : camForward.clone();
    const up = normal.clone().multiplyScalar(side);
    const right = new THREE.Vector3().crossVectors(fwd, up).normalize();
    return fwd.multiplyScalar(-dy).addScaledVector(right, dx).normalize();
  }

  /** The camera's surface frame (for the radar): point under it, screen-up tangent, surface up. */
  function frame() {
    const fwd = flip.active ? flip.f0.clone().negate() : camForward.clone();
    return { target: camTarget.clone(), forward: fwd, up: normal.clone().multiplyScalar(side) };
  }

  return { renderer, scene, camera, followCamera, snapCamera, screenToWorld, setHoles, frame };
}

function makeAtmosphere(): THREE.Mesh {
  const mat = new THREE.MeshBasicMaterial({
    color: 0x3a7bd5,
    transparent: true,
    opacity: 0.12,
    side: THREE.BackSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  return new THREE.Mesh(new THREE.SphereGeometry(OUTER_RADIUS * 1.06, 64, 48), mat);
}

function makeStars(): THREE.Points {
  const count = 2500;
  const arr = new Float32Array(count * 3);
  let s = 1234567;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < count; i++) {
    const z = rnd() * 2 - 1;
    const phi = rnd() * Math.PI * 2;
    const r = Math.sqrt(1 - z * z);
    const d = OUTER_RADIUS * (5 + rnd() * 3);
    arr.set([r * Math.cos(phi) * d, z * d, r * Math.sin(phi) * d], i * 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(arr, 3));
  return new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xcfd8ff, size: 2, sizeAttenuation: false }));
}
