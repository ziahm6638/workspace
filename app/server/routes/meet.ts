import { Database } from "bun:sqlite";
import { createHmac } from "node:crypto";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { type Context, Hono } from "hono";
import { getConnInfo } from "hono/bun";
import { HTTPException } from "hono/http-exception";
import { AccessToken, DataPacket_Kind, RoomServiceClient, TrackSource } from "livekit-server-sdk";
import { auth } from "../auth.ts";
import { dataDir, devUiOrigin, livekit, production, publicUrl } from "../config.ts";
import { derive } from "../vault.ts";

// The meet feature's server routes, mounted at /api/meet by the list in ../index.ts.
//
// A meeting is a row here and, while people are in it, a room on the LiveKit server
// named after the meeting's id. This server creates rooms, signs the short-lived
// tokens that let one person into one room, and carries out what a host asks for
// (mute, remove, end) with LiveKit's server API. Sound and video go from the
// browser to LiveKit directly.
//
// The routes under /public need no account: they are what the join link uses.
// A guest who must wait holds no token at all until someone signed in admits them.
const routes = new Hono();

const file = join(dataDir, "meet.sqlite");
const db = new Database(file, { create: true });
chmodSync(file, 0o600);
db.run("PRAGMA journal_mode = WAL");
db.run("PRAGMA busy_timeout = 5000");
db.run(`CREATE TABLE IF NOT EXISTS meeting (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  lobby INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
)`);
db.run("CREATE INDEX IF NOT EXISTS meeting_owner ON meeting (owner_id, created_at)");

interface Meeting {
  id: string;
  code: string;
  owner_id: string;
  title: string;
  lobby: number;
  created_at: number;
}

/** How long a token can be used to enter a room. It is fetched right before connecting. */
const TOKEN_TTL_SECONDS = 60;
const MAX_MEETINGS = 200;
const MAX_PEOPLE = 50;
const MAX_WAITING = 20;
/** A guest who stops asking is taken off the waiting list after this long. */
const KNOCK_STALE_MS = 15_000;
const CODE = /^[A-Za-z0-9_-]{22}$/;

const fail = (status: 400 | 401 | 403 | 404 | 409 | 429 | 502 | 503, error: string): never => {
  throw new HTTPException(status, { res: Response.json({ error }, { status }) });
};

const random = (bytes: number) => crypto.getRandomValues(new Uint8Array(bytes)).toBase64({ alphabet: "base64url", omitPadding: true });
// Everyone in a room can read everyone's identity there, so an account's is a keyed
// hash of its id: always the same for one account, and of no use anywhere else.
const identityKey = derive("meet identities");
const userIdentity = (userId: string) => `u_${createHmac("sha256", identityKey).update(userId).digest("base64url").slice(0, 22)}`;

const rooms = livekit ? new RoomServiceClient(livekit.url.replace(/^ws/, "http"), livekit.key, livekit.secret) : null;

/** Runs one call to LiveKit's server API. `missing` is the answer when the room or person is not there. */
async function lk<T>(work: (rooms: RoomServiceClient) => Promise<T>, missing?: T): Promise<T> {
  if (!rooms) return fail(503, "Meetings are not configured on this server.");
  try {
    return await work(rooms);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "not_found" && missing !== undefined) return missing;
    if (code === "not_found") return fail(404, "That person is not in the meeting.");
    console.error("LiveKit call failed:", (error as Error).message);
    return fail(502, "The meeting server did not answer.");
  }
}

// Pages on the backends' hostnames count as the same site, so cookies alone do not prove who is asking.
const origins = new Set([new URL(publicUrl).origin, devUiOrigin]);
routes.use("*", async (c, next) => {
  const origin = c.req.header("origin");
  if (c.req.method !== "GET" && origin && !origins.has(origin)) return c.json({ error: "Not allowed from this page." }, 403);
  c.header("Cache-Control", "no-store");
  await next();
});

interface Person {
  id: string;
  name: string;
}

async function signedIn(c: Context): Promise<Person> {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) return fail(401, "Sign in first.");
  if (!session.user.handle) return fail(409, "Choose a handle first.");
  return { id: session.user.id, name: session.user.name };
}

async function body(c: Context): Promise<Record<string, unknown>> {
  const parsed = await c.req.json().catch(() => null);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
}

/** A name or title as typed: no control characters, single spaces, trimmed. Null when nothing is left or it is too long. */
function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const clean = value.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();
  return clean && clean.length <= max ? clean : null;
}

const byId = (id: string) => db.query("SELECT * FROM meeting WHERE id = ?").get(id) as Meeting | null;
const byCode = (code: string) => (CODE.test(code) ? (db.query("SELECT * FROM meeting WHERE code = ?").get(code) as Meeting | null) : null);

/** The meeting behind a join link. The same answer for a wrong code and a deleted meeting. */
function linked(c: Context): Meeting {
  return byCode(c.req.param("code") ?? "") ?? fail(404, "This meeting does not exist. The link may be wrong, or the meeting was deleted.");
}

/** The meeting in the path, for its owner only. Other people get the same answer as for a meeting that is not there. */
function owned(c: Context, user: Person): Meeting {
  const meeting = byId(c.req.param("id") ?? "");
  return meeting && meeting.owner_id === user.id ? meeting : fail(404, "That meeting does not exist.");
}

// ---- Limits for people without an account ----

const hits = new Map<string, number[]>();
/** True when `key` has been used more than `max` times in the last minute. */
function tooMany(key: string, max: number): boolean {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((at) => now - at < 60_000);
  recent.push(now);
  hits.set(key, recent);
  return recent.length > max;
}

/** The address a request came from. Behind a proxy that is the last hop the proxy recorded, which a visitor cannot set. */
function address(c: Context): string {
  const forwarded = production ? c.req.header("x-forwarded-for")?.split(",").pop()?.trim() : undefined;
  if (forwarded) return forwarded;
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    return "unknown";
  }
}

// ---- The waiting list ----

/** Someone asking to be let in. Kept in memory: a restart makes them ask again. */
interface Knock {
  /** Shown to the people who can admit. */
  id: string;
  /** Known only to the person waiting. */
  ticket: string;
  meetingId: string;
  identity: string;
  name: string;
  /** Set when an account that was removed from the meeting asks to come back. */
  userId: string | null;
  status: "waiting" | "admitted" | "denied";
  since: number;
  seen: number;
}
const knocks = new Map<string, Knock>();
/** Identities of the accounts a host removed, by meeting. They wait to be admitted again, whatever the meeting's setting. */
const removed = new Map<string, Set<string>>();

const waitingIn = (meetingId: string) =>
  [...knocks.values()].filter((k) => k.meetingId === meetingId && k.status === "waiting").sort((a, b) => a.since - b.since);

/** Tells the people in the room that the waiting list changed. They read it again; the message itself says nothing. */
function announce(meetingId: string) {
  rooms?.sendData(meetingId, new Uint8Array([1]), DataPacket_Kind.RELIABLE, { topic: "lobby" }).catch(() => {});
}

function settle(meetingId: string, status: "admitted" | "denied") {
  for (const knock of waitingIn(meetingId)) knock.status = status;
}

setInterval(() => {
  const now = Date.now();
  for (const [ticket, knock] of knocks) {
    if (now - knock.seen < KNOCK_STALE_MS) continue;
    knocks.delete(ticket);
    if (knock.status === "waiting") announce(knock.meetingId);
  }
  for (const [key, times] of hits) if (times.every((at) => now - at >= 60_000)) hits.delete(key);
}, 5_000).unref();

function knock(meeting: Meeting, identity: string, name: string, userId: string | null) {
  // An account asking a second time replaces its first request.
  for (const [ticket, old] of knocks) if (old.meetingId === meeting.id && old.identity === identity) knocks.delete(ticket);
  if (waitingIn(meeting.id).length >= MAX_WAITING) fail(429, "Too many people are waiting to join this meeting. Try again in a minute.");
  const now = Date.now();
  const entry: Knock = { id: random(9), ticket: random(24), meetingId: meeting.id, identity, name, userId, status: "waiting", since: now, seen: now };
  knocks.set(entry.ticket, entry);
  announce(meeting.id);
  return { status: "waiting" as const, ticket: entry.ticket, meeting: { title: meeting.title } };
}

// ---- Tokens ----

/** Lets one person into one room: the room exists on LiveKit afterwards and the token names nothing else. */
async function admit(meeting: Meeting, identity: string, name: string) {
  if (!livekit) return fail(503, "Meetings are not configured on this server.");
  await lk((r) => r.createRoom({ name: meeting.id, emptyTimeout: 120, departureTimeout: 30, maxParticipants: MAX_PEOPLE }));
  const token = new AccessToken(livekit.key, livekit.secret, { identity, name, ttl: TOKEN_TTL_SECONDS });
  token.addGrant({
    room: meeting.id,
    roomJoin: true,
    canSubscribe: true,
    canPublish: true,
    canPublishData: true,
    canPublishSources: [TrackSource.CAMERA, TrackSource.MICROPHONE, TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO],
    // For the raised hand, which is an attribute on the person's own entry.
    canUpdateOwnMetadata: true,
  });
  const host = userIdentity(meeting.owner_id);
  return {
    status: "admitted" as const,
    token: await token.toJwt(),
    url: livekit.url,
    identity,
    meeting: { id: meeting.id, title: meeting.title, lobby: meeting.lobby === 1, host: identity === host, hostIdentity: host },
  };
}

/** Whether this account is in the room right now. */
async function present(meeting: Meeting, user: Person): Promise<boolean> {
  return (await lk((r) => r.getParticipant(meeting.id, userIdentity(user.id)).then(() => true), false)) === true;
}

// ---- Join links, for anyone ----

routes.get("/public/:code", (c) => {
  if (tooMany(`look:${address(c)}`, 120)) fail(429, "Too many requests. Try again in a minute.");
  const meeting = linked(c);
  return c.json({ configured: livekit !== null, title: meeting.title, lobby: meeting.lobby === 1 });
});

routes.post("/public/:code/join", async (c) => {
  if (tooMany(`join:${address(c)}`, 20)) fail(429, "Too many attempts from this network. Try again in a minute.");
  const meeting = linked(c);
  if (tooMany(`join-meeting:${meeting.id}`, 60)) fail(429, "Too many people are trying to join right now. Try again in a minute.");
  const name = text((await body(c)).name, 60) ?? fail(400, "Enter a name of up to 60 characters.");
  if (!livekit) fail(503, "Meetings are not configured on this server.");
  const identity = `g_${random(12)}`;
  return c.json(meeting.lobby ? knock(meeting, identity, name, null) : await admit(meeting, identity, name));
});

// Asked every couple of seconds by someone waiting. The ticket is theirs alone.
routes.post("/public/:code/wait", async (c) => {
  if (tooMany(`wait:${address(c)}`, 240)) fail(429, "Too many requests. Try again in a minute.");
  const meeting = linked(c);
  const ticket = (await body(c)).ticket;
  const entry = typeof ticket === "string" ? knocks.get(ticket) : undefined;
  if (!entry || entry.meetingId !== meeting.id) return fail(404, "Your request to join ran out. Ask again.");
  entry.seen = Date.now();
  if (entry.status === "waiting") return c.json({ status: "waiting" });
  knocks.delete(entry.ticket);
  if (entry.status === "denied") return c.json({ status: "denied" });
  return c.json(await admit(meeting, entry.identity, entry.name));
});

// ---- The same link, for someone signed in ----

routes.post("/join/:code", async (c) => {
  const user = await signedIn(c);
  const meeting = linked(c);
  if (!livekit) fail(503, "Meetings are not configured on this server.");
  if (removed.get(meeting.id)?.has(userIdentity(user.id))) return c.json(knock(meeting, userIdentity(user.id), user.name, user.id));
  return c.json(await admit(meeting, userIdentity(user.id), user.name));
});

// ---- The owner's list ----

routes.get("/", async (c) => {
  const user = await signedIn(c);
  const rows = db.query("SELECT * FROM meeting WHERE owner_id = ? ORDER BY created_at DESC").all(user.id) as Meeting[];
  // How many people are in each one now. The list still shows when LiveKit does not answer.
  const live = new Map<string, number>();
  if (rooms && rows.length) {
    try {
      for (const room of await rooms.listRooms(rows.map((m) => m.id))) live.set(room.name, room.numParticipants);
    } catch {}
  }
  return c.json({
    configured: livekit !== null,
    meetings: rows.map((m) => ({ id: m.id, code: m.code, title: m.title, lobby: m.lobby === 1, createdAt: m.created_at, people: live.get(m.id) ?? 0 })),
  });
});

routes.post("/", async (c) => {
  const user = await signedIn(c);
  const data = await body(c);
  const title = data.title === undefined || data.title === "" ? "Meeting" : (text(data.title, 120) ?? fail(400, "A title is up to 120 characters."));
  if (data.lobby !== undefined && typeof data.lobby !== "boolean") fail(400, "lobby must be true or false.");
  const count = (db.query("SELECT count(*) AS n FROM meeting WHERE owner_id = ?").get(user.id) as { n: number }).n;
  if (count >= MAX_MEETINGS) fail(409, `You have ${MAX_MEETINGS} meetings. Delete one first.`);
  const meeting: Meeting = { id: random(12), code: random(16), owner_id: user.id, title, lobby: data.lobby ? 1 : 0, created_at: Date.now() };
  db.run("INSERT INTO meeting (id, code, owner_id, title, lobby, created_at) VALUES (?, ?, ?, ?, ?, ?)", [
    meeting.id,
    meeting.code,
    meeting.owner_id,
    meeting.title,
    meeting.lobby,
    meeting.created_at,
  ]);
  return c.json({ id: meeting.id, code: meeting.code, title, lobby: meeting.lobby === 1, createdAt: meeting.created_at, people: 0 }, 201);
});

routes.patch("/:id", async (c) => {
  const user = await signedIn(c);
  const meeting = owned(c, user);
  const data = await body(c);
  const title = data.title === undefined ? meeting.title : (text(data.title, 120) ?? fail(400, "A title is 1 to 120 characters."));
  if (data.lobby !== undefined && typeof data.lobby !== "boolean") fail(400, "lobby must be true or false.");
  const lobby = data.lobby === undefined ? meeting.lobby : data.lobby ? 1 : 0;
  db.run("UPDATE meeting SET title = ?, lobby = ? WHERE id = ?", [title, lobby, meeting.id]);
  // Opening the door lets in the guests who were waiting at it. Removed accounts keep waiting.
  if (meeting.lobby && !lobby) {
    for (const entry of waitingIn(meeting.id)) if (!entry.userId) entry.status = "admitted";
    announce(meeting.id);
  }
  return c.json({ id: meeting.id, code: meeting.code, title, lobby: lobby === 1, createdAt: meeting.created_at });
});

routes.delete("/:id", async (c) => {
  const user = await signedIn(c);
  const meeting = owned(c, user);
  db.run("DELETE FROM meeting WHERE id = ?", [meeting.id]);
  settle(meeting.id, "denied");
  removed.delete(meeting.id);
  // Anyone still inside is disconnected. The meeting is gone even when LiveKit cannot be reached.
  await rooms?.deleteRoom(meeting.id).catch(() => {});
  return c.json({ ok: true });
});

// ---- Host controls. Each one checks the owner here, then acts on LiveKit. ----

routes.post("/:id/end", async (c) => {
  const user = await signedIn(c);
  const meeting = owned(c, user);
  settle(meeting.id, "denied");
  removed.delete(meeting.id);
  await lk((r) => r.deleteRoom(meeting.id).then(() => true), true);
  return c.json({ ok: true });
});

/** The person a host control is aimed at. The host cannot aim one at themselves. */
async function target(c: Context, user: Person): Promise<string> {
  const identity = (await body(c)).identity;
  if (typeof identity !== "string" || !/^[ug]_[A-Za-z0-9_-]{1,64}$/.test(identity)) return fail(400, "Say who, by their identity in the meeting.");
  if (identity === userIdentity(user.id)) return fail(400, "Use your own controls for that.");
  return identity;
}

routes.post("/:id/mute", async (c) => {
  const user = await signedIn(c);
  const meeting = owned(c, user);
  const identity = await target(c, user);
  const person = await lk((r) => r.getParticipant(meeting.id, identity));
  const open = person.tracks.filter((t) => t.source === TrackSource.MICROPHONE && !t.muted);
  for (const track of open) await lk((r) => r.mutePublishedTrack(meeting.id, identity, track.sid, true));
  return c.json({ ok: true, muted: open.length });
});

routes.post("/:id/remove", async (c) => {
  const user = await signedIn(c);
  const meeting = owned(c, user);
  const identity = await target(c, user);
  await lk((r) => r.removeParticipant(meeting.id, identity));
  if (identity.startsWith("u_")) {
    const set = removed.get(meeting.id) ?? new Set<string>();
    set.add(identity);
    removed.set(meeting.id, set);
  }
  return c.json({ ok: true });
});

// ---- Admitting people. Anyone signed in who is in the room can, as can the owner. ----

async function doorkeeper(c: Context): Promise<Meeting> {
  const user = await signedIn(c);
  const meeting = byId(c.req.param("id") ?? "") ?? fail(404, "That meeting does not exist.");
  if (meeting.owner_id !== user.id && !(await present(meeting, user))) fail(404, "That meeting does not exist.");
  return meeting;
}

routes.get("/:id/lobby", async (c) => {
  const meeting = await doorkeeper(c);
  return c.json({ waiting: waitingIn(meeting.id).map((k) => ({ id: k.id, name: k.name, guest: k.userId === null, since: k.since })) });
});

routes.post("/:id/lobby/:knock", async (c) => {
  const meeting = await doorkeeper(c);
  const allow = (await body(c)).admit;
  if (typeof allow !== "boolean") fail(400, "admit must be true or false.");
  const entry = waitingIn(meeting.id).find((k) => k.id === c.req.param("knock"));
  if (!entry) return fail(404, "That person is no longer waiting.");
  entry.status = allow ? "admitted" : "denied";
  if (allow) removed.get(meeting.id)?.delete(entry.identity);
  announce(meeting.id);
  return c.json({ ok: true });
});

export default routes;
