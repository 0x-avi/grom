import {
  DELEGATION_PROGRAM,
  HollowProgram,
  Status,
  UNITS_PER_CENT,
  decodePlayer,
  joinProof,
  arenaPool,
  arenaSeed,
  uniqueIx,
  type Cluster,
  type PlayerAccount,
} from "@worm/chain";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction } from "@solana/spl-token";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import nacl from "tweetnacl";

/** How often live balances are written to the rollup. */
const SYNC_MS = 2000;
const FAUCET_USDC = 20 * 100 * UNITS_PER_CENT;
const FAUCET_LAMPORTS = 30_000_000; // 0.03 SOL: rent and fees for many rounds
const FAUCET_COOLDOWN_MS = 60_000;
/** People on one network share an address, so it gets more refills a minute than one wallet does. */
const FAUCET_PER_IP = 6;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Round {
  wallet: PublicKey;
  /** Balance the rollup has for this player, in base units. */
  onChain: number;
  exitStarted: boolean;
}

export interface Payout {
  cents: number;
  signature: string;
}

/**
 * Real rounds on Solana. A player's stake is deposited by their own wallet (join + delegate); from
 * then on this keeps the program's copy of every balance in step with the game on MagicBlock's
 * rollup, and pays out on Solana when they cash out. The program itself enforces that money only
 * moves between players and the pellet pool, and that a cash-out waits its 30 seconds.
 */
export class ChainRounds {
  readonly program: HollowProgram;
  private readonly l1: Connection;
  private readonly er: Connection;
  private readonly rounds = new Map<string, Round>();
  /** Wallets with a join, payout or refund under way. */
  private readonly busy = new Set<string>();
  private readonly faucetAt = new Map<string, number>();
  private readonly faucetIps = new Map<string, number[]>();
  /** Rollup writes run one batch after another, so a death always lands before its spill is eaten. */
  private queue: Promise<unknown> = Promise.resolve();
  private syncing = false;
  private lastSync = 0;

  constructor(
    readonly cluster: Cluster,
    private readonly server: Keypair,
  ) {
    this.program = new HollowProgram(cluster);
    this.l1 = new Connection(process.env[`${cluster.name.toUpperCase()}_RPC`] ?? cluster.rpc, "confirmed");
    this.er = new Connection(cluster.rollup, "confirmed");
  }

  /** Checks the pieces a round depends on, so a broken setup shows at startup and not at a player's cash-out. */
  async check(): Promise<string> {
    const [sol, config, arena] = await Promise.all([
      this.l1.getBalance(this.server.publicKey),
      this.l1.getAccountInfo(this.program.config),
      this.l1.getAccountInfo(this.program.arena),
    ]);
    if (!config) throw new Error("the program isn't set up on this cluster");
    const server = new PublicKey(config.data.subarray(40, 72));
    if (!server.equals(this.server.publicKey)) throw new Error(`the program expects server key ${server.toBase58()}`);
    if (!arena?.owner.equals(DELEGATION_PROGRAM)) throw new Error("the arena isn't delegated to the rollup");
    return `server ${this.server.publicKey.toBase58()} · ${(sol / 1e9).toFixed(3)} SOL`;
  }

  /** Whole cents lying on the map according to the program. */
  async pool(): Promise<number> {
    const a = await this.er.getAccountInfo(this.program.arena);
    return a ? Math.floor(arenaPool(a.data) / UNITS_PER_CENT) : 0;
  }

  // ---------- sending ----------

  private async send(conn: Connection, ixs: TransactionInstruction[], tries = 4): Promise<string> {
    let last: unknown;
    for (let i = 0; i < tries; i++) {
      try {
        const tx = new Transaction().add(uniqueIx(), ...ixs);
        tx.feePayer = this.server.publicKey;
        const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash();
        tx.recentBlockhash = blockhash;
        tx.sign(this.server);
        const signature = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: conn === this.er });
        const res = await this.confirm(conn, signature, lastValidBlockHeight);
        if (res) throw new Error(`${signature}: ${JSON.stringify(res)}`);
        return signature;
      } catch (e) {
        last = e;
        await sleep(400 * 2 ** i);
      }
    }
    throw last;
  }

  /** Polls for the result (no websocket needed). Returns the error, or null when it went through. */
  private async confirm(conn: Connection, signature: string, lastValid: number): Promise<unknown> {
    const every = conn === this.er ? 60 : 700;
    for (let n = 0; ; n++) {
      const s = (await conn.getSignatureStatuses([signature])).value[0];
      if (s?.err) return s.err;
      if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized")) return null;
      if (n > 20 && n % 10 === 0 && (await conn.getBlockHeight()) > lastValid) return "expired";
      if (n * every > 60_000) return "timed out";
      await sleep(every);
    }
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job, job);
    this.queue = run.catch(() => {});
    return run;
  }

  private async read(conn: Connection, wallet: PublicKey): Promise<{ player: PlayerAccount; delegated: boolean } | null> {
    const a = await conn.getAccountInfo(this.program.player(wallet));
    if (!a || a.data.length < 97) return null;
    return { player: decodePlayer(a.data), delegated: a.owner.equals(DELEGATION_PROGRAM) };
  }

  // ---------- randomness ----------

  private lastSeed: Promise<unknown> = Promise.resolve();

  /**
   * A fresh seed from MagicBlock's VRF, which decides where a player spawns and where the scattered
   * half of their stake lands, so nobody (us included) can steer it. Null if the oracle doesn't answer in time.
   */
  scatterSeed(): Promise<string | null> {
    // One at a time: each answer overwrites the last in the arena account.
    const job = async () => {
      const read = async () => arenaSeed((await this.er.getAccountInfo(this.program.arena))!.data);
      const before = await read();
      await this.send(this.er, [this.program.requestScatter(this.server.publicKey, Math.floor(Math.random() * 256))], 2);
      for (let i = 0; i < 40; i++) {
        const seed = await read();
        if (seed !== before) return seed;
        await sleep(100);
      }
      throw new Error("no answer from the oracle");
    };
    const run = this.lastSeed.then(job).catch((e) => {
      console.error("VRF seed failed, using the server's own randomness:", String(e));
      return null;
    });
    this.lastSeed = run;
    return run;
  }

  // ---------- joining ----------

  /**
   * Seats a player who has just staked. The proof is a signature by the session key recorded in
   * their on-chain account, so nobody can take a seat someone else paid for.
   * Returns the stake in cents, or throws with a message for the player.
   */
  async join(walletStr: string, nonce: string, proof: string, allowed: readonly number[], stillHere: () => boolean = () => true): Promise<number> {
    const wallet = new PublicKey(walletStr);
    const key = wallet.toBase58();
    if (this.rounds.has(key)) throw new Error("this wallet is already in a round");
    if (this.busy.has(key)) throw new Error("still finishing your last round, try again in a few seconds");
    this.busy.add(key);
    try {
      let acc: PlayerAccount | null = null;
      for (let i = 0; i < 40; i++) {
        const l1 = await this.read(this.l1, wallet);
        if (l1?.delegated && l1.player.status === Status.Alive) {
          const er = await this.read(this.er, wallet);
          if (er && er.player.status === Status.Alive && er.player.session.equals(l1.player.session)) {
            acc = er.player;
            break;
          }
        }
        await sleep(500);
      }
      if (!acc) throw new Error("your deposit hasn't shown up on the rollup yet");
      const sig = Buffer.from(proof, "base64");
      if (sig.length !== 64 || !nacl.sign.detached.verify(joinProof(nonce, key), sig, acc.session.toBytes()))
        throw new Error("that stake belongs to another player");
      const cents = acc.staked / UNITS_PER_CENT;
      if (acc.pendingScatter === 0 || !allowed.includes(cents)) {
        await this.refund(wallet);
        throw new Error("that round had already ended, so your stake was returned");
      }
      if (!stillHere()) {
        await this.refund(wallet);
        throw new Error("left before the round started, stake returned");
      }
      await this.enqueue(() => this.send(this.er, [this.program.settleJoin(this.server.publicKey, wallet)]));
      this.rounds.set(key, { wallet, onChain: acc.balance, exitStarted: false });
      return cents;
    } finally {
      this.busy.delete(key);
    }
  }

  /**
   * Called when a wallet connects: if it was left mid-round (the server restarted) or its payout
   * never finished, gives the money back.
   */
  async recover(walletStr: string): Promise<Payout | null> {
    const wallet = new PublicKey(walletStr);
    const key = wallet.toBase58();
    if (this.rounds.has(key) || this.busy.has(key)) return null;
    this.busy.add(key);
    try {
      const l1 = await this.read(this.l1, wallet);
      if (!l1) return null;
      if (!l1.delegated) return l1.player.status === Status.Withdrawable ? await this.payOut(wallet) : null;
      return await this.refund(wallet);
    } finally {
      this.busy.delete(key);
    }
  }

  /** They left in the instant between paying and appearing on the map: give back what was their worm. */
  async abandon(walletStr: string) {
    this.rounds.delete(walletStr);
    await this.recover(walletStr);
  }

  private async refund(wallet: PublicKey): Promise<Payout | null> {
    const er = await this.read(this.er, wallet);
    if (er?.player.status === Status.Alive || er?.player.status === Status.Exiting)
      await this.enqueue(() => this.send(this.er, [this.program.voidRound(this.server.publicKey, wallet)]));
    else if (er?.player.status !== Status.Withdrawable) return null;
    return this.payOut(wallet);
  }

  // ---------- during a round ----------

  private async writeBalance(r: Round, cents: number) {
    const target = Math.round(cents * UNITS_PER_CENT);
    const delta = target - r.onChain;
    if (!delta) return;
    await this.send(this.er, [this.program.applyDelta(this.server.publicKey, r.wallet, delta)]);
    r.onChain = target;
  }

  /** Writes everyone's current money to the rollup. Cheap to call every tick; it paces itself. */
  sync(live: () => { wallet: string; cents: number }[]) {
    if (this.syncing || Date.now() - this.lastSync < SYNC_MS) return;
    this.lastSync = Date.now();
    const list = live().flatMap(({ wallet, cents }) => {
      const r = this.rounds.get(wallet);
      return r ? [{ r, cents, delta: cents * UNITS_PER_CENT - r.onChain }] : [];
    });
    if (!list.some((x) => x.delta)) return;
    this.syncing = true;
    this.enqueue(async () => {
      // Losses first: they put into the pellet pool what the gains take out.
      const write = (xs: typeof list) => Promise.all(xs.map((x) => this.writeBalance(x.r, x.cents)));
      await write(list.filter((x) => x.delta < 0));
      await write(list.filter((x) => x.delta > 0));
    })
      .catch((e) => console.error("rollup sync failed (will retry):", String(e)))
      .finally(() => (this.syncing = false));
  }

  startExit(wallet: string) {
    const r = this.rounds.get(wallet);
    if (!r || r.exitStarted) return;
    r.exitStarted = true;
    this.enqueue(() => this.send(this.er, [this.program.startExit(this.server.publicKey, r.wallet)])).catch((e) => {
      r.exitStarted = false;
      console.error("start_exit failed:", String(e));
    });
  }

  /** Their money spilled onto the map. Afterwards the account goes back to Solana, ready for another round. */
  async died(wallet: string, cents: number, killer: string | null) {
    const r = this.rounds.get(wallet);
    if (!r) return;
    this.rounds.delete(wallet);
    this.busy.add(wallet);
    try {
      await this.enqueue(async () => {
        await this.writeBalance(r, cents);
        await this.send(this.er, [this.program.markDead(this.server.publicKey, r.wallet, killer ? new PublicKey(killer) : PublicKey.default)]);
      });
      await this.waitUntilHome(r.wallet);
    } finally {
      this.busy.delete(wallet);
    }
  }

  /** Survived the countdown: lock the balance on the rollup, bring it back to Solana and pay it out. */
  async cashedOut(wallet: string, cents: number): Promise<Payout | null> {
    const r = this.rounds.get(wallet);
    if (!r) return null;
    this.rounds.delete(wallet);
    this.busy.add(wallet);
    try {
      await this.enqueue(async () => {
        await this.writeBalance(r, cents);
        if (!r.exitStarted) await this.send(this.er, [this.program.startExit(this.server.publicKey, r.wallet)]);
      });
      // The rollup's clock may be a moment behind ours, hence the retries. Doesn't hold up others.
      await this.send(this.er, [this.program.completeExit(this.server.publicKey, r.wallet)], 7);
      return await this.payOut(r.wallet);
    } finally {
      this.busy.delete(wallet);
    }
  }

  // ---------- back on Solana ----------

  private async waitUntilHome(wallet: PublicKey): Promise<PlayerAccount> {
    for (let i = 0; i < 90; i++) {
      const p = await this.read(this.l1, wallet).catch(() => null);
      if (p && !p.delegated) return p.player;
      await sleep(1000);
    }
    throw new Error("the rollup hasn't returned the account to Solana yet");
  }

  private async payOut(wallet: PublicKey): Promise<Payout> {
    const p = await this.waitUntilHome(wallet);
    if (p.status !== Status.Withdrawable) throw new Error("nothing to withdraw");
    const signature = await this.send(this.l1, [
      createAssociatedTokenAccountIdempotentInstruction(this.server.publicKey, this.program.tokenAccount(wallet), wallet, this.cluster.mint),
      this.program.withdraw(wallet),
    ]);
    return { cents: p.balance / UNITS_PER_CENT, signature };
  }

  // ---------- devnet only ----------

  /** Test money for a wallet that's short: 20 test USDC and a little devnet SOL for fees. */
  async faucet(walletStr: string, ip: string): Promise<void> {
    if (this.cluster.name !== "devnet") throw new Error("no faucet here");
    const wallet = new PublicKey(walletStr);
    const now = Date.now();
    if (now - (this.faucetAt.get(wallet.toBase58()) ?? 0) < FAUCET_COOLDOWN_MS) throw new Error("this wallet was just refilled: give it a few seconds to show up");
    const recent = (this.faucetIps.get(ip) ?? []).filter((t) => now - t < FAUCET_COOLDOWN_MS);
    if (recent.length >= FAUCET_PER_IP) throw new Error("too many refills from your network: try again in a minute");
    const to = this.program.tokenAccount(wallet);
    const [sol, usdc] = await Promise.all([
      this.l1.getBalance(wallet),
      this.l1.getTokenAccountBalance(to).then((b) => Number(b.value.amount), () => 0),
    ]);
    const me = this.server.publicKey;
    const ixs: TransactionInstruction[] = [];
    if (sol < FAUCET_LAMPORTS / 2) ixs.push(SystemProgram.transfer({ fromPubkey: me, toPubkey: wallet, lamports: FAUCET_LAMPORTS }));
    if (usdc < FAUCET_USDC / 2)
      ixs.push(
        createAssociatedTokenAccountIdempotentInstruction(me, to, wallet, this.cluster.mint),
        createTransferCheckedInstruction(this.program.tokenAccount(me), this.cluster.mint, to, me, FAUCET_USDC, 6),
      );
    if (!ixs.length) throw new Error("you already have enough test money");
    this.faucetAt.set(wallet.toBase58(), now);
    this.faucetIps.set(ip, [...recent, now]);
    try {
      await this.send(this.l1, ixs);
    } catch (e) {
      this.faucetAt.delete(wallet.toBase58()); // nothing arrived, so let them try again
      throw e;
    }
  }
}
