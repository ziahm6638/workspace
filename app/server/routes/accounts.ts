// Accounts: a person's own sessions, and for the owner and admins the people
// on this server and the invitations that let new ones in. Mounted at
// /api/accounts by the list in ../index.ts.
//
// Sign-in, password changes, password resets and two-factor codes are Better
// Auth's own endpoints under /api/auth. What is here is what it has no endpoint
// for, or what this server has its own rules about.

import { createHash, randomBytes } from "node:crypto";
import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { auth, db, invitation, RESET_LINK_MINUTES, resetLinkFor } from "../auth.ts";
import { forgetCredentials } from "../broker.ts";
import { clientHeaders, clientIp } from "../client-ip.ts";
import { devUiOrigin, mailDomain, publicUrl, rateLimited } from "../config.ts";
import { MailError, mailConfigured, PRODUCT, sendMail } from "../mailer.ts";

const routes = new Hono();

db.run(`CREATE TABLE IF NOT EXISTS invite (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  email TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  sent_at INTEGER,
  claimed_at INTEGER
)`);

const INVITE_DAYS = 7;
const ROLES = ["member", "admin", "owner"] as const;
type Role = (typeof ROLES)[number];
const rank = (role: unknown) => ROLES.indexOf(role === "owner" || role === "admin" ? role : "member");

const fail = (status: 400 | 401 | 403 | 404 | 409 | 429 | 502 | 503, error: string) =>
  new HTTPException(status, { res: Response.json({ error }, { status }) });

// The backends live on sibling hostnames, which browsers treat as the same site, so a
// page on one of them could post here with the person's cookie. Check who is asking.
const ownOrigins = new Set([new URL(publicUrl).origin, devUiOrigin]);
routes.use(async (c, next) => {
  const origin = c.req.header("origin");
  if (c.req.method !== "GET" && origin && !ownOrigins.has(origin)) throw fail(403, "Not allowed from this page.");
  c.header("Cache-Control", "no-store");
  await next();
});

async function signedIn(c: Context) {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) throw fail(401, "Sign in first.");
  return session;
}

/** The signed-in person, who must be the owner, or with `admins` an admin. */
async function manager(c: Context, admins: boolean) {
  const session = await signedIn(c);
  if (rank(session.user.role) < (admins ? 1 : 2)) throw fail(403, admins ? "Only the owner and admins can do this." : "Only the owner can do this.");
  return session.user;
}

// The routes nobody is signed in for are counted per address, like Better Auth's own.
const hits = new Map<string, { count: number; until: number }>();
function limit(c: Context, name: string, max: number, seconds: number) {
  if (!rateLimited) return;
  const key = `${clientIp(c) ?? "unknown"}|${name}`;
  const now = Date.now();
  if (hits.size > 10_000) for (const [k, v] of hits) if (v.until <= now) hits.delete(k);
  const entry = hits.get(key);
  if (!entry || entry.until <= now) hits.set(key, { count: 1, until: now + seconds * 1000 });
  else if (++entry.count > max) throw fail(429, "Too many tries. Wait a minute and try again.");
}

const ms = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  const time = typeof value === "number" ? value : new Date(String(value)).getTime();
  return Number.isFinite(time) ? time : null;
};
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const asEmail = (value: unknown) => (typeof value === "string" && value.length <= 254 && EMAIL.test(value.trim()) ? value.trim().toLowerCase() : null);
const body = async (c: Context) => ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;

// ---------------------------------------------------------------- the signed-in person

routes.get("/me", async (c) => {
  const { user } = await signedIn(c);
  return c.json({
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      handle: user.handle ?? null,
      role: ROLES[rank(user.role)],
      twoFactor: Boolean((user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled),
    },
    canSeePeople: rank(user.role) >= 1,
    canInvite: rank(user.role) === 2,
    emailConfigured: mailConfigured,
    mailDomain,
  });
});

interface SessionRow {
  id: string;
  createdAt: unknown;
  updatedAt: unknown;
  expiresAt: unknown;
  lastUsedAt: number | null;
  ipAddress: string | null;
  userAgent: string | null;
}

/** "Firefox on macOS" from a User-Agent header. Good enough to tell one's own devices apart. */
function device(agent: string | null): string {
  if (!agent) return "Unknown device";
  const browser =
    /Edg\//.test(agent) ? "Edge"
    : /OPR\//.test(agent) ? "Opera"
    : /Firefox\//.test(agent) ? "Firefox"
    : /Chrome\//.test(agent) ? "Chrome"
    : /Safari\//.test(agent) ? "Safari"
    : /^curl\//.test(agent) ? "curl"
    : null;
  const system =
    /iPhone/.test(agent) ? "iPhone"
    : /iPad/.test(agent) ? "iPad"
    : /Android/.test(agent) ? "Android"
    : /Windows/.test(agent) ? "Windows"
    : /Mac OS X|Macintosh/.test(agent) ? "macOS"
    : /Linux|X11/.test(agent) ? "Linux"
    : null;
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? "Unknown device";
}

routes.get("/sessions", async (c) => {
  const { user, session } = await signedIn(c);
  const now = Date.now();
  const rows = db
    .query<SessionRow, [string]>("SELECT id, createdAt, updatedAt, expiresAt, lastUsedAt, ipAddress, userAgent FROM session WHERE userId = ?")
    .all(user.id)
    .filter((row) => (ms(row.expiresAt) ?? 0) > now)
    .map((row) => ({
      id: row.id,
      current: row.id === session.id,
      device: device(row.userAgent),
      address: row.ipAddress && !/^[0:]+$/.test(row.ipAddress) ? row.ipAddress : null, // all zeros is this machine itself
      signedInAt: ms(row.createdAt),
      lastUsedAt: row.lastUsedAt ?? ms(row.updatedAt),
    }))
    .sort((a, b) => Number(b.current) - Number(a.current) || (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0));
  return c.json({ sessions: rows });
});

// Signs out everything except the session making the request.
routes.post("/sessions/sign-out-others", async (c) => {
  const { user, session } = await signedIn(c);
  const done = db.run("DELETE FROM session WHERE userId = ? AND id <> ?", [user.id, session.id]);
  return c.json({ signedOut: done.changes });
});

// Signs out everywhere, this browser included.
routes.post("/sessions/sign-out-all", async (c) => {
  const { user } = await signedIn(c);
  const done = db.run("DELETE FROM session WHERE userId = ?", [user.id]);
  return c.json({ signedOut: done.changes });
});

routes.delete("/sessions/:id", async (c) => {
  const { user } = await signedIn(c);
  const done = db.run("DELETE FROM session WHERE id = ? AND userId = ?", [c.req.param("id"), user.id]);
  if (!done.changes) throw fail(404, "That session is already signed out.");
  return c.json({ signedOut: 1 });
});

// ---------------------------------------------------------------- people

interface UserRow {
  id: string;
  name: string;
  email: string;
  handle: string | null;
  role: string | null;
  disabled: number | null;
  createdAt: unknown;
  lastSeenAt: number | null;
  twoFactorEnabled: number | null;
}
const userById = db.query<UserRow, [string]>(
  "SELECT id, name, email, handle, role, disabled, createdAt, lastSeenAt, twoFactorEnabled FROM user WHERE id = ?",
);

routes.get("/users", async (c) => {
  const me = await manager(c, true);
  const users = db
    .query<UserRow, []>("SELECT id, name, email, handle, role, disabled, createdAt, lastSeenAt, twoFactorEnabled FROM user")
    .all()
    .map((row) => {
      // Owner over admins over members; nobody manages themselves here.
      const below = row.id !== me.id && rank(row.role) < rank(me.role);
      return {
        id: row.id,
        name: row.name,
        email: row.email,
        handle: row.handle,
        role: ROLES[rank(row.role)] as Role,
        disabled: Boolean(row.disabled),
        twoFactor: Boolean(row.twoFactorEnabled),
        createdAt: ms(row.createdAt),
        lastSeenAt: row.lastSeenAt,
        you: row.id === me.id,
        canManage: below,
        canChangeRole: below && rank(me.role) === 2,
      };
    })
    .sort((a, b) => rank(b.role) - rank(a.role) || (a.createdAt ?? 0) - (b.createdAt ?? 0));
  return c.json({ users });
});

/** The account a people route acts on. It has to rank below the person acting. */
async function target(c: Context) {
  const me = await manager(c, true);
  const row = userById.get(c.req.param("id") ?? "");
  if (!row) throw fail(404, "No such account.");
  if (row.id === me.id) throw fail(400, "You cannot do this to your own account.");
  if (rank(row.role) >= rank(me.role)) throw fail(403, "Only the owner can manage admins.");
  return { me, row };
}

routes.post("/users/:id/role", async (c) => {
  const me = await manager(c, false);
  const row = userById.get(c.req.param("id"));
  if (!row) throw fail(404, "No such account.");
  const role = (await body(c)).role;
  if (role !== "member" && role !== "admin" && role !== "owner") throw fail(400, "A role is member, admin or owner.");
  // There is always exactly one owner. The only way to stop being it is to hand it to someone else.
  if (row.id === me.id) throw fail(400, "The owner cannot be demoted. To step down, make someone else the owner.");
  if (role === "owner") {
    if (row.disabled) throw fail(400, "A disabled account cannot be the owner.");
    db.transaction(() => {
      db.run("UPDATE user SET role = 'admin' WHERE id = ? AND role = 'owner'", [me.id]);
      db.run("UPDATE user SET role = 'owner' WHERE id = ?", [row.id]);
    })();
  } else {
    db.run("UPDATE user SET role = ? WHERE id = ?", [role, row.id]);
  }
  return c.json({ id: row.id, role });
});

routes.post("/users/:id/disabled", async (c) => {
  const { row } = await target(c);
  const disabled = (await body(c)).disabled;
  if (typeof disabled !== "boolean") throw fail(400, "Say whether the account is disabled: true or false.");
  db.run("UPDATE user SET disabled = ? WHERE id = ?", [disabled ? 1 : 0, row.id]);
  if (disabled) {
    // Signed out everywhere at once, and the app drops the credentials it held for the backends.
    db.run("DELETE FROM session WHERE userId = ?", [row.id]);
    forgetCredentials(row.id);
  }
  return c.json({ id: row.id, disabled });
});

routes.delete("/users/:id", async (c) => {
  const { row } = await target(c);
  db.transaction(() => {
    for (const table of ["session", "account", "twoFactor", "oauthAccessToken", "oauthRefreshToken", "oauthConsent"]) {
      db.run(`DELETE FROM ${table} WHERE userId = ?`, [row.id]);
    }
    db.run("DELETE FROM verification WHERE value = ?", [row.id]); // unused reset links
    db.run("DELETE FROM invite WHERE created_by = ?", [row.id]);
    if (row.handle) db.run("INSERT OR IGNORE INTO retired_handle (handle, retired_at) VALUES (?, ?)", [row.handle, Date.now()]);
    db.run("DELETE FROM user WHERE id = ?", [row.id]);
  })();
  forgetCredentials(row.id, true);
  return c.json({ id: row.id, deleted: true });
});

// A reset link to hand over in person, for a server with no email or a person who lost theirs.
routes.post("/users/:id/reset-link", async (c) => {
  const { row } = await target(c);
  const asked: { link?: string } = {};
  await resetLinkFor.run(asked, () => auth.api.requestPasswordReset({ body: { email: row.email } }));
  if (!asked.link) throw fail(502, "The link could not be made.");
  return c.json({ link: asked.link, minutes: RESET_LINK_MINUTES });
});

// For someone who lost their authenticator and their recovery codes. They sign in with the password alone afterwards.
routes.post("/users/:id/two-factor/reset", async (c) => {
  const { row } = await target(c);
  db.transaction(() => {
    db.run("DELETE FROM twoFactor WHERE userId = ?", [row.id]);
    db.run("UPDATE user SET twoFactorEnabled = 0 WHERE id = ?", [row.id]);
  })();
  return c.json({ id: row.id, twoFactor: false });
});

// ---------------------------------------------------------------- invitations

interface InviteRow {
  id: string;
  email: string | null;
  created_by: string;
  created_at: number;
  expires_at: number;
  sent_at: number | null;
}
const shape = (row: InviteRow) => ({
  id: row.id,
  email: row.email,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  expired: row.expires_at <= Date.now(),
  emailed: row.sent_at !== null,
});

/** A new secret for an invitation. Only its hash is stored, so the link can be shown once and never again. */
function newToken() {
  const token = randomBytes(32).toString("base64url");
  return { link: `${publicUrl}/invite#${token}`, tokenHash: hash(token), expiresAt: Date.now() + INVITE_DAYS * 86_400_000 };
}

async function emailInvite(to: string, inviter: string, link: string, expiresAt: number) {
  await sendMail({
    to,
    subject: `${inviter} invited you to ${PRODUCT}`,
    text: [
      `${inviter} invited you to ${PRODUCT} at ${new URL(publicUrl).host}: mail, calendar, files, chat and tasks in one place.`,
      `Open this link to choose your name and password:\n${link}`,
      `The link works once and stops working on ${new Date(expiresAt).toUTCString()}. If you were not expecting it, ignore this email.`,
    ].join("\n\n"),
  });
}

routes.get("/invites", async (c) => {
  await manager(c, false);
  const rows = db.query<InviteRow, []>("SELECT * FROM invite ORDER BY created_at DESC").all();
  return c.json({ invites: rows.map(shape), emailConfigured: mailConfigured, days: INVITE_DAYS });
});

// Body: { email?, send? }. With `send` the link is emailed. Without it the link comes back, to be copied and passed on.
routes.post("/invites", async (c) => {
  const me = await manager(c, false);
  const input = await body(c);
  const send = input.send === true;
  const email = input.email === undefined || input.email === null || input.email === "" ? null : asEmail(input.email);
  if (input.email && !email) throw fail(400, "That does not look like an email address.");
  if (send && !email) throw fail(400, "Enter the email address to send the invitation to.");
  if (send && !mailConfigured) throw fail(503, "This server is not set up to send email. Make a link and pass it on yourself.");
  if (email && db.query("SELECT 1 FROM user WHERE lower(email) = ?").get(email)) throw fail(409, "That address already has an account here.");

  const id = randomBytes(12).toString("base64url");
  const { link, tokenHash, expiresAt } = newToken();
  const now = Date.now();
  db.transaction(() => {
    if (email) db.run("DELETE FROM invite WHERE email = ?", [email]); // a new invitation replaces the old one
    db.run("INSERT INTO invite (id, token_hash, email, created_by, created_at, expires_at, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?)", [
      id, tokenHash, email, me.id, now, expiresAt, send ? now : null,
    ]);
  })();
  if (send && email) {
    try {
      await emailInvite(email, me.name, link, expiresAt);
    } catch (error) {
      db.run("DELETE FROM invite WHERE id = ?", [id]);
      throw fail(502, error instanceof MailError ? error.message : "The email could not be sent.");
    }
  }
  const row = db.query<InviteRow, [string]>("SELECT * FROM invite WHERE id = ?").get(id)!;
  return c.json({ invite: shape(row), link: send ? null : link }, 201);
});

// Replaces an invitation's link with a new one, good for another week. The old link stops working.
// Body: { send? } as above.
routes.post("/invites/:id/renew", async (c) => {
  const me = await manager(c, false);
  const row = db.query<InviteRow, [string]>("SELECT * FROM invite WHERE id = ?").get(c.req.param("id"));
  if (!row) throw fail(404, "That invitation is gone. It was used or revoked.");
  const send = (await body(c)).send === true;
  if (send && !row.email) throw fail(400, "This invitation has no email address. Copy its link instead.");
  if (send && !mailConfigured) throw fail(503, "This server is not set up to send email. Make a link and pass it on yourself.");
  const { link, tokenHash, expiresAt } = newToken();
  if (send && row.email) {
    try {
      await emailInvite(row.email, me.name, link, expiresAt);
    } catch (error) {
      throw fail(502, error instanceof MailError ? error.message : "The email could not be sent.");
    }
  }
  db.run("UPDATE invite SET token_hash = ?, expires_at = ?, claimed_at = NULL, sent_at = CASE WHEN ? THEN ? ELSE sent_at END WHERE id = ?", [
    tokenHash, expiresAt, send ? 1 : 0, Date.now(), row.id,
  ]);
  const next = db.query<InviteRow, [string]>("SELECT * FROM invite WHERE id = ?").get(row.id)!;
  return c.json({ invite: shape(next), link: send ? null : link });
});

routes.delete("/invites/:id", async (c) => {
  await manager(c, false);
  const done = db.run("DELETE FROM invite WHERE id = ?", [c.req.param("id")]);
  if (!done.changes) throw fail(404, "That invitation is gone. It was used or revoked.");
  return c.json({ revoked: true });
});

// ---------------------------------------------------------------- accepting an invitation (nobody is signed in)

const GONE = "This invitation does not work any more. It was used, revoked or has run out. Ask for a new one.";
const tokenOf = (input: Record<string, unknown>) => (typeof input.token === "string" && input.token.length <= 200 ? input.token : "");

// What the page shows before the form: who invited, and the address if the invitation names one.
routes.post("/invite/lookup", async (c) => {
  limit(c, "invite-lookup", 20, 60);
  const row = db
    .query<InviteRow & { inviter: string | null }, [string, number]>(
      "SELECT invite.*, user.name AS inviter FROM invite LEFT JOIN user ON user.id = invite.created_by WHERE token_hash = ? AND expires_at > ?",
    )
    .get(hash(tokenOf(await body(c))), Date.now());
  if (!row) throw fail(404, GONE);
  return c.json({ email: row.email, invitedBy: row.inviter, expiresAt: row.expires_at, mailDomain });
});

// Body: { token, name, handle, password, email? }. Creates the account and signs it in.
routes.post("/invite/accept", async (c) => {
  limit(c, "invite-accept", 10, 60);
  const input = await body(c);
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 80) throw fail(400, "Enter your name, up to 80 characters.");
  if (typeof input.password !== "string" || typeof input.handle !== "string") throw fail(400, "Fill in every field.");
  if (await auth.api.getSession({ headers: c.req.raw.headers })) throw fail(409, "You are signed in. Sign out before accepting an invitation.");

  // Claimed before the account is made, so two people with the same link cannot both get in.
  // A claim left by a request that died is given up after a minute.
  const now = Date.now();
  const tokenHash = hash(tokenOf(input));
  const row = db
    .query<InviteRow, [number, string, number, number]>(
      "UPDATE invite SET claimed_at = ? WHERE token_hash = ? AND expires_at > ? AND (claimed_at IS NULL OR claimed_at < ?) RETURNING *",
    )
    .get(now, tokenHash, now, now - 60_000);
  if (!row) throw fail(404, GONE);
  const release = () => db.run("UPDATE invite SET claimed_at = NULL WHERE id = ?", [row.id]);

  const email = row.email ?? asEmail(input.email);
  if (!email) {
    release();
    throw fail(400, "Enter your email address.");
  }
  let res: Response;
  try {
    res = await invitation.run({ email: row.email }, () =>
      auth.api.signUpEmail({
        body: { name, email, password: input.password as string, handle: input.handle as string },
        headers: clientHeaders(c), // so the new session records its device and address
        asResponse: true,
      }),
    );
  } catch (error) {
    release();
    throw error;
  }
  if (!res.ok) {
    release();
    const problem = (await res.json().catch(() => null)) as { message?: string } | null;
    return c.json({ error: problem?.message || "The account could not be created. Try again." }, res.status === 403 ? 403 : 400);
  }
  db.run("DELETE FROM invite WHERE id = ?", [row.id]);
  // The link reached them by email at this address, which is the proof a verification email would give.
  if (row.email && row.sent_at) db.run("UPDATE user SET emailVerified = 1 WHERE email = ?", [email]);
  for (const cookie of res.headers.getSetCookie()) c.header("Set-Cookie", cookie, { append: true });
  return c.json({ created: true, handle: input.handle }, 201);
});

export default routes;
