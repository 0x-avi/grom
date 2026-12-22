import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { CLUSTERS, type ClusterName } from "@worm/chain";
import { CONFIG, type ChainNotice } from "@worm/sim";
import { Keypair } from "@solana/web3.js";
import type { Arena, Client, StakedRounds } from "./arena";
import { ChainRounds, type Payout } from "./chain";
import { Lobby, type LobbyOptions } from "./lobby";

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What a connected browser can ask for in a staked mode. */
export interface ChainSession {
  wallet(address: string): void;
  staked(address: string, proof: string): void;
  faucet(): void;
}

/** One staked mode: its arenas, wired to the Solana program. */
export class ChainMode implements StakedRounds {
  readonly lobby: Lobby;

  private constructor(
    readonly name: ClusterName,
    private readonly rounds: ChainRounds,
    opts: Omit<LobbyOptions, "name" | "botCount" | "botPotCap">,
  ) {
    this.lobby = new Lobby({ ...opts, name, botCount: 0, botPotCap: 0 }, null, this);
  }

  /**
   * Switched on by DEVNET_SERVER_KEY / MAINNET_SERVER_KEY (a JSON secret-key array, or _FILE with its path).
   * Mainnet moves real money, so it also needs MAINNET_ENABLED=1.
   */
  static async open(name: ClusterName, opts: Omit<LobbyOptions, "name" | "botCount" | "botPotCap">): Promise<ChainMode | null> {
    const file = process.env[`${name.toUpperCase()}_SERVER_KEY_FILE`]; // handy on your own machine
    const key = process.env[`${name.toUpperCase()}_SERVER_KEY`] ?? (file && existsSync(file) ? readFileSync(file, "utf8") : undefined);
    if (!key || (name === "mainnet" && process.env.MAINNET_ENABLED !== "1")) return null;
    try {
      const rounds = new ChainRounds(CLUSTERS[name], Keypair.fromSecretKey(Uint8Array.from(JSON.parse(key))));
      console.log(`${name} on: ${await rounds.check()}`);
      const mode = new ChainMode(name, rounds, opts);
      const left = await rounds.pool();
      if (left > 0) {
        mode.lobby.arenas.get(1)!.restore(left);
        console.log(`${name}: put ${(left / 100).toFixed(2)} left on the map back out as pellets`);
      }
      return mode;
    } catch (e) {
      console.error(`${name} stays off: ${reason(e)}`);
      return null;
    }
  }

  private tell(c: Client, msg: ChainNotice) {
    if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify(msg));
  }

  greet(arena: Arena, c: Client, ip: string): ChainSession {
    const nonce = randomBytes(16).toString("hex");
    let wallet = "";
    let joining = false;
    this.tell(c, { t: "nonce", nonce });
    const attempt = (what: string, job: () => Promise<void>) =>
      void job().catch((e) => {
        console.error(`${this.name} ${what} ${wallet}: ${reason(e)}`);
        this.tell(c, { t: "error", text: reason(e) });
      });
    return {
      wallet: (address) => {
        wallet = address;
        attempt("recover", async () => {
          const p = await this.rounds.recover(address);
          if (p) this.paid(c, p, true);
          this.tell(c, { t: "ready" });
        });
      },
      staked: (address, proof) => {
        if (joining || c.inRound) return;
        joining = true;
        wallet = address;
        attempt("join", async () => {
          try {
            this.tell(c, { t: "note", text: "Moving your stake to the rollup…" });
            const stake = await this.rounds.join(address, nonce, proof, CONFIG.stakeOptions, () => arena.clients.has(c.id));
            c.wallet = address;
            this.tell(c, { t: "note", text: "Drawing a random spot…" });
            const seed = await this.rounds.scatterSeed();
            if (arena.clients.has(c.id)) {
              arena.enter(c, stake, seed);
              if (seed) this.tell(c, { t: "vrf", seed });
            }
            else await this.rounds.abandon(address);
          } finally {
            joining = false;
          }
        });
      },
      faucet: () =>
        attempt("faucet", async () => {
          this.tell(c, { t: "note", text: "Sending test money…" });
          await this.rounds.faucet(wallet, ip);
          this.tell(c, { t: "ready" });
        }),
    };
  }

  private paid(c: Client, p: Payout, refund: boolean) {
    this.tell(c, { t: "paid", cents: p.cents, signature: p.signature, refund });
  }

  sync() {
    this.rounds.sync(() => [...this.lobby.arenas.values()].flatMap((a) => a.liveMoney()));
  }

  exitStarted(c: Client) {
    this.rounds.startExit(c.wallet!);
  }

  died(c: Client, cents: number, killer: Client | null) {
    this.rounds
      .died(c.wallet!, cents, killer?.wallet ?? null)
      .catch((e) => console.error(`${this.name} death of ${c.wallet}: ${reason(e)}`))
      .finally(() => this.tell(c, { t: "ready" }));
  }

  cashedOut(c: Client, cents: number) {
    this.tell(c, { t: "note", text: "Paying out on Solana…" });
    this.rounds
      .cashedOut(c.wallet!, cents)
      .then((p) => p && this.paid(c, p, false))
      .catch((e) => {
        // The balance stays locked in the program; reconnecting picks it up again (recover).
        console.error(`${this.name} payout to ${c.wallet}: ${reason(e)}`);
        this.tell(c, { t: "error", text: "Your payout is taking longer than usual. It's safe on-chain: reload in a minute to collect it." });
      })
      .finally(() => this.tell(c, { t: "ready" }));
  }
}
