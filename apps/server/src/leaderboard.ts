import type { BoardRow } from "@worm/sim";

interface Entry {
  key: string;
  name: string;
  bot: boolean;
  best: number;
  total: number;
  kills: number;
}

/** Cash-outs and kills in one mode, across its arenas. Kept in memory: it starts over with the server. */
export class Leaderboard {
  /** Goes up whenever the visible rows may have changed. */
  version = 0;
  private readonly entries = new Map<string, Entry>();

  private entry(key: string, name: string, bot: boolean): Entry {
    let e = this.entries.get(key);
    if (!e) this.entries.set(key, (e = { key, name, bot, best: 0, total: 0, kills: 0 }));
    e.name = name;
    return e;
  }

  paid(key: string, name: string, bot: boolean, cents: number) {
    const e = this.entry(key, name, bot);
    e.best = Math.max(e.best, cents);
    e.total += cents;
    this.version++;
  }

  killed(key: string, name: string, bot: boolean) {
    const e = this.entry(key, name, bot);
    e.kills++;
    if (e.best) this.version++;
  }

  /** The biggest cash-outs, for the viewer with this key. */
  top(viewer: string | null, n = 10): BoardRow[] {
    return [...this.entries.values()]
      .filter((e) => e.best > 0)
      .sort((a, b) => b.best - a.best || b.total - a.total)
      .slice(0, n)
      .map(({ key, ...row }) => ({ ...row, you: key === viewer }));
  }
}
