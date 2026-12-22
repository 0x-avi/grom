import { CONFIG, MID_RADIUS, splitStake, type Ledger, type NetWorm } from "@worm/sim";

const $ = (id: string) => document.getElementById(id)!;

/** Ids below this are server bots. */
export const FIRST_PLAYER_ID = 100;

export const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export function wormLabel(id: number): string {
  return id < FIRST_PLAYER_ID ? `bot #${id}` : `player #${id}`;
}

export class Hud {
  private frames = 0;
  private fpsTime = 0;
  private boardTime = 0;
  stake: number = CONFIG.stakeOptions[0];
  credits = 0;
  onPlay: (stake: number) => void = () => {};
  onFaucet: () => void = () => {};
  playLabel = "Play";
  faucetLabel = "Refill demo credits";
  private busy = false;

  constructor() {
    const stakes = $("stakes");
    for (const s of CONFIG.stakeOptions) {
      const b = document.createElement("button");
      b.textContent = usd(s);
      b.dataset.stake = String(s);
      b.onclick = () => {
        this.stake = s;
        this.renderLobby();
      };
      stakes.appendChild(b);
    }
    $("play").onclick = () => this.onPlay(this.stake);
    $("faucet").onclick = () => this.onFaucet();
    this.renderLobby();
  }

  setCredits(c: number) {
    this.credits = c;
    $("walletSmall").textContent = usd(c);
    this.renderLobby();
  }

  renderLobby() {
    if (this.stake > this.credits) {
      const ok = CONFIG.stakeOptions.filter((s) => s <= this.credits);
      if (ok.length) this.stake = ok[ok.length - 1];
    }
    $("credits").textContent = usd(this.credits);
    for (const b of Array.from($("stakes").querySelectorAll("button"))) {
      const s = Number((b as HTMLButtonElement).dataset.stake);
      (b as HTMLButtonElement).disabled = s > this.credits;
      b.classList.toggle("sel", s === this.stake);
    }
    const { fee, worm, scatter } = splitStake(this.stake);
    $("split").innerHTML = `${usd(this.stake)} → <b style="color:#7ee787">${usd(worm)}</b> worm · ${usd(scatter)} scattered on the map · ${usd(fee)} fee`;
    const play = $("play") as HTMLButtonElement;
    play.disabled = this.busy || this.stake > this.credits;
    play.textContent = this.playLabel;
    $("faucet").textContent = this.faucetLabel;
    $("faucet").style.display = this.faucetLabel && this.credits < CONFIG.stakeOptions[0] ? "block" : "none";
  }

  /** A stake is being placed: no second click. */
  setBusy(busy: boolean) {
    this.busy = busy;
    this.renderLobby();
  }

  /** One line under the Play button: progress, or what went wrong. */
  setNote(text: string, error = false) {
    $("note").textContent = text;
    $("note").className = error ? "error" : text ? "progress" : "";
  }

  /** Clears a progress line that has finished, but leaves errors and payouts up. */
  clearProgress() {
    if ($("note").className === "progress") this.setNote("");
  }

  setPaid(cents: number, signature: string, refund: boolean, devnet: boolean) {
    const a = document.createElement("a");
    a.href = `https://explorer.solana.com/tx/${encodeURIComponent(signature)}${devnet ? "?cluster=devnet" : ""}`;
    a.target = "_blank";
    a.rel = "noreferrer";
    a.textContent = "see it on Solana";
    $("note").replaceChildren(refund ? `Your last round was cut short, so ${usd(cents)} was returned. ` : `${usd(cents)} is in your wallet: `, a);
    $("note").className = "paid";
  }

  showLobby(show: boolean, result?: { kind: "win" | "lose"; text: string }) {
    ($("lobby") as HTMLElement).style.display = show ? "flex" : "none";
    for (const id of ["stats", "help"]) ($(id) as HTMLElement).style.display = show ? "none" : "block";
    if (result) {
      $("result").textContent = result.text;
      $("result").className = result.kind;
    }
  }

  get lobbyShown() {
    return ($("lobby") as HTMLElement).style.display !== "none";
  }

  update(me: NetWorm | undefined, worms: NetWorm[], myId: number, net: { bps: number; rtt: number }, ledger: Ledger | null, dt: number) {
    this.frames++;
    this.fpsTime += dt;
    if (this.fpsTime >= 0.5) {
      $("fps").textContent = String(Math.round(this.frames / this.fpsTime));
      $("net").textContent = (net.bps / 1000).toFixed(0);
      $("ping").textContent = String(Math.round(net.rtt));
      this.frames = 0;
      this.fpsTime = 0;
    }
    const alive = worms.filter((w) => w.alive);
    $("players").textContent = String(alive.filter((w) => w.id >= FIRST_PLAYER_ID).length);
    $("bots").textContent = String(alive.filter((w) => w.id < FIRST_PLAYER_ID).length);

    const playing = !!me?.alive;
    if (me && playing) {
      $("bal").textContent = usd(me.mass);
      $("len").textContent = String(me.segments.length);
      const h = me.segments[0];
      if (h) $("side").textContent = Math.hypot(h.x, h.y, h.z) >= MID_RADIUS ? "outer surface" : "inner surface";
    }

    // Cash-out countdown.
    const bar = $("exitbar") as HTMLElement;
    if (playing && me!.exiting) {
      const total = CONFIG.exitSeconds * CONFIG.tickRate;
      bar.style.display = "block";
      $("exitText").textContent = `Cashing out ${usd(me!.mass)} — ${Math.ceil(me!.exitLeft / CONFIG.tickRate)} s`;
      ($("exitFill") as HTMLElement).style.width = `${(1 - me!.exitLeft / total) * 100}%`;
    } else bar.style.display = "none";

    this.boardTime += dt;
    if (this.boardTime > 0.25) {
      this.boardTime = 0;
      const top = alive.sort((a, b) => b.mass - a.mass).slice(0, 8);
      $("rows").innerHTML = top
        .map((w) => {
          const cls = w.id === myId ? "me" : w.exiting ? "ex" : "";
          const tag = w.exiting ? ` ⏏ ${Math.ceil(w.exitLeft / CONFIG.tickRate)}s` : "";
          return `<div class="row ${cls}"><span>${w.id === myId ? "you" : wormLabel(w.id)}${tag}</span><span>${usd(w.mass)}</span></div>`;
        })
        .join("");
      if (ledger) $("ledger").textContent = `pot ${usd(ledger.vault)} · paid out ${usd(ledger.paidOut)} · fees ${usd(ledger.treasury)}`;
    }
  }

  feed(text: string) {
    const el = document.createElement("div");
    el.textContent = text;
    $("feed").appendChild(el);
    setTimeout(() => el.remove(), 5000);
    while ($("feed").children.length > 4) $("feed").firstChild!.remove();
  }

  setArena(n: number) {
    $("arena").textContent = n ? `arena ${n} · ` : "";
  }

  setStatus(s: string) {
    $("status").textContent = s;
    ($("status") as HTMLElement).style.display = s ? "block" : "none";
  }
}
