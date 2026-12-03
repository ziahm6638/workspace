// Search across every section, mounted at /api/search by the list in ../index.ts.
//
// Nothing here talks to a backend itself. Each source is one of the feature
// routes, called inside this process with the cookie of the person asking, so a
// result can only be something that route would have shown them anyway. The
// sources run side by side, and one that is slow or down is left out, not waited for.

import { type Context, Hono } from "hono";
import { currentUser } from "../backends.ts";
import calendar from "./calendar.ts";
import chat from "./chat.ts";
import docs from "./docs.ts";
import files from "./files.ts";
import mail from "./mail.ts";
import meet from "./meet.ts";
import tasks from "./tasks.ts";

const routes = new Hono();

/** How long one source may take before the answer goes out without it. */
const SOURCE_TIMEOUT = 6000;
const PER_GROUP = 6;

interface Result {
  title: string;
  /** One line that says where it is or what is around the match. */
  context: string;
  /** ISO time, when the item has one worth showing. */
  date: string | null;
  /** The address inside the app that opens this exact item. */
  url: string;
}
type Ask = <T>(app: Hono, path: string) => Promise<T>;
// biome-ignore lint/suspicious/noExplicitAny: each feature route has its own reply shape.
type Reply = any;

const iso = (ms: number) => (ms > 0 ? new Date(ms).toISOString() : null);
const link = (path: string, query: Record<string, string>) => `${path}?${new URLSearchParams(query)}`;
const line = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 160);

const sources: { id: string; label: string; find: (ask: Ask, q: string) => Promise<Result[]> }[] = [
  {
    id: "mail",
    label: "Mail",
    async find(ask, q) {
      const page = await ask<Reply>(mail, `/threads?limit=${PER_GROUP}&q=${encodeURIComponent(q)}`);
      return page.threads.map((t: Reply) => ({
        title: t.subject || "(no subject)",
        context: line([t.who.join(", "), t.snippet].filter(Boolean).join(" · ")),
        date: t.date,
        url: link("/mail", { thread: t.id }),
      }));
    },
  },
  {
    id: "calendar",
    label: "Events",
    async find(ask, q) {
      const found = await ask<Reply>(calendar, `/search?q=${encodeURIComponent(q)}`);
      return found.events.map((e: Reply) => ({
        title: e.cancelled ? `Cancelled: ${e.title}` : e.title,
        context: line([e.allDay ? "All day" : "", e.location].filter(Boolean).join(" · ")),
        // The event's own wall-clock time. The page shows it as written.
        date: e.start || null,
        url: link("/calendar", { event: e.id, date: e.start.slice(0, 10) }),
      }));
    },
  },
  {
    id: "contacts",
    label: "Contacts",
    async find(ask, q) {
      const found = await ask<Reply>(calendar, `/contacts?q=${encodeURIComponent(q)}`);
      return found.contacts.map((p: Reply) => ({
        title: p.name,
        context: line([...p.emails, ...p.phones].join(" · ")),
        date: null,
        url: link("/calendar", { contact: p.id }),
      }));
    },
  },
  {
    id: "files",
    label: "Files",
    async find(ask, q) {
      // The person's own space is searched by OpenCloud. What others shared with them is a short list, matched here by name.
      const [found, shared] = await Promise.all([
        ask<Reply>(files, "/space").then((space) => ask<Reply>(files, `/search?root=${encodeURIComponent(space.root)}&q=${encodeURIComponent(q)}`)),
        ask<Reply>(files, "/shared?with=me").catch(() => ({ items: [] })),
      ]);
      const needle = q.toLowerCase();
      const own: Result[] = found.items.map((f: Reply) => ({
        title: f.name,
        context: f.kind === "folder" ? `Folder in ${f.folderPath || "My files"}` : `In ${f.folderPath || "My files"}`,
        date: f.modified,
        url: f.kind === "folder" ? link("/files", { p: f.path }) : link("/files", { ...(f.folderPath ? { p: f.folderPath } : {}), file: f.name }),
      }));
      const theirs: Result[] = shared.items
        .filter((f: Reply) => String(f.name).toLowerCase().includes(needle))
        .map((f: Reply) => ({
          title: f.name,
          context: f.by ? `Shared with you by ${f.by}` : "Shared with you",
          date: f.modified,
          url: f.kind === "folder" ? link("/files", { in: "shared", root: f.id, name: f.name }) : link("/files", { in: "shared" }),
        }));
      return [...own, ...theirs];
    },
  },
  {
    id: "tasks",
    label: "Tasks",
    async find(ask, q) {
      const found = await ask<Reply>(tasks, `/search?q=${encodeURIComponent(q)}`);
      return found.tasks.map((t: Reply) => ({
        title: t.title,
        context: line([t.projectTitle, t.done ? "Done" : t.overdue ? "Overdue" : ""].filter(Boolean).join(" · ")),
        date: t.due,
        url: link("/tasks", { task: String(t.id) }),
      }));
    },
  },
  {
    id: "chat",
    label: "Chat",
    async find(ask, q) {
      const found = await ask<Reply>(chat, `/search?q=${encodeURIComponent(q)}`);
      const rooms: Result[] = found.rooms.map((r: Reply) => ({
        title: r.name,
        context: r.kind === "dm" ? "Direct message" : line(r.topic) || "Channel",
        date: iso(r.ts),
        url: link("/chat", { room: r.id }),
      }));
      const messages: Result[] = found.messages.map((m: Reply) => ({
        title: line(m.text),
        context: `${m.sender} in ${m.room}`,
        date: iso(m.ts),
        url: link("/chat", { room: m.roomId, event: m.eventId }),
      }));
      return [...rooms.slice(0, 3), ...messages];
    },
  },
  {
    id: "docs",
    label: "Docs",
    async find(ask, q) {
      const found = await ask<Reply>(docs, `/search?q=${encodeURIComponent(q)}`);
      return found.docs.map((d: Reply) => ({
        title: d.title,
        context: line([d.owner ? `Shared by ${d.owner}` : "", d.snippet].filter(Boolean).join(" · ")),
        date: d.updatedAt,
        url: `/docs/${d.id}`,
      }));
    },
  },
  {
    id: "meet",
    label: "Meetings",
    async find(ask, q) {
      const found = await ask<Reply>(meet, "/");
      const needle = q.toLowerCase();
      return found.meetings
        .filter((m: Reply) => String(m.title).toLowerCase().includes(needle))
        .map((m: Reply) => ({
          title: m.title,
          context: m.people > 0 ? `${m.people} in it now` : "Meeting room",
          date: iso(m.createdAt),
          url: link("/meet", { meeting: m.id }),
        }));
    },
  },
];

class SourceError extends Error {}

/** Calls a feature route as the person who made this request. */
function askAs(c: Context): Ask {
  const headers = { cookie: c.req.header("cookie") ?? "" };
  return async (app, path) => {
    const res = await app.request(path, { headers });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new SourceError(typeof (body as Reply)?.error === "string" ? (body as Reply).error : `HTTP ${res.status}`);
    return body as never;
  };
}

routes.get("/", async (c) => {
  await currentUser(c);
  c.header("Cache-Control", "no-store");
  const q = (c.req.query("q") ?? "").trim().slice(0, 100);
  if (q.length < 2) return c.json({ q, groups: [] });
  const only = c.req.query("only");
  const ask = askAs(c);
  const groups = await Promise.all(
    sources
      .filter((source) => !only || source.id === only)
      .map(async (source) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const late = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new SourceError("It took too long to answer.")), SOURCE_TIMEOUT);
          });
          const items = await Promise.race([source.find(ask, q), late]);
          return { id: source.id, label: source.label, items: items.slice(0, PER_GROUP), error: null };
        } catch (error) {
          // The feature routes already word their failures for people. Anything else is not passed on.
          const known = error instanceof SourceError;
          if (!known) console.error(`Search in ${source.id} failed:`, error instanceof Error ? error.message : error);
          return { id: source.id, label: source.label, items: [] as Result[], error: known ? error.message : "It could not be searched." };
        } finally {
          clearTimeout(timer);
        }
      }),
  );
  return c.json({ q, groups });
});

export default routes;
