/**
 * Plays whole rounds against devnet and the rollup with throwaway wallets, no game server:
 * faucet → stake → live balances → cash out and get paid; and a death, then staking again.
 *
 *   pnpm --filter @worm/server devnet:round
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CLUSTERS, UNITS_PER_CENT, joinProof } from "@worm/chain";
import { Connection, Keypair, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import nacl from "tweetnacl";
import { ChainRounds } from "../src/chain";

const server = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(join(homedir(), ".config/solana/hollow-server-devnet.json"), "utf8"))));
const rounds = new ChainRounds(CLUSTERS.devnet, server);
const conn = new Connection(CLUSTERS.devnet.rpc, "confirmed");
const t0 = Date.now();
const log = (...a: unknown[]) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
const usdc = async (k: Keypair) => Number((await conn.getTokenAccountBalance(rounds.program.tokenAccount(k.publicKey))).value.amount) / 1e6;
log(await rounds.check());

async function stake(who: Keypair, cents: number) {
  const session = Keypair.generate();
  const tx = new Transaction().add(rounds.program.join(who.publicKey, cents * UNITS_PER_CENT, session.publicKey), rounds.program.delegatePlayer(who.publicKey));
  await sendAndConfirmTransaction(conn, tx, [who]);
  const proof = Buffer.from(nacl.sign.detached(joinProof("n", who.publicKey.toBase58()), session.secretKey)).toString("base64");
  const got = await rounds.join(who.publicKey.toBase58(), "n", proof, [100, 200, 500, 1000]);
  if (got !== cents) throw new Error(`staked ${cents}, server saw ${got}`);
}

const [a, b] = [Keypair.generate(), Keypair.generate()];
const [A, B] = [a, b].map((k) => k.publicKey.toBase58());
await Promise.all([rounds.faucet(A, "a"), rounds.faucet(B, "b")]);
log("faucet:", await usdc(a), await usdc(b));
const fees = async () => Number((await conn.getTokenAccountBalance(rounds.program.treasury)).value.amount);
const feesBefore = await fees();
await Promise.all([stake(a, 200), stake(b, 100)]);
log("fee taken:", (await fees()) - feesBefore);
log("both staked and live on the rollup ($2 and $1)");

// A eats 30¢ of pellets, B boosts away 10¢, then B dies with 40¢ and A eats it.
const sync = async (list: { wallet: string; cents: number }[]) => {
  await new Promise((r) => setTimeout(r, 2100));
  rounds.sync(() => list);
};
await sync([{ wallet: A, cents: 130 }, { wallet: B, cents: 40 }]);
const death = rounds.died(B, 40, A).then(() => log("B died; account back on Solana"));
await sync([{ wallet: A, cents: 170 }]);
rounds.startExit(A);
log("A pressed E at $1.70");
await death;
await stake(b, 100);
log("B staked again after dying");
await new Promise((r) => setTimeout(r, 15_000));
const paid = await rounds.cashedOut(A, 170);
log("A paid", paid, "wallet now", await usdc(a), "(expected 19.70)");
log("server restart for B:");
const fresh = new ChainRounds(CLUSTERS.devnet, server);
log("B refunded", await fresh.recover(B), "wallet now", await usdc(b));
