import "./polyfill";
import { CLUSTERS, HollowProgram, UNITS_PER_CENT, joinProof, type ClusterName } from "@worm/chain";
import { isWalletAdapterCompatibleStandardWallet } from "@solana/wallet-adapter-base";
import { StandardWalletAdapter } from "@solana/wallet-standard-wallet-adapter-base";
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
  sign(tx: Transaction): Promise<Transaction>;
  disconnect(): Promise<void>;
}

const BURNER_ID = "throwaway";
const BURNER_KEY = "hollow-devnet-throwaway";
const LAST_KEY = "hollow-wallet";

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class ChainWallet {
  private readonly program: HollowProgram;
  private readonly conn: Connection;
  private active: ActiveWallet | null = null;
  /** Signs in-game requests for this round, so the wallet only pops up once, for the stake. */
  private session: Keypair | null = null;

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
    const list: WalletChoice[] = this.installed().map((w) => ({ id: w.name, name: w.name, icon: w.icon }));
    // Test money only: a key kept in this browser, for people without a wallet.
    if (this.cluster === "devnet") list.push({ id: BURNER_ID, name: "Throwaway test wallet" });
    return list;
  }

  /** Calls back when a wallet extension shows up late. */
  onChoices(cb: () => void) {
    getWallets().on("register", cb);
  }

  private installed() {
    return getWallets().get().filter(isWalletAdapterCompatibleStandardWallet);
  }

  async connect(id: string) {
    this.active = id === BURNER_ID ? this.throwaway() : await this.extension(id);
    localStorage.setItem(LAST_KEY, id);
  }

  /** Picks up the wallet used last time, without a popup. */
  async reconnect(): Promise<boolean> {
    const id = localStorage.getItem(LAST_KEY);
    if (!id || !this.choices().some((c) => c.id === id)) return false;
    try {
      this.active = id === BURNER_ID ? this.throwaway() : await this.extension(id, true);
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

  private throwaway(): ActiveWallet {
    const saved = localStorage.getItem(BURNER_KEY);
    const key = saved ? Keypair.fromSecretKey(unb64(saved)) : Keypair.generate();
    localStorage.setItem(BURNER_KEY, b64(key.secretKey));
    return {
      name: "Throwaway test wallet",
      publicKey: key.publicKey,
      sign: async (tx) => (tx.partialSign(key), tx),
      disconnect: async () => {},
    };
  }

  private async extension(id: string, silent = false): Promise<ActiveWallet> {
    const wallet = this.installed().find((w) => w.name === id);
    if (!wallet) throw new Error(`${id} isn't available`);
    const adapter = new StandardWalletAdapter({ wallet });
    await (silent ? adapter.autoConnect() : adapter.connect());
    if (!adapter.publicKey || !("signTransaction" in adapter) || !adapter.signTransaction) throw new Error(`${id} can't sign transactions here`);
    const sign = adapter.signTransaction.bind(adapter);
    return { name: id, publicKey: adapter.publicKey, sign: (tx) => sign(tx), disconnect: () => adapter.disconnect() };
  }

  /** Spendable balances: game money in cents, and SOL for fees. */
  async balance(): Promise<{ cents: number; sol: number }> {
    if (!this.active) return { cents: 0, sol: 0 };
    const key = this.active.publicKey;
    const [sol, token] = await Promise.all([
      this.conn.getBalance(key),
      this.conn.getAccountInfo(this.program.tokenAccount(key)),
    ]);
    // Token account layout: mint 32, owner 32, amount u64.
    const units = token ? Number(new DataView(token.data.buffer, token.data.byteOffset).getBigUint64(64, true)) : 0;
    return { cents: Math.floor(units / UNITS_PER_CENT), sol: sol / 1e9 };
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
    note("Approve the stake in your wallet…");
    const signed = await w.sign(tx);
    note("Depositing your stake on Solana…");
    const signature = await this.conn.sendRawTransaction(signed.serialize());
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
