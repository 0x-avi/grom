import type { WebSocket } from "ws";
import {
  CONFIG,
  createRng,
  createWorld,
  encodeAccount,
  encodeInit,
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
  type NetDeath,
  type NetExit,
  type SnapshotWorm,
  type WormInput,
} from "@worm/sim";
import { Bots } from "./bots";
import type { LedgerBackend } from "./ledger";

const BOT_REJOIN_SEC = 3;
/** Ids below this are bots; players get ids from here up. */
const FIRST_PLAYER_ID = 100;
/** Ids travel as u16. */
const LAST_PLAYER_ID = 65535;

export interface Client {
  id: number;
  ws: WebSocket;
  token: string | null;
  inRound: boolean;
}

export interface ArenaOptions {
  seed: number;
  capacity: number;
  botCount: number;
  /** House bots only re-enter while the map holds less than this (cents), so the pot can't balloon. */
  botPotCap: number;
}

/**
 * One planet with its own worms, bots, pellets and pot. Arenas never share anything but the
 * players' wallets (the ledger), so money staked in one can only be won in that one.
 */
export class Arena {
  readonly clients = new Map<number, Client>();
  /** When the last person left (ms), or null while someone is connected. */
  emptySince: number | null = Date.now();

  private readonly world;
  private readonly rng;
  private readonly bots;
  private readonly botIds = new Set<number>();
  private readonly botDeadSince = new Map<number, number>();
  private nextPlayerId = FIRST_PLAYER_ID;

  constructor(
    readonly number: number,
    private readonly ledger: LedgerBackend,
    private readonly opts: ArenaOptions,
  ) {
    this.world = createWorld(opts.seed);
    this.rng = createRng(opts.seed ^ 12345);
    this.bots = new Bots(createRng(opts.seed ^ 777));
    for (let i = 1; i <= opts.botCount; i++) {
      this.botIds.add(i);
      joinWorld(this.world, i, this.botStake()); // bots are funded by the house
    }
    this.world.pellets.takeJournal(); // initial state goes out in INIT, not as deltas
  }

  get full() {
    return this.clients.size >= this.opts.capacity;
  }

  private botStake() {
    const opts = CONFIG.stakeOptions;
    return opts[this.rng.int(0, opts.length - 1)];
  }

  private takeId(): number {
    while (this.clients.has(this.nextPlayerId) || this.world.worms.has(this.nextPlayerId) || this.nextPlayerId > LAST_PLAYER_ID)
      this.nextPlayerId = this.nextPlayerId >= LAST_PLAYER_ID ? FIRST_PLAYER_ID : this.nextPlayerId + 1;
    return this.nextPlayerId++;
  }

  connect(ws: WebSocket): Client {
    const client: Client = { id: this.takeId(), ws, token: null, inRound: false };
    this.clients.set(client.id, client);
    this.emptySince = null;
    ws.send(encodeInit(client.id, this.world.tick, this.world.holes, [...this.world.pellets.all()], this.number));
    return client;
  }

  /** Leaving without cashing out = death: your money spills (rule Q5 default). */
  disconnect(c: Client) {
    this.clients.delete(c.id);
    removeWorm(this.world, c.id);
    if (this.clients.size === 0) this.emptySince = Date.now();
  }

  sendAccount(c: Client) {
    if (c.token && c.ws.readyState === c.ws.OPEN) c.ws.send(encodeAccount(this.ledger.credits(c.token), c.inRound));
  }

  join(c: Client, rawStake: number) {
    if (!c.token || this.world.worms.get(c.id)?.alive) return;
    const stake = Math.floor(Number(rawStake));
    if (!CONFIG.stakeOptions.includes(stake)) return;
    if (!this.ledger.debit(c.token, stake)) return;
    joinWorld(this.world, c.id, stake);
    c.inRound = true;
    this.sendAccount(c);
    console.log(`arena ${this.number}: player ${c.id} joined with ${(stake / 100).toFixed(2)}`);
  }

  input(c: Client, input: WormInput) {
    if (this.world.worms.get(c.id)?.alive) setInput(this.world, c.id, input);
  }

  toggleExit(c: Client) {
    toggleExit(this.world, c.id);
  }

  debugKill(c: Client) {
    const w = this.world.worms.get(c.id);
    if (w) kill(this.world, w, "debug");
  }

  private thinkBots() {
    const { world, botIds, botDeadSince } = this;
    for (const id of botIds) {
      const w = world.worms.get(id);
      if (w?.alive) {
        setInput(world, id, this.bots.think(world, w));
        // Rich bots sometimes try to cash out, so there is always someone to hunt.
        if (w.exitStartTick < 0 && w.mass > w.startingMass * 1.8 && this.rng.next() < 0.002) toggleExit(world, id);
        botDeadSince.delete(id);
      } else {
        const since = botDeadSince.get(id) ?? world.tick;
        botDeadSince.set(id, since);
        const aliveBots = [...botIds].filter((b) => world.worms.get(b)?.alive).length;
        const potOk = world.pellets.totalValue < this.opts.botPotCap || aliveBots < 4;
        if (world.tick - since > BOT_REJOIN_SEC * CONFIG.tickRate && potOk) {
          this.bots.forget(id);
          joinWorld(world, id, this.botStake());
        }
      }
    }
  }

  tick() {
    const { world } = this;
    // Events from message handlers since the last tick (debug kill, disconnect), before step() clears them.
    const early = world.events;
    this.thinkBots();
    step(world);
    const events = [...early, ...world.events];
    world.events = []; // anything appended after this (debug kill, disconnect) belongs to the next tick

    const deaths: NetDeath[] = [];
    const exits: NetExit[] = [];
    const roundOver: Client[] = [];
    for (const ev of events) {
      if (ev.type === "death") deaths.push({ victimId: ev.wormId, killerId: ev.killerId, mass: ev.mass });
      if (ev.type === "exit") exits.push({ wormId: ev.wormId, payout: ev.payout });
      if (ev.type === "death" || ev.type === "exit") {
        const c = this.clients.get(ev.wormId);
        if (c) {
          if (ev.type === "exit" && c.token) this.ledger.credit(c.token, ev.payout);
          c.inRound = false;
          roundOver.push(c);
        }
      }
    }
    for (const e of exits)
      console.log(`arena ${this.number}: ${e.wormId < FIRST_PLAYER_ID ? "bot" : "player"} ${e.wormId} cashed out ${(e.payout / 100).toFixed(2)}`);

    const { added, removed } = world.pellets.takeJournal();
    if (this.clients.size) {
      const list: SnapshotWorm[] = [...world.worms.values()].map((worm) => ({ worm, exitLeft: exitTicksLeft(world, worm) }));
      const money = { vault: world.vault, treasury: world.treasury, paidOut: world.paidOut };
      for (const c of this.clients.values()) {
        if (c.ws.readyState !== c.ws.OPEN) continue;
        const me = world.worms.get(c.id);
        const viewer = me?.alive ? me.segments[0] : null;
        c.ws.send(encodeSnapshot(world.tick, list, added, removed, deaths, exits, money, viewer));
      }
    }
    // Wallet updates go after the snapshot, so the client knows how the round ended first.
    for (const c of roundOver) this.sendAccount(c);
    // Players who died or cashed out drop off the worm list once everyone has been told.
    for (const ev of events) if (ev.type === "death" || ev.type === "exit") if (!this.botIds.has(ev.wormId)) forgetWorm(world, ev.wormId);
  }

  status(): string {
    const { world } = this;
    const alive = [...world.worms.values()].filter((w) => w.alive).length;
    const err = ledgerError(world);
    return `arena ${this.number}: ${this.clients.size}/${this.opts.capacity} people · ${alive} worms · ${world.pellets.count} pellets · vault $${(world.vault / 100).toFixed(2)} · fees $${(world.treasury / 100).toFixed(2)} · paid $${(world.paidOut / 100).toFixed(2)} · ledger ${err === 0 ? "OK" : "OFF BY " + err}`;
  }
}
