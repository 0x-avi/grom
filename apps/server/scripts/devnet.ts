/**
 * Devnet setup + smoke test for programs/hollow.
 *
 *   pnpm --filter @worm/server devnet          # idempotent
 *
 * 1. Creates a mock-USDC mint (6 decimals), once, saved to devnet.json.
 * 2. init_config (1% fee, 50% worm share, 30 s exit, $0.50 min stake) + vault/treasury PDAs.
 * 3. init_arena.
 * 4. Mints test USDC to the admin wallet and calls join($1.00), then prints the on-chain split.
 *
 * Uses the Solana CLI keypair (~/.config/solana/hollow-devnet.json) as admin, game server and player.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createMint, getAccount, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";

const PROGRAM_ID = new PublicKey("3ygM5bYYzP4iD9U6PJTWrUTQzKKqGn4vZ9WFyn9KcVTA");
const RPC = process.env.RPC ?? "https://api.devnet.solana.com";
const KEYPAIR = process.env.KEYPAIR ?? join(homedir(), ".config/solana/hollow-devnet.json");
const STATE = join(import.meta.dirname, "..", "devnet.json");

const conn = new Connection(RPC, "confirmed");
const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(KEYPAIR, "utf8"))));

const disc = (name: string) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
const pda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];
const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b; };

const config = pda(Buffer.from("config"));
const vault = pda(Buffer.from("vault"));
const treasury = pda(Buffer.from("treasury"));
const arena = pda(Buffer.from("arena"));
const player = pda(Buffer.from("player"), admin.publicKey.toBuffer());

const ix = (name: string, keys: [PublicKey, boolean, boolean][], data: Buffer[] = []) =>
  new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: keys.map(([pubkey, isSigner, isWritable]) => ({ pubkey, isSigner, isWritable })),
    data: Buffer.concat([disc(name), ...data]),
  });

async function send(label: string, i: TransactionInstruction) {
  const sig = await sendAndConfirmTransaction(conn, new Transaction().add(i), [admin]);
  console.log(`✓ ${label}: ${sig}`);
}

async function main() {
  console.log(`admin ${admin.publicKey.toBase58()} · ${(await conn.getBalance(admin.publicKey)) / 1e9} SOL`);
  const state: { mint?: string } = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {};

  if (!state.mint) {
    const mint = await createMint(conn, admin, admin.publicKey, null, 6);
    state.mint = mint.toBase58();
    writeFileSync(STATE, JSON.stringify(state, null, 2));
    console.log(`✓ mock USDC mint ${state.mint}`);
  }
  const mint = new PublicKey(state.mint);

  if (!(await conn.getAccountInfo(config))) {
    await send(
      "init_config",
      ix(
        "init_config",
        [
          [admin.publicKey, true, true],
          [config, false, true],
          [mint, false, false],
          [vault, false, true],
          [treasury, false, true],
          [TOKEN_PROGRAM_ID, false, false],
          [SystemProgram.programId, false, false],
        ],
        [admin.publicKey.toBuffer(), u16(100), u16(5000), u32(30), u64(500_000n)],
      ),
    );
  } else console.log("· config already initialised");

  if (!(await conn.getAccountInfo(arena))) {
    await send(
      "init_arena",
      ix("init_arena", [
        [admin.publicKey, true, true],
        [config, false, false],
        [arena, false, true],
        [SystemProgram.programId, false, false],
      ]),
    );
  } else console.log("· arena already initialised");

  // Smoke test: fund the admin with test USDC and join with $1.00.
  const ata = await getOrCreateAssociatedTokenAccount(conn, admin, mint, admin.publicKey);
  if ((await getAccount(conn, ata.address)).amount < 5_000_000n) {
    await mintTo(conn, admin, mint, ata.address, admin, 20_000_000n);
    console.log("✓ minted 20 test USDC to admin");
  }
  const existing = await conn.getAccountInfo(player);
  const status = existing ? existing.data[8 + 32 + 32 + 8 + 8 + 8] : 0;
  if (status === 0 || status === 5) {
    await send(
      "join($1.00)",
      ix(
        "join",
        [
          [admin.publicKey, true, true],
          [config, false, false],
          [player, false, true],
          [mint, false, false],
          [ata.address, false, true],
          [vault, false, true],
          [treasury, false, true],
          [TOKEN_PROGRAM_ID, false, false],
          [SystemProgram.programId, false, false],
        ],
        [u64(1_000_000n), Keypair.fromSeed(randomBytes(32)).publicKey.toBuffer()],
      ),
    );
  } else console.log(`· player already in a round (status ${status})`);

  const p = (await conn.getAccountInfo(player))!.data;
  const o = 8 + 32 + 32;
  const usd = (b: bigint) => `$${(Number(b) / 1e6).toFixed(2)}`;
  console.log("\non-chain state");
  console.log(`  program   ${PROGRAM_ID.toBase58()}`);
  console.log(`  mint      ${mint.toBase58()} (mock USDC)`);
  console.log(`  vault     ${vault.toBase58()} = ${usd((await getAccount(conn, vault)).amount)}`);
  console.log(`  treasury  ${treasury.toBase58()} = ${usd((await getAccount(conn, treasury)).amount)}`);
  console.log(`  player    ${player.toBase58()}`);
  console.log(`    balance ${usd(p.readBigUInt64LE(o))} · scatter ${usd(p.readBigUInt64LE(o + 8))} · staked ${usd(p.readBigUInt64LE(o + 16))} · status ${p[o + 24]}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
