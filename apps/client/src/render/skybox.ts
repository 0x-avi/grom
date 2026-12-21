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
  sharpen(mat);
  const sky = new THREE.Mesh(geo, mat);
  sky.renderOrder = -2;
  sky.frustumCulled = false;
  scene.add(sky);
  scene.add(makeStars(8800));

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

/**
 * The 1920×960 video is stretched ~7× on screen. An unsharp mask (centre minus its blurred
 * neighbours) restores edge contrast, and a slight black crush hides the stretched-pixel haze.
 */
function sharpen(mat: THREE.MeshBasicMaterial) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.texel = { value: new THREE.Vector2(1 / 1920, 1 / 960) };
    shader.fragmentShader = shader.fragmentShader
      .replace("void main() {", "uniform vec2 texel;\nvoid main() {")
      .replace(
        "#include <map_fragment>",
        `#ifdef USE_MAP
          vec4 c = texture2D( map, vMapUv );
          vec4 blur = ( texture2D( map, vMapUv + vec2( texel.x, 0.0 ) ) + texture2D( map, vMapUv - vec2( texel.x, 0.0 ) )
                      + texture2D( map, vMapUv + vec2( 0.0, texel.y ) ) + texture2D( map, vMapUv - vec2( 0.0, texel.y ) ) ) * 0.25;
          // Sharpen in the video's own (sRGB) values, then decode to linear as three's map_fragment would.
          vec4 sharp = vec4( max( c.rgb + ( c.rgb - blur.rgb ) * 1.2, 0.0 ), 1.0 );
          sharp.rgb = max( sharp.rgb - 0.01, 0.0 ) / 0.99;
          #ifdef DECODE_VIDEO_TEXTURE
            sharp = sRGBTransferEOTF( sharp );
          #endif
          diffuseColor *= sharp;
        #endif`,
      );
  };
}

/**
 * Crisp procedural stars over the video: fixed pixel sizes, so they stay sharp at any resolution.
 * A few twinkle.
 */
function makeStars(radius: number): THREE.Points {
  const COUNT = 6000;
  const pos = new Float32Array(COUNT * 3);
  const size = new Float32Array(COUNT);
  const tint = new Float32Array(COUNT * 3);
  const phase = new Float32Array(COUNT);
  const c = new THREE.Color();
  for (let i = 0; i < COUNT; i++) {
    // Uniform on the sphere.
    const z = Math.random() * 2 - 1;
    const a = Math.random() * Math.PI * 2;
    const r = Math.sqrt(1 - z * z);
    pos.set([Math.cos(a) * r * radius, z * radius, Math.sin(a) * r * radius], i * 3);
    // Mostly faint pinpricks, a few bright ones.
    const roll = Math.random();
    size[i] = roll < 0.85 ? 1 + Math.random() * 0.6 : roll < 0.98 ? 1.8 + Math.random() * 0.8 : 2.8 + Math.random() * 1.2;
    c.setHSL(0.55 + (Math.random() - 0.5) * 0.25, 0.35, 0.75 + Math.random() * 0.2);
    tint.set([c.r, c.g, c.b], i * 3);
    phase[i] = Math.random() < 0.3 ? Math.random() * 100 : -1; // −1: steady
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("size", new THREE.BufferAttribute(size, 1));
  geo.setAttribute("tint", new THREE.BufferAttribute(tint, 3));
  geo.setAttribute("phase", new THREE.BufferAttribute(phase, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 }, pixelRatio: { value: Math.min(window.devicePixelRatio, 2) } },
    vertexShader: `
      attribute float size; attribute vec3 tint; attribute float phase;
      uniform float time; uniform float pixelRatio;
      varying vec3 vTint; varying float vAlpha;
      void main() {
        vTint = tint;
        vAlpha = phase < 0.0 ? 0.85 : 0.45 + 0.45 * sin(time * (1.5 + fract(phase) * 2.0) + phase);
        gl_PointSize = size * pixelRatio;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      varying vec3 vTint; varying float vAlpha;
      void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        float a = vAlpha * smoothstep(1.0, 0.35, d);
        gl_FragColor = vec4(vTint * a, a);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const stars = new THREE.Points(geo, mat);
  stars.renderOrder = -1;
  stars.frustumCulled = false;
  stars.onBeforeRender = () => {
    mat.uniforms.time.value = performance.now() / 1000;
  };
  return stars;
}
