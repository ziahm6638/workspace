// The chat page's state: the list of conversations, kept current by the server's
// event stream, and the messages of each conversation that has been opened.

import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { api, ApiError, type InviteRow, type Item, type Person, type RoomRow, type SyncOut } from "./api";

export interface Timeline {
  /** Everything loaded so far, oldest first, including edits, reactions and deletions. */
  items: Item[];
  /** Token for the page before the oldest item; null at the start of the conversation; undefined before the first page. */
  prev: string | null | undefined;
  loading: boolean;
  error: string | null;
}

export interface Reader {
  id: string;
  name: string;
  eventId: string;
}

interface State {
  /** "live" once the first list has arrived; "waiting" while the stream is being re-opened. */
  status: "connecting" | "live" | "waiting";
  error: string | null;
  me: Person | null;
  server: string;
  rooms: Record<string, RoomRow>;
  invites: InviteRow[];
  timelines: Record<string, Timeline>;
  typing: Record<string, string[]>;
  readers: Record<string, Reader[]>;
}

type Ready = SyncOut & { me: Person; server: string; resumed: boolean };
type Action =
  | { type: "ready"; data: Ready }
  | { type: "sync"; data: SyncOut }
  | { type: "status"; status: State["status"]; error?: string | null }
  | { type: "loading"; roomId: string }
  | { type: "page"; roomId: string; items: Item[]; prev: string | null; older: boolean }
  | { type: "failed"; roomId: string; error: string }
  | { type: "local"; roomId: string; item: Item }
  | { type: "seen"; roomId: string }
  | { type: "forget"; roomId: string };

const initial: State = { status: "connecting", error: null, me: null, server: "", rooms: {}, invites: [], timelines: {}, typing: {}, readers: {} };
const empty: Timeline = { items: [], prev: undefined, loading: false, error: null };

/** Adds items that are not there yet, keeping what is there in place. */
function append(items: Item[], more: Item[]): Item[] {
  const have = new Set(items.map((item) => item.id));
  const fresh = more.filter((item) => !have.has(item.id));
  return fresh.length ? [...items, ...fresh] : items;
}

function applySync(state: State, data: SyncOut, replaceRooms: boolean): State {
  const rooms = replaceRooms ? {} : { ...state.rooms };
  for (const row of data.rooms) {
    const before = state.rooms[row.id];
    // After a reconnect the server only knows what happened since, so keep the preview it cannot rebuild.
    rooms[row.id] = replaceRooms && before && !row.last ? { ...row, last: before.last, ts: Math.max(row.ts, before.ts) } : row;
  }
  const timelines = { ...state.timelines };
  const typing = { ...state.typing };
  const readers = { ...state.readers };
  for (const id of data.removed) {
    delete rooms[id];
    delete timelines[id];
  }
  for (const { roomId, items, gap } of data.timelines) {
    const timeline = timelines[roomId];
    if (!timeline) continue; // Not opened yet. Its messages are fetched when it is.
    // A gap means messages were skipped. Drop what is loaded so the page fetches it again.
    if (gap && timeline.prev !== undefined) delete timelines[roomId];
    else timelines[roomId] = { ...timeline, items: append(timeline.items, items) };
  }
  for (const { roomId, names } of data.typing) typing[roomId] = names;
  for (const { roomId, readers: list } of data.receipts) readers[roomId] = list;
  return { ...state, rooms, timelines, typing, readers, invites: data.invites ?? state.invites };
}

function reduce(state: State, action: Action): State {
  switch (action.type) {
    case "ready": {
      // A list that does not continue from the last one may have missed messages, so loaded conversations start again.
      const base = action.data.resumed ? state : { ...state, timelines: {}, typing: {}, readers: {} };
      return { ...applySync(base, action.data, true), status: "live", error: null, me: action.data.me, server: action.data.server };
    }
    case "sync":
      return applySync(state, action.data, false);
    case "status":
      return { ...state, status: action.status, error: action.error === undefined ? state.error : action.error };
    case "loading": {
      const timeline = state.timelines[action.roomId] ?? empty;
      return { ...state, timelines: { ...state.timelines, [action.roomId]: { ...timeline, loading: true, error: null } } };
    }
    case "page": {
      const timeline = state.timelines[action.roomId] ?? empty;
      // An older page goes in front. The newest page also goes in front of anything that arrived live while it loaded.
      const have = new Set(action.items.map((item) => item.id));
      const items = [...action.items, ...timeline.items.filter((item) => !have.has(item.id))];
      return { ...state, timelines: { ...state.timelines, [action.roomId]: { items, prev: action.prev, loading: false, error: null } } };
    }
    case "failed": {
      const timeline = state.timelines[action.roomId] ?? empty;
      return { ...state, timelines: { ...state.timelines, [action.roomId]: { ...timeline, loading: false, error: action.error } } };
    }
    case "local": {
      const timeline = state.timelines[action.roomId];
      if (!timeline) return state;
      return { ...state, timelines: { ...state.timelines, [action.roomId]: { ...timeline, items: append(timeline.items, [action.item]) } } };
    }
    case "seen": {
      const room = state.rooms[action.roomId];
      if (!room?.unread) return state;
      return { ...state, rooms: { ...state.rooms, [action.roomId]: { ...room, unread: 0 } } };
    }
    case "forget": {
      const rooms = { ...state.rooms };
      const timelines = { ...state.timelines };
      delete rooms[action.roomId];
      delete timelines[action.roomId];
      return { ...state, rooms, timelines, invites: state.invites.filter((invite) => invite.id !== action.roomId) };
    }
  }
}

const message = (error: unknown) => (error instanceof ApiError ? error.message : "Something went wrong.");

export function useChat() {
  const [state, dispatch] = useReducer(reduce, initial);
  const stateRef = useRef(state);
  stateRef.current = state;

  // The event stream. The browser re-opens it by itself after a dropped connection and tells the
  // server the id of the last message it got. When the server refuses outright, try again more slowly.
  useEffect(() => {
    let source: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastId = "";
    let delay = 2000;
    let stopped = false;
    let heard = Date.now();

    const open = () => {
      if (stopped) return;
      heard = Date.now();
      source = new EventSource(`/api/chat/stream${lastId ? `?since=${encodeURIComponent(lastId)}` : ""}`);
      const on = (type: "ready" | "sync") =>
        source!.addEventListener(type, (event) => {
          const { data, lastEventId } = event as MessageEvent<string>;
          if (lastEventId) lastId = lastEventId;
          delay = 2000;
          heard = Date.now();
          dispatch({ type, data: JSON.parse(data) });
        });
      on("ready");
      on("sync");
      source.addEventListener("ping", () => {
        heard = Date.now();
      });
      source.addEventListener("fail", () => dispatch({ type: "status", status: "waiting", error: "The chat server stopped answering." }));
      source.onerror = () => {
        if (source?.readyState !== EventSource.CLOSED) {
          dispatch({ type: "status", status: "waiting" });
          return;
        }
        // The server answered with an error instead of a stream, and the browser will not retry by itself.
        dispatch({ type: "status", status: "waiting", error: "Chat is not reachable right now." });
        timer = setTimeout(open, delay);
        delay = Math.min(delay * 2, 30_000);
      };
    };
    open();
    // The server sends something every few seconds. A stream that has gone quiet is dead without
    // saying so, which happens when a laptop wakes up or a network changes, so open a new one.
    const watchdog = setInterval(() => {
      if (source?.readyState !== EventSource.OPEN || Date.now() - heard < 30_000) return;
      source.close();
      dispatch({ type: "status", status: "waiting" });
      open();
    }, 10_000);
    return () => {
      stopped = true;
      clearTimeout(timer);
      clearInterval(watchdog);
      source?.close();
    };
  }, []);

  const load = useCallback(async (roomId: string, older = false) => {
    const timeline = stateRef.current.timelines[roomId];
    if (timeline?.loading) return;
    if (older ? !timeline?.prev : timeline?.prev !== undefined) return;
    dispatch({ type: "loading", roomId });
    try {
      const page = await api.history(roomId, older ? (timeline?.prev ?? undefined) : undefined);
      dispatch({ type: "page", roomId, items: page.items, prev: page.prev, older });
    } catch (error) {
      dispatch({ type: "failed", roomId, error: message(error) });
    }
  }, []);

  const actions = useMemo(
    () => ({
      load,
      /** Shows something this browser just sent, without waiting for it to come back on the stream. */
      local: (roomId: string, item: Item) => dispatch({ type: "local", roomId, item }),
      seen: (roomId: string) => dispatch({ type: "seen", roomId }),
      forget: (roomId: string) => dispatch({ type: "forget", roomId }),
    }),
    [load],
  );

  const rooms = useMemo(() => Object.values(state.rooms).sort((a, b) => b.ts - a.ts), [state.rooms]);
  return { ...state, roomList: rooms, ...actions };
}

export type Chat = ReturnType<typeof useChat>;

// ---- Turning loaded items into rows to draw ----------------------------------

export interface Reaction {
  key: string;
  names: string[];
  /** The id of this user's own reaction with this emoji, when there is one. */
  mine: string | null;
}
export interface MessageRow {
  type: "message";
  id: string;
  item: Extract<Item, { kind: "message" }>;
  text: string;
  html: string;
  edited: boolean;
  reactions: Reaction[];
}
export interface NoticeRow {
  type: "notice";
  id: string;
  ts: number;
  text: string;
}
export type Row = MessageRow | NoticeRow;

/** Applies edits, reactions and deletions to the messages they point at. */
export function rowsOf(items: Item[], me: string): Row[] {
  const deleted = new Set<string>();
  for (const item of items) if (item.kind === "redaction") deleted.add(item.target);
  const rows: Row[] = [];
  const messages = new Map<string, MessageRow>();
  for (const item of items) {
    if (deleted.has(item.id)) continue;
    if (item.kind === "message") {
      const row: MessageRow = { type: "message", id: item.id, item, text: item.text, html: item.html, edited: false, reactions: [] };
      messages.set(item.id, row);
      rows.push(row);
    } else if (item.kind === "notice") rows.push({ type: "notice", id: item.id, ts: item.ts, text: item.text });
  }
  const reacted = new Set<string>();
  for (const item of items) {
    if (deleted.has(item.id)) continue;
    if (item.kind === "edit") {
      const row = messages.get(item.target);
      // Only the author's own edits count.
      if (row && row.item.sender === item.sender) Object.assign(row, { text: item.text, html: item.html, edited: true });
    } else if (item.kind === "reaction") {
      const row = messages.get(item.target);
      const once = `${item.target} ${item.sender} ${item.key}`;
      if (!row || reacted.has(once)) continue;
      reacted.add(once);
      let reaction = row.reactions.find((r) => r.key === item.key);
      if (!reaction) row.reactions.push((reaction = { key: item.key, names: [], mine: null }));
      reaction.names.push(item.sender === me ? "You" : item.senderName);
      if (item.sender === me) reaction.mine = item.id;
    }
  }
  return rows;
}
