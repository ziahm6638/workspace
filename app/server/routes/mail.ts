import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { type BackendClient, currentUser, mailFor } from "../backends.ts";
import { devUiOrigin, mailDomain, publicUrl } from "../config.ts";

// The mail feature's server routes, mounted at /api/mail by the list in ../index.ts.
// Everything goes to Stalwart over JMAP (RFC 8620 and 8621) as the signed-in user.
// Replies are shaped for the page: threads are joined, sorted and paged here.

const routes = new Hono();

/** One uploaded attachment may be this large. */
const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** All attachments of one message together may be this large. */
const MAX_MESSAGE_BYTES = 25 * 1024 * 1024;
const MAX_TEXT_CHARS = 500_000;
const MAX_RECIPIENTS = 100;
const PAGE = 30;

// biome-ignore lint/suspicious/noExplicitAny: JMAP replies are loosely shaped JSON.
type J = Record<string, any>;
type Call = [name: string, args: J, id: string];
type Role = "inbox" | "drafts" | "sent" | "junk" | "trash" | "archive";

const USING = ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", "urn:ietf:params:jmap:submission"];
const ID = /^[A-Za-z0-9_-]{1,255}$/;
const ADDRESS = /^[^\s@<>(),;:"]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*$/;
const ROLE_ORDER: Role[] = ["inbox", "drafts", "sent", "archive", "junk", "trash"];
const ROLE_LABEL: Record<Role, string> = { inbox: "Inbox", drafts: "Drafts", sent: "Sent", archive: "Archive", junk: "Junk", trash: "Trash" };

function fail(status: number, error: string, extra: J = {}): never {
  throw new HTTPException(status as 400, { res: Response.json({ error, ...extra }, { status }) });
}
const isId = (value: unknown): value is string => typeof value === "string" && ID.test(value);

// ---- Talking to Stalwart ---------------------------------------------------

interface Session {
  accountId: string;
  api: string;
  download: string;
  upload: string;
  roles: Partial<Record<Role, string>> | null;
  at: number;
}
const sessions = new Map<string, Session>();

// The session lists full addresses. Only their paths are kept, so the calls go to
// MAIL_URL even when Stalwart names itself by a public hostname the app cannot use.
const pathOf = (address: string) => address.replace(/^[a-z]+:\/\/[^/]+/i, "");

async function sessionFor(mail: BackendClient): Promise<Session> {
  const known = sessions.get(mail.user.id);
  if (known && known.at > Date.now() - 300_000) return known;
  const res = await mail("/jmap/session");
  if (!res.ok) fail(502, `The mail server refused the session (HTTP ${res.status}).`);
  const body = (await res.json()) as J;
  const accountId = body.primaryAccounts?.["urn:ietf:params:jmap:mail"];
  if (!isId(accountId) || typeof body.apiUrl !== "string") fail(502, "The mail server has no mailbox for this account.");
  const session: Session = {
    accountId,
    api: pathOf(body.apiUrl),
    download: pathOf(String(body.downloadUrl)),
    upload: pathOf(String(body.uploadUrl)),
    roles: null,
    at: Date.now(),
  };
  sessions.set(mail.user.id, session);
  return session;
}

interface Jmap {
  mail: BackendClient;
  session: Session;
  /** Sends the calls in one request. The result looks up a call's reply by its id and refuses an error reply. */
  call(calls: Call[]): Promise<(id: string) => J>;
}

async function jmapFor(c: Context): Promise<Jmap> {
  const mail = await mailFor(c);
  const session = await sessionFor(mail);
  const call = async (calls: Call[]) => {
    const withAccount = calls.map(([name, args, id]) => [name, { accountId: session.accountId, ...args }, id]);
    const res = await mail(session.api, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ using: USING, methodCalls: withAccount }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      sessions.delete(mail.user.id);
      fail(502, `The mail server answered HTTP ${res.status}.`);
    }
    const replies = ((await res.json()) as J).methodResponses as [string, J, string][];
    return (id: string) => {
      const reply = replies.find((r) => r[2] === id);
      if (!reply || reply[0] === "error") {
        const type = String(reply?.[1]?.type ?? "noReply");
        console.error(`JMAP call ${id} failed: ${type}`);
        if (type === "accountNotFound") sessions.delete(mail.user.id);
        fail(502, type === "requestTooLarge" ? "That is too much for one request." : "The mail server could not do that.");
      }
      return reply[1];
    };
  };
  return { mail, session, call };
}

/** The ids of the mailboxes with a special job. */
async function rolesFor(jmap: Jmap, fresh = false): Promise<Partial<Record<Role, string>>> {
  if (jmap.session.roles && !fresh) return jmap.session.roles;
  const reply = await jmap.call([["Mailbox/get", { properties: ["role"] }, "m"]]);
  const roles: Partial<Record<Role, string>> = {};
  for (const box of reply("m").list as J[]) if (ROLE_ORDER.includes(box.role)) roles[box.role as Role] ??= box.id;
  jmap.session.roles = roles;
  return roles;
}

// ---- Shaping ---------------------------------------------------------------

interface Person {
  name: string;
  email: string;
}
const people = (list: unknown): Person[] =>
  Array.isArray(list)
    ? list.filter((p) => p && typeof p.email === "string").map((p) => ({ name: typeof p.name === "string" ? p.name : "", email: p.email }))
    : [];
const has = (email: J, keyword: string) => email.keywords?.[keyword] === true;
const inBox = (email: J, id: string | undefined) => !!id && email.mailboxIds?.[id] === true;

/** The messages of a thread shown together: in Trash or Junk only what is there, elsewhere everything outside those two. */
function shown(emails: J[], mailboxId: string | undefined, roles: Partial<Record<Role, string>>): J[] {
  if (mailboxId && (mailboxId === roles.trash || mailboxId === roles.junk)) return emails.filter((e) => inBox(e, mailboxId));
  return emails.filter((e) => !inBox(e, roles.trash) && !inBox(e, roles.junk));
}

/** The messages of a thread an action from the list applies to. */
function acted(emails: J[], mailboxId: string | undefined, roles: Partial<Record<Role, string>>): J[] {
  if (mailboxId) return emails.filter((e) => inBox(e, mailboxId));
  const open = shown(emails, undefined, roles);
  const received = open.filter((e) => !inBox(e, roles.drafts) && !inBox(e, roles.sent));
  return received.length ? received : open;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** A rough plain-text reading of an HTML body, for messages that have no text part. */
function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|blockquote|table)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Math.min(Number(n), 0x10ffff)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n) => String.fromCodePoint(Math.min(Number.parseInt(n, 16), 0x10ffff)))
    .replace(/&([a-z]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const FULL = [
  "threadId", "mailboxIds", "keywords", "from", "to", "cc", "bcc", "replyTo", "subject", "receivedAt", "sentAt",
  "messageId", "inReplyTo", "references", "preview", "hasAttachment", "textBody", "htmlBody", "attachments", "bodyValues",
];
const BODY = {
  properties: FULL,
  bodyProperties: ["partId", "blobId", "size", "name", "type", "disposition", "cid"],
  fetchTextBodyValues: true,
  fetchHTMLBodyValues: true,
  maxBodyValueBytes: 1_000_000,
};

function fullMessage(e: J) {
  const value = (part: J) => String(e.bodyValues?.[part.partId]?.value ?? "");
  const textParts = (e.textBody as J[] | undefined) ?? [];
  const htmlParts = ((e.htmlBody as J[] | undefined) ?? []).filter((p) => p.type === "text/html");
  const text = textParts.map((p) => (p.type === "text/html" ? htmlToText(value(p)) : value(p))).join("\n").trimEnd();
  return {
    id: e.id as string,
    threadId: e.threadId as string,
    mailboxIds: Object.keys(e.mailboxIds ?? {}),
    from: people(e.from),
    to: people(e.to),
    cc: people(e.cc),
    bcc: people(e.bcc),
    replyTo: people(e.replyTo),
    subject: (e.subject as string) || "",
    date: (e.receivedAt ?? e.sentAt) as string,
    unread: !has(e, "$seen"),
    flagged: has(e, "$flagged"),
    draft: has(e, "$draft"),
    preview: (e.preview as string) || "",
    text,
    html: htmlParts.length ? htmlParts.map(value).join("\n") : null,
    truncated: Object.values((e.bodyValues ?? {}) as J).some((v) => v.isTruncated),
    attachments: ((e.attachments as J[] | undefined) ?? [])
      .filter((a) => isId(a.blobId))
      .map((a) => ({
        blobId: a.blobId as string,
        name: typeof a.name === "string" && a.name ? a.name : "attachment",
        type: typeof a.type === "string" ? a.type : "application/octet-stream",
        size: Number(a.size) || 0,
        cid: typeof a.cid === "string" ? a.cid : null,
        inline: a.disposition === "inline",
      })),
  };
}

// ---- Routes ----------------------------------------------------------------

// The backends live on sibling hostnames, which browsers treat as the same site, so check who is asking.
routes.use(async (c, next) => {
  const origin = c.req.header("origin");
  if (c.req.method !== "GET" && origin && origin !== new URL(publicUrl).origin && origin !== devUiOrigin) {
    return c.json({ error: "Not allowed from this page." }, 403);
  }
  // Who is asking comes before what they sent, so nobody without a session learns anything from an error.
  await currentUser(c);
  c.header("Cache-Control", "no-store");
  await next();
});

async function jsonBody(c: Context): Promise<J> {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "Send a JSON object.");
  return body as J;
}

// The mailboxes with their unread counts, and a state value that changes whenever any mail does.
routes.get("/mailboxes", async (c) => {
  const jmap = await jmapFor(c);
  const load = async () => {
    const reply = await jmap.call([
      ["Mailbox/get", { properties: ["name", "role", "parentId", "totalEmails", "unreadEmails", "unreadThreads", "totalThreads"] }, "m"],
      ["Email/get", { ids: [], properties: ["id"] }, "s"],
    ]);
    return { list: reply("m").list as J[], state: `${reply("m").state}.${reply("s").state}` };
  };
  let { list, state } = await load();
  // Stalwart starts an account without an Archive mailbox. The archive action needs one.
  if (!list.some((box) => box.role === "archive")) {
    const made = await jmap.call([["Mailbox/set", { create: { a: { name: "Archive", role: "archive", parentId: null } } }, "c"]]);
    if (made("c").created?.a) ({ list, state } = await load());
  }
  const roles: Partial<Record<Role, string>> = {};
  for (const box of list) if (ROLE_ORDER.includes(box.role)) roles[box.role as Role] ??= box.id;
  jmap.session.roles = roles;
  const order = (box: J) => (ROLE_ORDER.includes(box.role) ? ROLE_ORDER.indexOf(box.role) : ROLE_ORDER.length);
  const mailboxes = list
    .map((box) => ({
      id: box.id as string,
      name: ROLE_LABEL[box.role as Role] ?? (box.name as string),
      role: (ROLE_ORDER.includes(box.role) ? box.role : null) as Role | null,
      parentId: (box.parentId as string | null) ?? null,
      // Drafts counts what is waiting there. Every other mailbox counts unread conversations.
      count: box.role === "drafts" ? Number(box.totalEmails) || 0 : Number(box.unreadThreads) || 0,
      total: Number(box.totalThreads) || 0,
      rank: order(box),
    }))
    .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name))
    .map(({ rank: _rank, ...box }) => box);
  return c.json({ address: `${jmap.mail.user.handle}@${mailDomain}`, mailboxes, state, limits: { fileBytes: MAX_FILE_BYTES, messageBytes: MAX_MESSAGE_BYTES } });
});

function mailboxName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > 100 || /[\u0000-\u001f/]/.test(name)) fail(400, "Give the mailbox a name of up to 100 characters, without a slash.");
  return name;
}
const REFUSED_NAME = "The mail server refused that name. Another mailbox may already have it.";

routes.post("/mailboxes", async (c) => {
  const name = mailboxName((await jsonBody(c)).name);
  const jmap = await jmapFor(c);
  const reply = await jmap.call([["Mailbox/set", { create: { n: { name, parentId: null } } }, "c"]]);
  const made = reply("c").created?.n;
  if (!made) fail(409, REFUSED_NAME);
  return c.json({ id: made.id, name }, 201);
});

/** A mailbox the user made. The built-in ones cannot be renamed or deleted here. */
async function customMailbox(jmap: Jmap, id: string): Promise<J> {
  if (!isId(id)) fail(400, "That is not a mailbox id.");
  const reply = await jmap.call([["Mailbox/get", { ids: [id], properties: ["name", "role", "totalEmails"] }, "m"]]);
  const box = (reply("m").list as J[])[0];
  if (!box) fail(404, "That mailbox does not exist.");
  if (box.role) fail(403, "A built-in mailbox cannot be changed.");
  return box;
}

routes.patch("/mailboxes/:id", async (c) => {
  const name = mailboxName((await jsonBody(c)).name);
  const jmap = await jmapFor(c);
  const box = await customMailbox(jmap, c.req.param("id"));
  const reply = await jmap.call([["Mailbox/set", { update: { [box.id]: { name } } }, "u"]]);
  if (!reply("u").updated || !(box.id in reply("u").updated)) fail(409, REFUSED_NAME);
  return c.json({ id: box.id, name });
});

// Deleting a mailbox moves what is in it to Trash first, so nothing is lost by it.
routes.delete("/mailboxes/:id", async (c) => {
  const jmap = await jmapFor(c);
  const box = await customMailbox(jmap, c.req.param("id"));
  const { trash } = await rolesFor(jmap, true);
  if (!trash) fail(502, "The mail server has no Trash mailbox.");
  let moved = 0;
  for (let pass = 0; pass < 40; pass++) {
    const found = await jmap.call([["Email/query", { filter: { inMailbox: box.id }, limit: 250 }, "q"]]);
    const ids = found("q").ids as string[];
    if (!ids.length) break;
    const update = Object.fromEntries(ids.map((id) => [id, { mailboxIds: { [trash]: true } }]));
    const done = await jmap.call([["Email/set", { update }, "u"]]);
    const count = Object.keys(done("u").updated ?? {}).length;
    if (!count) fail(502, "The messages in that mailbox could not be moved to Trash.");
    moved += count;
  }
  const reply = await jmap.call([["Mailbox/set", { destroy: [box.id] }, "d"]]);
  if (!(reply("d").destroyed as string[] | undefined)?.includes(box.id)) fail(409, "The mail server would not delete that mailbox. It may still hold messages or other mailboxes.");
  jmap.session.roles = null;
  return c.json({ deleted: box.id, movedToTrash: moved });
});

const LIST = ["threadId", "mailboxIds", "keywords", "from", "to", "subject", "receivedAt", "preview", "hasAttachment"];

// One page of conversations, newest first: those of a mailbox, or with `q` those matching a search of the whole account.
routes.get("/threads", async (c) => {
  const mailboxId = c.req.query("mailbox");
  const q = c.req.query("q")?.trim().slice(0, 200) ?? "";
  const position = Math.max(0, Math.floor(Number(c.req.query("position")) || 0));
  const limit = Math.min(100, Math.max(1, Math.floor(Number(c.req.query("limit")) || PAGE)));
  if (!q && !isId(mailboxId)) fail(400, "Name a mailbox, or search with q.");
  const jmap = await jmapFor(c);
  const roles = await rolesFor(jmap);
  const scope = q ? undefined : mailboxId;

  const conditions: J[] = [];
  if (q) {
    conditions.push({ text: q });
    const hidden = [roles.trash, roles.junk].filter(Boolean);
    if (hidden.length) conditions.push({ inMailboxOtherThan: hidden });
  } else conditions.push({ inMailbox: scope });
  if (c.req.query("unread") === "1") conditions.push({ notKeyword: "$seen" });
  const filter = conditions.length === 1 ? conditions[0] : { operator: "AND", conditions };

  const reply = await jmap.call([
    ["Email/query", { filter, sort: [{ property: "receivedAt", isAscending: false }], collapseThreads: true, position, limit, calculateTotal: true }, "q"],
    ["Email/get", { "#ids": { resultOf: "q", name: "Email/query", path: "/ids" }, properties: ["threadId"] }, "g"],
    ["Thread/get", { "#ids": { resultOf: "g", name: "Email/get", path: "/list/*/threadId" } }, "t"],
    ["Email/get", { "#ids": { resultOf: "t", name: "Thread/get", path: "/list/*/emailIds" }, properties: LIST }, "e"],
  ]);
  const ids = reply("q").ids as string[];
  const emails = new Map((reply("e").list as J[]).map((e) => [e.id as string, e]));
  const members = new Map((reply("t").list as J[]).map((t) => [t.id as string, t.emailIds as string[]]));
  const me = `${jmap.mail.user.handle}@${mailDomain}`;
  const outgoing = !!scope && (scope === roles.sent || scope === roles.drafts);

  const threads = ids.flatMap((id) => {
    const top = emails.get(id);
    if (!top) return [];
    const all = (members.get(top.threadId) ?? [id]).flatMap((member) => emails.get(member) ?? []);
    const open = shown(all, scope, roles);
    const mine = scope ? all.filter((e) => inBox(e, scope)) : open;
    const names = new Set<string>();
    for (const e of outgoing ? [top] : open.filter((e) => !has(e, "$draft"))) {
      for (const p of people(outgoing ? e.to : e.from)) names.add(p.email.toLowerCase() === me ? "me" : p.name || p.email);
    }
    return [
      {
        id: top.threadId as string,
        emailId: id,
        subject: (top.subject as string) || "",
        who: [...names].slice(0, 4),
        outgoing,
        snippet: (top.preview as string) || "",
        date: top.receivedAt as string,
        unread: mine.some((e) => !has(e, "$seen")),
        flagged: open.some((e) => has(e, "$flagged")),
        attachment: mine.some((e) => e.hasAttachment),
        draft: has(top, "$draft"),
        count: Math.max(1, open.length),
        mailboxIds: Object.keys(top.mailboxIds ?? {}),
      },
    ];
  });
  const total = Number(reply("q").total) || 0;
  return c.json({ threads, total, next: position + ids.length < total && ids.length > 0 ? position + ids.length : null });
});

// One conversation with its messages in full, oldest first.
routes.get("/threads/:id", async (c) => {
  const id = c.req.param("id");
  const mailboxId = c.req.query("mailbox");
  if (!isId(id) || (mailboxId !== undefined && !isId(mailboxId))) fail(400, "That is not a conversation id.");
  const jmap = await jmapFor(c);
  const roles = await rolesFor(jmap);
  const reply = await jmap.call([
    ["Thread/get", { ids: [id] }, "t"],
    ["Email/get", { "#ids": { resultOf: "t", name: "Thread/get", path: "/list/*/emailIds" }, ...BODY }, "e"],
  ]);
  const messages = shown(reply("e").list as J[], mailboxId, roles)
    .map(fullMessage)
    .sort((a, b) => a.date.localeCompare(b.date));
  if (!messages.length) fail(404, "That conversation is not here any more.");
  const subject = messages.find((m) => m.subject)?.subject ?? "";
  return c.json({ id, subject, messages });
});

// One message in full. The composer uses it to open a draft.
routes.get("/messages/:id", async (c) => {
  const id = c.req.param("id");
  if (!isId(id)) fail(400, "That is not a message id.");
  const jmap = await jmapFor(c);
  const reply = await jmap.call([["Email/get", { ids: [id], ...BODY }, "e"]]);
  const email = (reply("e").list as J[])[0];
  if (!email) fail(404, "That message is not here any more.");
  return c.json(fullMessage(email));
});

const ACTIONS = ["read", "unread", "flag", "unflag", "move", "archive", "trash", "delete", "junk", "notjunk", "restore"] as const;
type Action = (typeof ACTIONS)[number];

// Changes messages. Name them by `emailIds`, or by `threadIds` with the `mailbox` the list is showing
// (none for search results). A move answers with `undo`, which the "restore" action takes back.
routes.post("/actions", async (c) => {
  const body = await jsonBody(c);
  const action = body.action as Action;
  if (!ACTIONS.includes(action)) fail(400, "That is not an action.");
  const jmap = await jmapFor(c);
  const roles = await rolesFor(jmap, action === "archive");

  if (action === "restore") {
    const entries = Object.entries((body.placements ?? {}) as J);
    const valid = entries.length > 0 && entries.length <= 500 && entries.every(([id, boxes]) => isId(id) && Array.isArray(boxes) && boxes.length > 0 && boxes.every(isId));
    if (!valid) fail(400, "Send the placements to restore.");
    const update = Object.fromEntries(entries.map(([id, boxes]) => [id, { mailboxIds: Object.fromEntries((boxes as string[]).map((b) => [b, true])) }]));
    const reply = await jmap.call([["Email/set", { update }, "u"]]);
    return c.json({ changed: Object.keys(reply("u").updated ?? {}).length });
  }

  const threadIds = Array.isArray(body.threadIds) ? body.threadIds : [];
  const emailIds = Array.isArray(body.emailIds) ? body.emailIds : [];
  const mailboxId = body.mailbox as string | undefined;
  if (!threadIds.every(isId) || !emailIds.every(isId) || (mailboxId !== undefined && !isId(mailboxId))) fail(400, "Those are not ids.");
  if (threadIds.length + emailIds.length === 0 || threadIds.length > 100 || emailIds.length > 500) fail(400, "Name between 1 and 100 conversations.");

  // Each group is the messages one conversation contributes, oldest first.
  const properties = ["threadId", "mailboxIds", "keywords", "receivedAt"];
  const groups: J[][] = [];
  if (threadIds.length) {
    const reply = await jmap.call([
      ["Thread/get", { ids: threadIds }, "t"],
      ["Email/get", { "#ids": { resultOf: "t", name: "Thread/get", path: "/list/*/emailIds" }, properties }, "e"],
    ]);
    const emails = new Map((reply("e").list as J[]).map((e) => [e.id as string, e]));
    for (const thread of reply("t").list as J[]) {
      const all = (thread.emailIds as string[]).flatMap((id) => emails.get(id) ?? []);
      groups.push(action === "unflag" ? shown(all, mailboxId, roles) : acted(all, mailboxId, roles));
    }
  }
  if (emailIds.length) {
    const reply = await jmap.call([["Email/get", { ids: emailIds, properties }, "e"]]);
    for (const email of reply("e").list as J[]) groups.push([email]);
  }
  for (const group of groups) group.sort((a, b) => String(a.receivedAt).localeCompare(String(b.receivedAt)));
  const every = groups.flat();
  const newest = groups.flatMap((group) => group.slice(-1));

  const update: J = {};
  const destroy: string[] = [];
  const undo: Record<string, string[]> = {};
  const moveTo = (target: string | undefined, label: string, extra: J = {}) => {
    if (!target) fail(409, `There is no ${label} mailbox.`);
    for (const e of every) {
      // A draft only ever leaves Drafts for Trash.
      if (has(e, "$draft") && action !== "trash") continue;
      if (Object.keys(e.mailboxIds ?? {}).join() === target) continue;
      undo[e.id] = Object.keys(e.mailboxIds ?? {});
      update[e.id] = { mailboxIds: { [target]: true }, ...extra };
    }
  };

  if (action === "read") for (const e of every) if (!has(e, "$seen")) update[e.id] = { "keywords/$seen": true };
  if (action === "unread") for (const e of newest) update[e.id] = { "keywords/$seen": null };
  if (action === "flag") for (const e of newest) update[e.id] = { "keywords/$flagged": true };
  if (action === "unflag") for (const e of every) if (has(e, "$flagged")) update[e.id] = { "keywords/$flagged": null };
  if (action === "archive") moveTo(roles.archive, "Archive");
  if (action === "trash") moveTo(roles.trash, "Trash");
  if (action === "junk") moveTo(roles.junk, "Junk", { "keywords/$junk": true, "keywords/$notjunk": null });
  if (action === "notjunk") moveTo(roles.inbox, "Inbox", { "keywords/$junk": null, "keywords/$notjunk": true });
  if (action === "move") {
    if (!isId(body.to)) fail(400, "Name the mailbox to move to.");
    moveTo(body.to, "such");
  }
  if (action === "delete") {
    // Only what is already in Trash, and drafts, can be deleted for good.
    for (const e of every) if (inBox(e, roles.trash) || has(e, "$draft")) destroy.push(e.id);
    if (!destroy.length) fail(409, "Only messages in Trash and drafts can be deleted for good.");
  }

  if (!Object.keys(update).length && !destroy.length) return c.json({ changed: 0 });
  const reply = await jmap.call([["Email/set", { update, destroy }, "u"]]);
  const updated = Object.keys(reply("u").updated ?? {});
  const destroyed = (reply("u").destroyed as string[] | undefined) ?? [];
  if (updated.length + destroyed.length === 0) fail(409, "The mail server did not change anything. The target mailbox may be gone.");
  const taken = Object.fromEntries(Object.entries(undo).filter(([id]) => updated.includes(id)));
  return c.json({ changed: updated.length + destroyed.length, ...(Object.keys(taken).length ? { undo: taken } : {}) });
});

// ---- Writing ---------------------------------------------------------------

function recipients(value: unknown, field: string): Person[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail(400, `${field} must be a list of addresses.`);
  return value.map((entry) => {
    const email = typeof entry?.email === "string" ? entry.email.trim() : "";
    if (email.length > 254 || !ADDRESS.test(email)) fail(400, `${field} has an address that does not look right: ${email.slice(0, 80) || "(empty)"}`);
    const name = typeof entry.name === "string" ? entry.name.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 200) : "";
    return { name, email };
  });
}

interface Outgoing {
  to: Person[];
  cc: Person[];
  bcc: Person[];
  subject: string;
  text: string;
  attachments: { blobId: string; name: string; type: string }[];
  draftId?: string;
  replyToId?: string;
  forwardOfId?: string;
}

function outgoing(body: J): Outgoing {
  const to = recipients(body.to, "To");
  const cc = recipients(body.cc, "Cc");
  const bcc = recipients(body.bcc, "Bcc");
  if (to.length + cc.length + bcc.length > MAX_RECIPIENTS) fail(400, `A message can go to at most ${MAX_RECIPIENTS} addresses.`);
  const subject = typeof body.subject === "string" ? body.subject.replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, 500) : "";
  const text = typeof body.text === "string" ? body.text : "";
  if (text.length > MAX_TEXT_CHARS) fail(400, "The message text is too long.");
  const files = Array.isArray(body.attachments) ? body.attachments : [];
  if (files.length > 50) fail(400, "A message can carry at most 50 attachments.");
  let bytes = 0;
  const attachments = files.map((file: J) => {
    if (!isId(file?.blobId)) fail(400, "An attachment is missing its upload.");
    bytes += Math.max(0, Number(file.size) || 0);
    const name = typeof file.name === "string" ? file.name.replace(/[\u0000-\u001f/\\]/g, "_").trim().slice(0, 200) : "";
    const type = typeof file.type === "string" && /^[\w.+-]+\/[\w.+-]+$/.test(file.type) ? file.type : "application/octet-stream";
    return { blobId: file.blobId as string, name: name || "attachment", type };
  });
  if (bytes > MAX_MESSAGE_BYTES) fail(413, `The attachments are over ${MAX_MESSAGE_BYTES / 1024 / 1024} MB together.`);
  for (const key of ["draftId", "replyToId", "forwardOfId"]) if (body[key] !== undefined && body[key] !== null && !isId(body[key])) fail(400, `${key} is not an id.`);
  return { to, cc, bcc, subject, text, attachments, draftId: body.draftId ?? undefined, replyToId: body.replyToId ?? undefined, forwardOfId: body.forwardOfId ?? undefined };
}

const SUBMIT_ERRORS: Record<string, string> = {
  invalidRecipients: "The mail server refused one of the addresses.",
  noRecipients: "Add at least one address.",
  tooManyRecipients: "That is too many addresses for one message.",
  forbiddenFrom: "The mail server does not let this account send from its address.",
  forbiddenMailFrom: "The mail server does not let this account send from its address.",
  forbiddenToSend: "This account is not allowed to send mail.",
  tooLarge: "The message is too large to send.",
  overQuota: "The mailbox is full.",
};

/** Stores the message in Drafts. With `send`, also hands it to the mail server for delivery and files it under Sent. */
async function write(c: Context, send: boolean) {
  const message = outgoing(await jsonBody(c));
  if (send && message.to.length + message.cc.length + message.bcc.length === 0) fail(400, "Add at least one address.");
  const jmap = await jmapFor(c);
  const roles = await rolesFor(jmap);
  if (!roles.drafts || !roles.sent) fail(502, "The mail server has no Drafts or Sent mailbox.");
  const me = `${jmap.mail.user.handle}@${mailDomain}`;

  const related = [message.replyToId, message.draftId].filter(Boolean);
  const before = await jmap.call([
    ["Identity/get", {}, "i"],
    ["Email/get", { ids: related, properties: ["messageId", "inReplyTo", "references", "keywords"] }, "e"],
  ]);
  const identities = before("i").list as J[];
  const identity = identities.find((i) => String(i.email).toLowerCase() === me) ?? identities[0];
  if (!identity) fail(502, "The mail server has no sending identity for this account.");
  const known = new Map((before("e").list as J[]).map((e) => [e.id as string, e]));
  const original = message.replyToId ? known.get(message.replyToId) : undefined;
  const oldDraft = message.draftId ? known.get(message.draftId) : undefined;
  if (message.replyToId && !original) fail(404, "The message being answered is not here any more.");

  // A reply names the message it answers, which is what keeps the two in one conversation.
  const threading: J = {};
  if (original?.messageId?.length) {
    threading.inReplyTo = original.messageId;
    threading.references = [...(original.references ?? original.inReplyTo ?? []), ...original.messageId].slice(-30);
  } else if (oldDraft?.inReplyTo?.length) {
    threading.inReplyTo = oldDraft.inReplyTo;
    threading.references = oldDraft.references ?? oldDraft.inReplyTo;
  }

  const email: J = {
    mailboxIds: { [roles.drafts]: true },
    keywords: { $draft: true, $seen: true },
    from: [{ name: identity.name || null, email: identity.email }],
    to: message.to,
    cc: message.cc,
    bcc: message.bcc,
    subject: message.subject,
    ...threading,
    bodyValues: { body: { value: message.text } },
    textBody: [{ partId: "body", type: "text/plain" }],
    attachments: message.attachments.map((a) => ({ ...a, disposition: "attachment" })),
  };
  const calls: Call[] = [["Email/set", { create: { m: email } }, "c"]];
  if (send) {
    const filed = { [`mailboxIds/${roles.drafts}`]: null, [`mailboxIds/${roles.sent}`]: true, "keywords/$draft": null };
    calls.push(["EmailSubmission/set", { create: { s: { identityId: identity.id, emailId: "#m" } }, onSuccessUpdateEmail: { "#s": filed } }, "s"]);
  }
  const reply = await jmap.call(calls);
  const made = reply("c").created?.m;
  if (!made) {
    const type = String(reply("c").notCreated?.m?.type ?? "unknown");
    console.error(`Email/set create failed: ${type}`);
    fail(type === "blobNotFound" ? 409 : 502, type === "blobNotFound" ? "An attachment is no longer on the server. Remove it and attach it again." : "The mail server could not store the message.");
  }

  // The new copy replaces the draft it came from.
  const tidy: Call[] = [];
  if (oldDraft && has(oldDraft, "$draft") && oldDraft.id !== made.id) tidy.push(["Email/set", { destroy: [oldDraft.id] }, "d"]);
  const sent = !send || !!reply("s").created?.s;
  if (send && sent) {
    const mark = message.replyToId ? "$answered" : message.forwardOfId ? "$forwarded" : null;
    const target = message.replyToId ?? message.forwardOfId;
    if (mark && target) tidy.push(["Email/set", { update: { [target]: { [`keywords/${mark}`]: true } } }, "k"]);
  }
  if (tidy.length) await jmap.call(tidy).catch(() => null);

  if (!sent) {
    const type = String(reply("s").notCreated?.s?.type ?? "unknown");
    console.error(`EmailSubmission/set failed: ${type}`);
    // It was stored but not sent, so it stays in Drafts under its new id.
    fail(422, `${SUBMIT_ERRORS[type] ?? "The mail server would not send the message."} It is saved in Drafts.`, { draftId: made.id });
  }
  return c.json({ id: made.id, threadId: made.threadId, sent: send }, send ? 200 : 201);
}

routes.post("/drafts", (c) => write(c, false));
routes.post("/send", (c) => write(c, true));

// Takes one file as the request body and stores it with the mail server, ready to be attached.
routes.post(
  "/upload",
  bodyLimit({ maxSize: MAX_FILE_BYTES, onError: (c) => c.json({ error: `A file can be at most ${MAX_FILE_BYTES / 1024 / 1024} MB.` }, 413) }),
  async (c) => {
    const bytes = await c.req.arrayBuffer();
    if (!bytes.byteLength) fail(400, "The file is empty.");
    if (bytes.byteLength > MAX_FILE_BYTES) fail(413, `A file can be at most ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
    const given = c.req.header("content-type")?.split(";")[0]?.trim() ?? "";
    const type = /^[\w.+-]+\/[\w.+-]+$/.test(given) ? given : "application/octet-stream";
    const { mail, session } = await jmapFor(c);
    const res = await mail(session.upload.replace("{accountId}", session.accountId), {
      method: "POST",
      headers: { "content-type": type },
      body: bytes,
      signal: AbortSignal.timeout(120_000),
    });
    const body = (await res.json().catch(() => null)) as J | null;
    if (!res.ok || !isId(body?.blobId)) fail(502, `The mail server did not take the file (HTTP ${res.status}).`);
    return c.json({ blobId: body.blobId, type, size: bytes.byteLength }, 201);
  },
);

// Pictures a message may show in place. Anything else, SVG included, is only ever a download.
const INLINE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

// An attachment, by the blob id the message lists. Sent as a download unless it is a plain picture asked for with ?inline=1.
routes.get("/blob/:blobId/:name", async (c) => {
  const blobId = c.req.param("blobId");
  if (!isId(blobId)) fail(400, "That is not an attachment id.");
  const name = (c.req.param("name") || "attachment").replace(/[\u0000-\u001f"\\/]/g, "_").slice(0, 200) || "attachment";
  const wanted = c.req.query("type") ?? "";
  const inline = c.req.query("inline") === "1" && INLINE_TYPES.includes(wanted);
  const { mail, session } = await jmapFor(c);
  const path = session.download
    .replace("{accountId}", session.accountId)
    .replace("{blobId}", blobId)
    .replace("{name}", encodeURIComponent(name))
    .replace("{type}", encodeURIComponent("application/octet-stream"));
  const res = await mail(path, { headers: { accept: "*/*" }, signal: AbortSignal.timeout(120_000) });
  if (res.status === 404) fail(404, "That attachment is not here any more.");
  if (!res.ok || !res.body) fail(502, `The mail server did not send the attachment (HTTP ${res.status}).`);
  const headers = new Headers({
    "Content-Type": inline ? wanted : "application/octet-stream",
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${name.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cross-Origin-Resource-Policy": "same-origin",
  });
  const length = res.headers.get("content-length");
  if (length) headers.set("Content-Length", length);
  return new Response(res.body, { headers });
});

export default routes;
