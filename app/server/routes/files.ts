// The files feature's server routes, mounted at /api/files by the list in ../index.ts.
//
// OpenCloud is reached as the signed-in user through filesFor(c): the Graph API
// for spaces, quota and sharing, and WebDAV under /dav/spaces/<id>/<path> for
// content. Every place is named by a `root` (the id of a space, or of an item
// someone shared) and a `path` inside it.
//
// File content never sits whole in this server's memory. Uploads arrive in
// pieces of at most CHUNK bytes and go on to OpenCloud's resumable (tus)
// endpoint; downloads are passed through as a stream.

import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { type BackendClient, filesFor } from "../backends.ts";
import { devUiOrigin, publicUrl } from "../config.ts";
import { open, seal } from "../vault.ts";
import mail from "./mail.ts";

const routes = new Hono();

/** The browser sends a file in pieces of this size. */
const CHUNK = 8 * 1024 * 1024;
const SLOW = 60_000;

// ---- Answers and input checks ----

function refuse(status: 400 | 403 | 404 | 409 | 413 | 502 | 507, error: string): never {
  throw new HTTPException(status, { res: Response.json({ error }, { status }) });
}

/** Turns a backend failure into a message that is safe to show. The backend's own body is never passed on. */
function check(res: Response, conflict = "Something with that name is already there."): Response {
  if (res.ok) return res;
  res.body?.cancel().catch(() => {});
  if (res.status === 404) refuse(404, "That file or folder no longer exists.");
  if (res.status === 403 || res.status === 401) refuse(403, "You are not allowed to do that.");
  if (res.status === 409 || res.status === 412 || res.status === 405) refuse(409, conflict);
  if (res.status === 423) refuse(409, "That file is locked. Try again in a moment.");
  if (res.status === 507) refuse(507, "There is no storage space left.");
  refuse(502, `The file server answered HTTP ${res.status}.`);
}

const ROOT = /^[\w-]{1,80}\$[\w-]{1,80}(![\w-]{1,80})?$/;
const badChars = /[\u0000-\u001f\u007f]/;

function rootOf(value: unknown): string {
  if (typeof value !== "string" || !ROOT.test(value)) refuse(400, "That place is not valid.");
  return value;
}

/** A path inside a root, as clean segments. "" and "/" are the root itself. */
function segmentsOf(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (typeof value !== "string" || value.length > 4000 || badChars.test(value)) refuse(400, "That path is not valid.");
  const parts = value.split("/").filter(Boolean);
  if (parts.some((p) => p === "." || p === ".." || p.length > 255)) refuse(400, "That path is not valid.");
  return parts;
}

function nameOf(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) refuse(400, "Give it a name.");
  if (name.length > 255) refuse(400, "That name is too long.");
  if (name === "." || name === ".." || /[/\\]/.test(name) || badChars.test(name)) refuse(400, "A name cannot contain a slash.");
  return name;
}

const dav = (root: string, parts: string[] = []) => `/dav/spaces/${encodeURIComponent(root)}${parts.map((p) => `/${encodeURIComponent(p)}`).join("")}`;
const pathOf = (parts: string[]) => parts.join("/");
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) refuse(400, "Send a JSON object.");
  return body as Record<string, unknown>;
}

// The backends live on sibling hostnames, which browsers treat as the same site,
// so anything that changes data checks which page is asking.
const origins = new Set([new URL(publicUrl).origin, devUiOrigin]);
routes.use(async (c, next) => {
  const origin = c.req.header("origin");
  if (c.req.method !== "GET" && c.req.method !== "HEAD" && origin && !origins.has(origin)) {
    return c.json({ error: "Not allowed from this page." }, 403);
  }
  c.header("Cache-Control", "no-store");
  await next();
});

// ---- Reading WebDAV answers ----

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeXml = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, code: string) =>
    code[0] === "#" ? String.fromCodePoint(code[1] === "x" ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1))) : (entities[code] ?? whole),
  );
const escapeXml = (text: string) => text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

interface DavEntry {
  /** Decoded path segments of the entry's address, after /dav/spaces/<id>. */
  href: string[];
  prop: (name: string) => string;
  folder: boolean;
  shared: boolean;
}

/** The entries of a multistatus answer, with only the properties the server did return. */
function entriesOf(xml: string): DavEntry[] {
  return xml
    .split(/<d:response>/)
    .slice(1)
    .map((block) => {
      const found = block
        .split(/<d:propstat>/)
        .slice(1)
        .filter((p) => /<d:status>HTTP\/1\.1 200/.test(p))
        .join("");
      const href = unescapeXml(block.match(/<d:href>([^<]*)</)?.[1] ?? "");
      return {
        href: href
          .split("/")
          .filter(Boolean)
          .slice(3)
          .map((s) => {
            try {
              return decodeURIComponent(s);
            } catch {
              return s;
            }
          }),
        prop: (name: string) => unescapeXml(found.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1] ?? ""),
        folder: /<d:resourcetype>\s*<d:collection\s*\/>/.test(found),
        shared: found.includes("<oc:share-type>"),
      };
    });
}

const PROPS = `<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:prop><oc:fileid/><oc:name/><oc:size/><d:getcontentlength/><d:getlastmodified/><d:resourcetype/><oc:permissions/><oc:share-types/></d:prop></d:propfind>`;

async function propfind(files: BackendClient, url: string, depth: 0 | 1, body = PROPS): Promise<DavEntry[]> {
  const res = check(await files(url, { method: "PROPFIND", headers: { depth: String(depth), "content-type": "application/xml" }, body }));
  return entriesOf(await res.text());
}

// ---- What a file is, judged by its name only ----

const images: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
};
// Shown as plain text, whatever they hold. HTML and SVG are in this list so they are never run.
const texts = new Set(
  "txt md markdown log csv tsv json xml yaml yml toml ini conf cfg env sh py rb js mjs ts tsx jsx css scss html htm svg rs go java c h cpp sql tex srt".split(" "),
);
type Preview = "image" | "text" | "pdf" | null;
const extOf = (name: string) => (name.includes(".") ? name.split(".").pop()!.toLowerCase() : "");
function previewOf(name: string): Preview {
  const ext = extOf(name);
  return images[ext] ? "image" : ext === "pdf" ? "pdf" : texts.has(ext) ? "text" : null;
}

interface Item {
  id: string;
  name: string;
  /** Path inside the root. */
  path: string;
  kind: "folder" | "file";
  size: number;
  /** ISO time, or null when the server gave none. */
  modified: string | null;
  preview: Preview;
  shared: boolean;
  canChange: boolean;
}

function itemOf(entry: DavEntry, path: string): Item {
  const name = entry.prop("oc:name") || path.split("/").pop() || "";
  const when = Date.parse(entry.prop("d:getlastmodified"));
  return {
    id: entry.prop("oc:fileid"),
    name,
    path,
    kind: entry.folder ? "folder" : "file",
    size: Number(entry.prop(entry.folder ? "oc:size" : "d:getcontentlength")) || 0,
    modified: Number.isNaN(when) ? null : new Date(when).toISOString(),
    preview: entry.folder ? null : previewOf(name),
    shared: entry.shared,
    canChange: /[DNV]/.test(entry.prop("oc:permissions")),
  };
}

type SortKey = "name" | "modified" | "size";
function sortItems<T extends Item>(items: T[], key: SortKey, desc: boolean): T[] {
  const by: Record<SortKey, (a: Item, b: Item) => number> = {
    name: byName,
    modified: (a, b) => (a.modified ?? "").localeCompare(b.modified ?? ""),
    size: (a, b) => a.size - b.size,
  };
  // Folders stay on top in either direction.
  return items.sort((a, b) => (a.kind !== b.kind ? (a.kind === "folder" ? -1 : 1) : (desc ? -1 : 1) * by[key](a, b) || byName(a, b)));
}

// ---- The personal space and its quota ----

interface Drive {
  id: string;
  driveType: string;
  quota?: { total?: number; used?: number };
}

routes.get("/space", async (c) => {
  const files = await filesFor(c);
  const res = check(await files("/graph/v1.0/me/drives"));
  const drives = ((await res.json()) as { value?: Drive[] }).value ?? [];
  const personal = drives.find((d) => d.driveType === "personal");
  if (!personal) refuse(502, "The file server has no personal space for this account.");
  const total = personal.quota?.total ?? 0;
  return c.json({
    root: personal.id,
    // A total of 0 means the server sets no limit.
    quota: { used: personal.quota?.used ?? 0, total: total > 0 ? total : null },
    chunkSize: CHUNK,
  });
});

// ---- Browse and search ----

routes.get("/list", async (c) => {
  const files = await filesFor(c);
  const root = rootOf(c.req.query("root"));
  const parts = segmentsOf(c.req.query("path"));
  const sort = (["name", "modified", "size"] as const).find((k) => k === c.req.query("sort")) ?? "name";
  const [self, ...children] = await propfind(files, dav(root, parts), 1);
  if (!self?.folder) refuse(404, "That folder no longer exists.");
  const base = pathOf(parts);
  const items = children.map((entry) => itemOf(entry, [base, entry.prop("oc:name")].filter(Boolean).join("/")));
  return c.json({
    root,
    path: base,
    crumbs: parts.map((name, i) => ({ name, path: pathOf(parts.slice(0, i + 1)) })),
    canAdd: /[CK]/.test(self.prop("oc:permissions")),
    items: sortItems(items, sort, c.req.query("dir") === "desc"),
  });
});

// Only the folders of one place, for the "move to" picker.
routes.get("/folders", async (c) => {
  const files = await filesFor(c);
  const root = rootOf(c.req.query("root"));
  const parts = segmentsOf(c.req.query("path"));
  const [self, ...children] = await propfind(files, dav(root, parts), 1);
  if (!self?.folder) refuse(404, "That folder no longer exists.");
  const base = pathOf(parts);
  const folders = children.filter((e) => e.folder).map((e) => ({ name: e.prop("oc:name"), path: [base, e.prop("oc:name")].filter(Boolean).join("/") }));
  return c.json({ path: base, parent: parts.length ? pathOf(parts.slice(0, -1)) : null, folders: folders.sort(byName) });
});

/** Asks OpenCloud's search index, and keeps to one space whatever else the index knows about. */
async function find(files: BackendClient, root: string, pattern: string) {
  const body = `<?xml version="1.0"?><oc:search-files xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><oc:search><oc:pattern>${escapeXml(
    pattern,
  )}</oc:pattern><oc:limit>100</oc:limit></oc:search><d:prop><oc:fileid/><oc:name/><oc:size/><d:getcontentlength/><d:getlastmodified/><d:resourcetype/><oc:permissions/></d:prop></oc:search-files>`;
  const res = check(await files(dav(root), { method: "REPORT", headers: { "content-type": "application/xml" }, body, signal: AbortSignal.timeout(20_000) }));
  return entriesOf(await res.text())
    .filter((entry) => entry.prop("oc:fileid").startsWith(`${root}!`) && entry.href.length > 0)
    .map((entry) => ({ ...itemOf(entry, pathOf(entry.href)), folderPath: pathOf(entry.href.slice(0, -1)) }));
}

// Files and folders by name. This server's index holds names only: OpenCloud reads inside files
// only when it is run with a text extractor, which the stock setup does not have.
routes.get("/search", async (c) => {
  const files = await filesFor(c);
  const root = rootOf(c.req.query("root"));
  // The query language gives meaning to quotes, colons and brackets, so only plain words go through.
  const words = (c.req.query("q") ?? "")
    .replace(/[^\p{L}\p{N}\s._-]/gu, " ")
    .trim()
    .slice(0, 100);
  if (words.length < 2) return c.json({ items: [] });
  return c.json({ items: sortItems(await find(files, root, `name:"*${words}*"`), "name", false) });
});

// The files of the personal space changed in the last 30 days, newest first.
routes.get("/recent", async (c) => {
  const files = await filesFor(c);
  const root = rootOf(c.req.query("root"));
  const items = (await find(files, root, 'mtime:"last 30 days"')).filter((item) => item.kind === "file");
  items.sort((a, b) => (b.modified ?? "").localeCompare(a.modified ?? ""));
  return c.json({ items: items.slice(0, 8) });
});

// ---- Change things ----

routes.post("/folder", async (c) => {
  const files = await filesFor(c);
  const body = await jsonBody(c);
  const parts = [...segmentsOf(body.path), nameOf(body.name)];
  check(await files(dav(rootOf(body.root), parts), { method: "MKCOL" }), "A file or folder with that name is already there.");
  return c.json({ path: pathOf(parts) }, 201);
});

// Rename (a new name), move (a new folder), or both. Stays inside one root.
routes.post("/move", async (c) => {
  const files = await filesFor(c);
  const body = await jsonBody(c);
  const root = rootOf(body.root);
  const from = segmentsOf(body.path);
  if (from.length === 0) refuse(400, "Pick a file or folder.");
  const folder = body.to === undefined ? from.slice(0, -1) : segmentsOf(body.to);
  const to = [...folder, body.name === undefined ? from.at(-1)! : nameOf(body.name)];
  if (pathOf(to) === pathOf(from)) return c.json({ path: pathOf(to) });
  if (pathOf(to).startsWith(`${pathOf(from)}/`)) refuse(400, "A folder cannot be moved into itself.");
  const res = await files(dav(root, from), {
    method: "MOVE",
    headers: { destination: files.url + dav(root, to), overwrite: "F" },
    signal: AbortSignal.timeout(SLOW),
  });
  check(res);
  return c.json({ path: pathOf(to) });
});

routes.post("/delete", async (c) => {
  const files = await filesFor(c);
  const body = await jsonBody(c);
  const parts = segmentsOf(body.path);
  if (parts.length === 0) refuse(400, "Pick a file or folder.");
  check(await files(dav(rootOf(body.root), parts), { method: "DELETE", signal: AbortSignal.timeout(SLOW) }));
  return c.json({ ok: true });
});

// ---- Trash ----

const KEY = /^[\w.-]{1,120}$/;
const trash = (root: string, key = "") => `/dav/spaces/trash-bin/${encodeURIComponent(root)}${key && `/${encodeURIComponent(key)}`}`;
function keyOf(value: unknown): string {
  if (typeof value !== "string" || !KEY.test(value)) refuse(400, "That item is not valid.");
  return value;
}

async function trashed(files: BackendClient, root: string) {
  const entries = await propfind(files, trash(root), 1, "");
  return entries.slice(1).map((entry) => {
    const when = Date.parse(entry.prop("oc:trashbin-delete-datetime"));
    return {
      key: entry.href.at(-1) ?? "",
      name: entry.prop("oc:trashbin-original-filename"),
      location: entry.prop("oc:trashbin-original-location"),
      kind: entry.folder ? ("folder" as const) : ("file" as const),
      size: Number(entry.prop("d:getcontentlength")) || 0,
      deleted: Number.isNaN(when) ? null : new Date(when).toISOString(),
    };
  });
}

routes.get("/trash", async (c) => {
  const files = await filesFor(c);
  const items = await trashed(files, rootOf(c.req.query("root")));
  items.sort((a, b) => (b.deleted ?? "").localeCompare(a.deleted ?? ""));
  return c.json({ items });
});

routes.post("/trash/restore", async (c) => {
  const files = await filesFor(c);
  const body = await jsonBody(c);
  const root = rootOf(body.root);
  const key = keyOf(body.key);
  const item = (await trashed(files, root)).find((t) => t.key === key);
  if (!item) refuse(404, "That item is no longer in the trash.");
  const restore = (to: string[]) =>
    files(trash(root, key), { method: "MOVE", headers: { destination: files.url + dav(root, to), overwrite: "F" }, signal: AbortSignal.timeout(SLOW) });
  const home = segmentsOf(item.location);
  let res = await restore(home);
  let path = pathOf(home);
  // The folder it came from may be gone too. It then goes back to the top level.
  if ((res.status === 409 || res.status === 404) && home.length > 1) {
    res.body?.cancel().catch(() => {});
    res = await restore(home.slice(-1));
    path = home.at(-1)!;
  }
  check(res, "Something with that name is in its old place. Rename or move that first.");
  return c.json({ path });
});

routes.post("/trash/delete", async (c) => {
  const files = await filesFor(c);
  const body = await jsonBody(c);
  // Without a key, the whole trash is emptied.
  const key = body.key === undefined ? "" : keyOf(body.key);
  check(await files(trash(rootOf(body.root), key), { method: "DELETE", signal: AbortSignal.timeout(SLOW) }));
  return c.json({ ok: true });
});

// ---- Upload, in pieces ----

/** A name that is free in the folder: "report.pdf", then "report (1).pdf", and so on. */
function freeName(wanted: string, taken: Set<string>): string {
  if (!taken.has(wanted.toLowerCase())) return wanted;
  const dot = wanted.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [wanted.slice(0, dot), wanted.slice(dot)] : [wanted, ""];
  for (let n = 1; n < 1000; n++) {
    const name = `${stem} (${n})${ext}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
  refuse(409, "Too many files share that name.");
}

const b64 = (text: string) => Buffer.from(text).toString("base64");
const ticketFor = (userId: string) => `${userId}:files-upload`;

// Starts an upload and answers with a ticket for its pieces. The ticket is the
// backend's upload address, encrypted for this user, so the browser cannot read it or use it elsewhere.
routes.post("/upload", async (c) => {
  const files = await filesFor(c);
  const body = await jsonBody(c);
  const root = rootOf(body.root);
  const folder = segmentsOf(body.path);
  const size = body.size;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) refuse(400, "Say how large the file is.");
  const [self, ...children] = await propfind(files, dav(root, folder), 1);
  if (!self?.folder) refuse(404, "That folder no longer exists.");
  // A file whose name is already in use is kept beside the old one, never written over it.
  const name = freeName(nameOf(body.name), new Set(children.map((e) => e.prop("oc:name").toLowerCase())));
  const meta = [`filename ${b64(name)}`];
  if (typeof body.modified === "number" && body.modified > 0) meta.push(`mtime ${b64(String(Math.floor(body.modified / 1000)))}`);
  const res = check(
    await files(dav(root, folder), {
      method: "POST",
      headers: { "tus-resumable": "1.0.0", "upload-length": String(size), "upload-metadata": meta.join(",") },
    }),
  );
  const location = res.headers.get("location");
  // An empty file is complete as soon as it is created, and has no pieces to send.
  if (!location && size > 0) refuse(502, "The file server did not start the upload.");
  // Only the path is kept, so the pieces go to the address this server uses for the backend.
  const at = location ? new URL(location, files.url) : null;
  return c.json({ ticket: at ? seal(at.pathname + at.search, ticketFor(files.user.id)) : null, name, chunkSize: CHUNK }, 201);
});

routes.patch("/upload", async (c) => {
  const files = await filesFor(c);
  const location = open(c.req.header("x-upload-ticket") ?? "", ticketFor(files.user.id));
  if (!location?.startsWith("/")) refuse(400, "That upload is not valid. Start it again.");
  const offset = Number(c.req.query("offset"));
  if (!Number.isSafeInteger(offset) || offset < 0) refuse(400, "That piece has no valid position.");
  if (Number(c.req.header("content-length")) > CHUNK) refuse(413, "That piece is too large.");
  const piece = new Uint8Array(await c.req.arrayBuffer());
  if (piece.byteLength > CHUNK) refuse(413, "That piece is too large.");
  const res = check(
    await files(location, {
      method: "PATCH",
      headers: { "tus-resumable": "1.0.0", "upload-offset": String(offset), "content-type": "application/offset+octet-stream" },
      body: piece,
      signal: AbortSignal.timeout(SLOW),
    }),
    "The upload lost its place. Start it again.",
  );
  return c.json({ offset: Number(res.headers.get("upload-offset")) || offset + piece.byteLength });
});

// Copies one mail attachment into the top of My files. The attachment is read through the mail
// routes with the person's own cookie, so it has to be one they can open.
const MAX_ATTACHMENT = 30 * 1024 * 1024;
routes.post("/from-mail", async (c) => {
  const files = await filesFor(c);
  const body = await jsonBody(c);
  const blobId = typeof body.blobId === "string" && /^[A-Za-z0-9_-]{1,255}$/.test(body.blobId) ? body.blobId : refuse(400, "That attachment is not valid.");
  const wanted = nameOf(typeof body.name === "string" ? body.name.replace(/[/\\\u0000-\u001f]/g, "_") : "attachment");
  const got = await mail.request(`/blob/${blobId}/${encodeURIComponent(wanted)}`, { headers: { cookie: c.req.header("cookie") ?? "" } });
  if (got.status === 404) refuse(404, "That attachment is not here any more.");
  if (!got.ok) refuse(502, "The mail server did not send the attachment.");
  const bytes = new Uint8Array(await got.arrayBuffer());
  if (bytes.byteLength > MAX_ATTACHMENT) refuse(413, "That attachment is too large to copy.");
  const drives = ((await check(await files("/graph/v1.0/me/drives")).json()) as { value?: Drive[] }).value ?? [];
  const root = drives.find((d) => d.driveType === "personal")?.id ?? refuse(502, "The file server has no personal space for this account.");
  const [, ...children] = await propfind(files, dav(root), 1);
  const name = freeName(wanted, new Set(children.map((e) => e.prop("oc:name").toLowerCase())));
  check(await files(dav(root, [name]), { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: bytes, signal: AbortSignal.timeout(SLOW) }));
  return c.json({ root, path: name, name }, 201);
});

// ---- Download and preview ----

// mode=download  always saved as a file.
// mode=inline    shown by the browser, for images and PDF only; text comes back as plain text.
// mode=thumb     a small picture of an image file.
routes.get("/content", async (c) => {
  const files = await filesFor(c);
  const root = rootOf(c.req.query("root"));
  const parts = segmentsOf(c.req.query("path"));
  const mode = c.req.query("mode") ?? "download";
  const thumb = mode === "thumb";
  const pass: Record<string, string> = { accept: "*/*" };
  const range = c.req.header("range");
  if (range && !thumb) pass.range = range;
  const answer = await files(dav(root, parts) + (thumb ? "?preview=1&x=480&y=360&scalingup=0&a=1" : ""), {
    headers: pass,
    // No time limit on the transfer itself. It ends when the browser goes away.
    signal: c.req.raw.signal,
  });
  // Asking for a part of an empty file. The browser is told so, and treats the file as empty.
  if (answer.status === 416) {
    answer.body?.cancel().catch(() => {});
    return c.body(null, 416);
  }
  const res = check(answer);
  // A shared file is its own root, so its name comes from the backend's answer.
  const sent = res.headers.get("content-disposition")?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  let name = parts.at(-1) ?? "download";
  try {
    if (parts.length === 0 && sent) name = decodeURIComponent(sent);
  } catch {}
  const kind = previewOf(name);
  const headers = new Headers({
    // Nothing served from here may run script or load anything, even if a browser is talked into showing it.
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    "x-content-type-options": "nosniff",
    "cache-control": "private, no-cache",
  });
  for (const h of ["content-length", "content-range", "accept-ranges", "etag", "last-modified"]) {
    const value = res.headers.get(h);
    if (value) headers.set(h, value);
  }
  const inline = mode === "inline" && kind !== null;
  if (thumb) {
    const type = res.headers.get("content-type")?.split(";")[0] ?? "";
    if (!["image/jpeg", "image/png", "image/gif", "image/webp"].includes(type)) {
      res.body?.cancel().catch(() => {});
      refuse(404, "There is no picture of that file.");
    }
    headers.set("content-type", type);
    headers.set("cache-control", "private, max-age=300");
  } else if (inline && kind === "image") {
    headers.set("content-type", images[extOf(name)]!);
  } else if (inline && kind === "pdf") {
    headers.set("content-type", "application/pdf");
    // The browser's PDF viewer does not start inside a sandbox.
    headers.set("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; object-src 'self'");
  } else if (inline) {
    headers.set("content-type", "text/plain; charset=utf-8");
  } else {
    headers.set("content-type", "application/octet-stream");
  }
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  headers.set("content-disposition", `${inline || thumb ? "inline" : "attachment"}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  return new Response(res.body, { status: res.status === 206 ? 206 : 200, headers });
});

// ---- Sharing ----

// OpenCloud's built-in roles. "edit" has one id for folders and one for files.
const VIEW = "b1e2218d-eef8-4d4c-b82d-0f1a1b48f3b5";
const EDIT = ["fb6c3e19-e378-47e5-b277-9732f9de6e21", "2d00ce52-1fc2-4dbc-8b95-a73b73395f5a"];
const roleName = (roles: string[] | undefined) => (roles?.some((r) => EDIT.includes(r)) ? "edit" : roles?.includes(VIEW) ? "view" : "other");

interface Permission {
  id: string;
  roles?: string[];
  grantedToV2?: { user?: { id?: string; displayName?: string }; group?: { displayName?: string } };
}
interface PermissionList {
  value?: Permission[];
  "@libre.graph.permissions.roles.allowedValues"?: { id: string }[];
}

const ITEM = /^[\w-]{1,80}\$[\w-]{1,80}![\w-]{1,80}$/;
/** The Graph address of an item, from the item id a listing gave. */
function graphItem(value: unknown): string {
  if (typeof value !== "string" || !ITEM.test(value)) refuse(400, "That item is not valid.");
  return `/graph/v1beta1/drives/${encodeURIComponent(value.split("!")[0]!)}/items/${encodeURIComponent(value)}`;
}

const people = (list: Permission[]) =>
  list
    .filter((p) => p.grantedToV2?.user || p.grantedToV2?.group)
    .map((p) => ({ id: p.id, name: p.grantedToV2?.user?.displayName || p.grantedToV2?.group?.displayName || "Someone", role: roleName(p.roles) }));

routes.get("/shares", async (c) => {
  const files = await filesFor(c);
  const res = check(await files(`${graphItem(c.req.query("id"))}/permissions`));
  const body = (await res.json()) as PermissionList;
  const allowed = (body["@libre.graph.permissions.roles.allowedValues"] ?? []).map((r) => r.id);
  return c.json({
    shares: people(body.value ?? []),
    // What the signed-in user may hand out here. Empty when they cannot share this item.
    roles: [allowed.includes(VIEW) && "view", allowed.some((id) => EDIT.includes(id)) && "edit"].filter(Boolean),
  });
});

routes.post("/shares", async (c) => {
  const files = await filesFor(c);
  const body = await jsonBody(c);
  const item = graphItem(body.id);
  const handle = typeof body.handle === "string" ? body.handle.trim().replace(/^@/, "").toLowerCase() : "";
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(handle)) refuse(400, "Enter the handle of the person to share with.");
  if (body.role !== "view" && body.role !== "edit") refuse(400, "Pick view or edit.");
  if (handle === files.user.handle.toLowerCase()) refuse(400, "That is your own handle.");

  // The app makes each person's OpenCloud account when they sign up, so a handle OpenCloud does not know is nobody's.
  const found = await files(`/graph/v1.0/users/${encodeURIComponent(handle)}`);
  if (found.status === 404) {
    found.body?.cancel().catch(() => {});
    refuse(404, `Nobody here has the handle ${handle}.`);
  }
  const person = (await check(found).json()) as { id?: string; onPremisesSamAccountName?: string };
  if (!person.id || person.onPremisesSamAccountName?.toLowerCase() !== handle) refuse(404, `Nobody called ${handle} was found.`);

  const allowed = ((await check(await files(`${item}/permissions`)).json()) as PermissionList)["@libre.graph.permissions.roles.allowedValues"] ?? [];
  const role = body.role === "view" ? allowed.find((r) => r.id === VIEW) : allowed.find((r) => EDIT.includes(r.id));
  if (!role) refuse(403, "You cannot share this item with that right.");

  const res = await files(`${item}/invite`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ recipients: [{ objectId: person.id, "@libre.graph.recipient.type": "user" }], roles: [role.id] }),
  });
  const made = (await check(res, `This is already shared with ${handle}. Remove that share to change it.`).json()) as { value?: Permission[] };
  return c.json({ shares: people(made.value ?? []) }, 201);
});

routes.delete("/shares", async (c) => {
  const files = await filesFor(c);
  const permission = c.req.query("permission") ?? "";
  if (!/^[\w:$!-]{1,200}$/.test(permission)) refuse(400, "That share is not valid.");
  check(await files(`${graphItem(c.req.query("id"))}/permissions/${encodeURIComponent(permission)}`, { method: "DELETE" }));
  return c.json({ ok: true });
});

interface SharedItem {
  id: string;
  name?: string;
  folder?: unknown;
  size?: number;
  lastModifiedDateTime?: string;
  parentReference?: { path?: string };
  permissions?: Permission[];
  createdBy?: { user?: { displayName?: string } };
  remoteItem?: SharedItem;
}

// with=me      what others shared with the signed-in user. Each item is a root of its own.
// with=others  what the signed-in user shared, and with whom.
routes.get("/shared", async (c) => {
  const files = await filesFor(c);
  const mine = c.req.query("with") === "others";
  const res = check(await files(`/graph/v1beta1/me/drive/${mine ? "sharedByMe" : "sharedWithMe"}`));
  const list = ((await res.json()) as { value?: SharedItem[] }).value ?? [];
  const items = list
    .map((entry) => {
      const item = mine ? entry : (entry.remoteItem ?? entry);
      const name = entry.name ?? item.name ?? "";
      const folder = (item.folder ?? entry.folder) !== undefined;
      const access = people(item.permissions ?? []);
      return {
        id: item.id,
        name,
        kind: folder ? ("folder" as const) : ("file" as const),
        size: item.size ?? 0,
        modified: item.lastModifiedDateTime ?? null,
        preview: folder ? null : previewOf(name),
        // Where it sits in the owner's own space. Only known for the user's own items.
        path: mine ? [...(item.parentReference?.path ?? "").split("/").filter(Boolean), name].join("/") : "",
        by: mine ? null : (item.createdBy?.user?.displayName ?? null),
        with: mine ? access.map((p) => p.name) : [],
        role: mine ? null : (access.find((p) => p.role !== "other")?.role ?? "view"),
      };
    })
    .filter((item) => typeof item.id === "string" && ROOT.test(item.id) && item.name);
  return c.json({ items: items.sort(byName) });
});

export default routes;
