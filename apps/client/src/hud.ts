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

/** How a round ended: cashed out (`killer` undefined) or dead. */
export interface RoundEnd {
  won: boolean;
  cents: number;
  text: string;
  stake: number;
  seconds: number;
  kills: number;
}

const ICONS = {
  coin: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M15 8H11a2 2 0 0 0 0 4h2a2 2 0 0 1 0 4H9M12 6v2M12 16v2",
  skull: "M5 16C-1 11 3 2 12 2S25 11 19 16L17 17V21H7V17ZM8 10a1.5 1.5 0 1 0 .01 0M16 10a1.5 1.5 0 1 0 .01 0M10 19v2m4-2v2",
};
function icon(name: keyof typeof ICONS) {
  const t = document.createElement("template");
  t.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;
  return t.content.firstChild!;
}

const isBot = (w: NetWorm) => w.id < FIRST_PLAYER_ID;
const isInner = (w: NetWorm) => !!w.segments[0] && Math.hypot(w.segments[0].x, w.segments[0].y, w.segments[0].z) < MID_RADIUS;
const sideName = (w: NetWorm) => (isInner(w) ? "Inner" : "Outer");
const secondsLeft = (w: NetWorm) => Math.ceil(w.exitLeft / CONFIG.tickRate);
export const wormColor = (w: NetWorm) => `hsl(${Math.round(w.hue * 360)} 100% 72%)`;

/** The design's coloured dot: filled on the outer surface, a ring on the inner, a gold diamond when cashing out. */
function dot(w: NetWorm) {
  const d = el("i", `dot${isInner(w) ? " inner" : ""}${w.exiting ? " marked" : ""}`);
  d.style.color = wormColor(w);
  return d;
}

export class Hud {
  /** The last cash-out time seen, and when it last changed: it stands still while you're coiled up. */
  private exitWas = -1;
  private exitMoved = 0;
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
  private who: "all" | "players" | "bots" = "all";
  /** Your place and length, kept for the end-of-round screen. */
  private lastRank = "";
  private lastLength = 0;
  private lastSide = "Outer";
  private arenaName = "";

  constructor() {
    const stakes = $("stakes");
    for (const s of CONFIG.stakeOptions) {
      const b = document.createElement("button");
      b.className = "panel";
      b.append(el("i", ""), el("b", "", usd(s)));
      b.dataset.stake = String(s);
      b.onclick = () => {
        this.stake = s;
        this.renderLobby();
      };
      stakes.appendChild(b);
    }
    $("play").onclick = () => this.onPlay(this.stake);
    $("faucet").onclick = () => this.onFaucet();
    $("openStandings").onclick = () => this.toggleStandings();
    $("closeStandings").onclick = () => this.toggleStandings(false);
    for (const b of this.tabs()) b.onclick = () => ((this.who = b.dataset.who as typeof this.who), (this.boardTime = 1));
    this.renderLobby();
  }

  setCredits(c: number) {
    this.credits = c;
    $("walletSmall").textContent = usd(c);
    $("winWallet").textContent = usd(c);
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
      b.setAttribute("aria-pressed", String(s === this.stake));
    }
    const { fee, worm, scatter } = splitStake(this.stake);
    $("split").innerHTML = `You start with <b>${usd(worm)}</b>. The other ${usd(scatter)} is scattered on the map${fee ? `, after a ${usd(fee)} fee` : ""}.`;
    const play = $("play") as HTMLButtonElement;
    play.disabled = this.busy || this.stake > this.credits;
    $("playLabel").textContent = this.playLabel;
    $("faucet").textContent = this.faucetLabel;
    $("faucet").style.display = this.faucetLabel && this.credits < CONFIG.stakeOptions[0] ? "flex" : "none";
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

  /** Victory or defeat: shown when a round ends, until they play again or go to the lobby. */
  showEnd(w: RoundEnd) {
    this.toggleStandings(false);
    $("victory").classList.toggle("loss", !w.won);
    $("winTitle").textContent = w.won ? "Victory" : "Defeat";
    $("winWhere").textContent = `Arena ${this.arenaName}  /  ${this.lastSide} surface`;
    $("winText").textContent = w.text;
    $("winLabel").textContent = w.won ? "Cashed out" : "Cash lost";
    $("winAmount").textContent = usd(w.cents);
    const gain = w.cents - w.stake;
    $("winGain").textContent = w.won ? `${gain >= 0 ? "+" : "−"}${usd(Math.abs(gain))} vs. your ${usd(w.stake)} stake` : "";
    $("winRank").textContent = this.lastRank;
    $("winLen").textContent = `${this.lastLength} seg`;
    $("winTime").textContent = `${Math.floor(w.seconds / 60)}:${String(Math.floor(w.seconds % 60)).padStart(2, "0")}`;
    $("winKills").textContent = String(w.kills);
    $("winWallet").textContent = usd(this.credits);
    const coins = $("coins");
    coins.replaceChildren();
    for (let i = 0; w.won && i < 36; i++) {
      const c = el("i", "");
      c.style.cssText = `left:${Math.random() * 100}%;animation-delay:${Math.random() * 1.2}s;animation-duration:${2 + Math.random() * 1.6}s`;
      coins.append(c);
    }
    $("result").textContent = "";
    $("lobby").style.visibility = "hidden";
    $("victory").style.display = "grid";
    $("again").focus();
  }

  hideVictory() {
    $("victory").style.display = "none";
    $("lobby").style.visibility = "visible";
  }

  get victoryShown() {
    return $("victory").style.display === "grid";
  }

  private tabs() {
    return Array.from(document.querySelectorAll<HTMLButtonElement>(".tabs button"));
  }

  /** Everyone in the arena, over the running game. */
  toggleStandings(show = $("standings").hidden) {
    $("standings").hidden = !show;
    this.boardTime = 1; // fill it on the next frame
    if (!show) (document.activeElement as HTMLElement | null)?.blur(); // so Space boosts instead of pressing a button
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
    ($("lobby") as HTMLElement).style.display = show ? "flex" : "none";
    document.body.classList.toggle("inlobby", show);
    if (result) {
      $("result").textContent = result.text;
      $("result").className = result.kind;
    }
  }

  get lobbyShown() {
    return ($("lobby") as HTMLElement).style.display !== "none";
  }

  update(me: NetWorm | undefined, worms: NetWorm[], myId: number, net: { bps: number; up: number; rtt: number }, ledger: Ledger | null, dt: number) {
    this.frames++;
    this.fpsTime += dt;
    if (this.fpsTime >= 0.5) {
      $("fps").textContent = String(Math.round(this.frames / this.fpsTime));
      $("net").textContent = (net.bps / 1000).toFixed(0);
      $("netUp").textContent = (net.up / 1000).toFixed(1);
      $("ping").textContent = String(Math.round(net.rtt));
      this.frames = 0;
      this.fpsTime = 0;
    }
    const alive = worms.filter((w) => w.alive);
    $("players").textContent = String(alive.filter((w) => w.id >= FIRST_PLAYER_ID).length);
    $("bots").textContent = String(alive.filter((w) => w.id < FIRST_PLAYER_ID).length);

    const playing = !!me?.alive;
    if (me && playing) {
      $("bal").textContent = $("tagCash").textContent = usd(me.mass);
      this.lastLength = me.segments.length;
      $("len").textContent = String(this.lastLength);
      this.lastSide = sideName(me);
      $("side").textContent = this.lastSide;
    }

    // Cash-outs: your own countdown, and the richest other one, to go and hunt.
    const bar = $("exitbar") as HTMLElement;
    if (playing && me!.exiting) {
      const total = CONFIG.exitSeconds * CONFIG.tickRate;
      bar.style.display = "block";
      // The server stops the clock while you hide in a ring of your own body.
      if (me!.exitLeft !== this.exitWas) this.exitMoved = performance.now();
      this.exitWas = me!.exitLeft;
      const stuck = performance.now() - this.exitMoved > 500;
      $("exitText").textContent = stuck ? "Clock stopped: uncoil and keep moving" : `Cashing out ${usd(me!.mass)}`;
      $("exitLeft").textContent = `${secondsLeft(me!)}s`;
      ($("exitFill") as HTMLElement).style.width = `${(1 - me!.exitLeft / total) * 100}%`;
    } else bar.style.display = "none";

    this.boardTime += dt;
    if (this.boardTime > 0.25) {
      this.boardTime = 0;
      const all = alive.sort((a, b) => b.mass - a.mass);
      const place = all.findIndex((w) => w.id === myId);
      if (playing && place >= 0) this.lastRank = `${place + 1} / ${all.length}`;
      const name = (w: NetWorm) => (w.id === myId ? "You" : wormLabel(w.id));

      const prey = all.find((w) => w.exiting && w.id !== myId);
      $("hunt").hidden = !prey;
      if (prey) {
        $("huntText").textContent = `${name(prey)} is cashing out ${usd(prey.mass)} · ${sideName(prey)}`;
        $("huntLeft").textContent = `${secondsLeft(prey)}s`;
      }

      $("ten").replaceChildren(
        ...all.slice(0, 10).map((w, i) => {
          const row = el("div", `item${w.id === myId ? " me" : ""}`);
          row.append(el("span", "rank", String(i + 1).padStart(2, "0")), dot(w), name(w));
          if (w.exiting) {
            const c = el("span", "gold");
            c.append(icon("coin"));
            row.append(c);
          }
          row.append(el("span", "money", usd(w.mass)));
          return row;
        }),
      );

      if (!$("standings").hidden) {
        const count = { all: all.length, players: all.filter((w) => !isBot(w)).length, bots: all.filter(isBot).length };
        for (const b of this.tabs()) {
          const k = b.dataset.who as keyof typeof count;
          b.textContent = `${k} ${count[k]}`;
          b.classList.toggle("active", k === this.who);
        }
        $("everyone").replaceChildren(
          ...all.flatMap((w, i) => {
            if ((this.who === "bots") !== isBot(w) && this.who !== "all") return [];
            const row = el("div", `full${w.id === myId ? " me" : ""}`);
            const worm = el("span", "");
            worm.append(dot(w), name(w));
            row.append(
              el("span", "rank", String(i + 1)),
              worm,
              el("span", "", sideName(w)),
              w.exiting ? el("span", "gold", `Cashing out ${secondsLeft(w)}s`) : el("span", "", isBot(w) ? "Bot" : "Player"),
              el("span", "money", usd(w.mass)),
            );
            return [row];
          }),
        );
      }
      if (ledger) $("pool").textContent = usd(ledger.vault);
    }
  }

  /** The little label over your own worm. Null hides it. */
  tag(at: { x: number; y: number } | null) {
    const t = $("tag");
    t.style.display = at ? "block" : "none";
    if (at) t.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px) translate(-50%, -100%)`;
  }

  private addToFeed(kind: "coin" | "skull" | null, tone: string, ...parts: (string | Node)[]) {
    const row = el("div", `alert ${tone}`);
    const text = el("span", "");
    text.append(...parts);
    if (kind) row.append(icon(kind));
    row.append(text);
    const feed = $("feed");
    feed.append(row);
    setTimeout(() => row.remove(), 6000);
    while (feed.children.length > 3) feed.firstChild!.remove();
  }

  feed(text: string, coin = false) {
    this.addToFeed(coin ? "coin" : null, coin ? "gold" : "cyan", text);
  }

  /** Who killed whom, at the top of the screen. Your own kills stand out. */
  killFeed(victimId: number, killerId: number, cents: number, myId: number) {
    const name = (id: number) => (id === myId ? "You" : wormLabel(id));
    const what = killerId ? `${name(killerId)} killed ${victimId === myId ? "you" : name(victimId)}` : `${name(victimId)} died`;
    this.addToFeed("skull", killerId === myId ? "cyan" : "red", `${what} · `, el("span", "money", usd(cents)), " spilled");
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
    this.arenaName = String(n || 1);
    $("arena").textContent = this.arenaName.padStart(2, "0");
  }

  setStatus(s: string) {
    $("status").textContent = s;
    ($("status") as HTMLElement).style.display = s ? "block" : "none";
  }
}
