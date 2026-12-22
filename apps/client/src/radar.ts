import { CONFIG, MID_RADIUS, MIN_HOLE, OUTER_RADIUS, type Hole, type NetWorm, type Vec3 } from "@worm/sim";
import * as THREE from "three";
import { usd, wormColor, wormLabel } from "./hud";

/** Surface distance shown from the centre to the edge of the radar. */
const RANGE = 1100;

/**
 * Proximity radar centred on you, oriented like your screen (up = camera forward).
 *
 * Distances and directions are true along the planet's surface (azimuthal-equidistant map
 * around your head). Anything beyond RANGE is pinned to the rim in its direction.
 *  - filled dot = worm on the outer surface, ring = on the inner one (fainter when that isn't yours)
 *  - gold throbbing diamond = worm cashing out
 *  - cyan ring = hole
 */
export class Radar {
  private ctx: CanvasRenderingContext2D;
  private size = 0;
  private mouse: { x: number; y: number } | null = null;
  private tip = document.getElementById("radarTip")!;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext("2d")!;
    canvas.onmousemove = (e) => (this.mouse = { x: e.offsetX, y: e.offsetY });
    canvas.onmouseleave = () => (this.mouse = null);
  }

  /** The radar's size follows the window. */
  private fit() {
    const size = this.canvas.clientWidth;
    if (size === this.size) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.size = size;
    this.canvas.width = this.canvas.height = Math.round(size * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  draw(
    frame: { target: THREE.Vector3; forward: THREE.Vector3; up: THREE.Vector3 },
    worms: NetWorm[],
    holes: Hole[],
    centerId: number,
    time: number,
  ) {
    this.fit();
    const { ctx, size } = this;
    if (!size) return;
    const c = size / 2;
    const R = size * 0.455; // keep rim markers fully inside the circle

    const centre = worms.find((w) => w.id === centerId && w.alive && w.segments.length);
    const origin = centre ? centre.segments[0] : frame.target;
    const ol = Math.hypot(origin.x, origin.y, origin.z) || 1;
    const n = { x: origin.x / ol, y: origin.y / ol, z: origin.z / ol };
    const mySide = ol >= MID_RADIUS ? 1 : -1;

    // Screen frame at your head: forward = camera forward made tangent here, right = forward × surface-up.
    const up = new THREE.Vector3(n.x, n.y, n.z).multiplyScalar(mySide);
    const fwd = frame.forward.clone();
    fwd.addScaledVector(up, -fwd.dot(up)).normalize();
    const right = new THREE.Vector3().crossVectors(fwd, up).normalize();

    const toMap = (p: Vec3) => {
      const l = Math.hypot(p.x, p.y, p.z) || 1;
      const q = { x: p.x / l, y: p.y / l, z: p.z / l };
      const cosA = Math.max(-1, Math.min(1, q.x * n.x + q.y * n.y + q.z * n.z));
      const dist = Math.acos(cosA) * CONFIG.planetRadius; // along the surface
      // Direction: q's component tangent to the sphere at your head.
      const tx = q.x - n.x * cosA;
      const ty = q.y - n.y * cosA;
      const tz = q.z - n.z * cosA;
      const tl = Math.hypot(tx, ty, tz);
      const dx = tl > 1e-9 ? (tx * right.x + ty * right.y + tz * right.z) / tl : 0;
      const dy = tl > 1e-9 ? (tx * fwd.x + ty * fwd.y + tz * fwd.z) / tl : 0;
      const edge = dist > RANGE;
      const r = (Math.min(dist, RANGE) / RANGE) * R;
      return { sx: c + dx * r, sy: c - dy * r, edge, outer: l >= MID_RADIUS, sameSide: (l >= MID_RADIUS ? 1 : -1) === mySide };
    };

    // ---- background: dark glass, a globe's grid, a ring of ticks and a slow sweep ----
    ctx.clearRect(0, 0, size, size);
    const g = ctx.createRadialGradient(c, c, 0, c, c, c);
    g.addColorStop(0, "rgba(8,41,67,.93)");
    g.addColorStop(0.9, "rgba(4,21,41,.97)");
    g.addColorStop(0.92, "rgba(14,66,97,.92)");
    g.addColorStop(1, "rgba(3,19,36,.97)");
    const disc = (r: number) => (ctx.beginPath(), ctx.arc(c, c, r, 0, Math.PI * 2));
    ctx.fillStyle = g;
    disc(c);
    ctx.fill();
    ctx.lineWidth = 0.65;
    ctx.strokeStyle = "rgba(118,223,255,.41)";
    disc(R);
    ctx.stroke();
    ctx.strokeStyle = "rgba(118,223,255,.2)";
    ctx.beginPath();
    for (let a = -75; a <= 75; a += 15) {
      const s = R * Math.sin((a * Math.PI) / 180);
      const w = R * Math.cos((a * Math.PI) / 180);
      ctx.moveTo(c - w, c + s);
      ctx.lineTo(c + w, c + s);
      ctx.moveTo(c, c - R);
      ctx.ellipse(c, c, Math.abs(s), R, 0, -Math.PI / 2, a > 0 ? Math.PI / 2 : (-3 * Math.PI) / 2, a <= 0);
    }
    ctx.stroke();
    ctx.setLineDash([3, 6]);
    ctx.strokeStyle = "rgba(118,223,255,.41)";
    disc(R / 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = "rgba(163,235,255,.8)";
    ctx.beginPath();
    for (let i = 0; i < 120; i++) {
      const a = (i * Math.PI) / 60;
      const from = c * (i % 5 ? 0.965 : 0.93);
      ctx.moveTo(c + Math.sin(a) * from, c - Math.cos(a) * from);
      ctx.lineTo(c + Math.sin(a) * c * 0.985, c - Math.cos(a) * c * 0.985);
    }
    ctx.stroke();
    const sweep = ctx.createConicGradient((time * Math.PI * 2) / 7, c, c);
    sweep.addColorStop(0.75, "rgba(66,251,255,0)");
    sweep.addColorStop(0.995, "rgba(66,251,255,.18)");
    sweep.addColorStop(1, "rgba(123,255,255,.6)");
    ctx.fillStyle = sweep;
    disc(R);
    ctx.fill();

    // ---- holes (only within range) ----
    for (const h of holes) {
      const s = toMap(h.dir);
      if (s.edge) continue;
      ctx.strokeStyle = "rgba(148,250,255,.5)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(s.sx, s.sy, Math.max(3, (Math.max(MIN_HOLE, h.angle * OUTER_RADIUS) / RANGE) * R), 0, Math.PI * 2);
      ctx.stroke();
    }

    // ---- worms ----
    const others = worms.filter((w) => w.alive && w.segments.length && w.id !== centerId);
    // Draw opposite-surface first, then same-surface, then cash-outs on top.
    const order = (w: NetWorm) => (w.exiting ? 2 : toMap(w.segments[0]).sameSide ? 1 : 0);
    others.sort((a, b) => order(a) - order(b));
    let near: { w: NetWorm; x: number; y: number; d: number } | null = null;
    for (const w of others) {
      const s = toMap(w.segments[0]);
      const rad = (2.8 + Math.min(3, Math.sqrt(w.mass) / 9)) * Math.max(1, size / 260);
      if (this.mouse) {
        const d = Math.hypot(this.mouse.x - s.sx, this.mouse.y - s.sy);
        if (d < 14 && (!near || d < near.d)) near = { w, x: s.sx, y: s.sy, d };
      }
      ctx.save();
      ctx.globalAlpha = (s.edge ? 0.75 : 1) * (s.sameSide || w.exiting ? 1 : 0.6);
      ctx.fillStyle = ctx.strokeStyle = wormColor(w);
      ctx.beginPath();
      ctx.arc(s.sx, s.sy, rad, 0, Math.PI * 2);
      if (s.outer) {
        ctx.shadowColor = wormColor(w);
        ctx.shadowBlur = 8;
        ctx.fill();
      } else {
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      if (w.exiting) {
        const throb = 0.5 + 0.5 * Math.sin(time * 6);
        const half = rad * 2.1 + throb * 2;
        ctx.shadowColor = "orange";
        ctx.shadowBlur = 5 + throb * 9;
        ctx.strokeStyle = "#ffcf76";
        ctx.lineWidth = 1.7;
        ctx.beginPath();
        ctx.moveTo(s.sx, s.sy - half);
        ctx.lineTo(s.sx + half, s.sy);
        ctx.lineTo(s.sx, s.sy + half);
        ctx.lineTo(s.sx - half, s.sy);
        ctx.closePath();
        ctx.stroke();
      }
      ctx.restore();
    }
    this.tip.hidden = !near;
    if (near) {
      const { w, x, y } = near;
      this.tip.textContent = `${wormLabel(w.id)}  ${usd(w.mass)}${w.exiting ? "  ·  cashing out" : ""}`;
      this.tip.style.left = `${x}px`;
      this.tip.style.top = `${y}px`;
    }

    // ---- you: arrow pointing where your worm is heading, relative to the screen ----
    let ang = 0;
    if (centre) {
      const h = centre.heading;
      const hx = h.x * right.x + h.y * right.y + h.z * right.z;
      const hy = h.x * fwd.x + h.y * fwd.y + h.z * fwd.z;
      ang = Math.atan2(hx, hy); // 0 = screen-up, clockwise positive
    }
    ctx.save();
    ctx.translate(c, c);
    ctx.rotate(ang);
    ctx.scale(size / 290, size / 290);
    ctx.fillStyle = "#fff";
    ctx.strokeStyle = "#84faff";
    ctx.shadowColor = "#46faff";
    ctx.shadowBlur = 6;
    ctx.beginPath();
    ctx.moveTo(0, -13);
    ctx.lineTo(12, 12);
    ctx.lineTo(0, 6);
    ctx.lineTo(-12, 12);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}
