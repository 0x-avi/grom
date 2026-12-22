/** All tunables in one place. */
export const CONFIG = {
  /** Fixed simulation rate (Hz). The server steps the world and sends a snapshot every tick. */
  tickRate: 30,

  /**
   * The planet is a hollow shell: worms crawl on the OUTER surface (radius planetRadius)
   * or the INNER surface (radius planetRadius − shellThickness), and pass between them through holes.
   */
  planetRadius: 850,
  /** Must exceed the largest collision/eat reach so the two surfaces never interact. */
  shellThickness: 139, // Ashfall: crust radius 19 → 850, basalt interior ~15.9 → 711
  holeCount: 8,
  /** Hole radius, in units along the outer surface. Bigger than the fattest worm. */
  holeRadius: 95,

  // Movement (speeds are along the surface)
  baseSpeed: 170, // units / s
  boostSpeed: 340,
  /** Turn rate (rad/s) for the smallest worm; bigger worms turn slower. */
  turnRateMax: 4.2,
  turnRateMin: 1.8,
  /**
   * Worms turn this much tighter in a crater and just around it, so there is room to swerve or turn
   * back when someone is waiting where you come out. Fades to normal over craterTurnReach units.
   */
  craterTurn: 2.2,
  craterTurnReach: 110,

  // Body / size curve: size is derived from mass (mass == money later).
  baseRadius: 9,
  radiusPerSqrtMass: 0.85,
  maxRadius: 38,
  baseSegments: 8,
  massPerSegment: 2.5,
  maxSegments: 600,
  /** Segment spacing as a fraction of the radius. */
  spacingFactor: 0.55,
  /**
   * When growing, the body lengthens at most this fraction of the head's speed,
   * so the tail always keeps moving forward (at ≥ 40% of head speed).
   */
  growRateFactor: 0.6,

  // Money. Mass IS money: 1 mass = 1 cent (integer). A $1.00 stake → 50¢ worm, 50¢ scattered.
  /** House fee on entry, in basis points. None for now. On-chain modes use the program's own setting (set_fee). */
  feeBps: 0,
  /** Share of the post-fee stake that becomes your worm; the rest is scattered across the map. */
  wormShareBps: 5000,
  /** Stakes offered in the lobby, in cents. */
  stakeOptions: [100, 200, 500, 1000] as readonly number[],
  /** Demo credits each new (fake) wallet starts with, in cents. */
  startCredits: 2000,
  /** Seconds you must survive after pressing E to cash out. */
  exitSeconds: 30,
  /** The cash-out clock stops while your last stretch of body (up to this long) closes a ring round you. */
  coilWindow: 2400,
  /** Default worm mass when spawned directly (tests / no stake). */
  startMass: 50,
  /** Boost can't drain you below this. */
  minMass: 10,

  // Boost: drains your own mass (length) and drops it as pellets behind you.
  boostDrainPerSec: 8,
  /** Drained mass is dropped as a pellet behind the tail once this much accumulates. */
  boostDropChunk: 1,
  /** Seconds before a worm may eat pellets its own boost dropped. */
  selfPickupLockSec: 3,

  // Pellets
  /** Free pellets kept on the map (0 in the money game: every pellet is someone's stake). */
  pelletTarget: 0,
  pelletValueMin: 1,
  pelletValueMax: 3,
  pelletBaseRadius: 4,
  /** Extra reach for eating, as a fraction of the worm radius. */
  eatReach: 0.9,

  // Collisions: only the TIP of the head kills you (the front of the snout), never its sides.
  /** The tip sits this far in front of the head centre, as a fraction of the head radius. */
  tipForward: 0.8,
  /** Radius of the tip's hit circle, as a fraction of the head radius. */
  tipRadius: 0.3,
  /** A body segment's hit radius as a fraction of its drawn radius (a little forgiving). */
  collisionFactor: 0.85,
  /** Spawn at least this far from any other body. */
  spawnClearance: 180,

  // Death
  /** Max distance a death pellet lands from the body (scaled down for thin worms). */
  deathSpillRadius: 55,
  deathPelletValue: 3,
} as const;

export const OUTER_RADIUS = CONFIG.planetRadius;
export const INNER_RADIUS = CONFIG.planetRadius - CONFIG.shellThickness;
export const MID_RADIUS = (OUTER_RADIUS + INNER_RADIUS) / 2;

export type Config = typeof CONFIG;
