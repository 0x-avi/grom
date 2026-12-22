/**
 * Sets up programs/hollow on mainnet after `solana program deploy`. Safe to run again.
 *
 *   pnpm --filter @worm/server mainnet:setup
 *
 * init_config (real USDC, no fee, 50% worm share, 30 s cash-out, $0.50 minimum) + init_arena, both
 * signed by the admin, then the arena goes to MagicBlock's Asia rollup and the game server's own
 * key gets a little SOL for fees. RPC=… points it somewhere else for a rehearsal.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CLUSTERS, DELEGATION_PROGRAM, HollowProgram } from "@worm/chain";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";

const load = (f: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(join(homedir(), ".config/solana", f), "utf8"))));
const admin = load("hollow-mainnet.json");
const server = load("hollow-server-mainnet.json").publicKey;
const SERVER_SOL = 0.05;

const c = CLUSTERS.mainnet;
const program = new HollowProgram(c);
const conn = new Connection(process.env.RPC ?? c.rpc, "confirmed");
const send = async (label: string, ix: TransactionInstruction) => console.log(`✓ ${label}: ${await sendAndConfirmTransaction(conn, new Transaction().add(ix), [admin])}`);
const ix = (name: string, keys: [PublicKey, boolean, boolean][], data = Buffer.alloc(0)) =>
  new TransactionInstruction({
    programId: c.program,
    keys: keys.map(([pubkey, isSigner, isWritable]) => ({ pubkey, isSigner, isWritable })),
    data: Buffer.concat([createHash("sha256").update(`global:${name}`).digest().subarray(0, 8), data]),
  });

if (!(await conn.getAccountInfo(program.config))) {
  const args = Buffer.alloc(32 + 2 + 2 + 4 + 8);
  server.toBuffer().copy(args, 0);
  args.writeUInt16LE(0, 32); // fee
  args.writeUInt16LE(5000, 34); // worm share
  args.writeUInt32LE(30, 36); // cash-out seconds
  args.writeBigUInt64LE(500_000n, 40); // smallest stake
  await send("init_config", ix("init_config", [
    [admin.publicKey, true, true], [program.config, false, true], [c.mint, false, false], [program.vault, false, true],
    [program.treasury, false, true], [TOKEN_PROGRAM_ID, false, false], [SystemProgram.programId, false, false],
  ], args));
}
// Whoever calls init_config first becomes admin, so make sure that was us.
const cfg = (await conn.getAccountInfo(program.config))!.data;
const key = (o: number) => new PublicKey(cfg.subarray(o, o + 32));
if (!key(8).equals(admin.publicKey) || !key(40).equals(server) || !key(72).equals(c.mint)) throw new Error("STOP: the config on-chain isn't ours. Don't open mainnet.");

if (!(await conn.getAccountInfo(program.arena)))
  await send("init_arena", ix("init_arena", [[admin.publicKey, true, true], [program.config, false, false], [program.arena, false, true], [SystemProgram.programId, false, false]]));
if (!(await conn.getAccountInfo(program.arena))!.owner.equals(DELEGATION_PROGRAM)) await send("delegate_arena", program.delegateArena(admin.publicKey));

const has = await conn.getBalance(server);
if (has < (SERVER_SOL / 2) * LAMPORTS_PER_SOL)
  await send(`${SERVER_SOL} SOL to the server`, SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: server, lamports: SERVER_SOL * LAMPORTS_PER_SOL }));
console.log(`ready: program ${c.program.toBase58()} · vault ${program.vault.toBase58()} · server ${server.toBase58()}`);
