import {
  decodeServerMessage,
  MSG_ACCOUNT,
  MSG_INIT,
  MSG_PONG,
  MSG_SNAPSHOT,
  type AccountMessage,
  type ClientMessage,
  type InitMessage,
  type SnapshotMessage,
} from "@worm/sim";

/** WebSocket to the game server. Binary in (snapshots), JSON out (inputs). */
export class Connection {
  onInit: (m: InitMessage) => void = () => {};
  onSnapshot: (m: SnapshotMessage) => void = () => {};
  onStatus: (s: "connecting" | "open" | "closed" | "full") => void = () => {};
  onAccount: (m: AccountMessage) => void = () => {};
  /** Smoothed round-trip time in ms (from ping/pong). */
  rtt = 80;

  private ws!: WebSocket;
  private pinger: ReturnType<typeof setInterval> | undefined;
  /** Bytes received in the last second, for the HUD. */
  bytesPerSec = 0;
  private bytesWindow = 0;
  private windowStart = performance.now();

  constructor(private url: string) {
    this.connect();
  }

  private connect() {
    this.onStatus("connecting");
    this.ws = new WebSocket(this.url);
    this.ws.binaryType = "arraybuffer";
    this.ws.onopen = () => this.onStatus("open");
    clearInterval(this.pinger);
    this.pinger = setInterval(() => this.send({ t: "ping", c: performance.now() }), 1000);
    this.ws.onclose = (e) => {
      const full = e.code === 1013; // every arena is full: ask again, but less often
      this.onStatus(full ? "full" : "closed");
      setTimeout(() => this.connect(), full ? 5000 : 1000); // auto-reconnect (dev server restarts)
    };
    this.ws.onmessage = (e) => {
      if (!(e.data instanceof ArrayBuffer)) return;
      this.countBytes(e.data.byteLength);
      const msg = decodeServerMessage(e.data);
      if (msg.type === MSG_INIT) this.onInit(msg);
      else if (msg.type === MSG_SNAPSHOT) this.onSnapshot(msg);
      else if (msg.type === MSG_ACCOUNT) this.onAccount(msg);
      else if (msg.type === MSG_PONG) {
        const sample = performance.now() - msg.c;
        this.rtt = this.rtt * 0.8 + sample * 0.2;
      }
    };
  }

  private countBytes(n: number) {
    this.bytesWindow += n;
    const now = performance.now();
    if (now - this.windowStart >= 1000) {
      this.bytesPerSec = (this.bytesWindow * 1000) / (now - this.windowStart);
      this.bytesWindow = 0;
      this.windowStart = now;
    }
  }

  send(msg: ClientMessage) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }
}

export function defaultServerUrl(): string {
  const fromEnv = import.meta.env.VITE_SERVER_URL as string | undefined;
  if (fromEnv) return fromEnv;
  const proto = location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${location.hostname}:8080`;
}
