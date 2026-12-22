/**
 * Wire protocol shared by server and client.
 *
 * Server → client: binary (INIT once, then SNAPSHOT every tick).
 * Client → server: small JSON text messages.
 *
 * Positions are quantised to int16 against the planet radius (~0.027 unit precision),
 * so a 100-segment worm costs ~620 bytes per snapshot.
 */
import { CONFIG } from "./config";
import type { Pellet } from "./pellets";
import type { Hole } from "./planet";
import type { Vec3 } from "./vec3";
import type { Worm } from "./worm";

export const MSG_INIT = 1;
export const MSG_SNAPSHOT = 2;
export const MSG_PONG = 3;
export const MSG_ACCOUNT = 4;

/** Worms farther than this angle (radians, about 1,100 units on the surface) are sent as head-only. */
export const VIEW_ANGLE = 1.3;

const POS_Q = 32767 / (CONFIG.planetRadius * 1.05);
const DIR_Q = 32767;

/** Longest nickname, in characters. */
export const NICK_MAX = 16;

/** The nickname as everyone will see it, or "" if nothing usable is left. No "#", so nobody can pose as "bot #3". */
export function cleanNick(raw: string): string {
  const s = raw.slice(0, 200).normalize("NFC").replace(/[^\p{L}\p{N} _.-]/gu, "").replace(/\s+/g, " ").trim();
  const cut = [...s].slice(0, NICK_MAX).join("").trim();
  return (cut.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 2 ? cut : "";
}

// ---------- client → server ----------

export type ClientMessage =
  | { t: "hello"; token: string }
  /** What other players see you as. */
  | { t: "name"; name: string }
  | { t: "join"; stake: number }
  | { t: "input"; d: [number, number, number] | null; b: boolean; u?: [number, number, number] }
  | { t: "exit" }
  | { t: "ping"; c: number }
  | { t: "faucet" }
  // On-chain modes: which wallet is here, and "I've staked, seat me" (proof: see joinProof in @worm/chain).
  | { t: "wallet"; wallet: string }
  | { t: "staked"; wallet: string; proof: string }
  | { t: "kill" };

export interface BoardRow {
  name: string;
  bot: boolean;
  you: boolean;
  /** Biggest single cash-out, and everything cashed out, in cents. */
  best: number;
  total: number;
  kills: number;
}

/** Sent as JSON text; everything else from the server is binary. */
export type LobbyNotice =
  /** What to call the people in this arena, by worm id. */
  | { t: "names"; names: Record<number, string> }
  /** Top cash-outs in this mode since the server started. */
  | { t: "board"; rows: BoardRow[] };

/** On-chain modes only, also JSON text. */
export type ChainNotice =
  /** Sign this with your session key to take the seat you staked for. */
  | { t: "nonce"; nonce: string }
  /** Progress, for the lobby. */
  | { t: "note"; text: string }
  | { t: "error"; text: string }
  /** Money sent to your wallet on Solana. */
  | { t: "paid"; cents: number; signature: string; refund: boolean }
  /** The MagicBlock VRF seed (hex) that placed your worm and scattered your pellets. */
  | { t: "vrf"; seed: string }
  /** Your wallet's balance changed or your last round is settled: you can stake again. */
  | { t: "ready" };

// ---------- decoded server → client shapes ----------

/** What the client knows about a worm (the fields renderers and HUD need). */
export interface NetWorm {
  id: number;
  alive: boolean;
  boosting: boolean;
  /** Cashing out (pressed E): highlighted for everyone. */
  exiting: boolean;
  /** Ticks left on the cash-out countdown. */
  exitLeft: number;
  /** Sent head-only because it is far from you: render it on the radar, not in 3D. */
  far: boolean;
  /** Balance in cents (mass is money). */
  mass: number;
  hue: number;
  heading: Vec3;
  segments: Vec3[];
}

export interface NetPellet {
  id: number;
  x: number;
  y: number;
  z: number;
  value: number;
  hue: number;
}

export interface NetDeath {
  victimId: number;
  killerId: number;
  mass: number;
}

export interface NetExit {
  wormId: number;
  payout: number;
}

export interface Ledger {
  vault: number;
  treasury: number;
  paidOut: number;
}

export interface InitMessage {
  type: typeof MSG_INIT;
  yourId: number;
  tick: number;
  holes: Hole[];
  pellets: NetPellet[];
  /** Which arena (separate planet and pot) you were seated in; 0 if the server doesn't say. */
  arena: number;
}

export interface SnapshotMessage {
  type: typeof MSG_SNAPSHOT;
  tick: number;
  worms: NetWorm[];
  pelletsAdded: NetPellet[];
  pelletsRemoved: number[];
  deaths: NetDeath[];
  exits: NetExit[];
  ledger: Ledger;
}

export interface PongMessage {
  type: typeof MSG_PONG;
  c: number;
}

/** Your (demo) wallet: credits in cents, and whether you are in a round. */
export interface AccountMessage {
  type: typeof MSG_ACCOUNT;
  credits: number;
  playing: boolean;
}

export type ServerMessage = InitMessage | SnapshotMessage | PongMessage | AccountMessage;

// ---------- binary helpers ----------

class Writer {
  private buf = new ArrayBuffer(1 << 16);
  private dv = new DataView(this.buf);
  private o = 0;

  private ensure(n: number) {
    if (this.o + n <= this.buf.byteLength) return;
    let size = this.buf.byteLength * 2;
    while (size < this.o + n) size *= 2;
    const next = new ArrayBuffer(size);
    new Uint8Array(next).set(new Uint8Array(this.buf, 0, this.o));
    this.buf = next;
    this.dv = new DataView(next);
  }
  u8(v: number) { this.ensure(1); this.dv.setUint8(this.o, v); this.o += 1; }
  u16(v: number) { this.ensure(2); this.dv.setUint16(this.o, v); this.o += 2; }
  u32(v: number) { this.ensure(4); this.dv.setUint32(this.o, v); this.o += 4; }
  i16(v: number) { this.ensure(2); this.dv.setInt16(this.o, Math.max(-32767, Math.min(32767, Math.round(v)))); this.o += 2; }
  f32(v: number) { this.ensure(4); this.dv.setFloat32(this.o, v); this.o += 4; }
  f64(v: number) { this.ensure(8); this.dv.setFloat64(this.o, v); this.o += 8; }
  pos(p: Vec3) { this.i16(p.x * POS_Q); this.i16(p.y * POS_Q); this.i16(p.z * POS_Q); }
  dir(p: Vec3) { this.i16(p.x * DIR_Q); this.i16(p.y * DIR_Q); this.i16(p.z * DIR_Q); }
  hue(h: number) { this.u8(Math.round(h * 255) & 255); }
  bytes(): Uint8Array { return new Uint8Array(this.buf.slice(0, this.o)); }
}

class Reader {
  private dv: DataView;
  private o = 0;
  constructor(buf: ArrayBuffer | ArrayBufferView) {
    this.dv = ArrayBuffer.isView(buf)
      ? new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
      : new DataView(buf);
  }
  left() { return this.dv.byteLength - this.o; }
  u8() { const v = this.dv.getUint8(this.o); this.o += 1; return v; }
  u16() { const v = this.dv.getUint16(this.o); this.o += 2; return v; }
  u32() { const v = this.dv.getUint32(this.o); this.o += 4; return v; }
  i16() { const v = this.dv.getInt16(this.o); this.o += 2; return v; }
  f32() { const v = this.dv.getFloat32(this.o); this.o += 4; return v; }
  f64() { const v = this.dv.getFloat64(this.o); this.o += 8; return v; }
  pos(): Vec3 { return { x: this.i16() / POS_Q, y: this.i16() / POS_Q, z: this.i16() / POS_Q }; }
  dir(): Vec3 { return { x: this.i16() / DIR_Q, y: this.i16() / DIR_Q, z: this.i16() / DIR_Q }; }
  hue() { return this.u8() / 255; }
}

function writePellets(w: Writer, pellets: Iterable<Pellet>, count: number) {
  w.u32(count);
  for (const p of pellets) {
    w.u32(p.id);
    w.pos(p);
    w.f32(p.value);
    w.hue(p.hue);
  }
}

function readPellets(r: Reader): NetPellet[] {
  const n = r.u32();
  const out: NetPellet[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const id = r.u32();
    const p = r.pos();
    out[i] = { id, x: p.x, y: p.y, z: p.z, value: r.f32(), hue: r.hue() };
  }
  return out;
}

// ---------- encoders (server) ----------

export function encodeInit(yourId: number, tick: number, holes: Hole[], pellets: Pellet[], arena = 0): Uint8Array {
  const w = new Writer();
  w.u8(MSG_INIT);
  w.u16(yourId);
  w.u32(tick);
  w.u8(holes.length);
  for (const h of holes) {
    w.f32(h.dir.x);
    w.f32(h.dir.y);
    w.f32(h.dir.z);
    w.f32(h.angle);
  }
  writePellets(w, pellets, pellets.length);
  w.u16(arena); // last, so older clients simply ignore it
  return w.bytes();
}

export interface SnapshotWorm {
  worm: Worm;
  exitLeft: number;
}

/**
 * One snapshot. `viewer` (your head, or null to send everything) turns on interest culling:
 * worms whose every segment is farther than VIEW_ANGLE are sent as head-only.
 */
export function encodeSnapshot(
  tick: number,
  worms: SnapshotWorm[],
  added: Pellet[],
  removed: number[],
  deaths: NetDeath[],
  exits: NetExit[],
  ledger: Ledger,
  viewer: Vec3 | null = null,
): Uint8Array {
  const w = new Writer();
  w.u8(MSG_SNAPSHOT);
  w.u32(tick);
  w.u32(ledger.vault);
  w.u32(ledger.treasury);
  w.u32(ledger.paidOut);
  w.u16(worms.length);
  const vl = viewer ? Math.hypot(viewer.x, viewer.y, viewer.z) : 1;
  const cosView = Math.cos(VIEW_ANGLE);
  for (const { worm, exitLeft } of worms) {
    let far = false;
    if (viewer && worm.alive) {
      far = true;
      // Check every 4th segment plus the tail: cheap and good enough at this view radius.
      const segs = worm.segments;
      for (let i = 0; i < segs.length && far; i += 4) {
        const s = segs[i];
        if ((s.x * viewer.x + s.y * viewer.y + s.z * viewer.z) / (vl * Math.hypot(s.x, s.y, s.z)) > cosView) far = false;
      }
    }
    w.u16(worm.id);
    w.u8((worm.alive ? 1 : 0) | (worm.boosting ? 2 : 0) | (worm.exitStartTick >= 0 ? 4 : 0) | (far ? 8 : 0));
    w.u32(Math.max(0, Math.round(worm.mass)));
    w.u16(Math.min(65535, exitLeft));
    w.hue(worm.hue);
    w.dir(worm.heading);
    const segs = !worm.alive ? [] : far ? worm.segments.slice(0, 1) : worm.segments;
    w.u16(segs.length);
    for (const s of segs) w.pos(s);
  }
  writePellets(w, added, added.length);
  w.u32(removed.length);
  for (const id of removed) w.u32(id);
  w.u16(deaths.length);
  for (const d of deaths) {
    w.u16(d.victimId);
    w.u16(d.killerId);
    w.u32(Math.round(d.mass));
  }
  w.u16(exits.length);
  for (const e of exits) {
    w.u16(e.wormId);
    w.u32(e.payout);
  }
  return w.bytes();
}

export function encodePong(c: number): Uint8Array {
  const w = new Writer();
  w.u8(MSG_PONG);
  w.f64(c);
  return w.bytes();
}

export function encodeAccount(credits: number, playing: boolean): Uint8Array {
  const w = new Writer();
  w.u8(MSG_ACCOUNT);
  w.u32(credits);
  w.u8(playing ? 1 : 0);
  return w.bytes();
}

// ---------- decoder (client) ----------

export function decodeServerMessage(buf: ArrayBuffer | ArrayBufferView): ServerMessage {
  const r = new Reader(buf);
  const type = r.u8();
  if (type === MSG_INIT) {
    const yourId = r.u16();
    const tick = r.u32();
    const holeCount = r.u8();
    const holes: Hole[] = [];
    for (let i = 0; i < holeCount; i++) {
      const dir = { x: r.f32(), y: r.f32(), z: r.f32() };
      holes.push({ dir, angle: r.f32() });
    }
    const pellets = readPellets(r);
    return { type: MSG_INIT, yourId, tick, holes, pellets, arena: r.left() >= 2 ? r.u16() : 0 };
  }
  if (type === MSG_SNAPSHOT) {
    const tick = r.u32();
    const ledger = { vault: r.u32(), treasury: r.u32(), paidOut: r.u32() };
    const n = r.u16();
    const worms: NetWorm[] = new Array(n);
    for (let i = 0; i < n; i++) {
      const id = r.u16();
      const flags = r.u8();
      const mass = r.u32();
      const exitLeft = r.u16();
      const hue = r.hue();
      const heading = r.dir();
      const segCount = r.u16();
      const segments: Vec3[] = new Array(segCount);
      for (let s = 0; s < segCount; s++) segments[s] = r.pos();
      worms[i] = {
        id,
        alive: (flags & 1) !== 0,
        boosting: (flags & 2) !== 0,
        exiting: (flags & 4) !== 0,
        far: (flags & 8) !== 0,
        exitLeft,
        mass,
        hue,
        heading,
        segments,
      };
    }
    const pelletsAdded = readPellets(r);
    const removedCount = r.u32();
    const pelletsRemoved: number[] = new Array(removedCount);
    for (let i = 0; i < removedCount; i++) pelletsRemoved[i] = r.u32();
    const deathCount = r.u16();
    const deaths: NetDeath[] = [];
    for (let i = 0; i < deathCount; i++) deaths.push({ victimId: r.u16(), killerId: r.u16(), mass: r.u32() });
    const exitCount = r.u16();
    const exits: NetExit[] = [];
    for (let i = 0; i < exitCount; i++) exits.push({ wormId: r.u16(), payout: r.u32() });
    return { type: MSG_SNAPSHOT, tick, worms, pelletsAdded, pelletsRemoved, deaths, exits, ledger };
  }
  if (type === MSG_PONG) return { type: MSG_PONG, c: r.f64() };
  if (type === MSG_ACCOUNT) return { type: MSG_ACCOUNT, credits: r.u32(), playing: r.u8() === 1 };
  throw new Error(`unknown message type ${type}`);
}
