import { CONFIG, MID_RADIUS, splitStake, type BoardRow, type Ledger, type NetWorm } from "@worm/sim";

const $ = (id: string) => document.getElementById(id)!;

/** Ids below this are server bots. */
export const FIRST_PLAYER_ID = 100;

export const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;

let names: Record<number, string> = {};
export const setNames = (n: Record<number, string>) => (names = n);

export function wormLabel(id: number): string {
  return id < FIRST_PLAYER_ID ? `bot #${id}` : (names[id] ?? `player #${id}`);
}

const el = (tag: string, cls: string, text = "") => {
  const e = document.createElement(tag);
  e.className = cls;
  e.textContent = text;
  return e;
};

export interface Win {
  payout: number;
  stake: number;
  seconds: number;
  kills: number;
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
    $("split").innerHTML = `${usd(this.stake)} → <b style="color:#7ee787">${usd(worm)}</b> worm · ${usd(scatter)} scattered on the map${fee ? ` · ${usd(fee)} fee` : ""}`;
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
    for (const id of ["note", "winNote"]) {
      $(id).textContent = text;
      $(id).className = error ? "error" : text ? "progress" : "";
    }
  }

  /** Clears a progress line that has finished, but leaves errors and payouts up. */
  clearProgress() {
    if ($("note").className === "progress") this.setNote("");
  }

  setPaid(cents: number, signature: string, refund: boolean, devnet: boolean) {
    for (const id of ["note", "winNote"]) {
      const a = document.createElement("a");
      a.href = `https://explorer.solana.com/tx/${encodeURIComponent(signature)}${devnet ? "?cluster=devnet" : ""}`;
      a.target = "_blank";
      a.rel = "noreferrer";
      a.textContent = "see it on Solana";
      $(id).replaceChildren(refund ? `Your last round was cut short, so ${usd(cents)} was returned. ` : `${usd(cents)} is in your wallet: `, a);
      $(id).className = "paid";
    }
  }

  /** The payoff: shown right after a cash-out, until they play again. */
  showVictory(w: Win) {
    $("winAmount").textContent = usd(w.payout);
    const gain = w.payout - w.stake;
    $("winGain").textContent = `${gain >= 0 ? "+" : "−"}${usd(Math.abs(gain))}`;
    $("winGain").className = gain >= 0 ? "up" : "down";
    $("winTime").textContent = `${Math.floor(w.seconds / 60)}:${String(Math.floor(w.seconds % 60)).padStart(2, "0")}`;
    $("winKills").textContent = String(w.kills);
    const coins = $("coins");
    coins.replaceChildren();
    for (let i = 0; i < 36; i++) {
      const c = el("i", "");
      c.style.cssText = `left:${Math.random() * 100}%;animation-delay:${Math.random() * 1.2}s;animation-duration:${2 + Math.random() * 1.6}s`;
      coins.append(c);
    }
    $("result").textContent = "";
    $("lobby").style.visibility = "hidden";
    $("victory").style.display = "flex";
    $("again").focus();
  }

  hideVictory() {
    $("victory").style.display = "none";
    $("lobby").style.visibility = "visible";
  }

  get victoryShown() {
    return $("victory").style.display === "flex";
  }

  /** Best cash-outs in this mode, beside the lobby card. */
  setBoard(rows: BoardRow[]) {
    const body = $("payoutRows");
    body.replaceChildren();
    $("payoutEmpty").style.display = rows.length ? "none" : "block";
    $("payoutTable").style.display = rows.length ? "table" : "none";
    rows.forEach((r, i) => {
      const tr = el("tr", r.you ? "me" : r.bot ? "bot" : "");
      for (const t of [String(i + 1), r.you ? "you" : r.name, usd(r.best), usd(r.total), String(r.kills)]) tr.append(el("td", "", t));
      body.append(tr);
    });
  }

  showLobby(show: boolean, result?: { kind: "win" | "lose"; text: string }) {
    $("board").style.display = show ? "none" : "block";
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
      if (ledger) $("ledger").textContent = `pot ${usd(ledger.vault)} · paid out ${usd(ledger.paidOut)}`;
    }
  }

  private addToFeed(row: HTMLElement) {
    const feed = $("feed");
    feed.append(row);
    setTimeout(() => row.remove(), 6000);
    while (feed.children.length > 5) feed.firstChild!.remove();
  }

  feed(text: string) {
    this.addToFeed(el("div", "", text));
  }

  /** Who killed whom, at the top of the screen. Your own kills and death stand out. */
  killFeed(victimId: number, killerId: number, cents: number, myId: number) {
    const name = (id: number) => (id === myId ? "You" : wormLabel(id));
    const row = el("div", killerId === myId ? "mykill" : victimId === myId ? "mydeath" : "");
    if (killerId) row.append(el("b", "", name(killerId)), " killed ", el("b", "", victimId === myId ? "you" : name(victimId)));
    else row.append(el("b", "", name(victimId)), " died");
    row.append(el("span", "dim", ` ${usd(cents)} spilled`));
    this.addToFeed(row);
    if (killerId === myId) this.banner(`You killed ${wormLabel(victimId)}`, `${usd(cents)} spilled. Go eat it.`);
  }

  private bannerTimer: ReturnType<typeof setTimeout> | undefined;
  private banner(title: string, sub: string) {
    const b = $("banner");
    b.replaceChildren(el("div", "t", title), el("div", "", sub));
    b.classList.remove("on");
    void b.offsetWidth; // restart the animation
    b.classList.add("on");
    clearTimeout(this.bannerTimer);
    this.bannerTimer = setTimeout(() => b.classList.remove("on"), 2400);
  }

  setArena(n: number) {
    $("arena").textContent = n ? `arena ${n} · ` : "";
  }

  setStatus(s: string) {
    $("status").textContent = s;
    ($("status") as HTMLElement).style.display = s ? "block" : "none";
  }
}
