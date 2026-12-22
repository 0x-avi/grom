/**
 * Gives the devnet game server its own key, so the admin key never leaves this machine.
 *
 *   pnpm --filter @worm/server devnet:server     # idempotent
 *
 * Creates ~/.config/solana/hollow-server-devnet.json, funds it (SOL for fees, test USDC for the
 * faucet), makes it the program's server key, matches the entry fee to the game's and delegates the arena to the rollup.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CLUSTERS, DELEGATION_PROGRAM, HollowProgram } from "@worm/chain";
import { CONFIG } from "@worm/sim";
import { getAccount, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction, type TransactionInstruction } from "@solana/web3.js";

const dir = join(homedir(), ".config/solana");
const load = (f: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(f, "utf8"))));
const admin = load(join(dir, "hollow-devnet.json"));
const serverFile = join(dir, "hollow-server-devnet.json");
if (!existsSync(serverFile)) writeFileSync(serverFile, JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600 });
const server = load(serverFile);

const program = new HollowProgram(CLUSTERS.devnet);
const conn = new Connection(CLUSTERS.devnet.rpc, "confirmed");
const send = async (label: string, ...ixs: TransactionInstruction[]) =>
  console.log(`✓ ${label}: ${await sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [admin])}`);

const sol = await conn.getBalance(server.publicKey);
if (sol < 0.5 * LAMPORTS_PER_SOL)
  await send("1 devnet SOL to the server", SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: server.publicKey, lamports: LAMPORTS_PER_SOL }));
const ata = await getOrCreateAssociatedTokenAccount(conn, admin, CLUSTERS.devnet.mint, server.publicKey);
if ((await getAccount(conn, ata.address)).amount < 10_000_000_000n) {
  await mintTo(conn, admin, CLUSTERS.devnet.mint, ata.address, admin, 100_000_000_000n);
  console.log("✓ 100,000 test USDC for the faucet");
}
const config = (await conn.getAccountInfo(program.config))!;
if (!new PublicKey(config.data.subarray(40, 72)).equals(server.publicKey)) await send("set_server", program.setServer(admin.publicKey, server.publicKey));
// Config: 8 discriminator, admin 32, server 32, mint 32, then fee_bps u16.
if (config.data.readUInt16LE(104) !== CONFIG.feeBps) await send(`set_fee(${CONFIG.feeBps})`, program.setFee(admin.publicKey, CONFIG.feeBps));
const arena = (await conn.getAccountInfo(program.arena))!;
if (!arena.owner.equals(DELEGATION_PROGRAM)) await send("delegate_arena", program.delegateArena(admin.publicKey));
console.log(`server key ${server.publicKey.toBase58()} (${serverFile})`);
