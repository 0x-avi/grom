/**
 * The Hollow program (programs/hollow) from TypeScript, shared by the browser and the game server:
 * addresses, account layout, and one builder per instruction.
 */
import { Buffer } from "buffer";
import { sha256 } from "@noble/hashes/sha256";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ComputeBudgetProgram, PublicKey, SystemProgram, TransactionInstruction, SYSVAR_SLOT_HASHES_PUBKEY } from "@solana/web3.js";

export type ClusterName = "devnet" | "mainnet";

export interface Cluster {
  name: ClusterName;
  /** Solana RPC (deposits and payouts). */
  rpc: string;
  /** MagicBlock Ephemeral Rollup RPC (live balances while you play). */
  rollup: string;
  /** The rollup's validator, in the same region as the game server (Singapore). */
  validator: PublicKey;
  program: PublicKey;
  mint: PublicKey;
  currency: string;
  /** Circle's own devnet USDC. The arena can't take it; the lobby shows it so nobody wonders where it went. */
  otherUsdc?: PublicKey;
}

const ASIA = new PublicKey("MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57");
const PROGRAM = new PublicKey("3ygM5bYYzP4iD9U6PJTWrUTQzKKqGn4vZ9WFyn9KcVTA");

export const CLUSTERS: Record<ClusterName, Cluster> = {
  devnet: {
    name: "devnet",
    rpc: "https://api.devnet.solana.com",
    rollup: "https://devnet-as.magicblock.app",
    validator: ASIA,
    program: PROGRAM,
    mint: new PublicKey("27TmMatw2pcUcw6iMnahZQA1NaUDth8oChmcg7qyfu17"),
    currency: "test USDC",
    otherUsdc: new PublicKey("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"),
  },
  /** Real money. The server refuses this mode unless it is explicitly switched on (MAINNET_ENABLED=1). */
  mainnet: {
    name: "mainnet",
    rpc: "https://solana-rpc.publicnode.com", // Solana's own endpoint refuses requests from websites
    rollup: "https://as.magicblock.app",
    validator: ASIA,
    program: PROGRAM,
    mint: new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"),
    currency: "USDC",
  },
};

/** Token base units (6 decimals) per game cent. */
export const UNITS_PER_CENT = 10_000;

export const DELEGATION_PROGRAM = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
const VRF_PROGRAM = new PublicKey("Vrf1RNUjXmQGjmQrQLvJHs9SNkvDJEsRVFPkfSQUwGz");
/** The oracle queue for requests made on a rollup. */
const VRF_QUEUE = new PublicKey("5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc");
const MAGIC_PROGRAM = new PublicKey("Magic11111111111111111111111111111111111111");
const MAGIC_CONTEXT = new PublicKey("MagicContext1111111111111111111111111111111");

export const Status = { None: 0, Alive: 1, Exiting: 2, Dead: 3, Withdrawable: 4, Done: 5 } as const;

export interface PlayerAccount {
  wallet: PublicKey;
  session: PublicKey;
  /** Base units. */
  balance: number;
  pendingScatter: number;
  staked: number;
  status: number;
}

/** The latest VRF seed in the arena account (hex). Layout: 8 discriminator, pool u64, players u32, then 32 bytes. */
export const arenaSeed = (data: Uint8Array) => Array.from(data.slice(20, 52), (b) => b.toString(16).padStart(2, "0")).join("");

/** Money lying on the map as pellets, in base units (arena account). */
export const arenaPool = (data: Uint8Array) => Number(new DataView(data.buffer, data.byteOffset).getBigUint64(8, true));

export function decodePlayer(data: Uint8Array): PlayerAccount {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u64 = (o: number) => Number(v.getBigUint64(o, true));
  return {
    wallet: new PublicKey(data.slice(8, 40)),
    session: new PublicKey(data.slice(40, 72)),
    balance: u64(72),
    pendingScatter: u64(80),
    staked: u64(88),
    status: data[96],
  };
}

const text = (s: string) => new TextEncoder().encode(s);

/** What the browser signs with its session key to prove a seat request comes from the staking player. */
export const joinProof = (nonce: string, wallet: string) => text(`hollow:join:${nonce}:${wallet}`);

type Meta = [key: PublicKey, signer: boolean, writable: boolean];

function u64le(n: bigint, signed = false): Uint8Array {
  const b = new Uint8Array(8);
  const v = new DataView(b.buffer);
  if (signed) v.setBigInt64(0, n, true);
  else v.setBigUint64(0, n, true);
  return b;
}

export class HollowProgram {
  readonly config: PublicKey;
  readonly vault: PublicKey;
  readonly treasury: PublicKey;
  readonly arena: PublicKey;

  constructor(readonly cluster: Cluster) {
    this.config = this.pda("config");
    this.vault = this.pda("vault");
    this.treasury = this.pda("treasury");
    this.arena = this.pda("arena");
  }

  private pda(seed: string, key?: PublicKey, program = this.cluster.program) {
    return PublicKey.findProgramAddressSync(key ? [text(seed), key.toBytes()] : [text(seed)], program)[0];
  }

  player(wallet: PublicKey) {
    return this.pda("player", wallet);
  }

  tokenAccount(wallet: PublicKey) {
    return getAssociatedTokenAddressSync(this.cluster.mint, wallet, true);
  }

  private ix(name: string, keys: Meta[], ...args: Uint8Array[]) {
    const data = [sha256(text(`global:${name}`)).slice(0, 8), ...args];
    return new TransactionInstruction({
      programId: this.cluster.program,
      keys: keys.map(([pubkey, isSigner, isWritable]) => ({ pubkey, isSigner, isWritable })),
      data: Buffer.concat(data),
    });
  }

  // ---- Solana: signed by the player's wallet, once per round ----

  join(wallet: PublicKey, stake: number, session: PublicKey) {
    return this.ix(
      "join",
      [
        [wallet, true, true],
        [this.config, false, false],
        [this.player(wallet), false, true],
        [this.cluster.mint, false, false],
        [this.tokenAccount(wallet), false, true],
        [this.vault, false, true],
        [this.treasury, false, true],
        [TOKEN_PROGRAM_ID, false, false],
        [SystemProgram.programId, false, false],
      ],
      u64le(BigInt(stake)),
      session.toBytes(),
    );
  }

  private delegate(name: string, payer: PublicKey, account: PublicKey) {
    return this.ix(name, [
      [payer, true, true],
      [this.pda("buffer", account), false, true],
      [this.pda("delegation", account, DELEGATION_PROGRAM), false, true],
      [this.pda("delegation-metadata", account, DELEGATION_PROGRAM), false, true],
      [account, false, true],
      [this.cluster.program, false, false],
      [DELEGATION_PROGRAM, false, false],
      [SystemProgram.programId, false, false],
      [this.cluster.validator, false, false],
    ]);
  }

  delegatePlayer(wallet: PublicKey) {
    return this.delegate("delegate_player", wallet, this.player(wallet));
  }

  delegateArena(admin: PublicKey) {
    return this.delegate("delegate_arena", admin, this.arena);
  }

  // ---- Rollup: signed by the game server ----

  private serverPlayerArena(server: PublicKey, wallet: PublicKey): Meta[] {
    return [
      [server, true, false],
      [this.config, false, false],
      [this.player(wallet), false, true],
      [this.arena, false, true],
    ];
  }

  private readonly magic: Meta[] = [
    [MAGIC_PROGRAM, false, false],
    [MAGIC_CONTEXT, false, true],
  ];

  settleJoin(server: PublicKey, wallet: PublicKey) {
    return this.ix("settle_join", this.serverPlayerArena(server, wallet));
  }

  applyDelta(server: PublicKey, wallet: PublicKey, delta: number) {
    return this.ix("apply_delta", this.serverPlayerArena(server, wallet), u64le(BigInt(delta), true));
  }

  markDead(server: PublicKey, wallet: PublicKey, killer: PublicKey) {
    const [s, ...rest] = this.serverPlayerArena(server, wallet);
    return this.ix("mark_dead", [[s[0], true, true], ...rest, ...this.magic], killer.toBytes());
  }

  startExit(signer: PublicKey, wallet: PublicKey) {
    return this.ix("start_exit", [
      [signer, true, false],
      [this.config, false, false],
      [this.player(wallet), false, true],
    ]);
  }

  private endRound(name: string, server: PublicKey, wallet: PublicKey) {
    return this.ix(name, [[server, true, true], [this.config, false, false], [this.player(wallet), false, true], ...this.magic]);
  }

  completeExit(server: PublicKey, wallet: PublicKey) {
    return this.endRound("complete_exit", server, wallet);
  }

  voidRound(server: PublicKey, wallet: PublicKey) {
    return this.endRound("void_round", server, wallet);
  }

  /** Asks MagicBlock's VRF oracle for fresh randomness. It answers by writing a new seed into the arena account. */
  requestScatter(server: PublicKey, clientSeed: number) {
    return this.ix(
      "request_scatter",
      [
        [server, true, true],
        [this.arena, false, false],
        [VRF_QUEUE, false, true],
        [this.pda("identity"), false, false],
        [VRF_PROGRAM, false, false],
        [SYSVAR_SLOT_HASHES_PUBKEY, false, false],
        [SystemProgram.programId, false, false],
      ],
      new Uint8Array([clientSeed & 255]),
    );
  }

  // ---- Solana: payout (anyone can send it; the money only goes to the player) ----

  withdraw(wallet: PublicKey) {
    return this.ix("withdraw", [
      [this.config, false, false],
      [this.player(wallet), false, true],
      [this.cluster.mint, false, false],
      [this.tokenAccount(wallet), false, true],
      [this.vault, false, true],
      [TOKEN_PROGRAM_ID, false, false],
    ]);
  }

  // ---- admin ----

  setServer(admin: PublicKey, server: PublicKey) {
    return this.ix("set_server", [[admin, true, false], [this.config, false, true]], server.toBytes());
  }

  /** Entry fee in basis points (0 = none). */
  setFee(admin: PublicKey, bps: number) {
    return this.ix("set_fee", [[admin, true, false], [this.config, false, true]], new Uint8Array([bps & 255, bps >> 8]));
  }
}

let salt = 0;
/** Makes otherwise identical transactions distinct, so a repeat isn't mistaken for a duplicate. */
export function uniqueIx() {
  salt = (salt + 1) % 50_000;
  return ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 + salt });
}

export const explorerTx = (c: Cluster, sig: string) => `https://explorer.solana.com/tx/${sig}${c.name === "devnet" ? "?cluster=devnet" : ""}`;
