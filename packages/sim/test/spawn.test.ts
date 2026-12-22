import { describe, expect, it } from "vitest";
import { createWorld, joinWorld, step } from "../src";

describe("spawning", () => {
  it("in a full arena, new worms almost never die in their first second untouched", () => {
    let early = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const world = createWorld(seed);
      for (let id = 1; id <= 10; id++) joinWorld(world, id, 1000);
      for (let t = 0; t < 30; t++) step(world);
      world.events = [];
      for (let id = 100; id < 110; id++) joinWorld(world, id, 100);
      for (let t = 0; t < 30; t++) {
        step(world);
        early += world.events.filter((e) => e.type === "death" && e.wormId >= 100).length;
        world.events = [];
      }
    }
    // Of 200 (it was 1 in 20 before spawns checked their surroundings). Placement can't rule out a worm that turns into your path after you spawn.
    expect(early).toBeLessThanOrEqual(4);
  });
});
