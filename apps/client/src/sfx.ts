const MUTE_KEY = "hollow-muted";
/** Everything goes through this, so the game stays in the background. */
const VOLUME = 0.24;
const MUSIC_VOLUME = 0.32;
/** Parts of the title track used during rounds (seconds). The track gets louder as it goes, so later parts are turned down to match. */
const SECTIONS = [
  { from: 10, to: 57, volume: 0.17 },
  { from: 60, to: 110, volume: 0.14 },
  { from: 112, to: 163, volume: 0.13 },
  { from: 165, to: 228, volume: 0.105 },
];

/** Dark placeholder sounds made in code with Web Audio, all ringing in a big stone space, plus the menu music. */
export class Sfx {
  muted = localStorage.getItem(MUTE_KEY) === "1";
  private ctx: AudioContext | null = null;
  private out!: GainNode;
  private noise!: AudioBuffer;
  private rumble: GainNode | null = null;
  private track: HTMLAudioElement | null = null;
  private starting = false;
  private playingFor: "menu" | "round" | null = null;
  private section: (typeof SECTIONS)[number] | null = null;
  private lastEat = 0;
  private streak = 0;

  constructor() {
    // Browsers only allow sound after the first click or key press.
    const unlock = () => {
      this.start();
      void this.ctx?.resume();
    };
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
  }

  private start() {
    if (this.ctx) return;
    const ctx = (this.ctx = new AudioContext());
    // Catches pile-ups (eating a whole spill at once) before they get loud.
    const limit = ctx.createDynamicsCompressor();
    this.out = ctx.createGain();
    this.out.gain.value = this.muted ? 0 : VOLUME;
    this.out.connect(limit).connect(ctx.destination);
    this.noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    // The cavern: a long echo that loses its highs as it fades.
    const echo = ctx.createBuffer(2, ctx.sampleRate * 2.4, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const e = echo.getChannelData(ch);
      let low = 0;
      for (let i = 0; i < e.length; i++) {
        const k = i / e.length;
        low += (Math.random() * 2 - 1 - low) * (0.3 * (1 - k) ** 2 + 0.02);
        e[i] = low * (1 - k) ** 2.6;
      }
    }
    const cavern = ctx.createConvolver();
    cavern.buffer = echo;
    const wet = ctx.createGain();
    wet.gain.value = 0.55;
    this.out.connect(cavern).connect(wet).connect(limit);
  }

  toggleMute() {
    this.muted = !this.muted;
    localStorage.setItem(MUTE_KEY, this.muted ? "1" : "0");
    if (this.ctx) this.out.gain.setTargetAtTime(this.muted ? 0 : VOLUME, this.ctx.currentTime, 0.03);
  }

  private get ready() {
    return this.ctx?.state === "running" && !this.muted;
  }

  private tone(type: OscillatorType, from: number, to: number, delay: number, length: number, gain: number) {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(from, t);
    o.frequency.exponentialRampToValueAtTime(to, t + length);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0008, t + length);
    o.connect(g).connect(this.out);
    o.start(t);
    o.stop(t + length + 0.02);
  }

  private burst(freq: number, length: number, gain: number) {
    const ctx = this.ctx!;
    const s = ctx.createBufferSource();
    const f = ctx.createBiquadFilter();
    const g = ctx.createGain();
    s.buffer = this.noise;
    f.type = "lowpass";
    f.frequency.setValueAtTime(freq, ctx.currentTime);
    f.frequency.exponentialRampToValueAtTime(freq / 6, ctx.currentTime + length);
    g.gain.setValueAtTime(gain, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0008, ctx.currentTime + length);
    s.connect(f).connect(g).connect(this.out);
    s.start();
    s.stop(ctx.currentTime + length);
  }

  /** A low, wet gulp; deeper and heavier than it is loud. Sinks a little further as you keep eating. */
  eat() {
    if (!this.ready) return;
    const now = performance.now();
    if (now - this.lastEat < 90) return;
    this.streak = now - this.lastEat < 700 ? Math.min(this.streak + 1, 7) : 0;
    this.lastEat = now;
    const f = 196 * 2 ** (-this.streak / 12);
    this.tone("triangle", f, f * 0.45, 0, 0.17, 0.55);
    this.tone("sine", f * 0.5, f * 0.25, 0.01, 0.2, 0.5);
    this.burst(520, 0.09, 0.22);
  }

  /** A deep rumble for as long as you boost. Call every frame. */
  boost(on: boolean) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    if (on && !this.rumble && this.ready) {
      this.rumble = ctx.createGain();
      this.rumble.gain.value = 0;
      this.rumble.connect(this.out);
      const low = ctx.createBiquadFilter();
      low.type = "lowpass";
      low.frequency.value = 230;
      low.connect(this.rumble);
      const s = ctx.createBufferSource();
      s.buffer = this.noise;
      s.loop = true;
      s.playbackRate.value = 0.5;
      const g = ctx.createGain();
      g.gain.value = 1.1;
      s.connect(g).connect(low);
      s.start();
      // Two almost-equal low notes: they beat against each other like an engine in the ground.
      for (const f of [55, 58.3]) {
        const o = ctx.createOscillator();
        o.type = "sawtooth";
        o.frequency.value = f;
        const v = ctx.createGain();
        v.gain.value = 0.34;
        o.connect(v).connect(low);
        o.start();
      }
    }
    this.rumble?.gain.setTargetAtTime(on ? 0.6 : 0, ctx.currentTime, on ? 0.1 : 0.2);
  }

  /** You killed someone: a heavy boom with a sour, tolling metal ring. */
  kill() {
    if (!this.ready) return;
    this.tone("sine", 120, 36, 0, 0.9, 0.9);
    this.burst(700, 0.5, 0.5);
    for (const [f, g] of [[146.8, 0.24], [155.6, 0.2], [220.5, 0.12], [311, 0.07]]) this.tone("triangle", f, f * 0.985, 0.05, 1.5, g);
  }

  /** You died: everything slides down into the dark. */
  death() {
    if (!this.ready) return;
    this.burst(480, 1.1, 0.5);
    this.tone("sawtooth", 130, 31, 0, 1.6, 0.22);
    this.tone("sawtooth", 138, 29, 0, 1.6, 0.18);
    this.tone("sine", 82, 30, 0.1, 1.7, 0.7);
  }

  /** Cashed out: a slow, grave minor chord, like a bell under a church. */
  victory() {
    if (!this.ready) return;
    this.tone("sine", 73.4, 73.4, 0, 2.8, 0.6);
    [146.8, 174.6, 220, 293.7].forEach((f, i) => this.tone("triangle", f, f, i * 0.2, 2.6 - i * 0.2, 0.3 - i * 0.04));
  }

  /**
   * The title track: from the top in the lobby, and in a round one section of it after another, in
   * random order and quieter, so the game's own sounds stay on top. Call every frame.
   */
  music(where: "menu" | "round", dt: number) {
    if (!this.ctx) return; // nothing may play before the first click or key press
    if (!this.track) {
      this.track = new Audio("/ui/menu.m4a");
      this.track.loop = true;
      this.track.volume = 0;
    }
    const t = this.track;
    const part = this.section;
    // Time to move on: the scene changed, or this section is about to end.
    const leave = where !== this.playingFor || (where === "round" && !!part && t.currentTime > part.to - 2.5);
    if (leave && (t.volume < 0.01 || t.paused)) {
      this.playingFor = where;
      const others = SECTIONS.filter((s) => s !== part);
      this.section = where === "round" ? others[Math.floor(Math.random() * others.length)] : null;
      t.currentTime = this.section?.from ?? 0;
    }
    const level = where === "menu" ? MUSIC_VOLUME : (this.section?.volume ?? 0);
    const want = leave || this.muted ? 0 : level;
    if (want && t.paused && !this.starting) {
      this.starting = true;
      t.play().catch(() => {}).finally(() => (this.starting = false));
    }
    t.volume = Math.max(0, Math.min(1, t.volume + (want - t.volume) * (1 - Math.exp(-dt * (want ? 1.2 : 3)))));
    if (this.muted && t.volume < 0.004 && !t.paused) t.pause();
  }
}
