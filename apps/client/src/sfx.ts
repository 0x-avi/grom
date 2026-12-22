const MUTE_KEY = "hollow-muted";
/** Everything goes through this, so the game stays in the background. */
const VOLUME = 0.22;

/** Placeholder sounds, made in code with Web Audio (no files). Swap the bodies out for real samples later. */
export class Sfx {
  muted = localStorage.getItem(MUTE_KEY) === "1";
  private ctx: AudioContext | null = null;
  private out!: GainNode;
  private noise!: AudioBuffer;
  private wind: GainNode | null = null;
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

  /** A soft blip that climbs while you keep eating. */
  eat() {
    if (!this.ready) return;
    const now = performance.now();
    if (now - this.lastEat < 70) return;
    this.streak = now - this.lastEat < 600 ? Math.min(this.streak + 1, 12) : 0;
    this.lastEat = now;
    const f = 420 * 2 ** (this.streak / 12);
    this.tone("sine", f, f * 1.5, 0, 0.09, 0.35);
  }

  /** Rushing air for as long as you boost. Call every frame. */
  boost(on: boolean) {
    if (!this.ctx) return;
    if (on && !this.wind && this.ready) {
      const s = this.ctx.createBufferSource();
      const f = this.ctx.createBiquadFilter();
      this.wind = this.ctx.createGain();
      s.buffer = this.noise;
      s.loop = true;
      f.type = "bandpass";
      f.frequency.value = 520;
      f.Q.value = 0.8;
      this.wind.gain.value = 0;
      s.connect(f).connect(this.wind).connect(this.out);
      s.start();
    }
    this.wind?.gain.setTargetAtTime(on ? 0.3 : 0, this.ctx.currentTime, on ? 0.06 : 0.12);
  }

  /** You killed someone. */
  kill() {
    if (!this.ready) return;
    this.burst(1400, 0.22, 0.45);
    this.tone("triangle", 330, 660, 0.03, 0.14, 0.4);
    this.tone("triangle", 495, 990, 0.12, 0.2, 0.35);
  }

  death() {
    if (!this.ready) return;
    this.burst(900, 0.45, 0.5);
    this.tone("sawtooth", 240, 55, 0, 0.55, 0.25);
  }

  victory() {
    if (!this.ready) return;
    [523, 659, 784, 1047].forEach((f, i) => this.tone("triangle", f, f, i * 0.11, 0.35, 0.35));
  }
}
