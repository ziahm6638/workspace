// One open document: the Loro document in this browser, the socket to the app
// server, and who else is here. See app/server/docs/rooms.ts for what travels
// on the socket.
//
// Edits are applied here first and sent after. While the socket is down they
// simply stay here; on reconnect both sides exchange what the other lacks.

import { LoroDoc, VersionVector } from "loro-crdt";
import { CursorEphemeralStore } from "loro-prosemirror";
import type { Role } from "./api";

export interface PersonHere {
  conn: number;
  peer: string | null;
  handle: string;
  name: string;
  colour: string;
  role: Role;
}

export interface LiveState {
  /** False until the document has arrived from the server once. */
  loaded: boolean;
  /** saved: the server has everything. syncing: it is on its way. offline: no connection, edits are kept here. */
  sync: "saved" | "syncing" | "offline";
  role: Role;
  title: string;
  people: PersonHere[];
  /** Set when the document can no longer be used here. */
  ended: "gone" | "signed-out" | null;
}

const ACK_WAIT = 10_000;

// Versions travel as base64 inside JSON. Written out by hand because not every browser has the built-in yet.
function toBase64(bytes: Uint8Array) {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0));

function frame(type: number, body: Uint8Array, seq?: number): Uint8Array<ArrayBuffer> {
  const head = seq === undefined ? 1 : 5;
  const out = new Uint8Array(body.length + head);
  out[0] = type;
  if (seq !== undefined) new DataView(out.buffer).setUint32(1, seq);
  out.set(body, head);
  return out;
}

export class LiveDoc {
  readonly doc = new LoroDoc();
  readonly presence: CursorEphemeralStore;
  state: LiveState = { loaded: false, sync: "syncing", role: "view", title: "", people: [], ended: null };

  private ws: WebSocket | null = null;
  private ready = false;
  private seq = 0;
  private acked = 0;
  private attempts = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private watchdog: ReturnType<typeof setTimeout> | undefined;
  private listeners = new Set<() => void>();
  private stops: (() => void)[] = [];
  private closed = false;

  constructor(readonly id: string) {
    this.presence = new CursorEphemeralStore(this.doc.peerIdStr);
    this.stops.push(
      this.doc.subscribeLocalUpdates((update) => {
        this.seq++;
        if (this.ready) this.sendUpdate(update);
        this.refresh();
      }),
      this.presence.subscribeLocalUpdates((bytes) => {
        if (this.ready) this.ws?.send(frame(1, bytes));
      }),
    );
    const online = () => this.connect();
    const offline = () => this.ws?.close();
    addEventListener("online", online);
    addEventListener("offline", offline);
    this.stops.push(() => {
      removeEventListener("online", online);
      removeEventListener("offline", offline);
    });
    this.connect();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  getState = () => this.state;

  /** True while this browser holds edits the server has not confirmed. */
  get unsaved() {
    return this.acked < this.seq;
  }

  person(peer: string): PersonHere | undefined {
    return this.state.people.find((p) => p.peer === peer);
  }

  destroy() {
    this.closed = true;
    clearTimeout(this.retry);
    clearTimeout(this.watchdog);
    for (const stop of this.stops) stop();
    this.ws?.close();
    this.presence.destroy();
    this.listeners.clear();
  }

  private set(change: Partial<LiveState>) {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  private refresh() {
    const sync = !this.ready ? (this.state.loaded ? "offline" : "syncing") : this.unsaved ? "syncing" : "saved";
    if (sync !== this.state.sync) this.set({ sync });
  }

  private sendUpdate(update: Uint8Array) {
    this.ws?.send(frame(0, update, this.seq));
    // A socket can die without saying so. No answer in time means: start over.
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => this.unsaved && this.ws?.close(), ACK_WAIT);
  }

  /** Sends everything the server's version lacks, as one update. */
  private catchUp(serverVersion: string) {
    const theirs = VersionVector.decode(fromBase64(serverVersion));
    if (this.doc.version().compare(theirs) === 0) {
      this.acked = this.seq;
      return;
    }
    this.seq++;
    this.sendUpdate(this.doc.export({ mode: "update", from: theirs }));
  }

  private connect() {
    if (this.closed || this.state.ended || this.ws) return;
    clearTimeout(this.retry);
    // The browser says there is no network. It says so again when there is one.
    if (!navigator.onLine) return;
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${scheme}://${location.host}/api/docs/${encodeURIComponent(this.id)}/socket`);
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    ws.onopen = () => ws.send(JSON.stringify({ t: "hello", peer: this.doc.peerIdStr, version: toBase64(this.doc.version().encode()) }));
    ws.onmessage = (event) => {
      if (ws !== this.ws) return;
      if (typeof event.data !== "string") {
        const bytes = new Uint8Array(event.data as ArrayBuffer);
        if (bytes[0] === 0) this.doc.import(bytes.subarray(1));
        else if (bytes[0] === 1) this.presence.apply(bytes.subarray(1));
        return;
      }
      const m = JSON.parse(event.data) as Record<string, unknown>;
      switch (m.t) {
        case "ready":
          this.ready = true;
          this.attempts = 0;
          this.catchUp(m.version as string);
          this.set({ loaded: true, role: m.role as Role, title: m.title as string });
          this.refresh();
          break;
        case "ack":
          this.acked = Math.max(this.acked, m.seq as number);
          this.refresh();
          break;
        case "resync":
          this.catchUp(m.version as string);
          break;
        case "refused":
          // The server did not take the edit. Count it as handled so the page does not wait for it for ever.
          this.acked = Math.max(this.acked, m.seq as number);
          this.refresh();
          break;
        case "people": {
          const people = m.people as PersonHere[];
          const here = new Set(people.map((p) => p.peer));
          for (const key of this.presence.keys()) if (!here.has(key)) this.presence.delete(key);
          // Whoever just arrived has not seen where this cursor is.
          const mine = this.presence.encode(this.doc.peerIdStr);
          if (this.ready && mine.length) ws.send(frame(1, mine));
          this.set({ people });
          break;
        }
        case "title":
          this.set({ title: m.title as string });
          break;
        case "role":
          this.set({ role: m.role as Role });
          break;
        case "gone":
        case "signed-out":
          this.set({ ended: m.t });
          break;
      }
    };
    ws.onclose = () => {
      if (ws !== this.ws) return;
      this.ws = null;
      this.ready = false;
      clearTimeout(this.watchdog);
      if (this.closed || this.state.ended) return;
      this.set({ people: [] });
      this.refresh();
      this.retry = setTimeout(() => this.connect(), Math.min(500 * 2 ** this.attempts++, 5000));
    };
  }
}
