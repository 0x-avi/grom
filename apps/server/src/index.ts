import { WebSocketServer } from "ws";
import { CONFIG, encodePong, type ClientMessage } from "@worm/sim";
import { Arena } from "./arena";
import { MemoryLedger, type LedgerBackend } from "./ledger";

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

/**
 * Where money lives between rounds, shared by all arenas. Iteration 3: in memory (fake credits).
 * The on-chain version (programs/worm) implements the same calls against Solana + the ER.
 */
const ledger: LedgerBackend = new MemoryLedger(CONFIG.startCredits);

const arenas = new Map<number, Arena>();

function openArena(): Arena {
  let n = 1;
  while (arenas.has(n)) n++;
  const arena = new Arena(n, ledger, { seed: (SEED + n * 7919) | 0, capacity: ARENA_CAPACITY, botCount: BOT_COUNT, botPotCap: BOT_POT_CAP });
  arenas.set(n, arena);
  console.log(`arena ${n} opened (${arenas.size} open)`);
  return arena;
}
openArena();

/** The busiest arena with a free seat, so people end up together; a new one if all are full. */
function findSeat(): Arena | null {
  let best: Arena | null = null;
  for (const a of arenas.values()) if (!a.full && (!best || a.clients.size > best.clients.size)) best = a;
  return best ?? (arenas.size < MAX_ARENAS ? openArena() : null);
}

function closeIdleArenas() {
  for (const [n, a] of arenas) {
    if (n === 1 || a.emptySince === null || Date.now() - a.emptySince < ARENA_IDLE_MS) continue;
    // Nobody is in it, so whatever is left on the map belongs to the house.
    arenas.delete(n);
    console.log(`arena ${n} closed (${arenas.size} open) · ${a.status()}`);
  }
}

const wss = new WebSocketServer({ port: PORT });

wss.on("connection", (ws) => {
  const arena = findSeat();
  if (!arena) {
    ws.close(CLOSE_FULL, "all arenas are full");
    return;
  }
  const client = arena.connect(ws);
  console.log(`arena ${arena.number}: player ${client.id} connected (${arena.clients.size}/${ARENA_CAPACITY})`);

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
        arena.sendAccount(client);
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
        if (client.token && ledger.faucet) {
          ledger.faucet(client.token);
          arena.sendAccount(client);
        }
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
    console.log(`arena ${arena.number}: player ${client.id} left (${arena.clients.size}/${ARENA_CAPACITY})`);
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
    for (const a of arenas.values()) a.tick();
    busyMs += performance.now() - t0;
    ticks++;
    nextAt += TICK_MS;
    n++;
  }
  if (now - nextAt > TICK_MS * 5) nextAt = now; // fell far behind: skip ahead
  if (now - lastLog > 10_000) {
    closeIdleArenas();
    console.log(`${(ticks / ((now - lastLog) / 1000)).toFixed(1)} Hz · ${(busyMs / Math.max(1, ticks)).toFixed(2)} ms/tick · ${arenas.size} arenas`);
    for (const a of arenas.values()) console.log(`  ${a.status()}`);
    lastLog = now;
    ticks = 0;
    busyMs = 0;
  }
  setTimeout(loop, Math.max(0, nextAt - performance.now()));
}
loop();

console.log(`worm server on ws://localhost:${PORT} · ${CONFIG.tickRate} Hz · ${ARENA_CAPACITY} people per arena, up to ${MAX_ARENAS} arenas · ${BOT_COUNT} bots each · ledger: ${ledger.name}`);
