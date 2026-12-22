<h1 align="center">GROM</h1>

<p align="center"><a href="https://playgrom.vercel.app"><img src="docs/lobby.jpg" alt="The GROM lobby: pick a mode and a stake, with the hollow planet turning behind it" width="900"></a></p>

<h3 align="center"><a href="https://playgrom.vercel.app">▶ Play now: playgrom.vercel.app</a></h3>

<p align="center">Demo needs no wallet. Devnet stakes test USDC on Solana.</p>

**Stake. Grow. Cash out alive.** A real-money worm arena on a hollow planet, built for MagicBlock's Solana Blitz. (The program and packages still carry the working name, Hollow.)

You stake to enter. **Half your stake becomes your worm. The other half is scattered as pellets across the whole planet**, so a small stake can still eat its way up. Pellets are money. Hit another worm's body with your head and your money spills where you died. To leave with your money, press **E** and survive **30 seconds** while every player sees you on their radar, glowing gold under a beam of light. Draining the pot is a public, skill-based event.

| A round | Cashed out |
|---|---|
| ![A round: your worm on the planet, craters, radar, and other worms cashing out](docs/round.jpg) | ![The victory screen after surviving the 30-second cash-out](docs/victory.jpg) |


## How to run

```bash
pnpm install
pnpm dev          # game server on :8080 (30 Hz, 10 house bots) + client on :5173
pnpm test         # 43 tests: physics, craters, collisions, protocol, money ledger (+ cargo test in programs/hollow)
                  # apps/client/test/craters.ts drives worms through every crater and checks each frame against the drawn rock
```

Open http://localhost:5173 and pick a mode:

| Mode | Money | Who you play |
|---|---|---|
| **Demo** | $20 of free credits | House bots (and anyone else in the demo) |
| **Devnet** | Test USDC from your Solana wallet, through the program and MagicBlock's rollup | People only, no bots |
| **Mainnet** | Real USDC, behind a notice you have to tick | Built, but switched off. The program isn't deployed there |

You pick a nickname before your first round. It is the only name other players see; the game never shows them your wallet address (stakes and payouts are still public on Solana itself).

Devnet works with any Wallet Standard wallet (Phantom, Solflare, Backpack), or a throwaway key kept in your browser. A button in the lobby gives you test USDC and a little SOL. You approve one transaction per round, the stake; cash-outs arrive without a popup.

To run devnet mode on your own server, start it with the program's server key: `pnpm --filter @worm/server dev:devnet` (reads `~/.config/solana/hollow-server-devnet.json`), or set `DEVNET_SERVER_KEY` to the key's JSON array. Without a key the mode stays closed.

| Key | Action |
|---|---|
| WASD / arrows | Steer (relative to the screen) |
| Space | Boost. It burns your money as pellets behind you, down to a minimum size |
| E | Start or cancel cashing out (survive 30 s) |
| Enter | Play again from the lobby |

## What makes it different

- **Hollow planet.** You crawl on the outside of a sphere, or on the inside. 34 craters connect the two. The whole planet is one smooth surface, so worms roll over the lip, down the wall and out the other side, steering all the way. Worms turn more than twice as tightly in and around a crater, so there's room to swerve if someone is waiting on the other side. There's no invincibility.
- **The 50/50 seed split.** Half of each stake is scattered across the whole map, so newcomers aren't just food for whales.
- **Public cash-outs.** Leaving takes 30 s under a spotlight: a gold beam, a radar marker, and a ⏏ timer on the leaderboard. Hunting exiting worms is the endgame.
- **Boost costs money,** dropped as pellets you can't re-eat for 3 s.
- **Only the tip of your head kills you.** Brushing the side of your head along a body is safe; you die only when the front of your snout runs into a body. When two tips meet head-on, the bigger worm survives.

## Architecture

```
apps/client      Vite + TypeScript + Three.js. Snapshot interpolation for others,
                 client-side prediction for your own worm, globe radar, lobby/wallet UI.
apps/server      Node + ws. Authoritative 30 Hz simulation, binary snapshots with
                 per-player interest culling, separate arenas per mode, on-chain rounds (chain.ts).
packages/sim     Deterministic shared rules (seeded RNG, no Math.random): sphere geodesics,
                 trail-following bodies, spatial hashes, collisions, the money ledger.
packages/chain   The program's addresses, accounts and instructions, shared by browser and server.
programs/hollow  Anchor 1.2 + MagicBlock ephemeral-rollups-sdk 0.20 + VRF.
```

**Money is mass, in whole cents.** The invariant `vault == Σ worm balances + Σ pellet values` is checked after every tick in tests (4,000 chaotic ticks with joins, boosts, deaths, cash-outs and disconnects). The server also logs it every 10 s. There is no entry fee for now: every cent staked goes into play.

### On-chain design (`programs/hollow`)

Deployed on Solana devnet, played on MagicBlock's Asia devnet rollup (`devnet-as.magicblock.app`):

| Account | Address |
|---|---|
| Program | [`3ygM5bYYzP4iD9U6PJTWrUTQzKKqGn4vZ9WFyn9KcVTA`](https://explorer.solana.com/address/3ygM5bYYzP4iD9U6PJTWrUTQzKKqGn4vZ9WFyn9KcVTA?cluster=devnet) |
| Stake vault | [`GPN1jjfSGEGpwPMfUXBLsJ4yN3LWukvXS2XcDELyobKv`](https://explorer.solana.com/address/GPN1jjfSGEGpwPMfUXBLsJ4yN3LWukvXS2XcDELyobKv?cluster=devnet) |
| Arena (delegated to the rollup) | [`2aoBwwpt1Zm3B8A3DgN9H9r3zLUyuwT394xY4PVyiVX3`](https://explorer.solana.com/address/2aoBwwpt1Zm3B8A3DgN9H9r3zLUyuwT394xY4PVyiVX3?cluster=devnet) |
| Config | [`4eUvpLD9niZ9d2KmReutS8LPoXscTmiEcx9SdXaEomXf`](https://explorer.solana.com/address/4eUvpLD9niZ9d2KmReutS8LPoXscTmiEcx9SdXaEomXf?cluster=devnet) |
| Game server | [`AV6mc1SVfWAqQu7aedX7Yg7UxaEuFmvdBa3wG3YPwKon`](https://explorer.solana.com/address/AV6mc1SVfWAqQu7aedX7Yg7UxaEuFmvdBa3wG3YPwKon?cluster=devnet) |
| Test USDC mint | [`27TmMatw2pcUcw6iMnahZQA1NaUDth8oChmcg7qyfu17`](https://explorer.solana.com/address/27TmMatw2pcUcw6iMnahZQA1NaUDth8oChmcg7qyfu17?cluster=devnet) |

| Where | Instruction | What it does |
|---|---|---|
| L1 | `init_config`, `init_arena` | Mint, fee (currently 0), worm share (50%), exit time (30 s), server key; vault and treasury PDAs |
| L1 | `set_server`, `set_fee` | Admin settings |
| L1 | `join(stake, session_key)` | Stake → vault (minus the fee, if one is set). Player gets `balance` = 50% and `pending_scatter` = 50% |
| L1 → ER | `delegate_player`, `delegate_arena` | Player and Arena accounts move to the Ephemeral Rollup for gasless, millisecond updates. **The vault is never delegated** |
| ER | `settle_join`, `apply_delta`, `mark_dead` | Server-signed balance moves between Player and the Arena pellet pool. A death also sends the Player account back to L1, so you can stake again |
| ER | `post_tick_hash` | Hash of each tick's inputs and state, for replay and audit |
| ER | `start_exit` | Signed by the wallet, its session key, or the server relaying your key press |
| ER → L1 | `complete_exit` | Sent by the game server at least 30 s later, if you're still alive → `commit_and_undelegate` the Player. Anyone else has to wait 24 hours, which is the way out if the server is gone for good |
| ER → L1 | `void_round` | The server restarted mid-round: what you still held is unlocked without a countdown |
| L1 | `withdraw`, `withdraw_fees` | Vault → the player's own token account (anyone can send it); treasury → admin |
| ER | `request_scatter` / `callback_scatter` | MagicBlock VRF seed, drawn on the rollup for every staked round. It decides where your worm spawns and where the scattered half of your stake lands, so the server can't steer it. If the oracle doesn't answer in 4 s the server uses its own randomness and logs it |

In devnet mode the server writes every player's balance to the rollup about every 2 seconds, losses before gains so the pellet pool always covers them. A session key made for the round proves to the server that the browser asking for a seat is the one that staked.

`pnpm --filter @worm/server devnet` sets the program up; `devnet:server` gives the game server its own key and delegates the arena.

`pnpm --filter @worm/server devnet:round` plays real rounds on devnet: two wallets stake $2 and $1, balances move on the rollup, one dies and stakes again, the other cashes out $1.70 and gets exactly that, and a restarted server refunds a round it lost. The browser flow (faucet, stake, cash out) has also been run end to end. Not used by the game yet: `post_tick_hash`.

## Netcode

- 30 Hz authoritative tick (about 12 ms per tick with 8 full arenas on a laptop).
- One process runs up to 8 separate arenas of at most 10 people, each with its own planet, bots and pot. New players go to the busiest arena with a free seat; a new one opens when all are full, and extras close after a minute empty. Tune with `ARENA_CAPACITY`, `MAX_ARENAS`, `ARENA_IDLE_MS`, `BOTS`.
- Snapshots: int16 positions against the planet radius. Worms more than about 1,100 units from you are sent as their head only (for the radar).
- Other worms are drawn about 100 ms in the past, blended between snapshots. Your own worm is predicted forward by snapshot age + RTT using the same turn and speed rules. When the server state arrives, the difference is eased out over a few frames.

## Known limits

- House bots enter with house money, but only while the map holds less than $25, so the pot doesn't balloon.
- Disconnecting counts as death (your money spills).
- The game server decides balances during a round. The program limits it to moving money between players and the pellet pool.
- If the server restarts during a staked round, you get back what your worm held, not the half that was scattered.
- Staked pellets left on an empty map stay in the program's pellet pool, and go back out on the map when the server restarts. Run only one game server per network, or both will put out the same money.
- The program hasn't been audited.
- Demo credits live in server memory and reset when it restarts.
