import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import { type BackendClient, chatFor } from "../backends.ts";
import { devUiOrigin, publicUrl } from "../config.ts";
import { toHtml } from "./chat/format.ts";
import { INLINE_IMAGES, type Item, learnName, localpart, type MatrixEvent, nameOf, quote, type QuotedParent, setName, shape } from "./chat/shape.ts";
import { type InviteRow, needs, powerOf, type RoomRow, SYNC_FILTER, type SyncBody, SyncState } from "./chat/sync.ts";

// The chat feature's server routes, mounted at /api/chat by the list in ../index.ts.
// Every route calls Tuwunel's Matrix client API as the signed-in user and answers
// with records made for the page. The Matrix access token never leaves this server.
const routes = new Hono();

/** The largest file a person may send, in bytes. Tuwunel's own default limit is a little higher. */
export const MAX_UPLOAD = 20 * 1024 * 1024;
const MAX_TEXT = 8000;
const V3 = "/_matrix/client/v3";

const fail = (status: number, error: string): never => {
  throw new HTTPException(status as 400, { res: Response.json({ error }, { status }) });
};

// The backends live on sibling hostnames, which browsers treat as the same site,
// so a request that changes something must come from this app's own pages.
routes.use(async (c, next) => {
  const origin = c.req.header("origin");
  const safe = c.req.method === "GET" || c.req.method === "HEAD";
  if (!safe && origin && origin !== new URL(publicUrl).origin && origin !== devUiOrigin) fail(403, "Not allowed from this page.");
  await next();
});

/** Calls the Matrix API and returns the JSON. A refusal becomes a plain message; the backend's own words are not passed on. */
async function mx<T = Record<string, unknown>>(
  chat: BackendClient,
  path: string,
  init: { method?: string; body?: unknown; signal?: AbortSignal; missing?: string } = {},
): Promise<T> {
  const res = await chat(path, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: init.body === undefined ? undefined : { "content-type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: init.signal,
  });
  const body = (await res.json().catch(() => null)) as (Record<string, unknown> & { errcode?: string }) | null;
  if (res.ok && body) return body as T;
  const code = body?.errcode;
  if (res.status === 404 || code === "M_NOT_FOUND") return fail(404, init.missing ?? "That was not found on the chat server.");
  if (res.status === 403 || code === "M_FORBIDDEN") return fail(403, "You are not allowed to do that here.");
  if (res.status === 429 || code === "M_LIMIT_EXCEEDED") return fail(429, "Too many requests. Wait a moment and try again.");
  if (res.status === 413 || code === "M_TOO_LARGE") return fail(413, "That is too large for the chat server.");
  if (res.status === 400) return fail(400, "The chat server did not accept that.");
  return fail(502, `The chat server answered HTTP ${res.status}.`);
}

/** Like mx, for a call that may find nothing. */
async function mxMaybe<T = Record<string, unknown>>(chat: BackendClient, path: string): Promise<T | null> {
  const res = await chat(path);
  if (res.status === 404) return null;
  if (!res.ok) return fail(res.status === 403 ? 403 : 502, res.status === 403 ? "You are not allowed to do that here." : `The chat server answered HTTP ${res.status}.`);
  return (await res.json().catch(() => null)) as T | null;
}

// The user's full Matrix name, asked once per account.
const matrixIds = new Map<string, string>();
async function whoami(chat: BackendClient): Promise<{ id: string; server: string }> {
  let id = matrixIds.get(chat.user.id);
  if (!id) {
    id = (await mx<{ user_id: string }>(chat, `${V3}/account/whoami`)).user_id;
    matrixIds.set(chat.user.id, id);
  }
  return { id, server: id.slice(id.indexOf(":") + 1) };
}

const enc = encodeURIComponent;
const ROOM_ID = /^![A-Za-z0-9._~:+=-]{1,255}$/;
const EVENT_ID = /^\$[A-Za-z0-9._~:+=-]{1,255}$/;
const HANDLE = /^[a-z0-9._=-]{1,64}$/;
const roomId = (c: Context) => {
  const id = c.req.param("id") ?? "";
  return ROOM_ID.test(id) ? id : fail(400, "That is not a conversation.");
};
const eventId = (value: unknown): string => (typeof value === "string" && EVENT_ID.test(value) ? value : fail(400, "That is not a message."));
const input = async (c: Context) => ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;

function text(value: unknown, what: string, max: number, required = true): string {
  if (value === undefined && !required) return "";
  if (typeof value !== "string") return fail(400, `${what} must be text.`);
  const trimmed = value.trim();
  if (required && !trimmed) return fail(400, `${what} cannot be empty.`);
  if (trimmed.length > max) return fail(400, `${what} can be at most ${max} characters.`);
  return trimmed;
}

/** "@handle:server" or a bare handle, as the full name of someone on this server. */
function userIdFrom(value: unknown, server: string): string {
  const typed = typeof value === "string" ? value.trim().toLowerCase() : "";
  const handle = typed.replace(/^@/, "").split(":")[0] ?? "";
  const given = typed.includes(":") ? typed.slice(typed.indexOf(":") + 1) : server;
  if (!HANDLE.test(handle)) return fail(400, "Enter a handle.");
  if (given !== server) return fail(400, `Only people on ${server} can be reached.`);
  return `@${handle}:${server}`;
}

async function mustExist(chat: BackendClient, userId: string) {
  const res = await chat(`${V3}/profile/${enc(userId)}`);
  if (res.status === 404) fail(404, `Nobody here has the handle ${localpart(userId)}.`);
  if (!res.ok) fail(502, `The chat server answered HTTP ${res.status}.`);
}

function messageContent(body: string, msgtype = "m.text") {
  const { html, rich } = toHtml(body);
  return rich ? { msgtype, body, format: "org.matrix.custom.html", formatted_body: html } : { msgtype, body };
}

// Quoted parents already looked up. The key includes the reader and the room, and
// the lookup is made as the reader, so a quote is only shown to someone who may read it.
const quotes = new Map<string, QuotedParent | null>();

/** Fills in the quoted parent of each reply, from the same batch when it is there, otherwise from the chat server. */
async function withQuotes(chat: BackendClient, room: string, items: Item[]): Promise<Item[]> {
  const here = new Map(items.map((item) => [item.id, item]));
  const lookups: Promise<void>[] = [];
  for (const item of items) {
    if (item.kind !== "message" || !item.replyTo) continue;
    const parent = here.get(item.replyTo);
    if (parent?.kind === "message") {
      item.reply = { id: parent.id, senderName: parent.senderName, text: (parent.file ? parent.file.name : parent.text).replace(/\s+/g, " ").slice(0, 140) };
      continue;
    }
    const key = `${chat.user.id} ${room} ${item.replyTo}`;
    if (quotes.has(key)) {
      item.reply = quotes.get(key) ?? undefined;
      continue;
    }
    if (lookups.length >= 12) continue;
    lookups.push(
      chat(`${V3}/rooms/${enc(room)}/event/${enc(item.replyTo)}`)
        .then(async (res) => {
          const found = res.ok ? quote((await res.json()) as MatrixEvent) : null;
          if (quotes.size > 5000) quotes.clear();
          quotes.set(key, found);
          if (found) item.reply = found;
        })
        .catch(() => {}),
    );
  }
  await Promise.all(lookups);
  return items;
}

// ---- Live updates -----------------------------------------------------------

// One long-lived reply per open chat page. While the page is connected, this
// server long-polls Matrix /sync for it and passes on what changed. Each message
// carries the sync token as its id, which the browser sends back when it
// reconnects, so nothing in between is missed. The polling stops when the
// browser goes away.
routes.get("/stream", async (c) => {
  const chat = await chatFor(c);
  const me = await whoami(chat);
  const asked = c.req.header("last-event-id") ?? c.req.query("since") ?? "";
  let since: string | null = /^[A-Za-z0-9._~+=-]{1,200}$/.test(asked) ? asked : null;
  // Bun closes a reply that stays silent for ten seconds. This one is meant to stay open.
  (c.env as { timeout?: (req: Request, seconds: number) => void } | undefined)?.timeout?.(c.req.raw, 0);

  return streamSSE(c, async (stream) => {
    const gone = new AbortController();
    stream.onAbort(() => gone.abort());
    c.req.raw.signal.addEventListener("abort", () => gone.abort());
    const ping = setInterval(() => void stream.writeSSE({ event: "ping", data: "" }), 8000);
    const state = new SyncState(me.id);
    let first = true;
    try {
      while (!gone.signal.aborted) {
        const query = new URLSearchParams({ filter: SYNC_FILTER, timeout: first ? "0" : "25000" });
        if (since) query.set("since", since);
        // After a reconnect, ask for every room's state again along with the messages since the token.
        if (first && since) query.set("full_state", "true");
        const res = await chat(`${V3}/sync?${query}`, { signal: AbortSignal.any([gone.signal, AbortSignal.timeout(first ? 20_000 : 40_000)]) });
        if (!res.ok) {
          await res.body?.cancel();
          if (first && since) {
            since = null; // The token is no longer accepted. Start over.
            continue;
          }
          throw new Error(`sync answered HTTP ${res.status}`);
        }
        const body = (await res.json()) as SyncBody & { next_batch: string };
        const out = state.apply(body, { everything: first, quiet: first && !since });
        for (const timeline of out.timelines) await withQuotes(chat, timeline.roomId, timeline.items);
        const data = first ? { ...out, me: { id: me.id, handle: localpart(me.id), name: nameOf(me.id) }, server: me.server, resumed: since !== null } : out;
        since = body.next_batch;
        await stream.writeSSE({ event: first ? "ready" : "sync", id: since, data: JSON.stringify(data), retry: first ? 3000 : undefined });
        first = false;
      }
    } catch (error) {
      if (!gone.signal.aborted) {
        console.error("Chat stream stopped:", error instanceof Error ? error.message : error);
        await stream.writeSSE({ event: "fail", data: JSON.stringify({ error: "The chat server stopped answering." }) });
      }
    } finally {
      clearInterval(ping);
    }
  });
});

// ---- Outside the chat page: unread counts and search -------------------------

// The same filter as the page's, with fewer messages per room and no typing or receipts.
const GLANCE_FILTER = JSON.stringify({
  ...(JSON.parse(SYNC_FILTER) as Record<string, unknown>),
  room: { timeline: { limit: 5, lazy_load_members: true }, state: { lazy_load_members: true }, ephemeral: { types: [] }, account_data: { types: [] } },
});
const glances = new Map<string, { at: number; value: Promise<{ rooms: RoomRow[]; invites: InviteRow[] }> }>();

/** The user's rooms and invites as one sync from nothing reports them. Kept for a few seconds, since several parts of the app ask at once. */
function glance(chat: BackendClient, me: string) {
  const known = glances.get(chat.user.id);
  if (known && Date.now() - known.at < 10_000) return known.value;
  const value = (async () => {
    const query = new URLSearchParams({ filter: GLANCE_FILTER, timeout: "0" });
    const body = await mx<SyncBody>(chat, `${V3}/sync?${query}`, { signal: AbortSignal.timeout(15_000) });
    const out = new SyncState(me).apply(body, { everything: true, quiet: true });
    return { rooms: out.rooms, invites: out.invites ?? [] };
  })();
  if (glances.size > 2000) glances.clear();
  glances.set(chat.user.id, { at: Date.now(), value });
  value.catch(() => glances.delete(chat.user.id));
  return value;
}

// What the sidebar badge and the home page show: how much is unread, and where.
routes.get("/summary", async (c) => {
  const chat = await chatFor(c);
  const me = await whoami(chat);
  const { rooms, invites } = await glance(chat, me.id);
  const unread = rooms.filter((room) => room.unread > 0).sort((a, b) => b.ts - a.ts);
  c.header("Cache-Control", "no-store");
  return c.json({
    unread: unread.reduce((sum, room) => sum + room.unread, 0),
    invites: invites.length,
    rooms: unread.slice(0, 6).map((room) => ({ id: room.id, name: room.name, kind: room.kind, unread: room.unread, last: room.last ? (room.kind === "dm" ? room.last.text : `${room.last.senderName}: ${room.last.text}`) : "", ts: room.ts })),
  });
});

// Conversations by name, and messages by their text. The chat server searches only rooms the user is in.
routes.get("/search", async (c) => {
  const chat = await chatFor(c);
  const me = await whoami(chat);
  const q = (c.req.query("q") ?? "").trim().slice(0, 100);
  c.header("Cache-Control", "no-store");
  if (q.length < 2) return c.json({ rooms: [], messages: [], messageSearch: true });
  const { rooms } = await glance(chat, me.id);
  const names = new Map(rooms.map((room) => [room.id, room.name]));
  const needle = q.toLowerCase();
  const matching = rooms
    .filter((room) => room.name.toLowerCase().includes(needle) || room.topic.toLowerCase().includes(needle))
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 6)
    .map((room) => ({ id: room.id, name: room.name, kind: room.kind, topic: room.topic, ts: room.ts }));

  interface Hit {
    result?: MatrixEvent & { room_id?: string };
  }
  let messages: { roomId: string; room: string; eventId: string; sender: string; text: string; ts: number }[] = [];
  let messageSearch = true;
  try {
    const found = await mx<{ search_categories?: { room_events?: { results?: Hit[] } } }>(chat, `${V3}/search`, {
      body: { search_categories: { room_events: { search_term: q, keys: ["content.body"], order_by: "recent", filter: { limit: 8 } } } },
      signal: AbortSignal.timeout(8000),
    });
    messages = (found.search_categories?.room_events?.results ?? []).flatMap((hit) => {
      const event = hit.result;
      const body = event?.content?.body;
      if (!event?.event_id || !event.room_id || !event.sender || typeof body !== "string" || !names.has(event.room_id)) return [];
      return [{ roomId: event.room_id, room: names.get(event.room_id)!, eventId: event.event_id, sender: nameOf(event.sender), text: body.replace(/\s+/g, " ").slice(0, 200), ts: event.origin_server_ts ?? 0 }];
    });
  } catch {
    // Not every Matrix server has message search. The names above still stand.
    messageSearch = false;
  }
  return c.json({ rooms: matching, messages, messageSearch });
});

// ---- Profile ----------------------------------------------------------------

routes.get("/me", async (c) => {
  const chat = await chatFor(c);
  const me = await whoami(chat);
  const profile = await mxMaybe<{ displayname?: string }>(chat, `${V3}/profile/${enc(me.id)}`);
  const name = typeof profile?.displayname === "string" && profile.displayname.trim() ? profile.displayname.trim() : localpart(me.id);
  return c.json({ id: me.id, handle: localpart(me.id), name, server: me.server, maxUpload: MAX_UPLOAD });
});

routes.put("/me", async (c) => {
  const chat = await chatFor(c);
  const me = await whoami(chat);
  const name = text((await input(c)).name, "The name", 64);
  await mx(chat, `${V3}/profile/${enc(me.id)}/displayname`, { method: "PUT", body: { displayname: name } });
  setName(me.id, name);
  return c.json({ name });
});

// ---- Rooms ------------------------------------------------------------------

routes.post("/rooms", async (c) => {
  const chat = await chatFor(c);
  const body = await input(c);
  const name = text(body.name, "The name", 80);
  const topic = text(body.topic, "The topic", 300, false);
  if (body.visibility !== "private" && body.visibility !== "public") fail(400, "Choose who can see the channel.");
  const open = body.visibility === "public";
  const made = await mx<{ room_id: string }>(chat, `${V3}/createRoom`, {
    body: { name, ...(topic ? { topic } : {}), preset: open ? "public_chat" : "private_chat", visibility: open ? "public" : "private" },
  });
  return c.json({ id: made.room_id }, 201);
});

/** Adds a room to the user's list of direct rooms, which is what marks it as a direct message. */
async function markDirect(chat: BackendClient, me: string, room: string, other: string) {
  const path = `${V3}/user/${enc(me)}/account_data/m.direct`;
  const list = ((await mxMaybe<Record<string, unknown>>(chat, path)) ?? {}) as Record<string, unknown>;
  const rooms = Array.isArray(list[other]) ? (list[other] as unknown[]).filter((id) => typeof id === "string") : [];
  if (rooms.includes(room)) return;
  await mx(chat, path, { method: "PUT", body: { ...list, [other]: [...rooms, room] } });
}

// Opens the direct message with someone, making it when there is none yet.
routes.post("/dms", async (c) => {
  const chat = await chatFor(c);
  const me = await whoami(chat);
  const other = userIdFrom((await input(c)).handle, me.server);
  if (other === me.id) fail(400, "That is your own handle.");
  await mustExist(chat, other);

  const list = (await mxMaybe<Record<string, unknown>>(chat, `${V3}/user/${enc(me.id)}/account_data/m.direct`)) ?? {};
  const known = Array.isArray(list[other]) ? (list[other] as unknown[]).filter((id): id is string => typeof id === "string") : [];
  if (known.length) {
    const mine = new Set((await mx<{ joined_rooms: string[] }>(chat, `${V3}/joined_rooms`)).joined_rooms);
    for (const id of known.filter((room) => mine.has(room))) {
      const member = await mxMaybe<{ membership?: string }>(chat, `${V3}/rooms/${enc(id)}/state/m.room.member/${enc(other)}`);
      // Someone who left is asked back in, so the conversation carries on in one place.
      if (member?.membership === "leave") await mx(chat, `${V3}/rooms/${enc(id)}/invite`, { body: { user_id: other } });
      if (member?.membership === "join" || member?.membership === "invite" || member?.membership === "leave") return c.json({ id });
    }
  }
  const made = await mx<{ room_id: string }>(chat, `${V3}/createRoom`, {
    body: { is_direct: true, invite: [other], preset: "trusted_private_chat", visibility: "private" },
  });
  await markDirect(chat, me.id, made.room_id, other);
  return c.json({ id: made.room_id }, 201);
});

// Channels anyone on this server can join.
routes.get("/directory", async (c) => {
  const chat = await chatFor(c);
  const term = (c.req.query("q") ?? "").trim().slice(0, 80);
  const found = await mx<{ chunk?: Record<string, unknown>[] }>(chat, `${V3}/publicRooms`, {
    body: { limit: 50, ...(term ? { filter: { generic_search_term: term } } : {}) },
  });
  const channels = (found.chunk ?? [])
    .filter((room) => typeof room.room_id === "string")
    .map((room) => ({
      id: room.room_id as string,
      name: (typeof room.name === "string" && room.name) || "Unnamed channel",
      topic: typeof room.topic === "string" ? room.topic.slice(0, 300) : "",
      members: typeof room.num_joined_members === "number" ? room.num_joined_members : 0,
    }))
    .sort((a, b) => b.members - a.members || a.name.localeCompare(b.name));
  return c.json({ channels });
});

// Joins a visible channel, or accepts an invite. `directWith` marks an accepted invite as a direct message.
routes.post("/rooms/:id/join", async (c) => {
  const chat = await chatFor(c);
  const id = roomId(c);
  const me = await whoami(chat);
  const body = await input(c);
  if (body.directWith !== undefined) {
    const other = userIdFrom(body.directWith, me.server);
    if (other !== me.id) await markDirect(chat, me.id, id, other);
  }
  await mx(chat, `${V3}/join/${enc(id)}`, { body: {}, missing: "That conversation no longer exists." });
  return c.json({ id });
});

// Leaves a conversation, or declines an invite to it.
routes.post("/rooms/:id/leave", async (c) => {
  const chat = await chatFor(c);
  const id = roomId(c);
  await mx(chat, `${V3}/rooms/${enc(id)}/leave`, { body: {} });
  await chat(`${V3}/rooms/${enc(id)}/forget`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => {});
  return c.json({ ok: true });
});

routes.put("/rooms/:id", async (c) => {
  const chat = await chatFor(c);
  const id = roomId(c);
  const body = await input(c);
  if (body.name === undefined && body.topic === undefined) fail(400, "Nothing to change.");
  if (body.name !== undefined) {
    await mx(chat, `${V3}/rooms/${enc(id)}/state/m.room.name`, { method: "PUT", body: { name: text(body.name, "The name", 80) } });
  }
  if (body.topic !== undefined) {
    await mx(chat, `${V3}/rooms/${enc(id)}/state/m.room.topic`, { method: "PUT", body: { topic: text(body.topic, "The topic", 300, false) } });
  }
  return c.json({ ok: true });
});

routes.post("/rooms/:id/invite", async (c) => {
  const chat = await chatFor(c);
  const id = roomId(c);
  const me = await whoami(chat);
  const other = userIdFrom((await input(c)).handle, me.server);
  if (other === me.id) fail(400, "That is your own handle.");
  await mustExist(chat, other);
  const member = await mxMaybe<{ membership?: string }>(chat, `${V3}/rooms/${enc(id)}/state/m.room.member/${enc(other)}`);
  if (member?.membership === "join") fail(409, `${nameOf(other)} is already here.`);
  if (member?.membership === "invite") fail(409, `${nameOf(other)} has already been invited.`);
  await mx(chat, `${V3}/rooms/${enc(id)}/invite`, { body: { user_id: other } });
  return c.json({ id: other, handle: localpart(other), name: nameOf(other) });
});

routes.get("/rooms/:id/members", async (c) => {
  const chat = await chatFor(c);
  const id = roomId(c);
  const me = await whoami(chat);
  const [list, power, create] = await Promise.all([
    mx<{ chunk?: MatrixEvent[] }>(chat, `${V3}/rooms/${enc(id)}/members?not_membership=leave`),
    mxMaybe<Record<string, unknown>>(chat, `${V3}/rooms/${enc(id)}/state/m.room.power_levels`),
    chat(`${V3}/rooms/${enc(id)}/state/m.room.create?format=event`).then((res) => (res.ok ? (res.json() as Promise<MatrixEvent>) : null)),
  ]);
  const extra = create?.content?.additional_creators;
  const creators = [create?.sender, ...(Array.isArray(extra) ? extra : [])].filter((who): who is string => typeof who === "string");
  const levels = power ?? {};
  const moderator = Math.min(needs(levels, "m.room.name"), 50);
  const members = (list.chunk ?? [])
    .filter((event) => event.state_key && (event.content?.membership === "join" || event.content?.membership === "invite"))
    .map((event) => {
      learnName(event);
      const who = event.state_key!;
      const level = powerOf(who, creators, levels, id);
      return {
        id: who,
        handle: localpart(who),
        name: nameOf(who),
        invited: event.content?.membership === "invite",
        role: level >= 100 ? "Owner" : level >= moderator && level > 0 ? "Moderator" : null,
        me: who === me.id,
      };
    })
    .sort((a, b) => Number(a.invited) - Number(b.invited) || a.name.localeCompare(b.name));
  return c.json({ members });
});

// ---- Messages ---------------------------------------------------------------

// One page of history, oldest first. `from` is the `prev` of the page after it; without it, the newest page.
routes.get("/rooms/:id/messages", async (c) => {
  const chat = await chatFor(c);
  const id = roomId(c);
  const from = c.req.query("from") ?? "";
  if (from && !/^[A-Za-z0-9._~+=-]{1,300}$/.test(from)) fail(400, "That page does not exist.");
  const query = new URLSearchParams({ dir: "b", limit: "40", filter: JSON.stringify({ lazy_load_members: true }) });
  if (from) query.set("from", from);
  const page = await mx<{ chunk?: MatrixEvent[]; state?: MatrixEvent[]; end?: string }>(chat, `${V3}/rooms/${enc(id)}/messages?${query}`, {
    missing: "That conversation was not found.",
  });
  for (const event of page.state ?? []) learnName(event);
  const chunk = (page.chunk ?? []).reverse();
  for (const event of chunk) learnName(event);
  const items = chunk.map(shape).filter((item): item is Item => item !== null);
  return c.json({ items: await withQuotes(chat, id, items), prev: chunk.length && page.end ? page.end : null });
});

async function send(chat: BackendClient, room: string, type: string, content: Record<string, unknown>): Promise<string> {
  const path = `${V3}/rooms/${enc(room)}/send/${type}/${crypto.randomUUID()}`;
  return (await mx<{ event_id: string }>(chat, path, { method: "PUT", body: content })).event_id;
}

/** What the page shows for an event this server has just sent, so it appears before the live update comes round. */
async function echo(chat: BackendClient, room: string, me: string, id: string, content: Record<string, unknown>) {
  const item = shape({ type: "m.room.message", event_id: id, sender: me, origin_server_ts: Date.now(), content });
  return item ? (await withQuotes(chat, room, [item]))[0]! : fail(502, "The message was sent but could not be shown.");
}

routes.post("/rooms/:id/messages", async (c) => {
  const chat = await chatFor(c);
  const id = roomId(c);
  const me = await whoami(chat);
  const body = await input(c);
  const content: Record<string, unknown> = messageContent(text(body.text, "The message", MAX_TEXT));
  if (body.replyTo !== undefined) content["m.relates_to"] = { "m.in_reply_to": { event_id: eventId(body.replyTo) } };
  return c.json({ item: await echo(chat, id, me.id, await send(chat, id, "m.room.message", content), content) }, 201);
});

// Changes the text of one of the user's own messages.
routes.put("/rooms/:id/messages/:event", async (c) => {
  const chat = await chatFor(c);
  const id = roomId(c);
  const target = eventId(c.req.param("event"));
  const me = await whoami(chat);
  const next = text((await input(c)).text, "The message", MAX_TEXT);
  const original = await mx<MatrixEvent>(chat, `${V3}/rooms/${enc(id)}/event/${enc(target)}`, { missing: "That message no longer exists." });
  const kind = original.content?.msgtype;
  if (original.type !== "m.room.message" || original.sender !== me.id) fail(403, "You can only edit your own messages.");
  if (kind !== "m.text" && kind !== "m.emote") fail(400, "Only text messages can be edited.");
  const fresh = messageContent(next, kind as string);
  const content = {
    ...messageContent(`* ${next}`, kind as string),
    "m.new_content": fresh,
    "m.relates_to": { rel_type: "m.replace", event_id: target },
  };
  const sent = await send(chat, id, "m.room.message", content);
  const item = shape({ type: "m.room.message", event_id: sent, sender: me.id, origin_server_ts: Date.now(), content });
  return c.json({ item });
});

// Deletes a message or takes back a reaction. The chat server decides whether the user may.
routes.delete("/rooms/:id/events/:event", async (c) => {
  const chat = await chatFor(c);
  const id = roomId(c);
  const target = eventId(c.req.param("event"));
  const path = `${V3}/rooms/${enc(id)}/redact/${enc(target)}/${crypto.randomUUID()}`;
  const done = await mx<{ event_id: string }>(chat, path, { method: "PUT", body: {} });
  return c.json({ item: { kind: "redaction", id: done.event_id, ts: Date.now(), target } });
});

routes.post("/rooms/:id/reactions", async (c) => {
  const chat = await chatFor(c);
  const id = roomId(c);
  const me = await whoami(chat);
  const body = await input(c);
  const target = eventId(body.eventId);
  const key = typeof body.key === "string" ? body.key.trim() : "";
  if (!key || key.length > 16 || /[\s<>&"']/.test(key)) fail(400, "Pick an emoji.");
  const content = { "m.relates_to": { rel_type: "m.annotation", event_id: target, key } };
  const sent = await send(chat, id, "m.reaction", content);
  return c.json({ item: shape({ type: "m.reaction", event_id: sent, sender: me.id, origin_server_ts: Date.now(), content }) }, 201);
});

// Marks the conversation as read up to a message, which also clears its unread count.
routes.post("/rooms/:id/read", async (c) => {
  const chat = await chatFor(c);
  const id = roomId(c);
  const upTo = eventId((await input(c)).eventId);
  await mx(chat, `${V3}/rooms/${enc(id)}/read_markers`, { body: { "m.fully_read": upTo, "m.read": upTo } });
  return c.json({ ok: true });
});

routes.put("/rooms/:id/typing", async (c) => {
  const chat = await chatFor(c);
  const id = roomId(c);
  const me = await whoami(chat);
  const typing = (await input(c)).typing === true;
  await mx(chat, `${V3}/rooms/${enc(id)}/typing/${enc(me.id)}`, { method: "PUT", body: typing ? { typing, timeout: 8000 } : { typing } });
  return c.json({ ok: true });
});

// ---- Files ------------------------------------------------------------------

const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,60}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,60}$/;
const pixels = (value: unknown) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n <= 32_768 ? n : undefined;
};

// Sends a file into a conversation: a form with `file`, and for images `w` and `h` in pixels.
routes.post("/rooms/:id/files", async (c) => {
  const chat = await chatFor(c);
  const id = roomId(c);
  const me = await whoami(chat);
  const tooLarge = `Files can be at most ${MAX_UPLOAD / 1024 / 1024} MB.`;
  if (Number(c.req.header("content-length") ?? 0) > MAX_UPLOAD + 64 * 1024) fail(413, tooLarge);
  const form = await c.req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return fail(400, "Choose a file to send.");
  if (file.size === 0) fail(400, "That file is empty.");
  if (file.size > MAX_UPLOAD) fail(413, tooLarge);
  const name = (file.name || "file").replace(/[\u0000-\u001f\u007f/\\]/g, "_").slice(0, 200) || "file";
  const given = file.type.split(";")[0]!.trim().toLowerCase();
  const mime = MIME.test(given) ? given : "application/octet-stream";

  const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(120_000)]);
  const res = await chat(`/_matrix/media/v3/upload?filename=${enc(name)}`, {
    method: "POST",
    headers: { "content-type": mime },
    body: await file.arrayBuffer(),
    signal,
  });
  const stored = (await res.json().catch(() => null)) as { content_uri?: string } | null;
  if (res.status === 413) fail(413, "That is too large for the chat server.");
  if (!res.ok || typeof stored?.content_uri !== "string") return fail(502, `The chat server did not take the file (HTTP ${res.status}).`);

  const image = INLINE_IMAGES.has(mime);
  const info: Record<string, unknown> = { mimetype: mime, size: file.size };
  const [w, h] = [pixels(form?.get("w")), pixels(form?.get("h"))];
  if (image && w && h) Object.assign(info, { w, h });
  const content: Record<string, unknown> = { msgtype: image ? "m.image" : "m.file", body: name, filename: name, url: stored.content_uri, info };
  const reply = form?.get("replyTo");
  if (typeof reply === "string" && reply) content["m.relates_to"] = { "m.in_reply_to": { event_id: eventId(reply) } };
  return c.json({ item: await echo(chat, id, me.id, await send(chat, id, "m.room.message", content), content) }, 201);
});

// Returns a file from the chat server's media store to the signed-in user.
// Only a few image types are served as themselves; anything else is a download,
// and nothing served here can run script or be framed.
routes.get("/media/:server/:media", async (c) => {
  const chat = await chatFor(c);
  const me = await whoami(chat);
  const { server, media } = c.req.param();
  if (server !== me.server || !/^[A-Za-z0-9_-]{1,255}$/.test(media)) fail(404, "That file was not found.");
  const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(120_000)]);
  const base = "/_matrix/client/v1/media";
  const where = `${enc(server)}/${media}`;
  let res: Response | null = null;
  if (c.req.query("thumb")) {
    res = await chat(`${base}/thumbnail/${where}?width=800&height=600&method=scale`, { headers: { accept: "*/*" }, signal });
    if (!res.ok) {
      await res.body?.cancel();
      res = null;
    }
  }
  res ??= await chat(`${base}/download/${where}`, { headers: { accept: "*/*" }, signal });
  if (!res.ok) {
    await res.body?.cancel();
    return fail(res.status === 404 ? 404 : 502, res.status === 404 ? "That file was not found." : `The chat server answered HTTP ${res.status}.`);
  }
  const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  const inline = INLINE_IMAGES.has(type) && !c.req.query("download");
  const name = (c.req.query("name") ?? "file").replace(/[\u0000-\u001f\u007f/\\]/g, "_").slice(0, 200) || "file";
  const headers = new Headers({
    "content-type": inline ? type : "application/octet-stream",
    "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${enc(name)}`,
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    "cross-origin-resource-policy": "same-origin",
    "cache-control": "private, max-age=86400, immutable",
  });
  const length = res.headers.get("content-length");
  if (length) headers.set("content-length", length);
  return new Response(res.body, { headers });
});

export default routes;
