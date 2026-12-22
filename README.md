# Hollow

**Play it:** https://hollow-woad-nine.vercel.app (client on Vercel, game server on Railway, program on Solana devnet).

**Stake. Grow. Cash out alive.** A real-money worm arena on a hollow planet, built for MagicBlock's Solana Blitz.

You stake to enter. **Half your stake becomes your worm. The other half is scattered as pellets across the whole planet**, so a small stake can still eat its way up. Pellets are money. Hit another worm's body with your head and your money spills where you died. To leave with your money, press **E** and survive **30 seconds** while every player sees you on their radar, glowing gold under a beam of light. Draining the pot is a public, skill-based event.


## How to run

```bash
pnpm install
pnpm dev          # game server on :8080 (30 Hz, 10 house bots) + client on :5173
pnpm test         # 34 tests: physics, collisions, protocol, money ledger (+ cargo test in programs/hollow)
```

Open http://localhost:5173, pick a stake from the demo wallet ($20 of demo credits), and press Play.

| Key | Action |
|---|---|
| WASD / arrows | Steer (relative to the screen) |
| Space | Boost. It burns your money as pellets behind you, down to a minimum size |
| E | Start or cancel cashing out (survive 30 s) |
| Enter | Play again from the lobby |

## What makes it different

- **Hollow planet.** You crawl on the outside of a sphere, or on the inside. Eight randomly placed holes connect the two surfaces. Dive through one to escape a chase; the camera flips over the edge with you.
- **The 50/50 seed split.** Half of each stake is scattered across the whole map, so newcomers aren't just food for whales.
- **Public cash-outs.** Leaving takes 30 s under a spotlight: a gold beam, a radar marker, and a ⏏ timer on the leaderboard. Hunting exiting worms is the endgame.
- **Boost costs money,** dropped as pellets you can't re-eat for 3 s.
- **Only the tip of your head kills you.** Brushing the side of your head along a body is safe; you die only when the front of your snout runs into a body. When two tips meet head-on, the bigger worm survives.

## Architecture

```
apps/client      Vite + TypeScript + Three.js. Snapshot interpolation for others,
                 client-side prediction for your own worm, globe radar, lobby/wallet UI.
apps/server      Node + ws. Authoritative 30 Hz simulation, binary snapshots with
                 per-player interest culling, house bots, LedgerBackend (memory now, chain next).
packages/sim     Deterministic shared rules (seeded RNG, no Math.random): sphere geodesics,
                 trail-following bodies, spatial hashes, collisions, the money ledger.
programs/hollow  Anchor 1.2 + MagicBlock ephemeral-rollups-sdk 0.20 + VRF.
```

**Money is mass, in whole cents.** The invariant `vault == Σ worm balances + Σ pellet values` is checked after every tick in tests (4,000 chaotic ticks with joins, boosts, deaths, cash-outs and disconnects). The server also logs it every 10 s. The 1% fee goes to a separate treasury.

### On-chain design (`programs/hollow`)

| Where | Instruction | What it does |
|---|---|---|
| L1 | `init_config`, `init_arena` | Mint, fee (1%), worm share (50%), exit time (30 s), server key; vault and treasury PDAs |
| L1 | `join(stake, session_key)` | Fee → treasury; the rest → vault. Player gets `balance` = 50% and `pending_scatter` = 50% |
| L1 → ER | `delegate_player`, `delegate_arena` | Player and Arena accounts move to the Ephemeral Rollup for gasless, millisecond updates. **The vault is never delegated** |
| ER | `settle_join`, `apply_delta`, `mark_dead` | Server-signed balance moves between Player and the Arena pellet pool, with a conservation check in each |
| ER | `post_tick_hash` | Hash of each tick's inputs and state, for replay and audit |
| ER | `start_exit` | Signed by the wallet **or its session key**, so there's no wallet popup mid-game |
| ER → L1 | `complete_exit` | At least 30 s later and still alive → `commit_and_undelegate` the Player |
| L1 | `withdraw`, `withdraw_fees` | Vault → player; treasury → admin |
| ER | `request_scatter` / `callback_scatter` | MagicBlock VRF seed for the map-wide scatter, so placement is verifiable |

The server calls one interface, `LedgerBackend` (`debit` on join, `credit` on cash-out), in [apps/server/src/ledger.ts](apps/server/src/ledger.ts). Today that's `MemoryLedger`; the chain version maps those calls onto the instructions above.

**Status: deployed on devnet.**

| | Address |
|---|---|
| Program | [`3ygM5bYYzP4iD9U6PJTWrUTQzKKqGn4vZ9WFyn9KcVTA`](https://explorer.solana.com/address/3ygM5bYYzP4iD9U6PJTWrUTQzKKqGn4vZ9WFyn9KcVTA?cluster=devnet) |
| Mock USDC mint (6 decimals) | `27TmMatw2pcUcw6iMnahZQA1NaUDth8oChmcg7qyfu17` |
| Vault PDA | `GPN1jjfSGEGpwPMfUXBLsJ4yN3LWukvXS2XcDELyobKv` |
| Treasury PDA | `BLnGQyKWPkrW2EvaAeh9me1vedWDJ5qnJQHaqRw6PCpP` |

`pnpm --filter @worm/server devnet` (re)runs the setup and a smoke test. It ran `init_config`, `init_arena`, and a real `join($1.00)`: $0.01 went to the treasury, $0.99 to the vault, and the Player account holds $0.495 as the worm plus $0.495 to scatter.

Tested on devnet: `init_config`, `init_arena`, `join`. Not yet tested on devnet: delegation to the Ephemeral Rollup, the ER balance instructions, VRF, `complete_exit`/`withdraw`. The game server still uses the in-memory ledger; it is not yet connected to the program.

## Netcode

- 30 Hz authoritative tick (about 12 ms per tick with 8 full arenas on a laptop).
- One process runs up to 8 separate arenas of at most 10 people, each with its own planet, bots and pot. New players go to the busiest arena with a free seat; a new one opens when all are full, and extras close after a minute empty. Tune with `ARENA_CAPACITY`, `MAX_ARENAS`, `ARENA_IDLE_MS`, `BOTS`.
- Snapshots: int16 positions against the planet radius. Worms more than about 1,100 units from you are sent as their head only (for the radar).
- Other worms are drawn about 100 ms in the past, blended between snapshots. Your own worm is predicted forward by snapshot age + RTT using the same turn and speed rules. When the server state arrives, the difference is eased out over a few frames.

## Known limits

- House bots enter with house money, but only while the map holds less than $25, so the pot doesn't balloon.
- Disconnecting counts as death (your money spills).
- Demo credits live in server memory and reset when it restarts.
