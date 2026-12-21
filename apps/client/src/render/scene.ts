import * as THREE from "three";
import { INNER_RADIUS, MID_RADIUS, OUTER_RADIUS, type Hole } from "@worm/sim";
import { loadAshfall } from "./planet";
import { OrbitalSky } from "./orbitalSky";

const FLIP_SECONDS = 0.7;

/**
 * Stage: the hollow planet, a soft atmosphere, stars, and a chase camera.
 *
 * The camera keeps its own "screen-up" tangent (camForward) and carries it along the surface,
 * so WASD stays consistent anywhere. When the worm dives through a hole onto the other surface,
 * the camera pitches over the lip with it (forward and up both flip), so W still means "keep going".
 */
export function createStage(container: HTMLElement) {
  // The sky is its own 2D canvas behind the (transparent) game canvas, drawn at full resolution
  // from the camera's rotation every frame: stars, a galaxy, and a ringed planet and moon that
  // shatter and re-form now and then.
  const skyCanvas = document.createElement("canvas");
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);
  for (const el of [skyCanvas, renderer.domElement]) Object.assign(el.style, { position: "absolute", inset: "0", width: "100%", height: "100%" });
  container.append(skyCanvas, renderer.domElement);
  const sizeSky = () => {
    const b = renderer.getDrawingBufferSize(new THREE.Vector2());
    skyCanvas.width = b.x;
    skyCanvas.height = b.y;
  };
  sizeSky();
  const drawSky = OrbitalSky(skyCanvas);

  const scene = new THREE.Scene();
  scene.background = null;

  const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 2, 12000);

  // Low ambient + a warm "headlamp" sun that follows the camera (lights the inside too).
  scene.add(new THREE.AmbientLight(0x9aa0b8, 0.55));
  const sun = new THREE.DirectionalLight(0xffe4c4, 2.4);
  scene.add(sun, sun.target);

  scene.add(makeAtmosphere());
  loadAshfall()
    .then((planet) => scene.add(planet))
    .catch((e) => console.error("planet model failed to load", e));

  window.addEventListener("resize", () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    sizeSky();
  });

  /** Draws the sky for the camera as it is now; call right before rendering the scene. */
  function renderSky(seconds: number) {
    drawSky.fromCamera(seconds, camera);
  }

  /** The planet and its openings are fixed by the Ashfall model; the server's hole list matches it. */
  function setHoles(_holes: Hole[]) {}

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

  /** The surface the camera is on now (it flips over the lip with the worm). */
  function cameraSide(): 1 | -1 {
    return side;
  }

  return { renderer, scene, camera, renderSky, cameraSide, followCamera, snapCamera, screenToWorld, setHoles, frame };
}

function makeAtmosphere(): THREE.Mesh {
  const mat = new THREE.MeshBasicMaterial({
    color: 0xd58a4a, // warm haze around the rust crust
    transparent: true,
    opacity: 0.12,
    side: THREE.BackSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  return new THREE.Mesh(new THREE.SphereGeometry(OUTER_RADIUS * 1.06, 64, 48), mat);
}
