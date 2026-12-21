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

  new THREE.TextureLoader().load(`${base}skybox.webp`, (tex) => {
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    // Don't replace the video if it already started.
    if (!(scene.background instanceof THREE.VideoTexture)) scene.background = tex;
  });

  const video = document.createElement("video");
  video.src = `${base}skybox.mp4`;
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.preload = "auto";
  video.crossOrigin = "anonymous";

  const tex = new THREE.VideoTexture(video);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;

  video.addEventListener("playing", () => (scene.background = tex), { once: true });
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
