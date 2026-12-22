import * as THREE from "three";
import { ASHFALL_HOLES, CONFIG, INNER_RADIUS, MID_RADIUS, OUTER_RADIUS, carry, craterAt, normalize, surfaceUp, tangent, walk, type Vec3 } from "@worm/sim";
import { cutaway, loadAshfall } from "./planet";
import { OrbitalSky } from "./orbitalSky";

/** The camera leans toward where the worm will be this many seconds from now, so you see over a crater's lip early. */
const LOOK_AHEAD = 0.35;

/**
 * Stage: the hollow planet, a soft atmosphere, stars, and a chase camera.
 *
 * WASD are read in a control frame (screen-up tangent + the ground's up at your head) that is carried
 * along the surface with the worm, so W means "keep going" everywhere, including down a crater wall.
 * The camera itself follows that frame smoothly, looking slightly ahead.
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

  // ---- control frame: what the keys mean ----
  let ctrlUp: Vec3 = { x: 0, y: 1, z: 0 };
  let ctrlFwd: Vec3 = { x: 0, y: 0, z: -1 };
  // ---- camera ----
  const camTarget = new THREE.Vector3(0, OUTER_RADIUS, 0);
  let viewUp: Vec3 = ctrlUp;
  let camHeight = 600;
  const f = new THREE.Vector3();
  const u = new THREE.Vector3();

  const arr = (p: THREE.Vector3): Vec3 => ({ x: p.x, y: p.y, z: p.z });

  /** Smoothly follow a worm's head and zoom out as it grows. */
  function followCamera(head: THREE.Vector3, wormRadius: number, dt: number, heading: Vec3) {
    const p = arr(head);
    const up = surfaceUp(ASHFALL_HOLES, p);
    ctrlFwd = tangent(carry(ctrlFwd, ctrlUp, up), up);
    ctrlUp = up;

    // Turn the view toward the ground just ahead.
    const ahead = walk(ASHFALL_HOLES, p, tangent(heading, up), CONFIG.baseSpeed * LOOK_AHEAD);
    const want = surfaceUp(ASHFALL_HOLES, ahead.p);
    const angle = Math.acos(Math.max(-1, Math.min(1, viewUp.x * want.x + viewUp.y * want.y + viewUp.z * want.z)));
    if (angle > 1e-5) {
      const s = Math.min(1, 1 - Math.exp(-dt * 6));
      const a = Math.sin((1 - s) * angle) / Math.sin(angle);
      const b = Math.sin(s * angle) / Math.sin(angle);
      // (Exactly opposite can't happen while following: the ground turns continuously.)
      viewUp = normalize({ x: viewUp.x * a + want.x * b, y: viewUp.y * a + want.y * b, z: viewUp.z * a + want.z * b });
    }
    camTarget.lerp(head, 1 - Math.exp(-dt * 9));
    place(head, wormRadius, dt);
  }

  function place(head: THREE.Vector3, wormRadius: number, dt: number) {
    const fwd = tangent(carry(ctrlFwd, ctrlUp, viewUp), viewUp);
    f.set(fwd.x, fwd.y, fwd.z);
    u.set(viewUp.x, viewUp.y, viewUp.z);

    const inside = head.length() < MID_RADIUS;
    let wantHeight = 520 + wormRadius * 14;
    if (inside) wantHeight = Math.min(wantHeight, INNER_RADIUS * 0.8); // stay inside the shell
    camHeight += (wantHeight - camHeight) * (1 - Math.exp(-dt * 2));

    // Above the target, pulled back for the tilted look.
    camera.position.copy(camTarget).addScaledVector(u, camHeight).addScaledVector(f, -camHeight * 0.42);
    camera.up.copy(u);
    camera.lookAt(camTarget);

    // Cut away any rock between the camera and the head while the view swings through a crater.
    const tilt = 1 - Math.abs(u.dot(f.copy(camTarget).normalize()));
    const crossing = craterAt(ASHFALL_HOLES, normalize(arr(head)), 30) >= 0 || tilt > 0.12;
    cutaway.uCutHead.value.copy(head);
    cutaway.uCut.value += ((crossing ? 1 : 0) - cutaway.uCut.value) * (1 - Math.exp(-dt * 10));
    if (!crossing && cutaway.uCut.value < 0.02) cutaway.uCut.value = 0;

    f.set(fwd.x, fwd.y, fwd.z);
    sun.position.copy(camera.position).addScaledVector(f, 300).addScaledVector(u, 200);
    sun.target.position.copy(camTarget);
  }

  /** Jump straight to a point, facing `forward` (used on spawn). */
  function snapCamera(head: THREE.Vector3, forward: THREE.Vector3) {
    camTarget.copy(head);
    ctrlUp = viewUp = surfaceUp(ASHFALL_HOLES, arr(head));
    ctrlFwd = tangent(arr(forward), ctrlUp);
  }

  /** Turn a screen-space direction (dx right, dy down) into a world direction along the ground at your head. */
  function screenToWorld(dx: number, dy: number): THREE.Vector3 {
    const fwd = new THREE.Vector3(ctrlFwd.x, ctrlFwd.y, ctrlFwd.z);
    const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(ctrlUp.x, ctrlUp.y, ctrlUp.z)).normalize();
    return fwd.multiplyScalar(-dy).addScaledVector(right, dx).normalize();
  }

  /** The ground's up that screenToWorld's directions lie on. */
  function controlUp(): Vec3 {
    return ctrlUp;
  }

  /** The control frame (for the radar): point under the camera, screen-up tangent, surface up. */
  function frame() {
    return { target: camTarget.clone(), forward: new THREE.Vector3(ctrlFwd.x, ctrlFwd.y, ctrlFwd.z), up: new THREE.Vector3(ctrlUp.x, ctrlUp.y, ctrlUp.z) };
  }

  return { renderer, scene, camera, renderSky, controlUp, followCamera, snapCamera, screenToWorld, frame };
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
