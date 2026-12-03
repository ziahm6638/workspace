import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { mailFor } from "../backends.ts";
import { devUiOrigin, mailDomain, publicUrl } from "../config.ts";
import { personByHandle } from "../docs/store.ts";

// The calendar feature's server routes, mounted at /api/calendar by the list in ../index.ts.
// Calendars and events go over JMAP for Calendars, contacts over JMAP for Contacts,
// both on Stalwart as the signed-in user. Stalwart speaks JSCalendar 2.0: one
// `recurrenceRule` per event and `calendarAddress` on participants.
//
// Ids handed to the browser are "<JMAP account id>.<object id>", because a calendar
// someone shared lives in their account, not the reader's.
const routes = new Hono();

const USING = [
  "urn:ietf:params:jmap:core",
  "urn:ietf:params:jmap:calendars",
  "urn:ietf:params:jmap:contacts",
  "urn:ietf:params:jmap:principals",
];
const CAL = "urn:ietf:params:jmap:calendars";
const CONTACTS = "urn:ietf:params:jmap:contacts";

type Json = Record<string, any>;
type Call = [string, Json, string];

const fail = (status: 400 | 403 | 404 | 409 | 502, error: string): never => {
  throw new HTTPException(status, { res: Response.json({ error }, { status }) });
};

// Pages on the backends' hostnames count as the same site, so cookies alone do not prove who is asking.
routes.use("*", async (c, next) => {
  if (c.req.method !== "GET") {
    const origin = c.req.header("origin");
    if (origin && origin !== new URL(publicUrl).origin && origin !== devUiOrigin) {
      return c.json({ error: "Not allowed from this page." }, 403);
    }
  }
  c.header("Cache-Control", "no-store");
  await next();
});

interface Session {
  /** The user's own account. */
  own: string;
  /** Every account whose calendars the user can read, their own first. */
  accounts: { id: string; name: string; own: boolean }[];
  contacts: string;
  address: string;
  at: number;
}
const sessions = new Map<string, Session>();

async function sessionFor(c: Context): Promise<Session> {
  const mail = await mailFor(c);
  const cached = sessions.get(mail.user.id);
  if (cached && Date.now() - cached.at < 20_000) return cached;
  const res = await mail("/jmap/session");
  if (!res.ok) fail(502, "The mail server did not answer.");
  const body = (await res.json()) as Json;
  const own = body.primaryAccounts?.[CAL] as string | undefined;
  const contacts = body.primaryAccounts?.[CONTACTS] as string | undefined;
  if (!own || !contacts) fail(502, "The mail server has calendars or contacts turned off.");
  const accounts = Object.entries(body.accounts as Record<string, Json>)
    .filter(([, a]) => a.accountCapabilities?.[CAL])
    .map(([id, a]) => ({ id, name: String(a.name), own: id === own }))
    .sort((a, b) => Number(b.own) - Number(a.own) || a.name.localeCompare(b.name));
  const session: Session = { own: own!, accounts, contacts: contacts!, address: String(body.accounts[own!].name).toLowerCase(), at: Date.now() };
  sessions.set(mail.user.id, session);
  return session;
}

/** Sends method calls and returns each call's result, in order. A call the server refused comes back as `{ error }`. */
async function jmap(c: Context, calls: Call[]): Promise<Json[]> {
  const mail = await mailFor(c);
  const res = await mail("/jmap/", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ using: USING, methodCalls: calls }),
  });
  if (!res.ok) fail(502, "The mail server refused the request.");
  const body = (await res.json()) as { methodResponses?: [string, Json, string][] };
  return calls.map(([, , tag]) => {
    const found = body.methodResponses?.find((r) => r[2] === tag);
    if (!found) return { error: "serverFail" };
    return found[0] === "error" ? { error: String(found[1].type ?? "serverFail") } : found[1];
  });
}

/** The reason a /set call did not create, update or destroy `key`, or null when it did. */
function refusal(result: Json, key: string): string | null {
  if (result.error) return result.error;
  const no = result.notCreated?.[key] ?? result.notUpdated?.[key] ?? result.notDestroyed?.[key];
  return no ? String(no.type ?? "invalid") : null;
}
function check(result: Json, key: string, what: string) {
  const why = refusal(result, key);
  if (!why) return;
  if (why === "forbidden") fail(403, `You are not allowed to change ${what}.`);
  if (why === "notFound") fail(404, `${what[0].toUpperCase()}${what.slice(1)} no longer exists.`);
  if (why === "overQuota") fail(409, "The mail server's limit for this account is reached.");
  fail(400, `The mail server did not accept ${what}.`);
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
function split(id: string, session: Session): { account: string; id: string } {
  const [account, rest, extra] = id.split(".");
  if (extra !== undefined || !ID.test(account ?? "") || !ID.test(rest ?? "")) fail(400, "That id is not valid.");
  if (!session.accounts.some((a) => a.id === account)) fail(404, "That calendar is not available to you.");
  return { account, id: rest };
}

async function body(c: Context): Promise<Json> {
  const data = await c.req.json().catch(() => null);
  if (!data || typeof data !== "object" || Array.isArray(data)) fail(400, "Send a JSON object.");
  return data;
}
function text(value: unknown, name: string, max: number, required = false): string {
  if (value === undefined || value === null) value = "";
  if (typeof value !== "string") fail(400, `${name} must be text.`);
  const out = (value as string).trim();
  if (out.length > max) fail(400, `${name} is too long.`);
  if (required && !out) fail(400, `${name} is required.`);
  return out;
}

// ---------------------------------------------------------------- calendars

const TONES: Record<string, string> = { teal: "#14b8a6", violet: "#8b5cf6", sky: "#0ea5e9", amber: "#f59e0b", rose: "#f43f5e" };
const toneNames = Object.keys(TONES);
function toneOf(color: string | null, seed: string): string {
  const exact = toneNames.find((t) => TONES[t] === color?.toLowerCase());
  if (exact) return exact;
  let sum = 0;
  for (const ch of seed) sum += ch.charCodeAt(0);
  return toneNames[sum % toneNames.length];
}
const handleOf = (address: string) => address.replace(/^mailto:/i, "").split("@")[0];

const calendarProps = ["name", "color", "sortOrder", "isVisible", "isDefault", "shareWith", "myRights"];

async function listCalendars(c: Context, session: Session) {
  let results = await jmap(
    c,
    session.accounts.map((a) => ["Calendar/get", { accountId: a.id, properties: calendarProps }, a.id] as Call),
  );
  // Stalwart makes a first calendar on its own unless that is switched off. Then this does it.
  if (!results[0].error && results[0].list.length === 0) {
    await jmap(c, [["Calendar/set", { accountId: session.own, create: { first: { name: "Personal", color: TONES.teal } }, onSuccessSetIsDefault: "#first" }, "c"]]);
    results = await jmap(
      c,
      session.accounts.map((a) => ["Calendar/get", { accountId: a.id, properties: calendarProps }, a.id] as Call),
    );
  }
  if (results[0].error) fail(502, "The mail server could not list your calendars.");

  const shared = new Set<string>();
  for (const cal of results[0].list as Json[]) for (const id of Object.keys(cal.shareWith ?? {})) shared.add(id);
  const people = new Map<string, string>();
  if (shared.size) {
    const [found] = await jmap(c, [["Principal/get", { accountId: session.own, ids: [...shared], properties: ["name", "email"] }, "p"]]);
    for (const p of (found.list ?? []) as Json[]) people.set(p.id, String(p.email ?? p.name));
  }

  return session.accounts.flatMap((account, i) =>
    ((results[i].list ?? []) as Json[])
      .filter((cal) => cal.myRights?.mayReadItems)
      .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.sortOrder - b.sortOrder || String(a.name).localeCompare(String(b.name)))
      .map((cal) => {
        const id = `${account.id}.${cal.id}`;
        // Stalwart names the calendar it creates "Stalwart Calendar (address)".
        const name = /^Stalwart Calendar \(/.test(cal.name) ? "Personal" : String(cal.name);
        return {
          id,
          name: account.own ? name : `${name} (${handleOf(account.name)})`,
          tone: !cal.color && account.own && cal.isDefault ? "teal" : toneOf(cal.color, id),
          visible: cal.isVisible !== false,
          isDefault: account.own && cal.isDefault === true,
          owner: account.own ? null : handleOf(account.name),
          canWrite: cal.myRights.mayWriteAll === true,
          canManage: account.own,
          shares: account.own
            ? Object.entries((cal.shareWith ?? {}) as Record<string, Json>).map(([pid, rights]) => ({
                id: pid,
                who: handleOf(people.get(pid) ?? "Unknown account"),
                access: rights.mayWriteAll ? "write" : "read",
              }))
            : [],
        };
      }),
  );
}

routes.get("/calendars", async (c) => {
  const session = await sessionFor(c);
  return c.json({ calendars: await listCalendars(c, session), address: session.address });
});

routes.post("/calendars", async (c) => {
  const session = await sessionFor(c);
  const data = await body(c);
  const name = text(data.name, "The name", 80, true);
  if (data.tone !== undefined && !TONES[data.tone]) fail(400, "That colour is not one of the choices.");
  const [made] = await jmap(c, [["Calendar/set", { accountId: session.own, create: { k: { name, color: TONES[data.tone ?? "teal"] } } }, "c"]]);
  check(made, "k", "the calendar");
  return c.json({ id: `${session.own}.${made.created.k.id}` }, 201);
});

routes.patch("/calendars/:id", async (c) => {
  const session = await sessionFor(c);
  const target = split(c.req.param("id"), session);
  const data = await body(c);
  const patch: Json = {};
  if (data.name !== undefined) patch.name = text(data.name, "The name", 80, true);
  if (data.tone !== undefined) patch.color = TONES[data.tone] ?? fail(400, "That colour is not one of the choices.");
  if (data.visible !== undefined) patch.isVisible = data.visible === true;
  if (!Object.keys(patch).length) fail(400, "Nothing to change.");
  if (patch.name && target.account !== session.own) fail(403, "Only its owner can rename this calendar.");
  const [done] = await jmap(c, [["Calendar/set", { accountId: target.account, update: { [target.id]: patch } }, "c"]]);
  check(done, target.id, "this calendar");
  return c.json({ ok: true });
});

routes.delete("/calendars/:id", async (c) => {
  const session = await sessionFor(c);
  const target = split(c.req.param("id"), session);
  if (target.account !== session.own) fail(403, "Only its owner can delete this calendar.");
  const [got] = await jmap(c, [["Calendar/get", { accountId: target.account, ids: [target.id], properties: ["isDefault"] }, "g"]]);
  if (!got.list?.length) fail(404, "This calendar no longer exists.");
  if (got.list[0].isDefault) fail(409, "The default calendar cannot be deleted.");
  const [done] = await jmap(c, [["Calendar/set", { accountId: target.account, destroy: [target.id], onDestroyRemoveEvents: true }, "c"]]);
  check(done, target.id, "this calendar");
  return c.json({ ok: true });
});

/** The mailbox address for a handle or a full address on this server, or null. */
function addressOf(who: unknown): string | null {
  if (typeof who !== "string") return null;
  const value = who.trim().toLowerCase().replace(/^@/, "");
  if (/^[a-z0-9][a-z0-9._-]{0,63}$/.test(value)) return `${value}@${mailDomain}`;
  if (/^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,190}$/.test(value)) return value;
  return null;
}

// Shares one of the user's calendars with another account on this server, or stops sharing it.
routes.put("/calendars/:id/shares", async (c) => {
  const session = await sessionFor(c);
  const target = split(c.req.param("id"), session);
  if (target.account !== session.own) fail(403, "Only its owner can share this calendar.");
  const data = await body(c);
  if (!["read", "write", "none"].includes(data.access)) fail(400, "Access must be read, write or none.");
  let principal: string;
  if (typeof data.id === "string" && ID.test(data.id)) principal = data.id;
  else {
    const address = addressOf(data.who) ?? fail(400, "Enter a handle or an address.");
    if (address === session.address) fail(400, "This calendar is already yours.");
    const [found] = await jmap(c, [["Principal/query", { accountId: session.own, filter: { email: address } }, "q"]]);
    if (found.error === "forbidden") fail(409, "The mail server does not allow looking up other accounts, so calendars cannot be shared yet.");
    if (found.error) fail(502, "The mail server could not look up that account.");
    if (!found.ids?.length) fail(404, "Nobody here has that handle.");
    principal = found.ids[0];
  }
  const write = data.access === "write";
  const rights =
    data.access === "none"
      ? null
      : { mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: write, mayWriteOwn: write, mayUpdatePrivate: true, mayRSVP: write };
  const [done] = await jmap(c, [["Calendar/set", { accountId: target.account, update: { [target.id]: { [`shareWith/${principal}`]: rights } } }, "c"]]);
  check(done, target.id, "who this calendar is shared with");
  return c.json({ ok: true });
});

// ------------------------------------------------------------------- events

const DAY = /^\d{4}-\d{2}-\d{2}$/;
function zone(value: unknown): string {
  if (typeof value !== "string" || value.length > 64) fail(400, "A time zone is required.");
  try {
    new Intl.DateTimeFormat("en", { timeZone: value as string });
  } catch {
    fail(400, "That time zone is not known.");
  }
  return value as string;
}
/** The wall-clock time in `tz` at an instant, as JSCalendar writes it: 2026-01-31T09:30:00. */
function localIn(tz: string, at: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const p = (type: string) => parts.find((x) => x.type === type)?.value ?? "00";
  return `${p("year")}-${p("month")}-${p("day")}T${p("hour")}:${p("minute")}:${p("second")}`;
}
/** Adds minutes to a wall-clock time without touching time zones. */
function shiftLocal(local: string, minutes: number): string {
  return new Date(Date.parse(`${local}Z`) + minutes * 60_000).toISOString().slice(0, 19);
}
function minutesOf(duration: string | undefined): number {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(duration ?? "");
  if (!m) return 0;
  return Number(m[1] ?? 0) * 10080 + Number(m[2] ?? 0) * 1440 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0) + Math.round(Number(m[5] ?? 0) / 60);
}
function instant(value: unknown, name: string): Date {
  const at = typeof value === "string" ? new Date(value) : new Date(Number.NaN);
  if (Number.isNaN(at.getTime())) fail(400, `${name} is not a valid time.`);
  return at;
}

const eventProps = [
  "title", "start", "duration", "timeZone", "showWithoutTime", "utcStart", "utcEnd", "calendarIds", "description",
  "locations", "participants", "organizerCalendarAddress", "baseEventId", "recurrenceRule", "isOrigin", "status",
];

function repeatOf(rule: Json | null | undefined) {
  if (!rule) return null;
  return {
    freq: String(rule.frequency),
    interval: Number(rule.interval ?? 1),
    until: typeof rule.until === "string" ? rule.until.slice(0, 10) : null,
    count: typeof rule.count === "number" ? rule.count : null,
  };
}

/** True for the user's copy of an event someone else organises. They answer it; only the organiser changes it. */
function isInvitation(ev: Json, session: Session): boolean {
  if (ev.isOrigin !== false) return false;
  const me = Object.values((ev.participants ?? {}) as Record<string, Json>).find(
    (p) => String(p.calendarAddress ?? "").replace(/^mailto:/i, "").toLowerCase() === session.address,
  );
  return me !== undefined && me.roles?.owner !== true;
}

function shape(account: string, ev: Json, rules: Map<string, Json | null>, session: Session, writable: Set<string>) {
  const calendar = Object.keys(ev.calendarIds ?? {})[0];
  const people = Object.values((ev.participants ?? {}) as Record<string, Json>).map((p) => {
    const email = String(p.calendarAddress ?? "").replace(/^mailto:/i, "").toLowerCase();
    return {
      name: String(p.name || handleOf(email)),
      email,
      status: String(p.participationStatus ?? "needs-action"),
      organizer: p.roles?.owner === true,
      me: email === session.address,
    };
  });
  const me = people.find((p) => p.me);
  const allDay = ev.showWithoutTime === true;
  const invited = isInvitation(ev, session);
  return {
    id: `${account}.${ev.id}`,
    seriesId: ev.baseEventId ? `${account}.${ev.baseEventId}` : null,
    calendarId: `${account}.${calendar}`,
    title: String(ev.title ?? ""),
    allDay,
    start: ev.utcStart as string,
    end: ev.utcEnd as string,
    date: allDay ? String(ev.start).slice(0, 10) : null,
    days: allDay ? Math.max(1, Math.round(minutesOf(ev.duration) / 1440)) : null,
    location: String(Object.values((ev.locations ?? {}) as Record<string, Json>)[0]?.name ?? ""),
    description: String(ev.description ?? ""),
    repeat: repeatOf(ev.baseEventId ? rules.get(ev.baseEventId) : ev.recurrenceRule),
    people,
    invited,
    /** The organiser called it off. Stalwart keeps the guest's copy and marks it. */
    cancelled: ev.status === "cancelled",
    myStatus: me?.status ?? null,
    canEdit: writable.has(`${account}.${calendar}`) && !invited,
    canDelete: writable.has(`${account}.${calendar}`),
  };
}

// Events between two local dates (`to` excluded), repeats expanded into single occurrences by Stalwart.
routes.get("/events", async (c) => {
  const session = await sessionFor(c);
  const from = c.req.query("from") ?? "";
  const to = c.req.query("to") ?? "";
  const tz = zone(c.req.query("tz"));
  if (!DAY.test(from) || !DAY.test(to) || from >= to) fail(400, "Give from and to as dates, from before to.");
  if (Date.parse(to) - Date.parse(from) > 62 * 86_400_000) fail(400, "Ask for two months at most.");

  const calendars = await listCalendars(c, session);
  const writable = new Set(calendars.filter((cal) => cal.canWrite).map((cal) => cal.id));
  const events: ReturnType<typeof shape>[] = [];
  let partial = false;
  for (const account of session.accounts) {
    const [query] = await jmap(c, [
      ["CalendarEvent/query", { accountId: account.id, filter: { after: `${from}T00:00:00`, before: `${to}T00:00:00` }, expandRecurrences: true, timeZone: tz, limit: 1000 }, "q"],
    ]);
    if (query.error) {
      if (account.own) fail(502, "The mail server could not list your events.");
      partial = true;
      continue;
    }
    const ids = query.ids as string[];
    if (ids.length >= 1000) partial = true;
    const list: Json[] = [];
    for (let i = 0; i < ids.length; i += 200) {
      const [got] = await jmap(c, [["CalendarEvent/get", { accountId: account.id, ids: ids.slice(i, i + 200), properties: eventProps, timeZone: tz }, "g"]]);
      if (got.error) fail(502, "The mail server could not read your events.");
      list.push(...(got.list as Json[]));
    }
    // An occurrence does not carry its series' rule, so read it from the series.
    const rules = new Map<string, Json | null>();
    const bases = [...new Set(list.map((ev) => ev.baseEventId).filter(Boolean))] as string[];
    if (bases.length) {
      const [got] = await jmap(c, [["CalendarEvent/get", { accountId: account.id, ids: bases, properties: ["recurrenceRule"] }, "g"]]);
      for (const base of (got.list ?? []) as Json[]) rules.set(base.id, base.recurrenceRule ?? null);
    }
    for (const ev of list) if (ev.utcStart && ev.utcEnd) events.push(shape(account.id, ev, rules, session, writable));
  }
  events.sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
  return c.json({ events, partial });
});

// Events whose title, place or description has the words in `q`, in every calendar the user can read.
// Stalwart matches whole words. A repeating event is listed once, at its first date.
routes.get("/search", async (c) => {
  const session = await sessionFor(c);
  const q = (c.req.query("q") ?? "").trim().slice(0, 100);
  if (q.length < 2) return c.json({ events: [] });
  const found = await Promise.all(
    session.accounts.map(async (account) => {
      const [, got] = await jmap(c, [
        ["CalendarEvent/query", { accountId: account.id, filter: { text: q }, limit: 20 }, "q"],
        [
          "CalendarEvent/get",
          { accountId: account.id, "#ids": { resultOf: "q", name: "CalendarEvent/query", path: "/ids" }, properties: ["title", "start", "timeZone", "showWithoutTime", "locations", "status"] },
          "g",
        ],
      ]);
      if (got.error) return [];
      return (got.list as Json[]).map((ev) => ({
        id: `${account.id}.${ev.id}`,
        title: String(ev.title ?? "") || "Untitled",
        /** The wall-clock start in the event's own time zone, as 2026-01-31T09:30:00. */
        start: String(ev.start ?? ""),
        allDay: ev.showWithoutTime === true,
        location: String(Object.values((ev.locations ?? {}) as Record<string, Json>)[0]?.name ?? ""),
        cancelled: ev.status === "cancelled",
      }));
    }),
  );
  return c.json({ events: found.flat().sort((a, b) => b.start.localeCompare(a.start)) });
});

/** The JSCalendar time properties for what the browser sent: either a day and a count of days, or two instants. */
function timing(data: Json, tz: string, eventZone?: string | null): Json {
  if (data.allDay === true) {
    if (typeof data.date !== "string" || !DAY.test(data.date)) fail(400, "An all-day event needs a date.");
    const days = Number(data.days ?? 1);
    if (!Number.isInteger(days) || days < 1 || days > 60) fail(400, "An all-day event lasts 1 to 60 days.");
    return { start: `${data.date}T00:00:00`, duration: `P${days}D`, showWithoutTime: true, timeZone: null };
  }
  const start = instant(data.start, "The start");
  const end = instant(data.end, "The end");
  const minutes = Math.round((end.getTime() - start.getTime()) / 60_000);
  if (minutes < 1 || minutes > 60 * 1440) fail(400, "The end must be after the start.");
  const useZone = eventZone || tz;
  return { start: localIn(useZone, start), duration: `PT${minutes}M`, showWithoutTime: false, timeZone: useZone };
}

function ruleFrom(repeat: unknown): Json | null {
  if (repeat === null || repeat === undefined) return null;
  const r = repeat as Json;
  if (!["daily", "weekly", "monthly", "yearly"].includes(r.freq)) fail(400, "Repeat must be daily, weekly, monthly or yearly.");
  const rule: Json = { "@type": "RecurrenceRule", frequency: r.freq };
  if (r.interval !== undefined && r.interval !== 1) {
    if (!Number.isInteger(r.interval) || r.interval < 1 || r.interval > 99) fail(400, "The repeat interval is not valid.");
    rule.interval = r.interval;
  }
  if (r.until) {
    if (typeof r.until !== "string" || !DAY.test(r.until)) fail(400, "The repeat end date is not valid.");
    rule.until = `${r.until}T23:59:59`;
  } else if (r.count) {
    if (!Number.isInteger(r.count) || r.count < 1 || r.count > 730) fail(400, "The repeat count must be 1 to 730.");
    rule.count = r.count;
  }
  return rule;
}

/** The participants for an event the user organises and the listed people attend. Keeps answers already given. */
function participants(session: Session, name: string, invite: unknown, existing: Record<string, Json> = {}): Json | null {
  if (!Array.isArray(invite) || invite.length > 19) fail(400, "Invite up to 19 people, as a list.");
  const addresses = [...new Set((invite as unknown[]).map((who) => addressOf(who) ?? fail(400, `"${String(who).slice(0, 40)}" is not a handle or an address.`)))].filter(
    (a) => a !== session.address,
  );
  if (!addresses.length) return null;
  const byAddress = new Map(Object.entries(existing).map(([key, p]) => [String(p.calendarAddress ?? "").replace(/^mailto:/i, "").toLowerCase(), { key, p }]));
  const out: Json = {};
  const mine = byAddress.get(session.address);
  out[mine?.key ?? "organizer"] = mine?.p ?? {
    "@type": "Participant",
    name,
    calendarAddress: `mailto:${session.address}`,
    roles: { owner: true, attendee: true },
    participationStatus: "accepted",
  };
  // An address on this server has to be someone's. A typing slip would otherwise invite nobody, silently.
  for (const address of addresses) {
    const [handle, domain] = address.split("@");
    if (domain === mailDomain && !byAddress.has(address) && !personByHandle(handle ?? "")) fail(400, `Nobody here has the handle ${handle}.`);
  }
  addresses.forEach((address, i) => {
    const old = byAddress.get(address);
    out[old?.key ?? `guest${Date.now().toString(36)}${i}`] = old?.p ?? {
      "@type": "Participant",
      name: handleOf(address),
      calendarAddress: `mailto:${address}`,
      roles: { attendee: true },
      participationStatus: "needs-action",
      expectReply: true,
    };
  });
  return out;
}

routes.post("/events", async (c) => {
  const session = await sessionFor(c);
  const data = await body(c);
  const target = split(String(data.calendarId ?? ""), session);
  const tz = zone(data.tz);
  const event: Json = {
    "@type": "Event",
    calendarIds: { [target.id]: true },
    title: text(data.title, "The title", 200) || "Untitled",
    ...timing(data, tz),
  };
  const location = text(data.location, "The location", 200);
  if (location) event.locations = { l1: { "@type": "Location", name: location } };
  const description = text(data.description, "The description", 5000);
  if (description) event.description = description;
  const rule = ruleFrom(data.repeat);
  if (rule) event.recurrenceRule = rule;
  if (data.invite !== undefined) {
    const people = participants(session, (await mailFor(c)).user.handle, data.invite);
    if (people) {
      event.participants = people;
      event.organizerCalendarAddress = `mailto:${session.address}`;
    }
  }
  const [made] = await jmap(c, [["CalendarEvent/set", { accountId: target.account, create: { e: event }, sendSchedulingMessages: true }, "c"]]);
  check(made, "e", "the event");
  return c.json({ id: `${target.account}.${made.created.e.id}` }, 201);
});

// Changes an event. The id of one occurrence changes that occurrence only; the id of a series changes all of it.
routes.patch("/events/:id", async (c) => {
  const session = await sessionFor(c);
  const target = split(c.req.param("id"), session);
  const data = await body(c);
  const [got] = await jmap(c, [
    ["CalendarEvent/get", { accountId: target.account, ids: [target.id], properties: ["start", "duration", "timeZone", "showWithoutTime", "participants", "baseEventId", "recurrenceRule", "isOrigin"] }, "g"],
  ]);
  const current = (got.list?.[0] ?? fail(404, "This event no longer exists.")) as Json;
  if (isInvitation(current, session)) fail(403, "Only the organiser can change this event. You can answer it or remove it.");
  const patch: Json = {};
  if (data.title !== undefined) patch.title = text(data.title, "The title", 200) || "Untitled";
  if (data.location !== undefined) {
    const location = text(data.location, "The location", 200);
    patch.locations = location ? { l1: { "@type": "Location", name: location } } : null;
  }
  if (data.description !== undefined) patch.description = text(data.description, "The description", 5000) || null;

  if (data.allDay !== undefined || data.start !== undefined) {
    const tz = zone(data.tz);
    if (data.shiftFrom !== undefined && data.allDay !== true && current.showWithoutTime !== true) {
      // A change to a whole series arrives as one occurrence's old and new times. Move the first one by the same amount.
      const from = instant(data.shiftFrom, "The original start");
      const start = instant(data.start, "The start");
      const end = instant(data.end, "The end");
      const minutes = Math.round((end.getTime() - start.getTime()) / 60_000);
      if (minutes < 1 || minutes > 60 * 1440) fail(400, "The end must be after the start.");
      patch.start = shiftLocal(current.start, Math.round((start.getTime() - from.getTime()) / 60_000));
      patch.duration = `PT${minutes}M`;
    } else if (data.shiftFrom !== undefined && data.allDay === true && current.showWithoutTime === true) {
      if (typeof data.date !== "string" || !DAY.test(data.date) || !DAY.test(String(data.shiftFrom))) fail(400, "An all-day event needs a date.");
      const days = Number(data.days ?? 1);
      if (!Number.isInteger(days) || days < 1 || days > 60) fail(400, "An all-day event lasts 1 to 60 days.");
      patch.start = shiftLocal(current.start, (Date.parse(data.date) - Date.parse(data.shiftFrom)) / 60_000);
      patch.duration = `P${days}D`;
    } else {
      const time = timing(data, tz, current.showWithoutTime ? null : current.timeZone);
      if (current.baseEventId && time.showWithoutTime !== (current.showWithoutTime === true)) {
        fail(400, "Change all-day on the whole series, not on one occurrence.");
      }
      Object.assign(patch, current.baseEventId ? { start: time.start, duration: time.duration } : time);
    }
  }
  if (data.repeat !== undefined) {
    if (current.baseEventId) fail(400, "Change the repeat on the whole series, not on one occurrence.");
    patch.recurrenceRule = ruleFrom(data.repeat);
  }
  if (data.invite !== undefined) {
    if (current.baseEventId) fail(400, "Change the guests on the whole series, not on one occurrence.");
    const people = participants(session, (await mailFor(c)).user.handle, data.invite, current.participants ?? {});
    patch.participants = people;
    patch.organizerCalendarAddress = people ? `mailto:${session.address}` : null;
  }
  if (data.calendarId !== undefined) {
    const to = split(String(data.calendarId), session);
    if (to.account !== target.account) fail(400, "An event cannot move to a calendar in another account.");
    if (current.baseEventId) fail(400, "Move the whole series to another calendar, not one occurrence.");
    patch.calendarIds = { [to.id]: true };
  }
  if (!Object.keys(patch).length) fail(400, "Nothing to change.");
  // Changes made to single occurrences are filed under the time each one had. A series
  // that moves or repeats differently would leave them behind as strays, so they go.
  if (current.recurrenceRule && (patch.start !== undefined || patch.recurrenceRule !== undefined)) patch.recurrenceOverrides = null;
  const [done] = await jmap(c, [["CalendarEvent/set", { accountId: target.account, update: { [target.id]: patch }, sendSchedulingMessages: true }, "c"]]);
  check(done, target.id, "this event");
  return c.json({ ok: true });
});

routes.delete("/events/:id", async (c) => {
  const session = await sessionFor(c);
  const target = split(c.req.param("id"), session);
  const [done] = await jmap(c, [["CalendarEvent/set", { accountId: target.account, destroy: [target.id], sendSchedulingMessages: true }, "c"]]);
  check(done, target.id, "this event");
  return c.json({ ok: true });
});

// Answers an invitation. Stalwart tells the organiser.
routes.post("/events/:id/rsvp", async (c) => {
  const session = await sessionFor(c);
  const target = split(c.req.param("id"), session);
  const data = await body(c);
  if (!["accepted", "declined", "tentative"].includes(data.status)) fail(400, "Answer accepted, declined or tentative.");
  const [got] = await jmap(c, [["CalendarEvent/get", { accountId: target.account, ids: [target.id], properties: ["participants", "baseEventId"] }, "g"]]);
  const current = (got.list?.[0] ?? fail(404, "This event no longer exists.")) as Json;
  const mine = Object.entries((current.participants ?? {}) as Record<string, Json>).find(
    ([, p]) => String(p.calendarAddress ?? "").replace(/^mailto:/i, "").toLowerCase() === session.address,
  );
  if (!mine) fail(409, "You are not on this event's guest list.");
  // An answer covers the whole series.
  const id = current.baseEventId ?? target.id;
  const [done] = await jmap(c, [
    ["CalendarEvent/set", { accountId: target.account, update: { [id]: { [`participants/${mine![0]}/participationStatus`]: data.status } }, sendSchedulingMessages: true }, "c"],
  ]);
  check(done, id, "your answer");
  return c.json({ ok: true });
});

// ----------------------------------------------------------------- contacts

interface Contact {
  id: string;
  name: string;
  /** The first address, for address completion. */
  email: string;
  emails: string[];
  phones: string[];
  note: string;
}

function contactOf(card: Json): Contact {
  const emails = Object.values((card.emails ?? {}) as Record<string, Json>).map((e) => String(e.address ?? "")).filter(Boolean);
  const phones = Object.values((card.phones ?? {}) as Record<string, Json>).map((p) => String(p.number ?? "")).filter(Boolean);
  const parts = ((card.name?.components ?? []) as Json[]).filter((p) => p.kind !== "separator").map((p) => String(p.value ?? ""));
  const name = String(card.name?.full || parts.join(" ") || emails[0] || phones[0] || "No name").trim();
  const note = Object.values((card.notes ?? {}) as Record<string, Json>).map((n) => String(n.note ?? "")).join("\n");
  return { id: String(card.id), name, email: emails[0] ?? "", emails, phones, note };
}

async function addressBook(c: Context, session: Session): Promise<string> {
  const [books] = await jmap(c, [["AddressBook/get", { accountId: session.contacts, properties: ["isDefault"] }, "b"]]);
  if (books.error) fail(502, "The mail server could not list your address books.");
  const list = books.list as Json[];
  const found = list.find((b) => b.isDefault) ?? list[0];
  if (found) return found.id;
  const [made] = await jmap(c, [["AddressBook/set", { accountId: session.contacts, create: { first: { name: "Contacts" } } }, "c"]]);
  check(made, "first", "the address book");
  return made.created.first.id;
}

// Contacts in the default address book, by name. With ?q= only those whose name, address or phone contains it.
// Each item has `name` and `email`, which is what address completion needs.
routes.get("/contacts", async (c) => {
  const session = await sessionFor(c);
  const q = (c.req.query("q") ?? "").trim().toLowerCase().slice(0, 100);
  const book = await addressBook(c, session);
  // Stalwart's text filter matches whole words only, so the narrowing by partial text happens here.
  const [, got] = await jmap(c, [
    ["ContactCard/query", { accountId: session.contacts, filter: { inAddressBook: book }, limit: 2000 }, "q"],
    ["ContactCard/get", { accountId: session.contacts, "#ids": { resultOf: "q", name: "ContactCard/query", path: "/ids" }, properties: ["name", "emails", "phones", "notes"] }, "g"],
  ]);
  if (got.error) fail(502, "The mail server could not list your contacts.");
  let contacts = (got.list as Json[]).map(contactOf).sort((a, b) => a.name.localeCompare(b.name));
  if (q) {
    const digits = q.replace(/\D/g, "");
    contacts = contacts
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.emails.some((e) => e.toLowerCase().includes(q)) ||
          (digits.length > 2 && p.phones.some((n) => n.replace(/\D/g, "").includes(digits))),
      )
      .slice(0, 50);
  }
  return c.json({ contacts });
});

function cardFrom(data: Json): Json {
  const list = (value: unknown, name: string, max: number) => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 10) fail(400, `${name} must be a list of up to 10.`);
    return (value as unknown[]).map((v) => text(v, name, max)).filter(Boolean);
  };
  const emails = list(data.emails, "Emails", 254);
  for (const e of emails) if (!/^[^\s@]+@[^\s@]+$/.test(e)) fail(400, `"${e.slice(0, 40)}" is not an email address.`);
  const phones = list(data.phones, "Phones", 40);
  const name = text(data.name, "The name", 200);
  if (!name && !emails.length && !phones.length) fail(400, "Give a name, an email or a phone number.");
  const note = text(data.note, "The note", 5000);
  return {
    name: name ? { full: name } : null,
    emails: emails.length ? Object.fromEntries(emails.map((address, i) => [`e${i + 1}`, { address }])) : null,
    phones: phones.length ? Object.fromEntries(phones.map((number, i) => [`p${i + 1}`, { number }])) : null,
    notes: note ? { n1: { note } } : null,
  };
}

routes.post("/contacts", async (c) => {
  const session = await sessionFor(c);
  const card = cardFrom(await body(c));
  const book = await addressBook(c, session);
  for (const key of Object.keys(card)) if (card[key] === null) delete card[key];
  const [made] = await jmap(c, [
    ["ContactCard/set", { accountId: session.contacts, create: { k: { "@type": "Card", version: "1.0", addressBookIds: { [book]: true }, ...card } } }, "c"],
  ]);
  check(made, "k", "the contact");
  return c.json({ id: String(made.created.k.id) }, 201);
});

routes.patch("/contacts/:id", async (c) => {
  const session = await sessionFor(c);
  const id = c.req.param("id");
  if (!ID.test(id)) fail(400, "That id is not valid.");
  const [done] = await jmap(c, [["ContactCard/set", { accountId: session.contacts, update: { [id]: cardFrom(await body(c)) } }, "c"]]);
  check(done, id, "this contact");
  return c.json({ ok: true });
});

routes.delete("/contacts/:id", async (c) => {
  const session = await sessionFor(c);
  const id = c.req.param("id");
  if (!ID.test(id)) fail(400, "That id is not valid.");
  const [done] = await jmap(c, [["ContactCard/set", { accountId: session.contacts, destroy: [id] }, "c"]]);
  check(done, id, "this contact");
  return c.json({ ok: true });
});

export default routes;
