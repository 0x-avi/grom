import * as THREE from "three";
import { OUTER_RADIUS, type Vec3 } from "@worm/sim";
import { ChaseCamera, FOV } from "./camera";
import { loadAshfall } from "./planet";
import { OrbitalSky } from "./orbitalSky";
import { SkyShow } from "./skyShow";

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
  const halo = document.createElement("div"); // the lobby's glow behind the planet (ui.css)
  halo.id = "halo";
  container.append(skyCanvas, halo, renderer.domElement);
  /** Share of full resolution being drawn; see `keepUp`. */
  let quality = 1;
  const sizeSky = () => {
    const b = renderer.getDrawingBufferSize(new THREE.Vector2());
    skyCanvas.width = b.x;
    skyCanvas.height = b.y;
  };
  sizeSky();
  const drawSky = OrbitalSky(skyCanvas, { auto: false });
  const show = new SkyShow(drawSky);

  const scene = new THREE.Scene();
  scene.background = null;

  const camera = new THREE.PerspectiveCamera(FOV, window.innerWidth / window.innerHeight, 2, 12000);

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

  const setQuality = (q: number) => {
    quality = q;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2) * q);
    sizeSky();
  };
  let frames = 0;
  let since = performance.now() + 4000; // let everything load first
  let before = 0; // frame time ahead of the last step down, to see if it helped
  let settled = false;
  /** Call every frame. On a computer that can't keep up, draws at a lower resolution, a step at a time, for as long as that helps. */
  function keepUp(now: number) {
    if (settled || now < since) return;
    if (document.hidden || now - since > 6000) [frames, since] = [0, now]; // was in the background
    if (++frames < 90) return;
    const ms = (now - since) / frames;
    [frames, since] = [0, now];
    if (before && ms > before * 0.92) {
      setQuality(Math.min(1, quality / 0.8)); // no faster: the resolution isn't the problem
      settled = true;
    } else if (ms > 21 && quality > 0.5) {
      before = ms;
      setQuality(quality * 0.8);
    } else before = 0;
  }

  /** Draws the sky for the camera as it is now; call right before rendering the scene. */
  function renderSky(seconds: number) {
    show.update(seconds, camera);
    drawSky.fromCamera(seconds, camera);
  }

  const chase = new ChaseCamera(camera);
  const { screenToWorld, controlUp, snapCamera, frame } = chase;

  function followCamera(head: THREE.Vector3, wormRadius: number, dt: number, heading: Vec3) {
    chase.followCamera(head, wormRadius, dt, heading);
    sun.position.copy(camera.position).addScaledVector(chase.forward, 300).addScaledVector(chase.up, 200);
    sun.target.position.copy(chase.target);
  }

  /** Screen position just above a worm's head, in page pixels. */
  function above(head: THREE.Vector3, r: number) {
    camera.updateMatrixWorld();
    const p = head.clone().addScaledVector(new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion), r * 2.6).project(camera);
    return p.z < 1 ? { x: ((p.x + 1) / 2) * window.innerWidth, y: ((1 - p.y) / 2) * window.innerHeight } : null;
  }

  /** The lobby's view: the whole planet turning slowly on the right, clear of the menu. */
  function lobbyCamera(seconds: number) {
    const phone = window.innerWidth <= 720;
    const wide = camera.aspect;
    const fov = 30;
    const half = Math.tan(THREE.MathUtils.degToRad(fov / 2));
    // Its diameter: 80% of the height, or less when the window is narrow.
    const size = Math.min(0.76, wide * (phone ? 0.8 : 0.46));
    const far = (OUTER_RADIUS * 1.03) / Math.sin(Math.atan(size * half));
    const a = seconds * 0.035;
    const from = new THREE.Vector3(Math.sin(a), 0.22, Math.cos(a)).normalize();
    const right = new THREE.Vector3(0, 1, 0).cross(from).normalize();
    const up = new THREE.Vector3().crossVectors(from, right);
    camera.position.copy(from).multiplyScalar(far);
    camera.up.copy(up);
    camera.fov = fov;
    camera.updateProjectionMatrix();
    // Look past its left side, so it sits right of the middle.
    const side = phone ? 0 : 0.42 * half * wide * far;
    camera.lookAt(right.clone().multiplyScalar(-side).addScaledVector(up, (phone ? -0.25 : -0.09) * half * far));
    sun.position.copy(from).multiplyScalar(1500).addScaledVector(right, -1900).addScaledVector(up, 1300);
    sun.target.position.set(0, 0, 0);
  }

  return { renderer, scene, camera, above, lobbyCamera, renderSky, keepUp, controlUp, followCamera, snapCamera, screenToWorld, frame };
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
