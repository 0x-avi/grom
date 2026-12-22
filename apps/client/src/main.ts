import * as THREE from "three";
import { ASHFALL_HOLES, radiusFor, type Hole, type Ledger, type NetPellet, type NetWorm } from "@worm/sim";
import { Hud, setNames, usd, wormLabel } from "./hud";
import { Input } from "./input";
import { Connection } from "./net/connection";
import { Interpolator } from "./net/interp";
import { Extrapolator, Predictor } from "./net/predict";
import { Modes, savedMode, urlFor } from "./modes";
import { Radar } from "./radar";
import { PelletRenderer } from "./render/pellets";
import { Sfx } from "./sfx";
import { createStage } from "./render/scene";
import { WormRenderer } from "./render/worm";

const stage = createStage(document.getElementById("app")!);
const wormRenderer = new WormRenderer(stage.scene);
const pelletRenderer = new PelletRenderer(stage.scene);
const input = new Input();
const hud = new Hud();
const radar = new Radar(document.getElementById("radar") as HTMLCanvasElement);
const interp = new Interpolator();
const predictor = new Predictor();
const extrapolator = new Extrapolator();

/** The demo's "wallet": a random token kept in this browser. Staked modes use a real one (modes.ts). */
function walletToken(): string {
  let t = localStorage.getItem("hollow-token");
  if (!t) {
    t = crypto.getRandomValues(new Uint32Array(4)).join("-");
    localStorage.setItem("hollow-token", t);
  }
  return t;
}

// ---- network state ----
let myId = 0;
let holes: Hole[] = [];
let ledger: Ledger | null = null;
let playing = false;
let lastResult: { kind: "win" | "lose"; text: string } | undefined;
const pellets = new Map<number, NetPellet>();
const conn = new Connection(urlFor(savedMode()));
const modes = new Modes(hud, conn);
conn.onNotice = (m) => {
  if (m.t === "names") setNames(m.names);
  else if (m.t === "board") hud.setBoard(m.rows);
  else modes.onNotice(m);
};

const sfx = new Sfx();
const muteButton = document.getElementById("mute")!;
const showMute = () => (muteButton.textContent = sfx.muted ? "Sound off (M)" : "Sound on (M)");
const toggleMute = () => (sfx.toggleMute(), showMute());
muteButton.onclick = () => (toggleMute(), muteButton.blur());
showMute();

/** This round so far, for the victory screen. */
let round = { stake: 0, startedAt: 0, kills: 0 };
let lastMass = 0;

let wasFull = false;
conn.onStatus = (s) => {
  if (s === "full") wasFull = true;
  if (s === "off") return hud.setStatus("this mode is closed right now, try another");
  // While waiting for a seat, keep saying so instead of flickering through each retry.
  if (wasFull && s !== "closed") return hud.setStatus("all arenas are full — waiting for a seat…");
  hud.setStatus(s === "open" ? "" : s === "connecting" ? "connecting to server…" : "disconnected — retrying…");
};

conn.onInit = (m) => {
  myId = m.yourId;
  if (playing) lastResult = { kind: "lose", text: "The connection dropped and your round ended." };
  playing = false;
  hud.showLobby(true, lastResult);
  wasFull = false;
  hud.setStatus("");
  hud.setArena(m.arena);
  // The server's holes are the Ashfall openings; use their exact rim shapes for prediction.
  holes = m.holes.length === ASHFALL_HOLES.length ? ASHFALL_HOLES : m.holes;
  interp.reset();
  predictor.reset();
  pellets.clear();
  for (const p of m.pellets) pellets.set(p.id, p);
  if (!modes.onChain) conn.send({ t: "hello", token: walletToken() });
};

conn.onAccount = (m) => {
  if (!modes.onChain) hud.setCredits(m.credits);
  if (m.playing && !playing) {
    round = { stake: hud.stake, startedAt: performance.now(), kills: 0 };
    lastMass = Infinity; // don't play the eat sound for the starting money
    hud.hideVictory();
  }
  if (m.playing) modes.seated();
  else if (playing) modes.roundOver();
  if (playing && !m.playing) hud.showLobby(true, lastResult);
  if (!m.playing && !playing) hud.showLobby(true, lastResult);
  playing = m.playing;
  if (playing) hud.showLobby(false);
};

conn.onSnapshot = (m) => {
  interp.push(m.tick, m.worms);
  predictor.onSnapshot(m.worms.find((w) => w.id === myId), performance.now());
  ledger = m.ledger;
  for (const p of m.pelletsAdded) pellets.set(p.id, p);
  for (const id of m.pelletsRemoved) pellets.delete(id);
  for (const d of m.deaths) {
    hud.killFeed(d.victimId, d.killerId, d.mass, myId);
    if (d.victimId === myId) {
      lastResult = { kind: "lose", text: d.killerId ? `${wormLabel(d.killerId)} killed you. ${usd(d.mass)} spilled where you died.` : `You died. ${usd(d.mass)} spilled.` };
      sfx.death();
    } else if (d.killerId === myId) {
      round.kills++;
      sfx.kill();
    }
  }
  for (const e of m.exits) {
    if (e.wormId === myId) {
      lastResult = undefined;
      hud.showVictory({ payout: e.payout, stake: round.stake, seconds: (performance.now() - round.startedAt) / 1000, kills: round.kills });
      sfx.victory();
    } else hud.feed(`${wormLabel(e.wormId)} escaped with ${usd(e.payout)}`);
  }
  const mine = m.worms.find((w) => w.id === myId);
  if (mine?.alive) {
    if (mine.mass > lastMass) sfx.eat();
    lastMass = mine.mass;
  }
};

hud.onPlay = (stake) => {
  lastResult = undefined;
  if (modes.onChain) void modes.play(stake);
  else conn.send({ t: "join", stake });
};
/** From the victory screen: straight into another round with the same stake, or to the lobby if that can't start yet. */
function playAgain() {
  hud.hideVictory();
  if (!modes.onChain && hud.credits >= hud.stake) hud.onPlay(hud.stake);
}
document.getElementById("again")!.onclick = playAgain;
document.getElementById("toLobby")!.onclick = () => hud.hideVictory();
hud.onFaucet = () => conn.send({ t: "faucet" });

// ---- input → server ----
let lastSent = "";
let lastSentAt = 0;
let currentTarget: THREE.Vector3 | null = null;
let currentBoost = false;
function sendInput(now: number) {
  const s = input.read();
  currentTarget = s.dx === 0 && s.dy === 0 ? null : stage.screenToWorld(s.dx, s.dy);
  currentBoost = s.boost;
  const d = currentTarget;
  const up = stage.controlUp();
  const msg = {
    t: "input" as const,
    d: d ? ([+d.x.toFixed(4), +d.y.toFixed(4), +d.z.toFixed(4)] as [number, number, number]) : null,
    b: s.boost,
    // The ground's "up" where you aimed, so the server can carry the direction over a crater lip.
    u: [+up.x.toFixed(3), +up.y.toFixed(3), +up.z.toFixed(3)] as [number, number, number],
  };
  const key = JSON.stringify(msg);
  // Send on change, or as a keep-alive every 250 ms. Camera motion changes `d`, so cap at ~30 Hz.
  if ((key !== lastSent && now - lastSentAt > 1000 / 30) || now - lastSentAt > 250) {
    conn.send(msg);
    predictor.recordInput(now, d ? { x: d.x, y: d.y, z: d.z } : null, s.boost, up);
    lastSent = key;
    lastSentAt = now;
  }
}

// ---- frame loop ----
const headVec = new THREE.Vector3();
let wasAlive = false;
let last = performance.now();
let time = 0;
let spectating = 0;

function frame(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  time += dt;

  let worms = interp.sample(now);
  // Others are drawn ~100 ms + half a ping in the past; bring them to the moment your input lands.
  if (playing) worms = extrapolator.apply(worms, myId, (conn.rtt + interp.delayMs) / 1000, holes, now);
  // Your own worm: predicted ahead from the newest server state, so steering responds instantly.
  const predicted = predictor.predict(now, conn.rtt, currentTarget, currentBoost, holes, dt, stage.controlUp());
  if (predicted) worms = worms.map((w) => (w.id === myId ? predicted : w));
  const me: NetWorm | undefined = worms.find((w) => w.id === myId);
  const alive = !!me?.alive && me.segments.length > 0 && !me.far;

  if (input.consumePressed("KeyM")) toggleMute();
  if (input.consumePressed("Enter")) {
    if (hud.victoryShown) playAgain();
    else if (hud.lobbyShown) hud.onPlay(hud.stake);
  }
  if (alive && input.consumePressed("KeyE")) conn.send({ t: "exit" });
  if (alive && input.consumePressed("KeyK")) conn.send({ t: "kill" });

  if (alive) {
    const h = me!.segments[0];
    headVec.set(h.x, h.y, h.z);
    if (!wasAlive) stage.snapCamera(headVec, new THREE.Vector3(me!.heading.x, me!.heading.y, me!.heading.z));
    stage.followCamera(headVec, radiusFor(me!.mass), dt, me!.heading);
    sendInput(now);
  } else {
    // Lobby / dead: drift along behind the richest worm so the planet stays alive behind the menu.
    const live = worms.filter((w) => w.alive && w.segments.length && !w.far);
    let target = live.find((w) => w.id === spectating);
    if (!target && live.length) {
      target = live.sort((a, b) => b.mass - a.mass)[0];
      spectating = target.id;
      const h = target.segments[0];
      stage.snapCamera(new THREE.Vector3(h.x, h.y, h.z), new THREE.Vector3(target.heading.x, target.heading.y, target.heading.z));
    }
    if (target) {
      const h = target.segments[0];
      stage.followCamera(headVec.set(h.x, h.y, h.z), radiusFor(target.mass) + 12, dt, target.heading);
    }
  }
  wasAlive = alive;
  sfx.boost(alive && me!.boosting);

  wormRenderer.update(worms, time, stage.camera.position);
  pelletRenderer.update(pellets.values(), time);
  hud.update(me, worms, myId, { bps: conn.bytesPerSec, rtt: conn.rtt }, ledger, dt);
  radar.draw(stage.frame(), worms, holes, alive ? myId : spectating, time);
  stage.renderSky(now / 1000);
  stage.renderer.render(stage.scene, stage.camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Debug handles for the console.
Object.assign(window as object, { stage, interp, pellets, conn, getMyId: () => myId, getHoles: () => holes });
