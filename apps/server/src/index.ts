import { WebSocketServer, type WebSocket } from "ws";
import {
  CONFIG,
  createRng,
  createWorld,
  encodeAccount,
  encodeInit,
  encodePong,
  encodeSnapshot,
  exitTicksLeft,
  forgetWorm,
  joinWorld,
  kill,
  ledgerError,
  removeWorm,
  setInput,
  step,
  toggleExit,
  type ClientMessage,
  type NetDeath,
  type NetExit,
  type SnapshotWorm,
} from "@worm/sim";
import { Bots } from "./bots";
import { MemoryLedger, type LedgerBackend } from "./ledger";

const PORT = Number(process.env.PORT ?? 8080);
const BOT_COUNT = Number(process.env.BOTS ?? 10);
const BOT_REJOIN_SEC = 3;
/** Ids below this are bots; players get ids from here up. */
const FIRST_PLAYER_ID = 100;
const DEBUG_KEYS = process.env.DEBUG_KEYS !== "0";
/** House bots only re-enter while the map holds less than this (cents), so the pot can't balloon. */
const BOT_POT_CAP = Number(process.env.BOT_POT_CAP ?? 2500);

const world = createWorld(Number(process.env.SEED ?? Date.now() & 0xffffffff));
const rng = createRng(12345);
const bots = new Bots(createRng(777));
const botIds = new Set<number>();
const botDeadSince = new Map<number, number>();

/**
 * Where money lives between rounds. Iteration 3: in memory (fake credits).
 * The on-chain version (programs/worm) implements the same calls against Solana + the ER.
 */
const ledger: LedgerBackend = new MemoryLedger(CONFIG.startCredits);

function botStake() {
  const opts = CONFIG.stakeOptions;
  return opts[rng.int(0, opts.length - 1)];
}

for (let i = 1; i <= BOT_COUNT; i++) {
  botIds.add(i);
  joinWorld(world, i, botStake()); // bots are funded by the house
}
world.pellets.takeJournal(); // initial state goes out in INIT, not as deltas

interface Client {
  id: number;
  token: string | null;
  /** Unused cash-out countdown sends: track to tell the client its account changed. */
  inRound: boolean;
}
const clients = new Map<WebSocket, Client>();
const byId = new Map<number, Client & { ws: WebSocket }>();
let nextPlayerId = FIRST_PLAYER_ID;

const wss = new WebSocketServer({ port: PORT });

function sendAccount(ws: WebSocket, c: Client) {
  if (!c.token) return;
  ws.send(encodeAccount(ledger.credits(c.token), c.inRound));
}

wss.on("connection", (ws) => {
  const id = nextPlayerId++;
  const client: Client = { id, token: null, inRound: false };
  clients.set(ws, client);
  byId.set(id, Object.assign(client, { ws }));
  ws.send(encodeInit(id, world.tick, world.holes, [...world.pellets.all()]));
  console.log(`player ${id} connected (${clients.size} online)`);

  ws.on("message", (data, isBinary) => {
    if (isBinary) return;
    let msg: ClientMessage;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    const w = world.worms.get(id);
    switch (msg.t) {
      case "hello":
        client.token = String(msg.token).slice(0, 64);
        sendAccount(ws, client);
        break;
      case "join": {
        if (!client.token || w?.alive) break;
        const stake = Math.floor(Number(msg.stake));
        if (!CONFIG.stakeOptions.includes(stake)) break;
        if (!ledger.debit(client.token, stake)) break;
        joinWorld(world, id, stake);
        client.inRound = true;
        sendAccount(ws, client);
        console.log(`player ${id} joined with ${(stake / 100).toFixed(2)}`);
        break;
      }
      case "input":
        if (w?.alive)
          setInput(world, id, {
            targetDir: msg.d ? { x: msg.d[0], y: msg.d[1], z: msg.d[2] } : null,
            boost: !!msg.b,
            side: msg.s === 1 || msg.s === -1 ? msg.s : undefined,
          });
        break;
      case "exit":
        toggleExit(world, id);
        break;
      case "faucet":
        if (client.token && ledger.faucet) {
          ledger.faucet(client.token);
          sendAccount(ws, client);
        }
        break;
      case "ping":
        ws.send(encodePong(Number(msg.c)));
        break;
      case "kill":
        if (DEBUG_KEYS && w) kill(world, w, "debug");
        break;
    }
  });

  ws.on("close", () => {
    clients.delete(ws);
    byId.delete(id);
    // Leaving without cashing out = death: your money spills (rule Q5 default).
    removeWorm(world, id);
    console.log(`player ${id} left (${clients.size} online)`);
  });
});

function tick() {
  // Events from message handlers since the last tick (debug kill, disconnect), before step() clears them.
  const early = world.events;

  for (const id of botIds) {
    const w = world.worms.get(id);
    if (w?.alive) {
      setInput(world, id, bots.think(world, w));
      // Rich bots sometimes try to cash out, so there is always someone to hunt.
      if (w.exitStartTick < 0 && w.mass > w.startingMass * 1.8 && rng.next() < 0.002) toggleExit(world, id);
      botDeadSince.delete(id);
    } else {
      const since = botDeadSince.get(id) ?? world.tick;
      botDeadSince.set(id, since);
      const aliveBots = [...botIds].filter((b) => world.worms.get(b)?.alive).length;
      const potOk = world.pellets.totalValue < BOT_POT_CAP || aliveBots < 4;
      if (world.tick - since > BOT_REJOIN_SEC * CONFIG.tickRate && potOk) {
        bots.forget(id);
        joinWorld(world, id, botStake());
      }
    }
  }

  step(world);
  const events = [...early, ...world.events];
  world.events = []; // anything appended after this (debug kill, disconnect) belongs to the next tick

  const deaths: NetDeath[] = [];
  const exits: NetExit[] = [];
  const roundOver: (Client & { ws: WebSocket })[] = [];
  for (const ev of events) {
    if (ev.type === "death") deaths.push({ victimId: ev.wormId, killerId: ev.killerId, mass: ev.mass });
    if (ev.type === "exit") exits.push({ wormId: ev.wormId, payout: ev.payout });
    if (ev.type === "death" || ev.type === "exit") {
      const c = byId.get(ev.wormId);
      if (c) {
        if (ev.type === "exit" && c.token) ledger.credit(c.token, ev.payout);
        c.inRound = false;
        roundOver.push(c);
      }
    }
  }
  if (exits.length) for (const e of exits) console.log(`${e.wormId < FIRST_PLAYER_ID ? "bot" : "player"} ${e.wormId} cashed out ${(e.payout / 100).toFixed(2)}`);

  const { added, removed } = world.pellets.takeJournal();
  const list: SnapshotWorm[] = [...world.worms.values()].map((worm) => ({ worm, exitLeft: exitTicksLeft(world, worm) }));
  const money = { vault: world.vault, treasury: world.treasury, paidOut: world.paidOut };
  for (const [ws, c] of clients) {
    if (ws.readyState !== ws.OPEN) continue;
    const me = world.worms.get(c.id);
    const viewer = me?.alive ? me.segments[0] : null;
    ws.send(encodeSnapshot(world.tick, list, added, removed, deaths, exits, money, viewer));
  }
  // Wallet updates go after the snapshot, so the client knows how the round ended first.
  for (const c of roundOver) if (c.ws.readyState === c.ws.OPEN) sendAccount(c.ws, c);
  // Players who died or cashed out drop off the worm list once everyone has been told.
  for (const ev of events) if (ev.type === "death" || ev.type === "exit") if (!botIds.has(ev.wormId)) forgetWorm(world, ev.wormId);
}

// Fixed-rate loop that catches up if a tick runs late.
const TICK_MS = 1000 / CONFIG.tickRate;
let nextAt = performance.now();
let lastLog = performance.now();
let ticks = 0;
let busyMs = 0;
function loop() {
  const now = performance.now();
  let n = 0;
  while (now >= nextAt && n < 5) {
    const t0 = performance.now();
    tick();
    busyMs += performance.now() - t0;
    ticks++;
    nextAt += TICK_MS;
    n++;
  }
  if (now - nextAt > TICK_MS * 5) nextAt = now; // fell far behind: skip ahead
  if (now - lastLog > 10_000) {
    const alive = [...world.worms.values()].filter((w) => w.alive).length;
    const err = ledgerError(world);
    console.log(
      `tick ${world.tick} · ${(ticks / ((now - lastLog) / 1000)).toFixed(1)} Hz · ${(busyMs / Math.max(1, ticks)).toFixed(2)} ms/tick · ${alive} worms · ${world.pellets.count} pellets · vault $${(world.vault / 100).toFixed(2)} · fees $${(world.treasury / 100).toFixed(2)} · paid $${(world.paidOut / 100).toFixed(2)} · ledger ${err === 0 ? "OK" : "OFF BY " + err}`,
    );
    lastLog = now;
    ticks = 0;
    busyMs = 0;
  }
  setTimeout(loop, Math.max(0, nextAt - performance.now()));
}
loop();

console.log(`worm server on ws://localhost:${PORT} · ${CONFIG.tickRate} Hz · ${BOT_COUNT} bots · ledger: ${ledger.name}`);
