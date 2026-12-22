import { CONFIG, MID_RADIUS, MIN_HOLE, OUTER_RADIUS, type Hole, type NetWorm, type Vec3 } from "@worm/sim";
import * as THREE from "three";

/** Surface distance shown from the centre to the edge of the radar. */
const RANGE = 1100;

/**
 * Proximity radar centred on you, oriented like your screen (up = camera forward).
 *
 * Distances and directions are true along the planet's surface (azimuthal-equidistant map
 * around your head). Anything beyond RANGE is pinned to the rim in its direction.
 *  - filled dark dot  = worm on the same surface as you
 *  - light hollow dot = worm on the opposite surface (inside vs outside)
 *  - gold throbbing glow = worm cashing out
 *  - cyan ring = hole
 */
export class Radar {
  private ctx: CanvasRenderingContext2D;
  private size: number;

  constructor(canvas: HTMLCanvasElement) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.size = canvas.clientWidth || 190;
    canvas.width = this.size * dpr;
    canvas.height = this.size * dpr;
    this.ctx = canvas.getContext("2d")!;
    this.ctx.scale(dpr, dpr);
  }

  draw(
    frame: { target: THREE.Vector3; forward: THREE.Vector3; up: THREE.Vector3 },
    worms: NetWorm[],
    holes: Hole[],
    centerId: number,
    time: number,
  ) {
    const { ctx, size } = this;
    const c = size / 2;
    const R = size / 2 - 8; // keep rim markers fully inside the circle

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
      return { sx: c + dx * r, sy: c - dy * r, edge, sameSide: (l >= MID_RADIUS ? 1 : -1) === mySide };
    };

    // ---- background ----
    ctx.clearRect(0, 0, size, size);
    const g = ctx.createRadialGradient(c, c, 0, c, c, R + 8);
    g.addColorStop(0, "rgba(19,58,82,.95)");
    g.addColorStop(1, "rgba(6,19,32,.96)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(c, c, R + 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(125,250,255,.6)";
    ctx.lineWidth = 1;
    ctx.stroke();
    // Range rings (half range) and crosshair.
    ctx.strokeStyle = "rgba(200,220,255,.14)";
    ctx.beginPath();
    ctx.arc(c, c, R / 2, 0, Math.PI * 2);
    ctx.moveTo(c - R, c);
    ctx.lineTo(c + R, c);
    ctx.moveTo(c, c - R);
    ctx.lineTo(c, c + R);
    ctx.stroke();

    // ---- holes (only within range) ----
    for (const h of holes) {
      const s = toMap(h.dir);
      if (s.edge) continue;
      ctx.strokeStyle = "rgba(94,231,255,.85)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(s.sx, s.sy, Math.max(3, (Math.max(MIN_HOLE, h.angle * OUTER_RADIUS) / RANGE) * R), 0, Math.PI * 2);
      ctx.stroke();
    }

    // ---- worms ----
    const others = worms.filter((w) => w.alive && w.segments.length && w.id !== centerId);
    // Draw opposite-surface first, then same-surface, then cash-outs on top.
    const order = (w: NetWorm) => (w.exiting ? 2 : toMap(w.segments[0]).sameSide ? 1 : 0);
    others.sort((a, b) => order(a) - order(b));
    for (const w of others) {
      const s = toMap(w.segments[0]);
      const base = 2.6 + Math.min(3.2, Math.sqrt(w.mass) / 8);
      const alphaEdge = s.edge ? 0.75 : 1;

      if (w.exiting) {
        // Throb + glow so cash-outs are impossible to miss.
        const throb = 0.5 + 0.5 * Math.sin(time * 7);
        const rad = base + 1.5 + throb * 2.5;
        ctx.save();
        ctx.shadowColor = "rgba(255,200,60,1)";
        ctx.shadowBlur = 8 + throb * 10;
        ctx.beginPath();
        ctx.arc(s.sx, s.sy, rad, 0, Math.PI * 2);
        if (s.sameSide) {
          ctx.fillStyle = `rgba(255,196,50,${alphaEdge})`;
          ctx.fill();
        } else {
          ctx.strokeStyle = `rgba(255,214,110,${alphaEdge})`;
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        ctx.restore();
        // Outer pulse ring.
        ctx.strokeStyle = `rgba(255,200,60,${0.6 * (1 - throb)})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(s.sx, s.sy, rad + 3 + throb * 6, 0, Math.PI * 2);
        ctx.stroke();
        continue;
      }

      ctx.beginPath();
      ctx.arc(s.sx, s.sy, base, 0, Math.PI * 2);
      if (s.sameSide) {
        // Same surface: solid dark dot (tinted by the worm's colour) with a thin light rim.
        const col = new THREE.Color().setHSL(w.hue, 0.55, 0.22);
        ctx.fillStyle = `rgba(${(col.r * 255) | 0},${(col.g * 255) | 0},${(col.b * 255) | 0},${alphaEdge})`;
        ctx.fill();
        ctx.strokeStyle = `rgba(230,240,255,${0.75 * alphaEdge})`;
        ctx.lineWidth = 1;
        ctx.stroke();
      } else {
        // Other surface: light, hollow, faint.
        ctx.strokeStyle = `rgba(235,242,255,${0.45 * alphaEdge})`;
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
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
    ctx.fillStyle = "#fff";
    ctx.shadowColor = "rgba(0,0,0,.6)";
    ctx.shadowBlur = 3;
    ctx.beginPath();
    ctx.moveTo(0, -8);
    ctx.lineTo(-5.5, 6);
    ctx.lineTo(0, 3);
    ctx.lineTo(5.5, 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}
