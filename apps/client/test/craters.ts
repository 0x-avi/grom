/**
 * Crater test: drives worms through every crater with the game's own movement, body layout and
 * camera, and checks the frames against the triangles that are really drawn.
 *   tsx test/craters.ts [every-nth-run] [shard] [shards] [only-run]
 */
import * as THREE from "three";
import { ASHFALL_HOLES, INNER_RADIUS, holeCoords, layoutSegments, normalize, LIP, OUTER_RADIUS, craterAt, createWorm, holePoint, radiusFor, rockDistance, segmentTaper, walk, wallAt, type Vec3 } from "@worm/sim";
import { moveWorm } from "../../../packages/sim/src/worm";
import { ChaseCamera } from "../src/render/camera";
import { BodyLayout } from "../src/render/layout";
import { PlanetMesh } from "./planetMesh";

const [nth = 1, shard = 0, shards = 1, only = -1] = process.argv.slice(2).map(Number);
const mesh = new PlanetMesh();
const v3 = (p: Vec3) => new THREE.Vector3(p.x, p.y, p.z);
const rock = (p: THREE.Vector3) => rockDistance(ASHFALL_HOLES, { x: p.x, y: p.y, z: p.z }).d;
const MASSES = [50, 300, 1200, 4000];
const FPS = 60;

type Bad = Record<"body" | "hidden" | "camRock" | "jerk" | "stuck", number>;
const none = (): Bad => ({ body: 0, hidden: 0, camRock: 0, jerk: 0, stuck: 0 });
const total = { runs: 0, frames: 0, bodyChecks: 0 };
const frames = none();
const runsBad = none();
let worstClip = 0;
let longestHidden = 0;
let fastest = 0;
const notes: [number, string][] = [];

function run(id: number, hi: number, outward: boolean, offset: number, approach: number, mass: number, boost: boolean, spawn: boolean, passes: number) {
  const h = ASHFALL_HOLES[hi];
  // Start beside the crater, heading for a point `offset` of the way from its axis to its wall.
  const a = (hi * 2.399 + approach * 7) % (Math.PI * 2);
  const start = holePoint(h, wallAt(h, a) + LIP + (spawn ? 25 : 260), a);
  const aim = holePoint(h, wallAt(h, a + 1.57) * offset, a + 1.57);
  const dir = v3(aim).sub(v3(start)).applyAxisAngle(v3(start), approach);
  const w = createWorm(1, start, { x: dir.x, y: dir.y, z: dir.z }, mass, 0.5, outward ? INNER_RADIUS : OUTER_RADIUS);
  // Lay the body back along the ground the way a real worm's lies (over any craters it came through).
  let back: { p: Vec3; h: Vec3 } = { p: w.trail[0], h: { x: -w.heading.x, y: -w.heading.y, z: -w.heading.z } };
  w.bodyLength = Math.min(w.bodyLength, 2600);
  w.trail = [back.p];
  for (let d = 0; d < w.bodyLength + 40; d += 6) w.trail.push((back = walk(ASHFALL_HOLES, back.p, back.h, 6)).p);
  layoutSegments(w);
  const cam = new THREE.PerspectiveCamera(50, 16 / 9, 2, 12000);
  const chase = new ChaseCamera(cam);
  const body = new BodyLayout();
  const r = radiusFor(mass);
  chase.snapCamera(v3(w.segments[0]), v3(w.heading));
  const bad = none();
  let hiddenRun = 0;
  let maxHidden = 0;
  let clip = 0;
  let turned = 0;
  const lastQ = new THREE.Quaternion();
  let side = w.side;
  let since = -1;
  let crossed = 0;
  const count = Math.round((spawn ? 2.4 : boost ? 2.6 : 3.8) * FPS * passes);
  for (let f = 0; f < count; f++) {
    let want = chase.screenToWorld(0, -1);
    if (w.side !== side) {
      side = w.side;
      since = 0;
      crossed++;
    }
    // Come out, swing round and go back in: long worms cross their own body in the opening.
    if (passes > 1 && since >= 0 && ++since > 20) want = v3(h.dir).multiplyScalar(w.side > 0 ? OUTER_RADIUS : INNER_RADIUS).sub(v3(w.segments[0]));
    w.input = { targetDir: { x: want.x, y: want.y, z: want.z }, boost, up: chase.controlUp() };
    moveWorm(w, 1 / FPS, ASHFALL_HOLES);
    const head = v3(w.segments[0]);
    chase.followCamera(head, r, 1 / FPS, w.heading);
    cam.updateMatrixWorld(true);
    total.frames++;

    // 1. The drawn body against the drawn rock, near this crater.
    let deepest = 0;
    let where = -1;
    if (f % 6 === 0) {
      body.place(w.segments, r);
      const n = w.segments.length;
      for (let i = f % 12 ? 1 : 0; i < n; i += i < 20 ? 2 : 5) {
        if (v3(w.segments[i]).normalize().dot(v3(h.dir)) < Math.cos(0.3)) continue;
        const rr = r * segmentTaper(i, n);
        const c = v3(body.ground[i]).addScaledVector(body.ups[i], rr);
        // (Away from the crater the drawn rock dips below the game's sphere, so there only the triangles count.)
        const deep = rock(c) < 0 && craterAt(ASHFALL_HOLES, normalize(c)) >= 0 ? 1 : 1 - mesh.distance(c, rr) / rr;
        total.bodyChecks++;
        if (deep > deepest) [deepest, where] = [deep, i];
        if (only >= 0 && deep > 0.22) {
          const g = v3(w.segments[i]);
          const { dist, angle } = holeCoords(h, { x: g.x / g.length(), y: g.y / g.length(), z: g.z / g.length() });
          console.log(`   piece ${i} deep ${deep.toFixed(2)} r ${g.length().toFixed(0)} outside wall ${(dist - wallAt(h, angle)).toFixed(0)} (wall ${wallAt(h, angle).toFixed(0)}) lift ${v3(body.ground[i]).sub(g).length().toFixed(0)} radius ${rr.toFixed(0)} surface ${rock(g).toFixed(1)} up·n ${body.ups[i].dot(g.normalize()).toFixed(2)}`);
        }
      }
      clip = Math.max(clip, deepest);
      if (deepest > 0.22) bad.body++;
    }

    // 2. Is the head in view, with no rock in front of it?
    const top = head.clone().addScaledVector(v3(w.up), r);
    const eye = cam.position;
    const ndc = top.clone().project(cam);
    const seen = mesh.ray(eye, top) >= eye.distanceTo(top) - r * 0.9 && Math.abs(ndc.x) < 0.95 && Math.abs(ndc.y) < 0.95 && ndc.z < 1;
    if (!seen) {
      bad.hidden++;
      maxHidden = Math.max(maxHidden, ++hiddenRun);
    } else hiddenRun = 0;

    // 3. The camera itself must stay out of the rock, with room for its near plane.
    if (rock(eye) < 5 || mesh.distance(eye, 5) < 5) bad.camRock++;

    // 4. No lurching: how far the view turns in one frame.
    if (f > 0) {
      const deg = THREE.MathUtils.radToDeg(lastQ.angleTo(cam.quaternion));
      turned = Math.max(turned, deg);
      if (deg > (boost ? 12 : 7)) bad.jerk++;
    }
    lastQ.copy(cam.quaternion);
    if (only >= 0 && f % 3 === 0)
      console.log(f, `r ${head.length().toFixed(0)} up·n ${v3(w.up).dot(head.clone().normalize()).toFixed(2)} | cam r ${eye.length().toFixed(0)} rock ${rock(eye).toFixed(0)} dist ${eye.distanceTo(top).toFixed(0)} fov ${cam.fov.toFixed(0)} | seen ${seen} ndc ${ndc.x.toFixed(2)},${ndc.y.toFixed(2)} | clip ${deepest.toFixed(2)} at ${where}`);
  }
  if (!spawn && !crossed) bad.stuck = 1;
  total.runs++;
  worstClip = Math.max(worstClip, clip);
  longestHidden = Math.max(longestHidden, maxHidden);
  fastest = Math.max(fastest, turned);
  for (const k of Object.keys(bad) as (keyof Bad)[]) {
    frames[k] += bad[k];
    if (bad[k]) runsBad[k]++;
  }
  const score = bad.body * 3 + bad.hidden + bad.camRock + bad.jerk + bad.stuck * 5;
  if (score)
    notes.push([score, `#${id} hole ${hi} ${outward ? "in→out" : "out→in"} offset ${offset} angle ${approach} mass ${mass}${boost ? " boost" : ""}${spawn ? " spawn" : ""}${passes > 1 ? ` ×${passes}` : ""}: clip ${(clip * 100).toFixed(0)}% (${bad.body}), hidden ${bad.hidden} (longest ${maxHidden}), camera in rock ${bad.camRock}, lurch ${bad.jerk} (${turned.toFixed(0)}°)${bad.stuck ? ", never crossed" : ""}`]);
}

const runs: (() => void)[] = [];
for (let hi = 0; hi < ASHFALL_HOLES.length; hi++)
  for (const outward of [false, true])
    for (const mass of MASSES) {
      for (const [offset, approach] of [[0, 0], [0.5, 0], [0.9, 0], [0, 0.2], [0, -0.2], [0.7, 0.3]])
        for (const boost of [false, true]) runs.push(run.bind(null, runs.length, hi, outward, offset, approach, mass, boost, false, 1));
      runs.push(run.bind(null, runs.length, hi, outward, 0, 0, mass, false, true, 1));
      runs.push(run.bind(null, runs.length, hi, outward, 0.3, 0, mass, false, false, 3));
    }
const all = runs.length;
const t0 = Date.now();
if (only >= 0) runs[only]();
else {
  // A fixed shuffle, so every sample covers all craters, sizes and directions.
  let s = 7;
  for (let i = all - 1; i > 0; i--) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    const j = Math.floor((s / 2 ** 32) * (i + 1));
    [runs[i], runs[j]] = [runs[j], runs[i]];
  }
  runs.filter((_, k) => k % nth === 0 && (k / nth) % shards === shard).forEach((f) => f());
}
console.log(JSON.stringify({ outOf: all, ...total, frames: { all: total.frames, ...frames }, runsBad, worstClip: +worstClip.toFixed(2), longestHidden, fastest: +fastest.toFixed(1), sec: Math.round((Date.now() - t0) / 1000) }));
notes.sort((a, b) => b[0] - a[0]);
for (const [, n] of notes.slice(0, 12)) console.log(n);
process.exitCode = notes.length ? 1 : 0;
