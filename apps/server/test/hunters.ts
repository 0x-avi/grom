/**
 * How dangerous are the demo bots? A careful stand-in player (it dodges bodies and eats, like a bot
 * nobody sent hunting) plays many rounds, then cashes out. Compares hunting off and on.
 *   tsx test/hunters.ts [rounds]
 */
import { CONFIG, createRng, createWorld, joinWorld, setInput, step, toggleExit } from "@worm/sim";
import { Bots } from "../src/bots";

const rounds = Number(process.argv[2] ?? 40);
const S = CONFIG.tickRate;
function play(seed: number, hunting: boolean) {
  const world = createWorld(seed);
  const bots = new Bots(createRng(seed));
  const player = new Bots(createRng(seed + 1));
  const ids = Array.from({ length: 10 }, (_, i) => i + 1);
  const rng = createRng(seed + 2);
  const stake = () => CONFIG.stakeOptions[rng.int(0, 3)];
  for (const id of ids) joinWorld(world, id, stake());
  const me = joinWorld(world, 100, 500);
  let close = 0;
  for (let t = 0; t < 60 * S; t++) {
    if (t === 25 * S) toggleExit(world, 100);
    if (hunting) bots.hunt(world, ids, [100]);
    for (const id of ids) {
      const w = world.worms.get(id);
      if (w?.alive) setInput(world, id, bots.think(world, w));
      else if (rng.next() < 0.01) joinWorld(world, id, stake());
    }
    setInput(world, 100, { ...player.think(world, me), boost: false });
    step(world);
    if (me.alive && t >= 25 * S) for (const id of ids) {
      const h = world.worms.get(id)?.segments[0];
      if (h && Math.hypot(h.x - me.segments[0].x, h.y - me.segments[0].y, h.z - me.segments[0].z) < 400) close++;
    }
    const over = world.events.find((e) => (e.type === "exit" || e.type === "death") && e.wormId === 100);
    if (over) return { won: over.type === "exit", early: t < 25 * S, close: close / Math.max(1, t - 25 * S) };
  }
  return { won: false, early: false, close: close / (35 * S) };
}
for (const hunting of [false, true]) {
  const r = Array.from({ length: rounds }, (_, i) => play(100 + i, hunting));
  const late = r.filter((x) => !x.early);
  const pct = (n: number, of: number) => `${Math.round((100 * n) / Math.max(1, of))}%`;
  console.log(`hunting ${hunting ? "on " : "off"}: killed in the first 25 s ${pct(r.length - late.length, r.length)}, then cashed out ${pct(late.filter((x) => x.won).length, late.length)}, bots close by during cash-out ${(late.reduce((s, x) => s + x.close, 0) / Math.max(1, late.length)).toFixed(2)}`);
}
