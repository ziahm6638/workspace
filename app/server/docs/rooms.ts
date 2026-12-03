// Live documents. Each open document is a room: the Loro document in memory
// and the sockets of the people looking at it.
//
// What travels on a socket:
//   text frames   JSON, { t: "..." }, for everything but content
//   binary frames one type byte, then
//     0  from a browser: four bytes of sequence number, then a Loro update.
//        To a browser: a Loro update.
//     1  presence (cursors and selections), passed on as it is and never stored
//
// A browser says hello with the version it has. The server answers with what
// that version lacks and its own version, and the browser sends back what the
// server lacks. That one exchange also merges edits made while disconnected.

import type { ServerWebSocket } from "bun";
// The build with its WebAssembly written into the JavaScript, so the bundled server needs no file beside it.
import { LoroDoc, type OpId, VersionVector } from "loro-crdt/base64";
import { auth } from "../auth.ts";
import { db, docRow, newId, type Person, type Role, roleOf } from "./store.ts";

/** The largest single message a browser may send. */
export const MAX_MESSAGE = 8 * 1024 * 1024;
const MAX_PRESENCE = 64 * 1024;
/** Fold stored updates into the snapshot after this many, or this many bytes. */
const COMPACT_COUNT = 200;
const COMPACT_BYTES = 1024 * 1024;
/** While a document is being edited, an automatic checkpoint is made this often. */
const CHECKPOINT_EVERY = 10 * 60_000;
const KEEP_AUTO_CHECKPOINTS = 50;
const SESSION_CHECK_EVERY = 60_000;
/** How long after an edit the search text is written. */
const INDEX_AFTER = 2000;

const COLOURS = ["#e11d48", "#0284c7", "#7c3aed", "#059669", "#d97706", "#db2777", "#0d9488", "#4f46e5", "#ea580c", "#65a30d"];

export interface SocketData {
  docId: string;
  user: Person;
  /** The request's headers, kept to ask again whether the session still stands. */
  headers: Headers;
  conn?: Conn;
}

interface Conn {
  id: number;
  ws: ServerWebSocket<SocketData>;
  user: Person;
  role: Role;
  colour: string;
  /** The Loro peer this browser writes as. Cursors are labelled through it. */
  peer: string | null;
  checkedAt: number;
}

interface Room {
  id: string;
  doc: LoroDoc;
  conns: Set<Conn>;
  /** Updates stored since the last snapshot. */
  count: number;
  bytes: number;
  checkpointAt: number;
  /** Set while the search text is waiting to be written again. */
  indexing: ReturnType<typeof setTimeout> | null;
}

const rooms = new Map<string, Room>();
let nextConn = 1;

// ---- Loading and storing ----

function load(id: string): Room | null {
  const row = db.query("SELECT snapshot, checkpoint_at FROM doc WHERE id = ?").get(id) as {
    snapshot: Uint8Array | null;
    checkpoint_at: number;
  } | null;
  if (!row) return null;
  const updates = db.query("SELECT data FROM doc_update WHERE doc_id = ? ORDER BY seq").all(id) as { data: Uint8Array }[];
  const doc = new LoroDoc();
  const parts = [...(row.snapshot ? [row.snapshot] : []), ...updates.map((u) => u.data)];
  if (parts.length) doc.importBatch(parts);
  return {
    id,
    doc,
    conns: new Set(),
    count: updates.length,
    bytes: updates.reduce((sum, u) => sum + u.data.length, 0),
    checkpointAt: row.checkpoint_at,
    indexing: null,
  };
}

/** The room of a document, loaded if nobody has it open. Pair every call with release(). */
function open(id: string): Room | null {
  let room = rooms.get(id);
  if (!room) {
    room = load(id) ?? undefined;
    if (room) rooms.set(id, room);
  }
  return room ?? null;
}

const compactNow = db.transaction((room: Room) => {
  const last = (db.query("SELECT max(seq) AS seq FROM doc_update WHERE doc_id = ?").get(room.id) as { seq: number | null }).seq;
  if (last === null) return;
  db.run("UPDATE doc SET snapshot = ? WHERE id = ?", [room.doc.export({ mode: "snapshot" }), room.id]);
  db.run("DELETE FROM doc_update WHERE doc_id = ? AND seq <= ?", [room.id, last]);
});

function compact(room: Room) {
  if (room.count === 0) return;
  compactNow(room);
  room.count = 0;
  room.bytes = 0;
}

/** Forgets a room nobody is in, after folding its updates into the snapshot. */
function release(room: Room) {
  if (room.conns.size > 0 || rooms.get(room.id) !== room) return;
  if (room.indexing) clearTimeout(room.indexing);
  if (docRow(room.id)) {
    checkpoint(room, null, null, true);
    compact(room);
    if (room.indexing) indexText(room);
  }
  room.indexing = null;
  rooms.delete(room.id);
  room.doc.free();
}

/** Stores an update that has already been imported into the room's document. */
function store(room: Room, update: Uint8Array) {
  const now = Date.now();
  db.run("INSERT INTO doc_update (doc_id, data) VALUES (?, ?)", [room.id, update]);
  db.run("UPDATE doc SET updated_at = ? WHERE id = ?", [now, room.id]);
  room.count++;
  room.bytes += update.length;
  if (now - room.checkpointAt >= CHECKPOINT_EVERY) checkpoint(room, null, null, true);
  if (room.count >= COMPACT_COUNT || room.bytes >= COMPACT_BYTES) compact(room);
  // Typing arrives as many small updates, so the search text is written once things go quiet for a moment.
  room.indexing ??= setTimeout(() => {
    room.indexing = null;
    if (rooms.get(room.id) === room && docRow(room.id)) indexText(room);
  }, INDEX_AFTER);
}

// ---- Search text ----

const MAX_INDEXED_CHARS = 2_000_000;

/**
 * The words of a document, one block per line. The editor keeps a document as a tree of
 * nodes, each with a name, attributes and children, where a run of text is a string.
 * Only children are read, so link addresses and picture names stay out.
 */
export function plainText(doc: LoroDoc): string {
  const out: string[] = [];
  let size = 0;
  const walk = (node: unknown) => {
    if (size > MAX_INDEXED_CHARS) return;
    if (typeof node === "string") {
      out.push(node);
      size += node.length;
    } else if (Array.isArray(node)) {
      for (const child of node) walk(child);
    } else if (node && typeof node === "object") {
      const fields = node as Record<string, unknown>;
      if (!("nodeName" in fields)) for (const value of Object.values(fields)) walk(value);
      else if (Array.isArray(fields.children)) {
        const before = out.length;
        walk(fields.children);
        // A node whose children are all text is one line.
        if (out.length > before && fields.children.some((child) => typeof child === "string")) out.push("\n");
      }
    }
  };
  walk(doc.toJSON());
  return out.join("").replace(/[ \t]+\n/g, "\n").replace(/\n{2,}/g, "\n").trim().slice(0, MAX_INDEXED_CHARS);
}

function indexText(room: Room) {
  try {
    const body = plainText(room.doc);
    db.run(
      `INSERT INTO doc_text (doc_id, body, folded, updated_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (doc_id) DO UPDATE SET body = ?2, folded = ?3, updated_at = ?4`,
      [room.id, body, body.toLowerCase(), Date.now()],
    );
  } catch (error) {
    console.error("Could not write the search text of a document:", error); // search is the only thing that suffers
  }
}

/** Writes the search text of a document now. For one that got its content without a socket, such as a copy. */
export const reindex = (docId: string) => using(docId, indexText);

// Documents from before search existed are read once, a few at a time, after the server has started.
function indexMissing() {
  const rows = db
    .query("SELECT id FROM doc WHERE id NOT IN (SELECT doc_id FROM doc_text) AND (snapshot IS NOT NULL OR id IN (SELECT doc_id FROM doc_update)) LIMIT 20")
    .all() as { id: string }[];
  for (const row of rows) reindex(row.id);
  if (rows.length === 20) setTimeout(indexMissing, 200).unref();
}
setTimeout(indexMissing, 1000).unref();

// ---- Checkpoints ----

/**
 * Marks the document's present state as a checkpoint. An automatic one is
 * skipped when nothing changed since the last checkpoint.
 */
function checkpoint(room: Room, name: string | null, by: string | null, auto: boolean): string | null {
  const frontiers = JSON.stringify(room.doc.frontiers());
  const now = Date.now();
  if (auto) {
    const last = db.query("SELECT frontiers FROM doc_version WHERE doc_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(room.id) as {
      frontiers: string;
    } | null;
    room.checkpointAt = now;
    db.run("UPDATE doc SET checkpoint_at = ? WHERE id = ?", [now, room.id]);
    if (frontiers === "[]" || last?.frontiers === frontiers) return null;
  }
  const id = newId();
  db.run("INSERT INTO doc_version (id, doc_id, name, auto, frontiers, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)", [
    id,
    room.id,
    name,
    auto ? 1 : 0,
    frontiers,
    now,
    by,
  ]);
  if (auto) {
    db.run(
      `DELETE FROM doc_version WHERE doc_id = ?1 AND auto = 1 AND id NOT IN
         (SELECT id FROM doc_version WHERE doc_id = ?1 AND auto = 1 ORDER BY created_at DESC, rowid DESC LIMIT ?2)`,
      [room.id, KEEP_AUTO_CHECKPOINTS],
    );
  }
  return id;
}

function frontiersOf(docId: string, versionId: string): OpId[] | null {
  const row = db.query("SELECT frontiers FROM doc_version WHERE id = ? AND doc_id = ?").get(versionId, docId) as { frontiers: string } | null;
  return row ? (JSON.parse(row.frontiers) as OpId[]) : null;
}

// ---- What the HTTP routes call ----

function using<T>(docId: string, work: (room: Room) => T): T | null {
  const room = open(docId);
  if (!room) return null;
  try {
    return work(room);
  } finally {
    release(room);
  }
}

/** Names the document's present state. */
export const addCheckpoint = (docId: string, name: string, by: string) => using(docId, (room) => checkpoint(room, name, by, false));

/** The whole document as it was at a checkpoint, for a browser to show. */
export const contentAt = (docId: string, versionId: string) =>
  using(docId, (room) => {
    const frontiers = frontiersOf(docId, versionId);
    if (!frontiers) return null;
    const then = room.doc.forkAt(frontiers);
    try {
      return then.export({ mode: "snapshot" });
    } finally {
      then.free();
    }
  });

/**
 * Brings back a checkpoint. Nothing is thrown away: the change is written as
 * new edits on top of the history, and the state before it gets its own checkpoint.
 */
export const restore = (docId: string, versionId: string, by: Person) =>
  using(docId, (room) => {
    const frontiers = frontiersOf(docId, versionId);
    if (!frontiers) return false;
    // Worked out on a copy, so a failure half way leaves the live document as it was.
    const copy = room.doc.fork();
    let update: Uint8Array;
    try {
      // Writing formatted text needs a rule for how each kind of formatting grows. The server
      // does not know the kinds, and the rule only matters for typing, so one rule covers all.
      copy.configDefaultTextStyle({ expand: "none" });
      copy.revertTo(frontiers);
      copy.commit({ origin: "restore" });
      update = copy.export({ mode: "update", from: room.doc.version() });
    } finally {
      copy.free();
    }
    checkpoint(room, "Before a restore", by.id, true);
    room.doc.import(update);
    store(room, update);
    const frame = binary(0, update);
    for (const conn of room.conns) if (conn.peer) conn.ws.send(frame);
    return true;
  });

/** The whole present document with its history, to start a copy from. */
export const snapshotOf = (docId: string) => using(docId, (room) => room.doc.export({ mode: "snapshot" }));

export function titleChanged(docId: string, title: string) {
  const room = rooms.get(docId);
  if (room) for (const conn of room.conns) send(conn, { t: "title", title });
}

/** Call after a share is changed or removed, or the document is trashed: sockets that lost their right are closed. */
export function accessChanged(docId: string) {
  const room = rooms.get(docId);
  if (!room) return;
  let changed = false;
  for (const conn of [...room.conns]) {
    const role = roleOf(docId, conn.user.id);
    const usable = role && !docRow(docId)?.trashed_at ? role : null;
    if (usable === conn.role) continue;
    changed = true;
    if (!usable) drop(conn, 4403, "gone");
    else {
      conn.role = usable;
      send(conn, { t: "role", role: usable });
    }
  }
  if (changed) announce(room);
}

// ---- Sockets ----

const send = (conn: Conn, message: Record<string, unknown>) => conn.ws.send(JSON.stringify(message));

function binary(type: number, body: Uint8Array): Uint8Array {
  const frame = new Uint8Array(body.length + 1);
  frame[0] = type;
  frame.set(body, 1);
  return frame;
}

function drop(conn: Conn, code: number, why: string) {
  send(conn, { t: why });
  conn.ws.close(code, why);
}

/** Tells everyone in the room who is in it. Names and colours come from here, not from the browsers. */
function announce(room: Room) {
  const people = [...room.conns].map((c) => ({
    conn: c.id,
    peer: c.peer,
    handle: c.user.handle,
    name: c.user.name,
    colour: c.colour,
    role: c.role,
  }));
  for (const conn of room.conns) send(conn, { t: "people", people });
}

function join(ws: ServerWebSocket<SocketData>) {
  const { docId, user } = ws.data;
  const role = roleOf(docId, user.id);
  const room = role && !docRow(docId)?.trashed_at ? open(docId) : null;
  if (!room || !role) {
    ws.send(JSON.stringify({ t: "gone" }));
    ws.close(4403, "gone");
    return;
  }
  // Someone with several tabs keeps one colour. Others get one nobody in the room has.
  const taken = new Set([...room.conns].filter((c) => c.user.id !== user.id).map((c) => c.colour));
  const mine = [...room.conns].find((c) => c.user.id === user.id)?.colour;
  const colour = mine ?? COLOURS.find((c) => !taken.has(c)) ?? COLOURS[room.conns.size % COLOURS.length]!;
  const conn: Conn = { id: nextConn++, ws, user, role, colour, peer: null, checkedAt: Date.now() };
  ws.data.conn = conn;
  room.conns.add(conn);
}

function leave(ws: ServerWebSocket<SocketData>) {
  const conn = ws.data.conn;
  const room = rooms.get(ws.data.docId);
  if (!conn || !room || !room.conns.delete(conn)) return;
  announce(room);
  release(room);
}

function hello(room: Room, conn: Conn, message: { peer?: unknown; version?: unknown }) {
  if (typeof message.peer !== "string" || !/^\d{1,20}$/.test(message.peer) || typeof message.version !== "string") {
    return drop(conn, 4400, "bad");
  }
  // A peer id names one browser. Nobody may write or point under someone else's.
  for (const other of room.conns) {
    if (other !== conn && other.peer === message.peer && other.user.id !== conn.user.id) return drop(conn, 4400, "bad");
  }
  let theirs: VersionVector;
  try {
    theirs = VersionVector.decode(Uint8Array.fromBase64(message.version));
  } catch {
    return drop(conn, 4400, "bad");
  }
  conn.peer = message.peer;
  conn.ws.send(binary(0, room.doc.export({ mode: "update", from: theirs })));
  send(conn, {
    t: "ready",
    conn: conn.id,
    role: conn.role,
    colour: conn.colour,
    title: docRow(room.id)?.title ?? "",
    version: room.doc.version().encode().toBase64(),
  });
  announce(room);
}

function write(room: Room, conn: Conn, frame: Uint8Array) {
  if (frame.length < 6) return;
  const seq = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(1);
  // The right to write is read again for every update, so a change of access takes hold at once.
  const role = roleOf(room.id, conn.user.id);
  if (!role || docRow(room.id)?.trashed_at) return drop(conn, 4403, "gone");
  if (role !== conn.role) {
    conn.role = role;
    send(conn, { t: "role", role });
    announce(room);
  }
  if (role === "view") return send(conn, { t: "refused", seq, error: "You can only read this document." });

  const update = frame.subarray(5);
  let waiting: boolean;
  try {
    const status = room.doc.import(update);
    waiting = status.pending != null && status.pending.size > 0;
  } catch {
    return send(conn, { t: "refused", seq, error: "That edit could not be read." });
  }
  // An update that leans on edits the server has not seen is not stored. The browser sends everything again.
  if (waiting) return send(conn, { t: "resync", version: room.doc.version().encode().toBase64() });
  store(room, update);
  const out = binary(0, update);
  for (const other of room.conns) if (other !== conn && other.peer) other.ws.send(out);
  send(conn, { t: "ack", seq });
}

export const websocket = {
  maxPayloadLength: MAX_MESSAGE,
  idleTimeout: 120,
  open: join,
  close: leave,
  message(ws: ServerWebSocket<SocketData>, message: string | Buffer) {
    const conn = ws.data.conn;
    const room = rooms.get(ws.data.docId);
    if (!conn || !room || !room.conns.has(conn)) return;
    try {
      if (typeof message === "string") {
        const body = JSON.parse(message) as { t?: unknown; peer?: unknown; version?: unknown };
        if (body.t === "hello") hello(room, conn, body);
        return;
      }
      if (!conn.peer) return; // nothing before hello
      if (message[0] === 0) write(room, conn, message);
      else if (message[0] === 1 && message.length <= MAX_PRESENCE) {
        for (const other of room.conns) if (other !== conn && other.peer) other.ws.send(message);
      }
    } catch (error) {
      console.error(error);
      drop(conn, 4400, "bad");
    }
  },
};

// A socket outlives the request that opened it, so ask now and then whether its session still stands.
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    for (const conn of room.conns) {
      if (now - conn.checkedAt < SESSION_CHECK_EVERY) continue;
      conn.checkedAt = now;
      auth.api
        .getSession({ headers: conn.ws.data.headers })
        .then((session) => {
          if (!session) drop(conn, 4401, "signed-out");
        })
        .catch(() => {});
    }
  }
}, SESSION_CHECK_EVERY / 2).unref();
