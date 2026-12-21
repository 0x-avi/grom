import { snapToSurface } from "./planet";

export interface Pellet {
  id: number;
  x: number;
  y: number;
  z: number;
  value: number;
  /** Seed for per-pellet visuals (colour, bob phase). */
  hue: number;
  /** Worm that dropped it by boosting; that worm can't eat it until `lockedUntilTick`. */
  ownerId: number;
  lockedUntilTick: number;
}

/**
 * Pellets on the planet's two surfaces, indexed by a sparse 3D spatial hash
 * so eat checks only look at nearby cells.
 */
export class PelletField {
  readonly cellSize: number;
  private readonly cells = new Map<number, Pellet[]>();
  private readonly byId = new Map<number, { pellet: Pellet; key: number }>();
  private nextId = 1;
  /** Sum of all pellet values (kept for the money invariant later). */
  totalValue = 0;
  /** Changes since the last takeJournal(); the server sends these as deltas. */
  private journalAdded: Pellet[] = [];
  private journalRemoved: number[] = [];

  takeJournal(): { added: Pellet[]; removed: number[] } {
    const j = { added: this.journalAdded, removed: this.journalRemoved };
    this.journalAdded = [];
    this.journalRemoved = [];
    return j;
  }

  constructor(cellSize = 64) {
    this.cellSize = cellSize;
  }

  get count() {
    return this.byId.size;
  }

  private key(cx: number, cy: number, cz: number) {
    // Cell coords are small (|c| < 512), so pack them into one integer.
    return ((cx + 512) * 1024 + (cy + 512)) * 1024 + (cz + 512);
  }

  private keyFor(x: number, y: number, z: number) {
    const s = this.cellSize;
    return this.key(Math.floor(x / s), Math.floor(y / s), Math.floor(z / s));
  }

  /** Adds a pellet, snapping it onto the nearer surface (outer or inner shell). */
  add(x: number, y: number, z: number, value: number, hue: number, ownerId = 0, lockedUntilTick = 0): Pellet {
    const p = snapToSurface({ x, y, z });
    const pellet: Pellet = { id: this.nextId++, x: p.x, y: p.y, z: p.z, value, hue, ownerId, lockedUntilTick };
    const key = this.keyFor(p.x, p.y, p.z);
    let list = this.cells.get(key);
    if (!list) this.cells.set(key, (list = []));
    list.push(pellet);
    this.byId.set(pellet.id, { pellet, key });
    this.totalValue += value;
    this.journalAdded.push(pellet);
    return pellet;
  }

  remove(id: number): Pellet | undefined {
    const entry = this.byId.get(id);
    if (!entry) return undefined;
    const list = this.cells.get(entry.key)!;
    const i = list.indexOf(entry.pellet);
    if (i >= 0) {
      list[i] = list[list.length - 1];
      list.pop();
    }
    if (list.length === 0) this.cells.delete(entry.key);
    this.byId.delete(id);
    this.totalValue -= entry.pellet.value;
    this.journalRemoved.push(id);
    return entry.pellet;
  }

  /** Pellets whose centre is within straight-line distance `r` of (x, y, z). */
  query(x: number, y: number, z: number, r: number, out: Pellet[] = []): Pellet[] {
    const s = this.cellSize;
    const x0 = Math.floor((x - r) / s), x1 = Math.floor((x + r) / s);
    const y0 = Math.floor((y - r) / s), y1 = Math.floor((y + r) / s);
    const z0 = Math.floor((z - r) / s), z1 = Math.floor((z + r) / s);
    const r2 = r * r;
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        for (let cz = z0; cz <= z1; cz++) {
          const list = this.cells.get(this.key(cx, cy, cz));
          if (!list) continue;
          for (const p of list) {
            const dx = p.x - x, dy = p.y - y, dz = p.z - z;
            if (dx * dx + dy * dy + dz * dz <= r2) out.push(p);
          }
        }
      }
    }
    return out;
  }

  *all(): IterableIterator<Pellet> {
    for (const { pellet } of this.byId.values()) yield pellet;
  }
}
