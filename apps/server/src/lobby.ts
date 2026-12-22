import { Arena, type StakedRounds } from "./arena";
import { Leaderboard } from "./leaderboard";
import type { LedgerBackend } from "./ledger";

export interface LobbyOptions {
  name: string;
  seed: number;
  capacity: number;
  maxArenas: number;
  idleMs: number;
  botCount: number;
  botPotCap: number;
}

/** The arenas of one mode. Opens another when all are full, and closes extras once they've been empty a while. */
export class Lobby {
  readonly arenas = new Map<number, Arena>();
  private readonly board = new Leaderboard();

  constructor(
    private readonly opts: LobbyOptions,
    private readonly ledger: LedgerBackend | null,
    private readonly staked: StakedRounds | null = null,
  ) {
    this.open();
  }

  get name() {
    return this.opts.name;
  }

  private open(): Arena {
    let n = 1;
    while (this.arenas.has(n)) n++;
    const { seed, capacity, botCount, botPotCap } = this.opts;
    const arena = new Arena(n, this.ledger, { seed: (seed + n * 7919) | 0, capacity, botCount, botPotCap }, this.board, this.staked);
    this.arenas.set(n, arena);
    console.log(`${this.name} arena ${n} opened (${this.arenas.size} open)`);
    return arena;
  }

  /** The busiest arena with a free seat, so people end up together; a new one if all are full. */
  findSeat(): Arena | null {
    let best: Arena | null = null;
    for (const a of this.arenas.values()) if (!a.full && (!best || a.clients.size > best.clients.size)) best = a;
    return best ?? (this.arenas.size < this.opts.maxArenas ? this.open() : null);
  }

  closeIdle() {
    for (const [n, a] of this.arenas) {
      if (n === 1 || a.emptySince === null || Date.now() - a.emptySince < this.opts.idleMs) continue;
      // Nobody is in it. Demo pellets vanish with it; staked ones stay in the program's pellet pool.
      this.arenas.delete(n);
      console.log(`${this.name} arena ${n} closed (${this.arenas.size} open) · ${a.status()}`);
    }
  }

  tick() {
    for (const a of this.arenas.values()) a.tick();
  }
}
