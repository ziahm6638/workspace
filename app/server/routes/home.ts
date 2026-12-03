// What the shell shows beside the section names, mounted at /api/home by the list in ../index.ts.
//
// Like search, this asks the feature routes inside this process as the person
// signed in. The answer is kept for a few seconds per person, so several open
// tabs and a quick run of page changes cost the backends one call.

import { Hono } from "hono";
import { currentUser } from "../backends.ts";
import { mailDomain } from "../config.ts";
import { findPeople, personByHandle } from "../docs/store.ts";
import calendar from "./calendar.ts";
import chat from "./chat.ts";
import mail from "./mail.ts";

const routes = new Hono();

interface Badges {
  /** Unread conversations in the inbox, or null when the mail server did not answer. */
  mail: number | null;
  /** Unread chat messages plus invitations waiting, or null when the chat server did not answer. */
  chat: number | null;
}
const kept = new Map<string, { at: number; value: Promise<Badges> }>();
const KEEP_MS = 8000;
const TIMEOUT = 5000;

async function count(app: Hono, path: string, cookie: string, read: (body: Record<string, unknown>) => number): Promise<number | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), TIMEOUT);
    });
    const asked = (async () => {
      const res = await app.request(path, { headers: { cookie } });
      return res.ok ? read((await res.json()) as Record<string, unknown>) : null;
    })();
    return await Promise.race([asked, late]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

routes.get("/badges", async (c) => {
  const user = await currentUser(c);
  c.header("Cache-Control", "no-store");
  const known = kept.get(user.id);
  if (known && Date.now() - known.at < KEEP_MS) return c.json(await known.value);
  const cookie = c.req.header("cookie") ?? "";
  const value = Promise.all([
    count(mail, "/mailboxes", cookie, (body) => {
      const boxes = (body.mailboxes ?? []) as { role: string | null; count: number }[];
      return boxes.find((box) => box.role === "inbox")?.count ?? 0;
    }),
    count(chat, "/summary", cookie, (body) => Number(body.unread ?? 0) + Number(body.invites ?? 0)),
  ]).then(([mailCount, chatCount]) => ({ mail: mailCount, chat: chatCount }));
  if (kept.size > 5000) kept.clear();
  kept.set(user.id, { at: Date.now(), value });
  return c.json(await value);
});

// People to write to or invite, found by the start of a name, handle or address: the accounts
// on this server first, then the person's own contacts. With `handle`, says whether that exact
// handle is an account here.
routes.get("/people", async (c) => {
  const user = await currentUser(c);
  c.header("Cache-Control", "no-store");
  const exact = c.req.query("handle");
  if (exact !== undefined) {
    const found = /^[a-z][a-z0-9-]{1,29}$/.test(exact) ? personByHandle(exact) : null;
    return c.json({ person: found ? { name: found.name, handle: found.handle, email: `${found.handle}@${mailDomain}` } : null });
  }
  const q = (c.req.query("q") ?? "").trim().toLowerCase().slice(0, 60);
  if (!q) return c.json({ people: [] });
  const local = findPeople(q.replace(/^@/, "").split("@")[0] ?? "", user.id).map((p) => ({ name: p.name, email: `${p.handle}@${mailDomain}`, handle: p.handle as string | null }));
  let contacts: { name: string; email: string; handle: string | null }[] = [];
  try {
    const res = await Promise.race([
      calendar.request(`/contacts?q=${encodeURIComponent(q)}`, { headers: { cookie: c.req.header("cookie") ?? "" } }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
    ]);
    if (res?.ok) {
      const body = (await res.json()) as { contacts: { name: string; emails: string[] }[] };
      contacts = body.contacts.flatMap((p) => p.emails.map((email) => ({ name: p.name, email, handle: null })));
    }
  } catch {}
  const seen = new Set<string>();
  const people = [...local, ...contacts].filter((p) => {
    const key = p.email.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return c.json({ people: people.slice(0, 8) });
});

export default routes;
