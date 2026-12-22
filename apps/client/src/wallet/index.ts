import "./polyfill";
import { CLUSTERS, HollowProgram, UNITS_PER_CENT, joinProof, type ClusterName } from "@worm/chain";
import { isWalletAdapterCompatibleStandardWallet } from "@solana/wallet-adapter-base";
import { StandardWalletAdapter } from "@solana/wallet-standard-wallet-adapter-base";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Connection, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { getWallets } from "@wallet-standard/app";
import nacl from "tweetnacl";

/** Loaded only when someone opens a staked mode, so the demo stays light. */

export interface WalletChoice {
  id: string;
  name: string;
  icon?: string;
}

interface ActiveWallet {
  name: string;
  publicKey: PublicKey;
  /** Asks for approval, puts the transaction on Solana, and returns its signature. */
  send(tx: Transaction): Promise<string>;
  disconnect(): Promise<void>;
}

interface SignInput {
  account: unknown;
  chain: string;
  transaction: Uint8Array;
}
/** The Wallet Standard's two ways to approve a transaction. */
interface SignFeatures {
  "solana:signTransaction": { signTransaction(input: SignInput): Promise<readonly { signedTransaction: Uint8Array }[]> };
  "solana:signAndSendTransaction": { signAndSendTransaction(input: SignInput): Promise<readonly { signature: Uint8Array }[]> };
}

/** Solana writes signatures in base 58. */
function base58(bytes: Uint8Array): string {
  const abc = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = "";
  for (; n > 0n; n /= 58n) out = abc[Number(n % 58n)] + out;
  for (const b of bytes) {
    if (b) break;
    out = "1" + out;
  }
  return out;
}

const LAST_KEY = "hollow-wallet";

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class ChainWallet {
  private readonly program: HollowProgram;
  private readonly conn: Connection;
  private active: ActiveWallet | null = null;
  /** Signs in-game requests for this round, so the wallet only pops up once, for the stake. */
  private session: Keypair | null = null;

  /** Called when the person switches account, or disconnects, inside their wallet. */
  onAccount: () => void = () => {};

  constructor(readonly cluster: ClusterName) {
    const c = CLUSTERS[cluster];
    this.program = new HollowProgram(c);
    this.conn = new Connection((import.meta.env[`VITE_${cluster.toUpperCase()}_RPC`] as string | undefined) ?? c.rpc, "confirmed");
  }

  get address(): string | null {
    return this.active?.publicKey.toBase58() ?? null;
  }

  get name() {
    return this.active?.name ?? "";
  }

  /** Installed wallets (Phantom, Solflare, Backpack… anything that follows the Wallet Standard). */
  choices(): WalletChoice[] {
    return this.installed().map((w) => ({ id: w.name, name: w.name, icon: w.icon }));
  }

  /** Calls back when a wallet extension shows up late. */
  onChoices(cb: () => void) {
    getWallets().on("register", cb);
  }

  private installed() {
    return getWallets().get().filter(isWalletAdapterCompatibleStandardWallet);
  }

  async connect(id: string) {
    this.active = await this.extension(id);
    localStorage.setItem(LAST_KEY, id);
  }

  /** Picks up the wallet used last time, without a popup. */
  async reconnect(): Promise<boolean> {
    const id = localStorage.getItem(LAST_KEY);
    if (!id || !this.choices().some((c) => c.id === id)) return false;
    try {
      this.active = await this.extension(id, true);
      return true;
    } catch {
      return false;
    }
  }

  async disconnect() {
    localStorage.removeItem(LAST_KEY);
    const a = this.active;
    this.active = null;
    await a?.disconnect().catch(() => {});
  }

  private async extension(id: string, silent = false): Promise<ActiveWallet> {
    const wallet = this.installed().find((w) => w.name === id);
    if (!wallet) throw new Error(`${id} isn't available`);
    const adapter = new StandardWalletAdapter({ wallet });
    await (silent ? adapter.autoConnect() : adapter.connect());
    if (!adapter.publicKey || !("signTransaction" in adapter) || !adapter.signTransaction) throw new Error(`${id} can't sign transactions here`);
    // Ask the wallet directly: the adapter leaves out which network the transaction is for, and the
    // wallet then checks it against whichever one it is set to, and quotes that network's fee.
    const send = async (tx: Transaction) => {
      const account = wallet.accounts.find((a) => a.address === adapter.publicKey?.toBase58());
      const features = wallet.features as Partial<SignFeatures>;
      const input = { account, chain: `solana:${this.cluster}`, transaction: new Uint8Array(tx.serialize({ requireAllSignatures: false, verifySignatures: false })) };
      const sender = features["solana:signAndSendTransaction"];
      const signer = features["solana:signTransaction"];
      if (!account || !(sender || signer)) throw new Error(`${id} can't sign transactions here`);
      // MetaMask ignores the network when it only signs (always mainnet), but follows it when it sends too.
      if (sender && (!signer || /metamask/i.test(id))) return base58((await sender.signAndSendTransaction(input))[0].signature);
      const [out] = await signer!.signTransaction(input);
      return this.conn.sendRawTransaction(out.signedTransaction);
    };
    const active: ActiveWallet = { name: id, publicKey: adapter.publicKey, send, disconnect: () => adapter.disconnect() };
    adapter.on("connect", (key) => {
      if (this.active !== active || key.equals(active.publicKey)) return;
      active.publicKey = key;
      this.onAccount();
    });
    adapter.on("disconnect", () => {
      if (this.active !== active) return;
      this.active = null;
      this.onAccount();
    });
    return active;
  }

  /** Where to see the wallet's game money on Solana's explorer. */
  get explorer(): string {
    const at = this.active ? this.program.tokenAccount(this.active.publicKey).toBase58() : "";
    return `https://explorer.solana.com/address/${at}${this.cluster === "mainnet" ? "" : `?cluster=${this.cluster}`}`;
  }

  /** What the wallet holds: game money in cents, SOL, and (on devnet) Circle's USDC, which the arena can't take. */
  async balance(): Promise<{ cents: number; sol: number; other: number }> {
    if (!this.active) return { cents: 0, sol: 0, other: 0 };
    const key = this.active.publicKey;
    const { otherUsdc } = CLUSTERS[this.cluster];
    const tokens = [this.program.tokenAccount(key), ...(otherUsdc ? [getAssociatedTokenAddressSync(otherUsdc, key, true)] : [])];
    const [wallet, token, other] = await this.conn.getMultipleAccountsInfo([key, ...tokens]);
    // Token account layout: mint 32, owner 32, amount u64.
    const units = (a: typeof token | undefined) => (a ? Number(new DataView(a.data.buffer, a.data.byteOffset).getBigUint64(64, true)) : 0);
    return { cents: Math.floor(units(token) / UNITS_PER_CENT), sol: (wallet?.lamports ?? 0) / 1e9, other: units(other) / 1e6 };
  }

  /** One approval: deposits the stake and hands the round's account to the rollup. */
  async stake(cents: number, note: (s: string) => void) {
    const w = this.active;
    if (!w) throw new Error("connect a wallet first");
    this.session = Keypair.generate();
    const { blockhash, lastValidBlockHeight } = await this.conn.getLatestBlockhash();
    const tx = new Transaction({ feePayer: w.publicKey, blockhash, lastValidBlockHeight }).add(
      this.program.join(w.publicKey, cents * UNITS_PER_CENT, this.session.publicKey),
      this.program.delegatePlayer(w.publicKey),
    );
    const first = /metamask/i.test(w.name) ? " MetaMask may first ask to allow Solana Devnet." : "";
    note(this.cluster === "devnet" ? `Approve in your wallet. It's on devnet: no real money or fees.${first}` : "Approve the stake in your wallet…");
    const signature = await w.send(tx);
    note("Depositing your stake on Solana…");
    for (let i = 0; ; i++) {
      const s = (await this.conn.getSignatureStatuses([signature])).value[0];
      if (s?.err) throw new Error("the deposit was rejected on-chain, nothing was taken");
      if (s && s.confirmationStatus !== "processed") return;
      if (i > 15 && (await this.conn.getBlockHeight()) > lastValidBlockHeight) throw new Error("the deposit didn't go through in time, nothing was taken");
      await sleep(800);
    }
  }

  /** Proves to the game server that this browser placed the stake. */
  proof(nonce: string): string {
    if (!this.session || !this.address) throw new Error("no stake to play with");
    return b64(nacl.sign.detached(joinProof(nonce, this.address), this.session.secretKey));
  }
}

export function explainError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/reject|denied|cancel/i.test(m)) return "You declined in your wallet. Nothing was staked.";
  if (/insufficient lamports|debit an account|no record of a prior credit|insufficient funds for rent/i.test(m)) return "Not enough SOL in this wallet for the network fee.";
  if (/insufficient funds|0x1\b/i.test(m)) return "Not enough USDC in this wallet.";
  if (/AlreadyPlaying|already in use|0x1774/i.test(m)) return "Your last round is still being settled. Try again in a few seconds.";
  return m.split("\n")[0];
}
