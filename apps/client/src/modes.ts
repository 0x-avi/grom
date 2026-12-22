import { cleanNick, type ChainNotice } from "@worm/sim";
import type { Hud } from "./hud";
import { defaultServerUrl, type Connection } from "./net/connection";
import type { ChainWallet } from "./wallet";

export type Mode = "demo" | "devnet" | "mainnet";

const $ = (id: string) => document.getElementById(id)!;
const MODE_KEY = "hollow-mode";
const NICK_KEY = "grom-nickname";
/** Real money. Stays off until the program is deployed there and this is set on purpose. */
const MAINNET_OPEN = import.meta.env.VITE_MAINNET_ENABLED === "1";

const ABOUT: Record<Mode, string> = {
  demo: "Play against bots with free credits. No wallet needed.",
  devnet: "Play against people with test USDC on Solana devnet. Set your wallet to devnet; no real money.",
  mainnet: MAINNET_OPEN ? "Real money: stakes come out of your wallet in real USDC on Solana mainnet." : "Real USDC stakes. Not open yet: try devnet, it works the same way.",
};

export const urlFor = (mode: Mode) => {
  const u = new URL(defaultServerUrl());
  u.searchParams.set("mode", mode);
  return u.toString();
};

export function savedMode(): Mode {
  const m = localStorage.getItem(MODE_KEY);
  return m === "devnet" || (m === "mainnet" && MAINNET_OPEN) ? m : "demo";
}

/** The lobby's mode picker, and everything about staking from a real wallet. */
export class Modes {
  mode: Mode = savedMode();
  /** Asked for before anything else; what other players see instead of a wallet address. */
  nick = cleanNick(localStorage.getItem(NICK_KEY) ?? "");
  private naming = !this.nick;
  private wallet: ChainWallet | null = null;
  private explain: (e: unknown) => string = String;
  private nonce = "";
  private staking = false;
  /** The server is still settling this wallet's last round. */
  private settling = false;

  constructor(
    private readonly hud: Hud,
    private readonly conn: Connection,
  ) {
    for (const b of this.tabs()) b.onclick = () => this.choose(b.dataset.mode as Mode);
    $("disconnect").onclick = async () => {
      await this.wallet?.disconnect();
      this.render();
    };
    const field = $("nickIn") as HTMLInputElement;
    // Typing a name mustn't steer, mute or start a round.
    for (const type of ["keydown", "keyup"] as const) field.addEventListener(type, (e) => e.stopPropagation());
    $("nick").onsubmit = (e) => {
      e.preventDefault();
      const nick = cleanNick(field.value);
      if (!nick) return this.hud.setNote("Use at least two letters or numbers.", true);
      this.nick = nick;
      this.naming = false;
      localStorage.setItem(NICK_KEY, nick);
      field.blur();
      this.hud.setNote("");
      this.sendNick();
      this.render();
    };
    $("nickEdit").onclick = () => {
      if (!this.staking) this.askNick();
    };
    $("riskOk").onchange = () => {
      if (this.riskAccepted) this.hud.setNote("");
    };
    // Money may have arrived while they were in their wallet or at a faucet.
    window.addEventListener("focus", () => void this.refresh());
    this.render();
    if (this.mode !== "demo") void this.openWallet();
  }

  sendNick() {
    if (this.nick) this.conn.send({ t: "name", name: this.nick });
  }

  /** Opens the nickname field. */
  askNick() {
    this.naming = true;
    this.render();
    const field = $("nickIn") as HTMLInputElement;
    field.value = this.nick;
    field.focus();
  }

  /** Mainnet: ticked anew on every visit, before the first stake. */
  private get riskAccepted() {
    return this.mode !== "mainnet" || ($("riskOk") as HTMLInputElement).checked;
  }

  private tabs() {
    return Array.from($("modes").querySelectorAll("button"));
  }

  get onChain() {
    return this.mode !== "demo";
  }

  choose(mode: Mode) {
    if (mode === this.mode || this.staking) return;
    this.mode = mode;
    localStorage.setItem(MODE_KEY, mode);
    this.nonce = "";
    this.wallet = null;
    this.settling = false;
    this.hud.setNote("");
    this.hud.setCredits(0);
    this.hud.setBoard([]);
    this.render();
    if (mode === "mainnet" && !MAINNET_OPEN) return; // nothing to connect to; keep the current view behind the menu
    this.conn.open(urlFor(mode));
    if (mode !== "demo") void this.openWallet();
  }

  private async openWallet() {
    const mode = this.mode as "devnet" | "mainnet";
    const { ChainWallet, explainError } = await import("./wallet");
    if (this.mode !== mode) return;
    this.explain = explainError;
    const w = (this.wallet = new ChainWallet(mode));
    w.onChoices(() => this.render());
    w.onAccount = () => {
      if (w !== this.wallet) return;
      this.hud.setCredits(0);
      if (w.address) this.connected();
      else this.render();
    };
    this.render();
    if (await w.reconnect()) this.connected();
  }

  private connected() {
    $("holdings").textContent = "Reading your balance from Solana…";
    this.announce();
    this.render();
    void this.refresh();
  }

  /** Tells the server who we are, so it can return money from a round that was cut short. */
  private announce() {
    if (this.wallet?.address && this.nonce) this.conn.send({ t: "wallet", wallet: this.wallet.address });
  }

  async refresh() {
    const w = this.wallet;
    if (!w?.address) return;
    try {
      const address = w.address;
      const { cents, sol, other } = await w.balance();
      if (w !== this.wallet || w.address !== address) return; // switched meanwhile
      this.hud.setCredits(cents);
      const dev = this.mode === "devnet";
      const lines = [`In this wallet on ${this.mode}: ${sol.toFixed(sol && sol < 0.01 ? 5 : 3)} SOL · ${(cents / 100).toFixed(2)} ${dev ? "GROM test USDC" : "USDC"}${other ? ` · ${other.toFixed(2)} Circle USDC` : ""}`];
      if (dev && cents < 100) lines.push(`Stakes use GROM's own test USDC${other ? ", not Circle's" : ""}. Get 20 free with the button below.`);
      $("holdings").textContent = lines.join("\n");
      if (cents) {
        const a = Object.assign(document.createElement("a"), { href: w.explorer, target: "_blank", rel: "noopener", textContent: "See it on Solana" });
        $("holdings").append(" ", a);
      }
    } catch {
      this.hud.setNote("Couldn't read your balance from Solana. Retrying…");
      setTimeout(() => void this.refresh(), 4000);
    }
  }

  private render() {
    const mode = this.mode;
    for (const b of this.tabs()) b.classList.toggle("sel", b.dataset.mode === mode);
    $("about").textContent = ABOUT[mode];
    const closed = mode === "mainnet" && !MAINNET_OPEN;
    $("risk").hidden = mode !== "mainnet" || closed;
    const address = this.wallet?.address;
    const needWallet = this.onChain && !address;
    $("walletName").textContent = mode === "demo" ? "Demo wallet" : address ? `${address.slice(0, 4)}…${address.slice(-4)}` : "No wallet";
    $("disconnect").style.display = address ? "inline" : "none";
    $("holdings").style.display = this.onChain && address && !closed && !this.naming ? "block" : "none";
    $("nick").style.display = this.naming ? "grid" : "none";
    $("nickNow").style.display = this.naming ? "none" : "block";
    $("nickName").textContent = this.nick;
    $("money").style.display = needWallet || this.naming ? "none" : "block";
    $("connect").style.display = needWallet && !closed && !this.naming ? "grid" : "none";
    this.hud.faucetLabel = mode === "demo" ? "Refill demo credits" : mode === "devnet" ? "Get 20 test USDC and a little SOL" : "";
    this.hud.playLabel = mode === "demo" ? "Play" : mode === "mainnet" ? "Stake real USDC" : "Stake and play";
    this.hud.renderLobby();
    if (!needWallet || closed) return;
    const box = $("connect");
    box.replaceChildren();
    const choices = this.wallet?.choices() ?? [];
    if (!this.wallet) box.textContent = "Loading wallets…";
    else if (!choices.some((c) => c.icon)) {
      const p = document.createElement("div");
      p.className = "dim";
      p.textContent = `No Solana wallet found in this browser. Install Phantom, Solflare or Backpack${mode === "devnet" ? " and switch it to devnet" : ""}, or play the demo.`;
      box.append(p);
    }
    for (const c of choices) {
      const b = document.createElement("button");
      b.className = "panel";
      if (c.icon) {
        const i = document.createElement("img");
        i.src = c.icon;
        i.alt = "";
        b.append(i);
      }
      b.append(c.icon ? `Connect ${c.name}` : c.name);
      b.onclick = async () => {
        try {
          this.hud.setNote("");
          await this.wallet!.connect(c.id);
          this.connected();
        } catch (e) {
          this.hud.setNote(this.explain(e), true);
        }
      };
      box.append(b);
    }
  }

  /** Stakes from the wallet, then asks the server for the seat. */
  async play(cents: number) {
    if (!this.wallet || this.staking) return;
    if (!this.riskAccepted) return this.hud.setNote("Read and tick the real-balance notice first.", true);
    if (this.settling) return this.hud.setNote("Your last round is still being settled…");
    if (!this.nonce) return this.hud.setNote("Not connected to the game server yet.", true);
    this.staking = true;
    this.hud.setBusy(true);
    try {
      await this.wallet.stake(cents, (s) => this.hud.setNote(s));
      this.hud.setNote("Taking your seat…");
      this.conn.send({ t: "staked", wallet: this.wallet.address!, proof: this.wallet.proof(this.nonce) });
    } catch (e) {
      this.hud.setNote(this.explain(e), true);
      this.done();
    }
  }

  private done() {
    this.staking = false;
    this.hud.setBusy(false);
  }

  /** The round is on. */
  seated() {
    this.hud.setNote("");
    this.done();
  }

  roundOver() {
    if (this.onChain) this.settling = true;
  }

  onNotice(m: ChainNotice) {
    switch (m.t) {
      case "nonce":
        // A new connection: any stake that was on its way in is returned by the server.
        this.nonce = m.nonce;
        this.done();
        this.settling = false;
        this.announce();
        break;
      case "note":
        this.hud.setNote(m.text);
        break;
      case "error":
        this.done();
        this.hud.setNote(m.text[0].toUpperCase() + m.text.slice(1), true);
        void this.refresh();
        break;
      case "vrf":
        this.hud.feed(`Your spawn and pellets were drawn by MagicBlock VRF ${m.seed.slice(0, 8)}`);
        break;
      case "paid":
        this.hud.setPaid(m.cents, m.signature, m.refund, this.mode === "devnet");
        break;
      case "ready":
        this.settling = false;
        void this.refresh().then(() => this.hud.clearProgress());
        break;
    }
  }
}
