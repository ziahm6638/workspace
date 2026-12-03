// The docs feature's server routes, mounted at /api/docs by the list in ../index.ts.
//
// Unlike the other features there is no backend behind this one. Documents
// live in this server's own SQLite file (docs/store.ts), and live editing runs
// over a WebSocket per open document (docs/rooms.ts). The routes here are the
// document list, sharing, checkpoints, pictures and the socket's front door.

import { type Context, Hono } from "hono";
import { getBunServer } from "hono/bun";
import { HTTPException } from "hono/http-exception";
import { currentUser } from "../backends.ts";
import { devUiOrigin, docsImageMaxMb, publicUrl } from "../config.ts";
import { accessChanged, addCheckpoint, contentAt, reindex, restore, type SocketData, snapshotOf, titleChanged } from "../docs/rooms.ts";
import {
  type DocRow,
  db,
  docRow,
  dropUnusedImages,
  findPeople,
  newId,
  type Person,
  personByHandle,
  personById,
  type Role,
  roleOf,
  sharesOf,
} from "../docs/store.ts";

export { websocket } from "../docs/rooms.ts";

const routes = new Hono();

const IMAGE_MAX = docsImageMaxMb * 1024 * 1024;
const IMAGES_PER_DOC = 200;
const ID = /^[\w-]{10,40}$/;
const HANDLE = /^[a-z][a-z0-9-]{1,29}$/;

function refuse(status: 400 | 403 | 404 | 409 | 413 | 415, error: string): never {
  throw new HTTPException(status, { res: Response.json({ error }, { status }) });
}

async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) refuse(400, "Send a JSON object.");
  return body as Record<string, unknown>;
}

function titleOf(value: unknown): string {
  const title = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!title) refuse(400, "Give it a title.");
  if (title.length > 200) refuse(400, "That title is too long.");
  return title;
}

/** The signed-in person, with the name shown to others. */
async function me(c: Context): Promise<Person> {
  const { id } = await currentUser(c);
  return personById(id) ?? refuse(403, "This account cannot use documents.");
}

/** The document in the address, if this person may open it at all. Answers 404 otherwise, so ids cannot be probed. */
function docFor(c: Context, user: Person, need: "read" | "write" | "own"): { doc: DocRow; role: Role } {
  const id = c.req.param("id") ?? "";
  const role = ID.test(id) ? roleOf(id, user.id) : null;
  const doc = role ? docRow(id) : null;
  if (!doc || !role) refuse(404, "That document does not exist, or is not shared with you.");
  if (need === "own" && role !== "owner") refuse(403, "Only the owner can do that.");
  if (need === "write" && role === "view") refuse(403, "You can only read this document.");
  return { doc, role };
}

/** A document that is not in the trash. */
function liveDocFor(c: Context, user: Person, need: "read" | "write" | "own") {
  const found = docFor(c, user, need);
  if (found.doc.trashed_at) refuse(409, "That document is in the trash. Restore it first.");
  return found;
}

// The backends live on sibling hostnames, which browsers treat as the same site,
// so anything that changes data, and the socket, checks which page is asking.
const origins = new Set([new URL(publicUrl).origin, devUiOrigin]);
routes.use(async (c, next) => {
  const origin = c.req.header("origin");
  const guarded = (c.req.method !== "GET" && c.req.method !== "HEAD") || c.req.header("upgrade")?.toLowerCase() === "websocket";
  if (guarded && origin && !origins.has(origin)) return c.json({ error: "Not allowed from this page." }, 403);
  c.header("Cache-Control", "no-store");
  await next();
});

// ---- The list ----

const iso = (ms: number | null) => (ms ? new Date(ms).toISOString() : null);

function shape(doc: DocRow, role: Role, sharedWith: number) {
  const owner = personById(doc.owner_id);
  return {
    id: doc.id,
    title: doc.title,
    role,
    owner: { handle: owner?.handle ?? "", name: owner?.name ?? "Someone" },
    sharedWith,
    createdAt: iso(doc.created_at),
    updatedAt: iso(doc.updated_at),
    trashedAt: iso(doc.trashed_at),
  };
}

type Listed = DocRow & { role?: "edit" | "view"; shares?: number };
const DOC = "d.id, d.owner_id, d.title, d.created_at, d.updated_at, d.trashed_at, d.checkpoint_at";
const SHARES = "(SELECT count(*) FROM doc_share s WHERE s.doc_id = d.id) AS shares";

// Everything the list page shows, each group most recently changed first.
routes.get("/", async (c) => {
  const user = await me(c);
  const mine = db.query(`SELECT ${DOC}, ${SHARES} FROM doc d WHERE d.owner_id = ? AND d.trashed_at IS NULL ORDER BY d.updated_at DESC`).all(user.id) as Listed[];
  const shared = db
    .query(`SELECT ${DOC}, s.role AS role FROM doc d JOIN doc_share s ON s.doc_id = d.id WHERE s.user_id = ? AND d.trashed_at IS NULL ORDER BY d.updated_at DESC`)
    .all(user.id) as Listed[];
  const trash = db.query(`SELECT ${DOC}, ${SHARES} FROM doc d WHERE d.owner_id = ? AND d.trashed_at IS NOT NULL ORDER BY d.trashed_at DESC`).all(user.id) as Listed[];
  return c.json({
    mine: mine.map((d) => shape(d, "owner", d.shares ?? 0)),
    shared: shared.map((d) => shape(d, d.role ?? "view", 0)),
    trash: trash.map((d) => shape(d, "owner", d.shares ?? 0)),
  });
});

function create(owner: Person, title: string, snapshot: Uint8Array | null): string {
  const id = newId();
  const now = Date.now();
  db.run("INSERT INTO doc (id, owner_id, title, created_at, updated_at, checkpoint_at, snapshot) VALUES (?, ?, ?, ?, ?, ?, ?)", [
    id,
    owner.id,
    title,
    now,
    now,
    now,
    snapshot,
  ]);
  return id;
}

routes.post("/", async (c) => {
  const user = await me(c);
  const body = await jsonBody(c);
  const id = create(user, body.title === undefined ? "Untitled" : titleOf(body.title), null);
  return c.json(shape(docRow(id)!, "owner", 0), 201);
});

// People to share with, found by the start of their handle or name.
routes.get("/people", async (c) => {
  const user = await me(c);
  const q = (c.req.query("q") ?? "").trim().toLowerCase();
  if (!q || q.length > 60) return c.json({ people: [] });
  return c.json({ people: findPeople(q, user.id).map(({ handle, name }) => ({ handle, name })) });
});

// Documents the person may open whose title or text contains `q`, most recently changed first.
// The text comes from the table docs/rooms.ts keeps up to date; access is part of the query itself.
routes.get("/search", async (c) => {
  const user = await me(c);
  const q = (c.req.query("q") ?? "").trim().toLowerCase().slice(0, 100);
  if (q.length < 2) return c.json({ docs: [] });
  const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
  const rows = db
    .query(
      `SELECT ${DOC}, t.body AS body, (d.owner_id = ?1) AS own FROM doc d LEFT JOIN doc_text t ON t.doc_id = d.id
       WHERE d.trashed_at IS NULL
         AND (d.owner_id = ?1 OR EXISTS (SELECT 1 FROM doc_share s WHERE s.doc_id = d.id AND s.user_id = ?1))
         AND (lower(d.title) LIKE ?2 ESCAPE '\\' OR t.folded LIKE ?2 ESCAPE '\\')
       ORDER BY d.updated_at DESC LIMIT 12`,
    )
    .all(user.id, like) as (DocRow & { body: string | null; own: number })[];
  return c.json({
    docs: rows.map((row) => {
      const body = row.body ?? "";
      const at = body.toLowerCase().indexOf(q);
      const from = Math.max(0, at - 40);
      // The line around the first match, or the start of the document when only the title matched.
      const snippet = (at < 0 ? body.slice(0, 120) : `${from > 0 ? "…" : ""}${body.slice(from, at + q.length + 80)}`).replace(/\s+/g, " ").trim();
      return { id: row.id, title: row.title, snippet, updatedAt: iso(row.updated_at), owner: row.own ? null : (personById(row.owner_id)?.name ?? null) };
    }),
  });
});

// Throws away everything in the person's trash, for good.
routes.delete("/trash", async (c) => {
  const user = await me(c);
  const done = db.run("DELETE FROM doc WHERE owner_id = ? AND trashed_at IS NOT NULL", [user.id]);
  dropUnusedImages();
  return c.json({ deleted: done.changes });
});

// ---- Pictures ----

/** The kinds of picture accepted, told apart by their first bytes and never by what the browser claims. */
function imageType(bytes: Uint8Array): string | null {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  return null;
}

/** Reads a request body, giving up as soon as it passes the limit. */
async function bodyUpTo(c: Context, limit: number): Promise<Uint8Array> {
  if (Number(c.req.header("content-length")) > limit) refuse(413, `A picture can be at most ${docsImageMaxMb} MB.`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (c.req.raw.body ?? new ReadableStream()) as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > limit) refuse(413, `A picture can be at most ${docsImageMaxMb} MB.`);
    chunks.push(chunk);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return all;
}

// The body is the picture itself.
routes.post("/:id/images", async (c) => {
  const user = await me(c);
  const { doc } = liveDocFor(c, user, "write");
  const bytes = await bodyUpTo(c, IMAGE_MAX);
  const type = imageType(bytes);
  if (!type) refuse(415, "That is not a PNG, JPEG, GIF or WebP picture.");
  const count = (db.query("SELECT count(*) AS n FROM doc_image_link WHERE doc_id = ?").get(doc.id) as { n: number }).n;
  if (count >= IMAGES_PER_DOC) refuse(409, `A document can hold at most ${IMAGES_PER_DOC} pictures.`);
  const id = newId();
  db.transaction(() => {
    db.run("INSERT INTO doc_image (id, type, size, data, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)", [id, type, bytes.length, bytes, user.id, Date.now()]);
    db.run("INSERT INTO doc_image_link (doc_id, image_id) VALUES (?, ?)", [doc.id, id]);
  })();
  return c.json({ url: `/api/docs/images/${id}`, type, size: bytes.length }, 201);
});

// Shown to anyone who may open a document the picture is in.
routes.get("/images/:image", async (c) => {
  const user = await me(c);
  const image = c.req.param("image");
  const links = ID.test(image) ? (db.query("SELECT doc_id FROM doc_image_link WHERE image_id = ?").all(image) as { doc_id: string }[]) : [];
  if (!links.some((link) => roleOf(link.doc_id, user.id))) refuse(404, "That picture does not exist.");
  const row = db.query("SELECT type, data FROM doc_image WHERE id = ?").get(image) as { type: string; data: Uint8Array };
  return c.body(row.data as Uint8Array<ArrayBuffer>, 200, {
    "Content-Type": row.type,
    "Content-Disposition": `inline; filename="picture.${row.type.split("/")[1]}"`,
    // A picture never changes, and must never be run as a page.
    "Cache-Control": "private, max-age=31536000, immutable",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "X-Content-Type-Options": "nosniff",
  });
});

// ---- One document ----

routes.get("/:id", async (c) => {
  const user = await me(c);
  const { doc, role } = docFor(c, user, "read");
  const shares = sharesOf(doc.id);
  return c.json({ ...shape(doc, role, shares.length), shares: role === "owner" ? shares : [] });
});

routes.patch("/:id", async (c) => {
  const user = await me(c);
  const { doc, role } = liveDocFor(c, user, "write");
  const title = titleOf((await jsonBody(c)).title);
  db.run("UPDATE doc SET title = ?, updated_at = ? WHERE id = ?", [title, Date.now(), doc.id]);
  titleChanged(doc.id, title);
  return c.json(shape(docRow(doc.id)!, role, 0));
});

// A copy belongs to whoever makes it and is shared with nobody.
routes.post("/:id/duplicate", async (c) => {
  const user = await me(c);
  const { doc } = liveDocFor(c, user, "read");
  const snapshot = snapshotOf(doc.id);
  const id = create(user, `Copy of ${doc.title}`.slice(0, 200), snapshot);
  db.run("INSERT INTO doc_image_link (doc_id, image_id) SELECT ?, image_id FROM doc_image_link WHERE doc_id = ?", [id, doc.id]);
  reindex(id);
  return c.json(shape(docRow(id)!, "owner", 0), 201);
});

routes.post("/:id/trash", async (c) => {
  const user = await me(c);
  const { doc } = docFor(c, user, "own");
  if (!doc.trashed_at) db.run("UPDATE doc SET trashed_at = ? WHERE id = ?", [Date.now(), doc.id]);
  accessChanged(doc.id);
  return c.json({ ok: true });
});

routes.post("/:id/restore", async (c) => {
  const user = await me(c);
  const { doc } = docFor(c, user, "own");
  db.run("UPDATE doc SET trashed_at = NULL WHERE id = ?", [doc.id]);
  return c.json({ ok: true });
});

// For good. Only something already in the trash can go.
routes.delete("/:id", async (c) => {
  const user = await me(c);
  const { doc } = docFor(c, user, "own");
  if (!doc.trashed_at) refuse(409, "Move it to the trash first.");
  db.run("DELETE FROM doc WHERE id = ?", [doc.id]);
  dropUnusedImages();
  return c.json({ ok: true });
});

// ---- Sharing ----

function handleOf(c: Context): Person {
  const handle = c.req.param("handle") ?? "";
  const person = HANDLE.test(handle) ? personByHandle(handle) : null;
  return person ?? refuse(404, "Nobody on this server has that handle.");
}

routes.put("/:id/shares/:handle", async (c) => {
  const user = await me(c);
  const { doc } = liveDocFor(c, user, "own");
  const { role } = await jsonBody(c);
  if (role !== "view" && role !== "edit") refuse(400, "Choose view or edit.");
  const person = handleOf(c);
  if (person.id === user.id) refuse(400, "This document is already yours.");
  db.run(
    "INSERT INTO doc_share (doc_id, user_id, role, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (doc_id, user_id) DO UPDATE SET role = excluded.role",
    [doc.id, person.id, role, Date.now()],
  );
  accessChanged(doc.id);
  return c.json({ shares: sharesOf(doc.id) });
});

// The owner removes anyone. Someone a document is shared with can remove themselves.
routes.delete("/:id/shares/:handle", async (c) => {
  const user = await me(c);
  const { doc, role } = docFor(c, user, "read");
  const person = handleOf(c);
  if (role !== "owner" && person.id !== user.id) refuse(403, "Only the owner can do that.");
  db.run("DELETE FROM doc_share WHERE doc_id = ? AND user_id = ?", [doc.id, person.id]);
  accessChanged(doc.id);
  return c.json({ shares: role === "owner" ? sharesOf(doc.id) : [] });
});

// ---- Checkpoints ----

routes.get("/:id/versions", async (c) => {
  const user = await me(c);
  const { doc } = liveDocFor(c, user, "read");
  const rows = db
    .query("SELECT id, name, auto, created_at, created_by FROM doc_version WHERE doc_id = ? ORDER BY created_at DESC, rowid DESC")
    .all(doc.id) as { id: string; name: string | null; auto: number; created_at: number; created_by: string | null }[];
  return c.json({
    versions: rows.map((v) => ({
      id: v.id,
      name: v.name,
      auto: v.auto === 1,
      createdAt: iso(v.created_at),
      by: v.created_by ? (personById(v.created_by)?.name ?? null) : null,
    })),
  });
});

routes.post("/:id/versions", async (c) => {
  const user = await me(c);
  const { doc } = liveDocFor(c, user, "write");
  const name = titleOf((await jsonBody(c)).name);
  const id = addCheckpoint(doc.id, name, user.id);
  return c.json({ id }, 201);
});

// The document as it was, as Loro bytes for the browser to show.
routes.get("/:id/versions/:version", async (c) => {
  const user = await me(c);
  const { doc } = liveDocFor(c, user, "read");
  const version = c.req.param("version");
  const bytes = ID.test(version) ? contentAt(doc.id, version) : null;
  if (!bytes) refuse(404, "That checkpoint does not exist.");
  return c.body(bytes as Uint8Array<ArrayBuffer>, 200, { "Content-Type": "application/octet-stream" });
});

routes.post("/:id/versions/:version/restore", async (c) => {
  const user = await me(c);
  const { doc } = liveDocFor(c, user, "write");
  const version = c.req.param("version");
  if (!ID.test(version) || !restore(doc.id, version, user)) refuse(404, "That checkpoint does not exist.");
  return c.json({ ok: true });
});

routes.delete("/:id/versions/:version", async (c) => {
  const user = await me(c);
  const { doc } = liveDocFor(c, user, "write");
  const done = db.run("DELETE FROM doc_version WHERE id = ? AND doc_id = ?", [c.req.param("version"), doc.id]);
  if (!done.changes) refuse(404, "That checkpoint does not exist.");
  return c.json({ ok: true });
});

// ---- The live socket ----

routes.get("/:id/socket", async (c) => {
  const user = await me(c);
  const { doc } = liveDocFor(c, user, "read");
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") refuse(400, "This address is a WebSocket.");
  const data: SocketData = { docId: doc.id, user, headers: new Headers({ cookie: c.req.header("cookie") ?? "" }) };
  const upgraded = getBunServer<{ upgrade(req: Request, options: { data: SocketData }): boolean }>(c)?.upgrade(c.req.raw, { data });
  if (!upgraded) refuse(400, "The connection could not be opened.");
  return new Response(null);
});

export default routes;
