import { WebSocketServer } from "ws";
import { CONFIG, encodePong, type ClientMessage } from "@worm/sim";
import type { ClusterName } from "@worm/chain";
import { Lobby } from "./lobby";
import { ChainMode } from "./chain-mode";
import { MemoryLedger } from "./ledger";

const PORT = Number(process.env.PORT ?? 8080);
const DEBUG_KEYS = process.env.DEBUG_KEYS !== "0";
const BOT_COUNT = Number(process.env.BOTS ?? 10);
const BOT_POT_CAP = Number(process.env.BOT_POT_CAP ?? 2500);
const SEED = Number(process.env.SEED ?? Date.now() & 0xffffffff);
/** Most people (playing or in the lobby) in one arena. */
const ARENA_CAPACITY = Number(process.env.ARENA_CAPACITY ?? 10);
/** Every arena shares this process's CPU, so there is a limit; past it, people wait. */
const MAX_ARENAS = Number(process.env.MAX_ARENAS ?? 8);
/** An extra arena closes after being empty this long (the first one always stays open). */
const ARENA_IDLE_MS = Number(process.env.ARENA_IDLE_MS ?? 60_000);
/** WebSocket close code "try again later": every arena is full. The client says so and retries. */
const CLOSE_FULL = 1013;
/** The mode asked for isn't switched on here. */
const CLOSE_MODE_OFF = 4004;

const common = { seed: SEED, capacity: ARENA_CAPACITY, maxArenas: MAX_ARENAS, idleMs: ARENA_IDLE_MS };

/** Demo: fake credits kept in memory, and house bots to play against. Never mixed with staked arenas. */
const demo = new Lobby({ ...common, name: "demo", botCount: BOT_COUNT, botPotCap: BOT_POT_CAP }, new MemoryLedger(CONFIG.startCredits));

/** Staked modes: people only, money in the Solana program. Each is on only when its server key is set. */
const chainModes = new Map((await Promise.all([ChainMode.open("devnet", common), ChainMode.open("mainnet", common)])).flatMap((m) => (m ? [[m.name, m] as const] : [])));

const lobbies = () => [demo, ...[...chainModes.values()].map((m) => m.lobby)];

const wss = new WebSocketServer({ port: PORT });

wss.on("connection", (ws, req) => {
  const mode = new URL(req.url ?? "/", "ws://x").searchParams.get("mode") ?? "demo";
  const chain = chainModes.get(mode as ClusterName);
  if (mode !== "demo" && !chain) {
    ws.close(CLOSE_MODE_OFF, "this mode isn't open");
    return;
  }
  const lobby = chain?.lobby ?? demo;
  const arena = lobby.findSeat();
  if (!arena) {
    ws.close(CLOSE_FULL, "all arenas are full");
    return;
  }
  const client = arena.connect(ws);
  const ip = String(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "").split(",")[0].trim();
  const session = chain?.greet(arena, client, ip);
  console.log(`${mode} arena ${arena.number}: player ${client.id} connected (${arena.clients.size}/${ARENA_CAPACITY})`);

  ws.on("message", (data, isBinary) => {
    if (isBinary) return;
    let msg: ClientMessage;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    switch (msg.t) {
      case "hello":
        client.token = String(msg.token).slice(0, 64);
        client.boardSeen = -1; // now we know which row is theirs
        arena.sendAccount(client);
        arena.announceNames();
        break;
      case "name":
        arena.setNick(client, String(msg.name));
        break;
      case "join":
        arena.join(client, msg.stake);
        break;
      case "input":
        arena.input(client, {
          targetDir: msg.d ? { x: msg.d[0], y: msg.d[1], z: msg.d[2] } : null,
          boost: !!msg.b,
          up: msg.u ? { x: msg.u[0], y: msg.u[1], z: msg.u[2] } : undefined,
        });
        break;
      case "exit":
        arena.toggleExit(client);
        break;
      case "faucet":
        if (session) session.faucet();
        else arena.demoRefill(client);
        break;
      case "wallet":
        session?.wallet(String(msg.wallet));
        break;
      case "staked":
        session?.staked(String(msg.wallet), String(msg.proof));
        break;
      case "ping":
        ws.send(encodePong(Number(msg.c)));
        break;
      case "kill":
        if (DEBUG_KEYS) arena.debugKill(client);
        break;
    }
  });

  ws.on("close", () => {
    arena.disconnect(client);
    console.log(`${mode} arena ${arena.number}: player ${client.id} left (${arena.clients.size}/${ARENA_CAPACITY})`);
  });
});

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
    for (const l of lobbies()) l.tick();
    for (const m of chainModes.values()) m.sync();
    busyMs += performance.now() - t0;
    ticks++;
    nextAt += TICK_MS;
    n++;
  }
  if (now - nextAt > TICK_MS * 5) nextAt = now; // fell far behind: skip ahead
  if (now - lastLog > 10_000) {
    for (const l of lobbies()) l.closeIdle();
    console.log(`${(ticks / ((now - lastLog) / 1000)).toFixed(1)} Hz · ${(busyMs / Math.max(1, ticks)).toFixed(2)} ms/tick · ${lobbies().reduce((n, l) => n + l.arenas.size, 0)} arenas`);
    for (const l of lobbies()) for (const a of l.arenas.values()) console.log(`  ${l.name} ${a.status()}`);
    lastLog = now;
    ticks = 0;
    busyMs = 0;
  }
  setTimeout(loop, Math.max(0, nextAt - performance.now()));
}
loop();

console.log(`worm server on ws://localhost:${PORT} · ${CONFIG.tickRate} Hz · ${ARENA_CAPACITY} people per arena, up to ${MAX_ARENAS} arenas · ${BOT_COUNT} bots each · modes: ${["demo", ...chainModes.keys()].join(", ")}`);
