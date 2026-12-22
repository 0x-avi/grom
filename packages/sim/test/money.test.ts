import { describe, expect, it } from "vitest";
import { CONFIG, createRng, createWorld, exitTicksLeft, joinWorld, kill, ledgerError, removeWorm, setInput, spawnWorm, splitStake, step, toggleExit, type Vec3 } from "../src";

describe("money", () => {
  it("splits a stake with no fee: half is the worm, half is scattered", () => {
    expect(splitStake(100)).toEqual({ fee: 0, worm: 50, scatter: 50 });
    expect(splitStake(1000)).toEqual({ fee: 0, worm: 500, scatter: 500 });
    for (const s of [100, 137, 200, 999, 5000]) {
      const { fee, worm, scatter } = splitStake(s);
      expect(fee + worm + scatter).toBe(s);
    }
  });

  it("joining puts the stake in the vault: worm + scattered pellets, nothing in the treasury", () => {
    const world = createWorld(1);
    const w = joinWorld(world, 1, 1000);
    expect(w.mass).toBe(500);
    expect(world.pellets.totalValue).toBe(500);
    expect(world.vault).toBe(1000);
    expect(world.treasury).toBe(0);
    expect(ledgerError(world)).toBe(0);
    // Scattered across the map, not around the worm: some pellets are far away.
    const far = [...world.pellets.all()].filter((p) => Math.hypot(p.x - w.segments[0].x, p.y - w.segments[0].y, p.z - w.segments[0].z) > 600);
    expect(far.length).toBeGreaterThan(20);
  });

  it("can't join twice while alive", () => {
    const world = createWorld(1);
    joinWorld(world, 1, 100);
    expect(() => joinWorld(world, 1, 100)).toThrow();
  });

  it("cash-out: survive the countdown and the balance leaves the vault", () => {
    const world = createWorld(2);
    world.holes = [];
    const w = joinWorld(world, 1, 500);
    const bal = w.mass;
    toggleExit(world, 1);
    let exit: { payout: number } | null = null;
    for (let i = 0; i < CONFIG.exitSeconds * CONFIG.tickRate + 2 && !exit; i++) {
      for (const p of [...world.pellets.all()]) {
        // keep the worm from eating, so the payout is exactly its balance
        if (Math.hypot(p.x - w.segments[0].x, p.y - w.segments[0].y, p.z - w.segments[0].z) < 120) {
          world.pellets.remove(p.id);
          world.vault -= p.value;
        }
      }
      step(world);
      const e = world.events.find((e) => e.type === "exit");
      if (e && e.type === "exit") exit = e;
      if (i === 10) expect(w.alive).toBe(true);
    }
    expect(exit?.payout).toBe(bal);
    expect(w.alive).toBe(false);
    expect(world.paidOut).toBe(bal);
    expect(ledgerError(world)).toBe(0);
  });

  it("pressing E again cancels the cash-out; dying during it pays nothing", () => {
    const world = createWorld(3);
    const w = joinWorld(world, 1, 500);
    toggleExit(world, 1);
    expect(w.exitStartTick).toBeGreaterThanOrEqual(0);
    toggleExit(world, 1);
    expect(w.exitStartTick).toBe(-1);
    toggleExit(world, 1);
    kill(world, w, "debug");
    expect(world.paidOut).toBe(0);
    expect(ledgerError(world)).toBe(0);
  });

  it("the ledger balances to the cent after thousands of chaotic ticks", () => {
    const world = createWorld(99);
    const rng = createRng(5);
    let nextId = 1;
    const ids: number[] = [];
    for (let i = 0; i < 12; i++) {
      const id = nextId++;
      joinWorld(world, id, CONFIG.stakeOptions[rng.int(0, CONFIG.stakeOptions.length - 1)]);
      ids.push(id);
    }
    let exits = 0;
    let deaths = 0;
    for (let t = 0; t < 4000; t++) {
      for (const id of ids) {
        const w = world.worms.get(id);
        if (!w) continue;
        if (!w.alive) {
          if (rng.next() < 0.05) joinWorld(world, id, CONFIG.stakeOptions[rng.int(0, CONFIG.stakeOptions.length - 1)]);
          continue;
        }
        const d: Vec3 = { x: rng.range(-1, 1), y: rng.range(-1, 1), z: rng.range(-1, 1) };
        setInput(world, id, { targetDir: rng.next() < 0.3 ? d : w.input.targetDir, boost: rng.next() < 0.2 });
        if (rng.next() < 0.001) toggleExit(world, id);
        if (rng.next() < 0.0005) removeWorm(world, id); // disconnects
      }
      step(world);
      for (const e of world.events) {
        if (e.type === "exit") exits++;
        if (e.type === "death") deaths++;
      }
      expect(ledgerError(world)).toBe(0);
    }
    expect(deaths).toBeGreaterThan(5);
    void exits;
  });

  it("the cash-out clock stops while you hide in your own coil, and runs again once you leave", () => {
    const left = (mass: number, circle: boolean, seconds: number) => {
      const world = createWorld(5);
      const w = spawnWorm(world, 1, mass);
      const turn = () => {
        const [h, n] = [w.heading, w.up];
        return { x: h.y * n.z - h.z * n.y, y: h.z * n.x - h.x * n.z, z: h.x * n.y - h.y * n.x };
      };
      const go = (secs: number, round: boolean) => {
        for (let i = 0; i < secs * CONFIG.tickRate && w.alive; i++) {
          setInput(world, 1, { targetDir: round ? turn() : null, boost: false });
          step(world);
        }
      };
      go(12, circle);
      toggleExit(world, 1);
      go(seconds, circle);
      const coiled = exitTicksLeft(world, w) / CONFIG.tickRate;
      go(16, false);
      return { coiled, after: exitTicksLeft(world, w) / CONFIG.tickRate };
    };
    const coil = left(1000, true, 10);
    expect(coil.coiled).toBeGreaterThan(29);
    expect(coil.after).toBeLessThan(26);
    // Going straight, the clock always runs.
    expect(left(1000, false, 10).coiled).toBeCloseTo(20, 0);
  });
});
