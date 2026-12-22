import {
  decodeServerMessage,
  MSG_ACCOUNT,
  MSG_INIT,
  MSG_PONG,
  MSG_SNAPSHOT,
  type AccountMessage,
  type ChainNotice,
  type ClientMessage,
  type InitMessage,
  type LobbyNotice,
  type SnapshotMessage,
} from "@worm/sim";

/** WebSocket to the game server. Binary in (snapshots), JSON out (inputs). */
export class Connection {
  onInit: (m: InitMessage) => void = () => {};
  onSnapshot: (m: SnapshotMessage) => void = () => {};
  onStatus: (s: "connecting" | "open" | "closed" | "full" | "off") => void = () => {};
  onAccount: (m: AccountMessage) => void = () => {};
  onNotice: (m: ChainNotice | LobbyNotice) => void = () => {};
  /** Smoothed round-trip time in ms (from ping/pong). */
  rtt = 80;

  private ws: WebSocket | null = null;
  private pinger: ReturnType<typeof setInterval> | undefined;
  /** Bytes received in the last second, for the HUD. */
  bytesPerSec = 0;
  sentPerSec = 0;
  private sentWindow = 0;
  private bytesWindow = 0;
  private windowStart = performance.now();

  constructor(private url: string) {
    this.connect();
  }

  /** Leaves the current server (or mode) and joins another. */
  open(url: string) {
    this.url = url;
    const old = this.ws;
    this.ws = null;
    old?.close();
    this.connect();
  }

  private connect() {
    this.onStatus("connecting");
    const ws = (this.ws = new WebSocket(this.url));
    ws.binaryType = "arraybuffer";
    ws.onopen = () => ws === this.ws && this.onStatus("open");
    clearInterval(this.pinger);
    this.pinger = setInterval(() => this.send({ t: "ping", c: performance.now() }), 1000);
    ws.onclose = (e) => {
      if (ws !== this.ws) return; // we moved on
      const full = e.code === 1013; // every arena is full: ask again, but less often
      const off = e.code === 4004; // the server doesn't have this mode switched on
      this.onStatus(full ? "full" : off ? "off" : "closed");
      setTimeout(() => ws === this.ws && this.connect(), full ? 5000 : off ? 15_000 : 1000);
    };
    ws.onmessage = (e) => {
      if (ws !== this.ws) return;
      if (typeof e.data === "string") return this.onNotice(JSON.parse(e.data));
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
      this.sentPerSec = (this.sentWindow * 1000) / (now - this.windowStart);
      this.bytesWindow = this.sentWindow = 0;
      this.windowStart = now;
    }
  }

  send(msg: ClientMessage) {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    const text = JSON.stringify(msg);
    this.sentWindow += text.length;
    this.ws.send(text);
  }
}

export function defaultServerUrl(): string {
  const fromEnv = import.meta.env.VITE_SERVER_URL as string | undefined;
  if (fromEnv) return fromEnv;
  const proto = location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${location.hostname}:8080`;
}
