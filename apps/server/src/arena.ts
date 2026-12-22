import type { WebSocket } from "ws";
import {
  CONFIG,
  cleanNick,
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
  returnPellets,
  setInput,
  step,
  toggleExit,
  type LobbyNotice,
  type NetDeath,
  type NetExit,
  type SnapshotWorm,
  type WormInput,
} from "@worm/sim";
import { Bots } from "./bots";
import type { Leaderboard } from "./leaderboard";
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
  /** Chosen by the player; the only name others ever see. */
  nick: string;
  inRound: boolean;
  /** On-chain modes: the Solana wallet that staked. */
  wallet: string | null;
  /** The leaderboard version this client last got. */
  boardSeen: number;
}

/** Who a client is on the leaderboard: their staking wallet, or their demo token (never shown). */
const keyOf = (c: Client) => c.wallet ?? c.token;

/** Never the wallet address: other players have no business seeing it. */
const nameOf = (c: Client) => c.nick || `player #${c.id}`;

/** Told about everything that changes a staked player's money, so it can be mirrored on-chain. */
export interface StakedRounds {
  sync(live: () => { wallet: string; cents: number }[]): void;
  exitStarted(c: Client): void;
  died(c: Client, cents: number, killer: Client | null): void;
  cashedOut(c: Client, cents: number): void;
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
    /** Demo credits, or null when the money is on-chain. */
    private readonly ledger: LedgerBackend | null,
    private readonly opts: ArenaOptions,
    private readonly board: Leaderboard,
    private readonly staked: StakedRounds | null = null,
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
    const client: Client = { id: this.takeId(), ws, token: null, nick: "", inRound: false, wallet: null, boardSeen: -1 };
    this.clients.set(client.id, client);
    this.emptySince = null;
    ws.send(encodeInit(client.id, this.world.tick, this.world.holes, [...this.world.pellets.all()], this.number));
    this.announceNames();
    return client;
  }

  private tell(c: Client, msg: LobbyNotice) {
    if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify(msg));
  }

  /** Call when someone arrives or becomes known, so kill messages can say who's who. */
  announceNames() {
    const names = Object.fromEntries([...this.clients.values()].map((c) => [c.id, nameOf(c)]));
    for (const c of this.clients.values()) this.tell(c, { t: "names", names });
  }

  setNick(c: Client, raw: string) {
    const nick = cleanNick(raw);
    if (!nick || c.inRound) return;
    // Two people in one arena can't share a name.
    const taken = new Set([...this.clients.values()].filter((o) => o !== c).map((o) => o.nick.toLowerCase()));
    c.nick = nick;
    for (let n = 2; taken.has(c.nick.toLowerCase()); n++) c.nick = `${nick} ${n}`;
    this.announceNames();
  }

  private who(id: number): [key: string, name: string, bot: boolean] | null {
    if (this.botIds.has(id)) return [`bot${id}`, `bot #${id}`, true];
    const c = this.clients.get(id);
    const key = c && keyOf(c);
    return key ? [key, nameOf(c), false] : null;
  }

  /** Leaving without cashing out = death: your money spills (rule Q5 default). */
  disconnect(c: Client) {
    const w = this.world.worms.get(c.id);
    const cents = w?.alive ? w.mass : 0;
    this.clients.delete(c.id);
    removeWorm(this.world, c.id);
    if (c.inRound) this.staked?.died(c, cents, null);
    c.inRound = false;
    if (this.clients.size === 0) this.emptySince = Date.now();
  }

  sendAccount(c: Client) {
    if (c.ws.readyState !== c.ws.OPEN) return;
    if (!this.ledger) c.ws.send(encodeAccount(0, c.inRound)); // the client reads its own wallet
    else if (c.token) c.ws.send(encodeAccount(this.ledger.credits(c.token), c.inRound));
  }

  join(c: Client, rawStake: number) {
    if (!this.ledger || !c.token || this.world.worms.get(c.id)?.alive) return;
    const stake = Math.floor(Number(rawStake));
    if (!CONFIG.stakeOptions.includes(stake)) return;
    if (!this.ledger.debit(c.token, stake)) return;
    this.enter(c, stake);
  }

  /** Puts a player whose stake is already paid on the map. */
  enter(c: Client, stake: number, seed: string | null = null) {
    // On-chain rounds: a VRF seed (hex) decides the spawn point and where the scattered half lands.
    joinWorld(this.world, c.id, stake, seed ? createRng(parseInt(seed.slice(0, 8), 16)) : undefined);
    c.inRound = true;
    this.sendAccount(c);
    this.announceNames();
    console.log(`arena ${this.number}: player ${c.id} joined with ${(stake / 100).toFixed(2)}`);
  }

  /** Demo only: refill an empty wallet. */
  demoRefill(c: Client) {
    if (!c.token || !this.ledger?.faucet) return;
    this.ledger.faucet(c.token);
    this.sendAccount(c);
  }

  input(c: Client, input: WormInput) {
    if (this.world.worms.get(c.id)?.alive) setInput(this.world, c.id, input);
  }

  toggleExit(c: Client) {
    toggleExit(this.world, c.id);
  }

  /** Money still lying on the map from before the server restarted goes back out as pellets. */
  restore(cents: number) {
    returnPellets(this.world, cents);
    if (!this.clients.size) this.world.pellets.takeJournal();
  }

  debugKill(c: Client) {
    if (this.staked) return; // never with staked money
    const w = this.world.worms.get(c.id);
    if (w) kill(this.world, w, "debug");
  }

  private thinkBots() {
    const { world, botIds, botDeadSince } = this;
    this.bots.hunt(world, botIds, [...this.clients.values()].filter((c) => c.inRound).map((c) => c.id));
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
      if (ev.type === "death") {
        deaths.push({ victimId: ev.wormId, killerId: ev.killerId, mass: ev.mass });
        const killer = ev.killerId ? this.who(ev.killerId) : null;
        if (killer) this.board.killed(...killer);
      }
      if (ev.type === "exit") {
        exits.push({ wormId: ev.wormId, payout: ev.payout });
        const winner = this.who(ev.wormId);
        if (winner) this.board.paid(...winner, ev.payout);
      }
      if (ev.type === "death" || ev.type === "exit") {
        const c = this.clients.get(ev.wormId);
        if (c) {
          if (ev.type === "exit") {
            if (c.token) this.ledger?.credit(c.token, ev.payout);
            this.staked?.cashedOut(c, ev.payout);
          } else this.staked?.died(c, ev.mass, (ev.killerId && this.clients.get(ev.killerId)) || null);
          c.inRound = false;
          roundOver.push(c);
        }
      }
    }
    for (const e of exits)
      console.log(`arena ${this.number}: ${e.wormId < FIRST_PLAYER_ID ? "bot" : "player"} ${e.wormId} cashed out ${(e.payout / 100).toFixed(2)}`);

    if (this.staked) {
      for (const c of this.clients.values()) if (c.inRound && (world.worms.get(c.id)?.exitStartTick ?? -1) >= 0) this.staked.exitStarted(c);
    }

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
    // The leaderboard is only on the lobby screen, so nobody gets it mid-round.
    for (const c of this.clients.values()) {
      if (c.inRound || c.boardSeen === this.board.version) continue;
      c.boardSeen = this.board.version;
      this.tell(c, { t: "board", rows: this.board.top(keyOf(c)) });
    }
    // Players who died or cashed out drop off the worm list once everyone has been told.
    for (const ev of events) if (ev.type === "death" || ev.type === "exit") if (!this.botIds.has(ev.wormId)) forgetWorm(world, ev.wormId);
  }

  /** Staked players on the map and what each is worth right now. */
  liveMoney(): { wallet: string; cents: number }[] {
    const out = [];
    for (const c of this.clients.values()) {
      const w = this.world.worms.get(c.id);
      if (c.inRound && c.wallet && w?.alive) out.push({ wallet: c.wallet, cents: w.mass });
    }
    return out;
  }

  status(): string {
    const { world } = this;
    const alive = [...world.worms.values()].filter((w) => w.alive).length;
    const err = ledgerError(world);
    return `arena ${this.number}: ${this.clients.size}/${this.opts.capacity} people · ${alive} worms · ${world.pellets.count} pellets · vault $${(world.vault / 100).toFixed(2)} · fees $${(world.treasury / 100).toFixed(2)} · paid $${(world.paidOut / 100).toFixed(2)} · ledger ${err === 0 ? "OK" : "OFF BY " + err}`;
  }
}
