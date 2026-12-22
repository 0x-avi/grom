/**
 * Repeat-pass test: worms cross the same ground, their own coil and the same crater again and again.
 * Measures how deep the drawn body sinks into itself (as a share of the thinner piece) and into rock.
 *   tsx test/repeat.ts
 */
import * as THREE from "three";
import { ASHFALL_HOLES, INNER_RADIUS, LIP, OUTER_RADIUS, createWorm, holePoint, lengthFor, normalize, radiusFor, rockDistance, segmentTaper, wallAt, type Vec3 } from "@worm/sim";
import { moveWorm } from "../../../packages/sim/src/worm";
import { BodyLayout } from "../src/render/layout";

const v3 = (p: Vec3) => new THREE.Vector3(p.x, p.y, p.z);
const FPS = 30;
const layout = new BodyLayout();
let failed = false;

type Steer = (head: THREE.Vector3, f: number, heading: THREE.Vector3, side: number) => THREE.Vector3;
function run(name: string, mass: number, seconds: number, start: Vec3, dir: THREE.Vector3, steer: Steer) {
  const w = createWorm(1, start, dir, mass, 0.5);
  const r = radiusFor(mass);
  let pieces = 0;
  let bad = 0;
  let worst = 0;
  let rockBad = 0;
  let hidden = 0;
  let ms = 0;
  let calls = 0;
  for (let f = 0; f < seconds * FPS; f++) {
    const want = steer(v3(w.segments[0]), f, v3(w.heading), w.side);
    w.input = { targetDir: want, boost: false };
    moveWorm(w, 1 / FPS, ASHFALL_HOLES);
    if (f % 10 || f < 30) continue;
    const t = performance.now();
    layout.place(w.segments, r);
    ms += performance.now() - t;
    calls++;
    const n = w.segments.length;
    const fit = (layout as { fit?: Float32Array }).fit;
    const rad = w.segments.map((_, i) => r * segmentTaper(i, n) * (fit ? fit[i] : 1));
    const c = w.segments.map((_, i) => v3(layout.ground[i]).addScaledVector(layout.ups[i], rad[i]));
    for (let i = 0; i < n; i++) {
      pieces++;
      if (rad[i] < 0.01) {
        hidden++;
        continue;
      }
      if (rockDistance(ASHFALL_HOLES, c[i]).d < rad[i] * 0.75) rockBad++;
      let deep = 0;
      for (let j = i + 8; j < n; j++) {
        if (rad[j] < 0.01) continue;
        const d = c[i].distanceTo(c[j]);
        if (d < rad[i] + rad[j]) deep = Math.max(deep, (rad[i] + rad[j] - d) / Math.min(rad[i], rad[j]));
      }
      if (deep > 0.35) bad++;
      worst = Math.max(worst, Math.min(2, deep));
    }
  }
  const pct = (x: number) => ((100 * x) / pieces).toFixed(2) + "%";
  if (bad / pieces > 0.01 || rockBad / pieces > 0.01) failed = true;
  console.log(`${name.padEnd(22)} mass ${String(mass).padEnd(5)} in itself ${pct(bad).padEnd(7)} worst ${worst.toFixed(2)}  in rock ${pct(rockBad).padEnd(7)} tucked away ${pct(hidden).padEnd(7)} ${(ms / calls).toFixed(2)} ms`);
}

for (const mass of [100, 500, 1500]) {
  const secs = Math.min(40, lengthFor(mass) / 170 + 12);
  const h = ASHFALL_HOLES[0];
  const flat = holePoint(h, wallAt(h, 1) + LIP + 330, 1);
  const n = v3(normalize(flat));
  const side = new THREE.Vector3(0, 1, 0).cross(n).normalize();
  run("tight coil", mass, secs, flat, side, (p, _f, d) => d.clone().addScaledVector(p.normalize().cross(d), 2));
  const post = v3(flat);
  run("same spot over & over", mass, secs, flat, side, (p, f, d) => (p.distanceTo(post) > 150 || f % 60 < 8 ? post.clone().sub(p) : d));
  for (const hi of [0, 3, 6]) {
    const c = ASHFALL_HOLES[hi];
    const at = holePoint(c, wallAt(c, 0) + LIP + 120, 0);
    let out = 0;
    let was = 1;
    run(`crater ${hi} in & out`, mass, secs, at, v3(holePoint(c, 0, 0)).sub(v3(at)), (p, _f, d, s) => {
      if (s !== was) [was, out] = [s, 25];
      if (out-- > 0) return d;
      return v3(c.dir).multiplyScalar(s > 0 ? OUTER_RADIUS : INNER_RADIUS).sub(p);
    });
  }
}
process.exitCode = failed ? 1 : 0;
