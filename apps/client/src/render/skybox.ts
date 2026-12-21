import * as THREE from "three";

/**
 * Animated skybox: a looping 2:1 equirectangular video ("ShatteringSky", 24 s) of planets
 * exploding and re-forming. A still image shows until the video can play, and stays if it can't.
 *
 * Now and then the sky freezes for a few seconds, but only in calm stretches. The explosions
 * (measured from the video, with a margin either side) are never paused mid-way:
 *   left ringed planet  ~0.3 s – 7.5 s
 *   right red planet    ~12.5 s – 19 s
 */
const CALM: [number, number][] = [
  [8.0, 12.0],
  [19.5, 23.8],
];
/** Average seconds of calm playback before a freeze. */
const FREEZE_EVERY = 4;
const FREEZE_MIN = 2;
const FREEZE_MAX = 6;

export function installSkybox(scene: THREE.Scene) {
  const base = import.meta.env.BASE_URL;
  scene.background = new THREE.Color(0x070618);

  // The sky is a huge sphere seen from inside, not scene.background: three converts an
  // equirectangular background to a cube map once and caches it, which freezes (or blanks) a video.
  const geo = new THREE.SphereGeometry(9000, 64, 32);
  geo.scale(-1, 1, 1); // look at the inside, with the panorama the right way round
  const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, depthWrite: false, fog: false, toneMapped: false });
  const sky = new THREE.Mesh(geo, mat);
  sky.renderOrder = -1;
  sky.frustumCulled = false;
  scene.add(sky);

  const setMap = (t: THREE.Texture) => {
    t.colorSpace = THREE.SRGBColorSpace;
    mat.map = t;
    mat.needsUpdate = true;
  };

  let videoOn = false;
  new THREE.TextureLoader().load(`${base}skybox.webp`, (t) => {
    if (!videoOn) setMap(t);
  });

  const video = document.createElement("video");
  video.src = `${base}skybox.mp4`;
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.preload = "auto";
  video.crossOrigin = "anonymous";

  const tex = new THREE.VideoTexture(video);
  video.addEventListener(
    "playing",
    () => {
      videoOn = true;
      setMap(tex);
    },
    { once: true },
  );
  const start = () => video.play().catch(() => {});
  start();
  // Browsers that block autoplay will allow it after the first click or key press.
  window.addEventListener("pointerdown", start, { once: true });
  window.addEventListener("keydown", start, { once: true });

  let frozenUntil = 0;
  const TICK = 0.25;
  setInterval(() => {
    const now = performance.now() / 1000;
    if (frozenUntil) {
      if (now >= frozenUntil) {
        frozenUntil = 0;
        start();
      }
      return;
    }
    if (video.paused) return;
    const t = video.currentTime;
    // Leave room before the calm stretch ends so we never freeze right at an explosion's start.
    const calm = CALM.some(([a, b]) => t >= a && t <= b - TICK);
    if (calm && Math.random() < TICK / FREEZE_EVERY) {
      video.pause();
      frozenUntil = now + FREEZE_MIN + Math.random() * (FREEZE_MAX - FREEZE_MIN);
    }
  }, TICK * 1000);

  return video;
}
