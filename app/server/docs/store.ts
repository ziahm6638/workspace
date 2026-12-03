// Where documents are kept, and who may open them.
//
// A document's content is a Loro document. This server never looks inside it:
// it stores a snapshot plus the updates that arrived after it, and folds the
// updates into a new snapshot now and then. The title, the owner, the shares,
// the checkpoints and the pictures are ordinary rows beside it.

import { Database } from "bun:sqlite";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { db as authDb } from "../auth.ts";
import { dataDir } from "../config.ts";

const file = join(dataDir, "docs.sqlite");
export const db = new Database(file, { create: true });
chmodSync(file, 0o600);
db.run("PRAGMA journal_mode = WAL");
db.run("PRAGMA busy_timeout = 5000");
db.run("PRAGMA foreign_keys = ON");

db.run(`CREATE TABLE IF NOT EXISTS doc (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  trashed_at INTEGER,
  checkpoint_at INTEGER NOT NULL,
  snapshot BLOB
)`);
db.run("CREATE INDEX IF NOT EXISTS doc_owner ON doc (owner_id, updated_at)");
db.run(`CREATE TABLE IF NOT EXISTS doc_update (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id TEXT NOT NULL REFERENCES doc (id) ON DELETE CASCADE,
  data BLOB NOT NULL
)`);
db.run("CREATE INDEX IF NOT EXISTS doc_update_doc ON doc_update (doc_id, seq)");
db.run(`CREATE TABLE IF NOT EXISTS doc_share (
  doc_id TEXT NOT NULL REFERENCES doc (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('view', 'edit')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (doc_id, user_id)
)`);
db.run("CREATE INDEX IF NOT EXISTS doc_share_user ON doc_share (user_id)");
// A checkpoint is a point in the document's own history, not a copy of it.
db.run(`CREATE TABLE IF NOT EXISTS doc_version (
  id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL REFERENCES doc (id) ON DELETE CASCADE,
  name TEXT,
  auto INTEGER NOT NULL,
  frontiers TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  created_by TEXT
)`);
db.run("CREATE INDEX IF NOT EXISTS doc_version_doc ON doc_version (doc_id, created_at)");
// A picture can belong to several documents, because a copy of a document shows the same pictures.
db.run(`CREATE TABLE IF NOT EXISTS doc_image (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
)`);
db.run(`CREATE TABLE IF NOT EXISTS doc_image_link (
  doc_id TEXT NOT NULL REFERENCES doc (id) ON DELETE CASCADE,
  image_id TEXT NOT NULL REFERENCES doc_image (id) ON DELETE CASCADE,
  PRIMARY KEY (doc_id, image_id)
)`);
db.run("CREATE INDEX IF NOT EXISTS doc_image_link_image ON doc_image_link (image_id)");

// The words of each document, for search. Written by docs/rooms.ts a moment after the content changes.
// `folded` is the same text in lower case, which is what a search looks through.
db.run(`CREATE TABLE IF NOT EXISTS doc_text (
  doc_id TEXT PRIMARY KEY REFERENCES doc (id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  folded TEXT NOT NULL,
  updated_at INTEGER NOT NULL
)`);

export const newId = () => crypto.getRandomValues(new Uint8Array(15)).toBase64({ alphabet: "base64url" });

// ---- People. Read from the sign-in database, never written. ----

export interface Person {
  id: string;
  handle: string;
  name: string;
}

export function personById(id: string): Person | null {
  return authDb.query("SELECT id, handle, name FROM user WHERE id = ? AND handle IS NOT NULL").get(id) as Person | null;
}

export function personByHandle(handle: string): Person | null {
  return authDb.query("SELECT id, handle, name FROM user WHERE handle = ?").get(handle) as Person | null;
}

/** Up to eight people whose handle or name starts with the text, for the share box. */
export function findPeople(text: string, exceptId: string): Person[] {
  const like = `${text.replace(/[\\%_]/g, "\\$&")}%`;
  return authDb
    .query(
      `SELECT id, handle, name FROM user
       WHERE handle IS NOT NULL AND id != ? AND (handle LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\')
       ORDER BY handle LIMIT 8`,
    )
    .all(exceptId, like, like) as Person[];
}

// ---- Access ----

export type Role = "owner" | "edit" | "view";

export interface DocRow {
  id: string;
  owner_id: string;
  title: string;
  created_at: number;
  updated_at: number;
  trashed_at: number | null;
  checkpoint_at: number;
}

const COLUMNS = "id, owner_id, title, created_at, updated_at, trashed_at, checkpoint_at";

export function docRow(id: string): DocRow | null {
  return db.query(`SELECT ${COLUMNS} FROM doc WHERE id = ?`).get(id) as DocRow | null;
}

/** What this person may do with the document, or null when they may not open it. A trashed document is the owner's alone. */
export function roleOf(docId: string, userId: string): Role | null {
  const row = db.query("SELECT owner_id, trashed_at FROM doc WHERE id = ?").get(docId) as { owner_id: string; trashed_at: number | null } | null;
  if (!row) return null;
  if (row.owner_id === userId) return "owner";
  if (row.trashed_at) return null;
  const share = db.query("SELECT role FROM doc_share WHERE doc_id = ? AND user_id = ?").get(docId, userId) as { role: "edit" | "view" } | null;
  return share?.role ?? null;
}

export function sharesOf(docId: string): { handle: string; name: string; role: "edit" | "view" }[] {
  const rows = db.query("SELECT user_id, role FROM doc_share WHERE doc_id = ? ORDER BY created_at").all(docId) as {
    user_id: string;
    role: "edit" | "view";
  }[];
  return rows.flatMap((row) => {
    const person = personById(row.user_id);
    return person ? [{ handle: person.handle, name: person.name, role: row.role }] : [];
  });
}

/** Removes pictures no document shows any more. */
export function dropUnusedImages() {
  db.run("DELETE FROM doc_image WHERE id NOT IN (SELECT image_id FROM doc_image_link)");
}
