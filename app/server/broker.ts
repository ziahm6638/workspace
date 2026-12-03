// The token broker. For a signed-in user it obtains a working credential for
// each backend without sending the browser anywhere, and caches it encrypted.
//
//   mail, files  The app is their OpenID provider. The broker runs the
//                authorization-code flow against itself with the user's session
//                and gets an access token made out to that one backend.
//   tasks        Same flow, but Vikunja redeems the code and returns its own token.
//   chat         Tuwunel accepts a login token signed with a secret it shares
//                with the app, and returns a Matrix access token.
//
// Every backend creates the account the first time it sees the handle. So that
// a new person can be mailed, invited and shared with straight away, the broker
// signs them in to every backend as soon as they have a handle (ensureAccounts).

import { createHash, createHmac, randomBytes } from "node:crypto";
import { auth, brokerClient, db, events, MAIL_SCOPES, tasksClient } from "./auth.ts";
import { type BackendId, backends, backendUrl, chatJwtSecret, publicUrl, tasksOidcSecret } from "./config.ts";
import { open, seal } from "./vault.ts";

db.run(`CREATE TABLE IF NOT EXISTS backend_credential (
  user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
  backend TEXT NOT NULL,
  sealed TEXT NOT NULL,
  expires_at INTEGER,
  PRIMARY KEY (user_id, backend)
)`);

// The backends that have answered as this person at least once, which is when the account exists there.
db.run(`CREATE TABLE IF NOT EXISTS backend_account (
  user_id TEXT NOT NULL,
  backend TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, backend)
)`);

export interface BrokerUser {
  id: string;
  handle: string;
}
interface Credential {
  token: string;
  /** Milliseconds since 1970, or null when it lasts until the backend refuses it. */
  expiresAt: number | null;
}

/** A sign-in to a backend that did not work. The message is safe to show. */
export class BrokerError extends Error {}
const b64 = (data: Buffer | string) => Buffer.from(data).toString("base64url");
const timeout = () => AbortSignal.timeout(8000);

/** Runs this server's own authorize endpoint as the user and returns the authorization code. */
async function authorize(headers: Headers, params: Record<string, string>): Promise<string> {
  const state = b64(randomBytes(16));
  // Called as a function, not over HTTP: the request limits meant for outside callers do not apply.
  const res = await auth.api.oauth2Authorize({
    method: "GET",
    query: { response_type: "code", prompt: "none", state, ...params },
    body: {},
    headers: new Headers({ cookie: headers.get("cookie") ?? "" }),
    asResponse: true,
  });
  const location = res.headers.get("location");
  const back = location ? new URL(location, publicUrl) : null;
  const code = back?.searchParams.get("code");
  if (!back || !code || back.searchParams.get("state") !== state || !location?.startsWith(params.redirect_uri!)) {
    throw new BrokerError(back?.searchParams.get("error_description") ?? `The app refused to authorize (HTTP ${res.status}).`);
  }
  return code;
}

/** An access token made out to one backend, which checks it against this server's published keys. */
async function accessToken(headers: Headers, resource: string, scope: string): Promise<Credential> {
  const verifier = b64(randomBytes(32));
  const code = await authorize(headers, {
    client_id: brokerClient.id,
    redirect_uri: brokerClient.redirectUri,
    scope,
    resource,
    code_challenge: b64(createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256",
  });
  const res = await auth.api.oauth2Token({
    body: {
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: brokerClient.redirectUri,
      client_id: brokerClient.id,
      client_secret: brokerClient.secret,
      resource,
    } as never,
    asResponse: true,
  });
  const body = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number; error_description?: string } | null;
  if (!res.ok || !body?.access_token) throw new BrokerError(body?.error_description ?? `The app issued no token (HTTP ${res.status}).`);
  return { token: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 };
}

const mint: Record<BackendId, (user: BrokerUser, headers: Headers, url: string) => Promise<Credential>> = {
  mail: (_user, headers, url) => accessToken(headers, url, ["openid", ...MAIL_SCOPES].join(" ")),
  files: (_user, headers, url) => accessToken(headers, url, "openid profile email"),

  async tasks(_user, headers, url) {
    if (!tasksOidcSecret) throw new BrokerError("TASKS_OIDC_CLIENT_SECRET is not set.");
    const scope = "openid profile email";
    const code = await authorize(headers, { client_id: tasksClient.id, redirect_uri: tasksClient.redirectUri, scope, nonce: b64(randomBytes(16)) });
    const res = await fetch(`${url}/api/v1/auth/openid/${tasksClient.provider}/callback`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, scope, redirect_url: tasksClient.redirectUri }),
      signal: timeout(),
    });
    const body = (await res.json().catch(() => null)) as { token?: string; message?: string } | null;
    if (!res.ok || !body?.token) throw new BrokerError(body?.message ?? `Vikunja refused the sign-in (HTTP ${res.status}).`);
    const claims = JSON.parse(Buffer.from(body.token.split(".")[1] ?? "", "base64url").toString() || "{}") as { exp?: number };
    return { token: body.token, expiresAt: claims.exp ? claims.exp * 1000 : Date.now() + 600_000 };
  },

  async chat(user, _headers, url) {
    if (!chatJwtSecret) throw new BrokerError("CHAT_JWT_SECRET is not set.");
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${b64(JSON.stringify({ sub: user.handle, iat: now, exp: now + 60 }))}`;
    const token = `${unsigned}.${b64(createHmac("sha256", chatJwtSecret).update(unsigned).digest())}`;
    const res = await fetch(`${url}/_matrix/client/v3/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // One fixed device, so signing in again replaces the old session instead of piling up devices.
      body: JSON.stringify({ type: "org.matrix.login.jwt", token, device_id: "WORKSPACE", initial_device_display_name: "Workspace" }),
      signal: timeout(),
    });
    const body = (await res.json().catch(() => null)) as { access_token?: string; error?: string } | null;
    if (!res.ok || !body?.access_token) throw new BrokerError(body?.error ?? `Tuwunel refused the sign-in (HTTP ${res.status}).`);
    return { token: body.access_token, expiresAt: null };
  },
};

const stored = db.query<{ sealed: string; expires_at: number | null }, [string, string]>(
  "SELECT sealed, expires_at FROM backend_credential WHERE user_id = ? AND backend = ?",
);
const pending = new Map<string, Promise<Credential>>();

/** A credential for one backend: the cached one while it is good, otherwise a new one. */
async function credential(id: BackendId, user: BrokerUser, headers: Headers, fresh = false): Promise<Credential & { cached: boolean }> {
  const bind = `${user.id}:${id}`;
  const row = fresh ? null : stored.get(user.id, id);
  if (row && (row.expires_at === null || row.expires_at > Date.now() + 60_000)) {
    const token = open(row.sealed, bind);
    if (token) return { token, expiresAt: row.expires_at, cached: true };
  }
  const url = backendUrl(id);
  if (!url) throw new BrokerError("Not configured");
  // Two requests arriving together share one sign-in.
  let minting = pending.get(bind);
  if (!minting) {
    minting = mint[id](user, headers, url).finally(() => pending.delete(bind));
    pending.set(bind, minting);
  }
  const made = await minting;
  db.run("INSERT OR REPLACE INTO backend_credential (user_id, backend, sealed, expires_at) VALUES (?, ?, ?, ?)", [
    user.id,
    id,
    seal(made.token, bind),
    made.expiresAt,
  ]);
  return { ...made, cached: false };
}

/**
 * Calls a backend's API as the user. A cached credential the backend no longer accepts is replaced once.
 * `path` is relative to the backend's address, or a full address on that same backend.
 */
export async function backendFetch(id: BackendId, user: BrokerUser, headers: Headers, path: string, init: RequestInit = {}) {
  const url = backendUrl(id);
  if (!url) throw new BrokerError("Not configured");
  const target = path.startsWith("/") ? url + path : path;
  // The credential is only ever sent to the backend it is for.
  if (target !== url && !target.startsWith(`${url}/`)) throw new BrokerError(`That address is not on the ${id} backend.`);
  const call = async (fresh: boolean) => {
    const cred = await credential(id, user, headers, fresh);
    const sent = new Headers(init.headers);
    if (!sent.has("accept")) sent.set("accept", "application/json");
    sent.set("authorization", `Bearer ${cred.token}`);
    const res = await fetch(target, { ...init, headers: sent, signal: init.signal ?? timeout() });
    return { res, cached: cred.cached };
  };
  const first = await call(false);
  if (first.res.status !== 401 || !first.cached) return first;
  db.run("DELETE FROM backend_credential WHERE user_id = ? AND backend = ?", [user.id, id]);
  return call(true);
}

// One cheap call per backend that answers "who am I?", and where the name is in the reply.
const whoami: Record<BackendId, { path: string; name: (body: Record<string, unknown>) => unknown }> = {
  mail: { path: "/jmap/session", name: (b) => b.username },
  files: { path: "/graph/v1.0/me", name: (b) => b.onPremisesSamAccountName },
  chat: { path: "/_matrix/client/v3/account/whoami", name: (b) => b.user_id },
  tasks: { path: "/api/v1/user", name: (b) => b.username },
};

export interface BackendIdentity {
  id: string;
  /** Who the backend says this user is, or null when the sign-in did not work. */
  identity: string | null;
  /** True when the call used a credential obtained earlier. */
  cached: boolean;
  detail: string;
}

async function identify(id: BackendId, user: BrokerUser, headers: Headers): Promise<BackendIdentity> {
  try {
    const { res, cached } = await backendFetch(id, user, headers, whoami[id].path);
    if (!res.ok) return { id, identity: null, cached, detail: `The backend answered HTTP ${res.status}.` };
    const name = whoami[id].name((await res.json()) as Record<string, unknown>);
    if (typeof name !== "string" || !name) return { id, identity: null, cached, detail: "The backend did not say who this is." };
    db.run("INSERT OR IGNORE INTO backend_account (user_id, backend, created_at) VALUES (?, ?, ?)", [user.id, id, Date.now()]);
    return { id, identity: name, cached, detail: "Signed in" };
  } catch (error) {
    const known = error instanceof BrokerError;
    if (!known) console.error(`Sign-in to ${id} failed:`, error);
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    return { id, identity: null, cached: false, detail: known ? error.message : timedOut ? "Timed out" : "Unreachable" };
  }
}

export function identifyAll(user: BrokerUser, headers: Headers): Promise<BackendIdentity[]> {
  return Promise.all(backends.map((b) => identify(b.id as BackendId, user, headers)));
}

const configured = backends.filter((b) => b.url).map((b) => b.id as BackendId);
const complete = new Set<string>();
const lastTry = new Map<string, number>();
const hasAccount = db.query<{ backend: string }, [string]>("SELECT backend FROM backend_account WHERE user_id = ?");

/**
 * Signs the person in to every backend that has not seen them yet, in the background, so their
 * accounts exist before they open each section. A backend that fails is tried again on a later
 * request, at most twice a minute. `headers` must carry the person's session cookie.
 */
export function ensureAccounts(user: { id: string; handle?: string | null }, headers: Headers): void {
  const { id, handle } = user;
  if (!handle || complete.has(id)) return;
  const have = new Set(hasAccount.all(id).map((row) => row.backend));
  const missing = configured.filter((backend) => !have.has(backend));
  if (!missing.length) {
    complete.add(id);
    return;
  }
  const now = Date.now();
  if (now - (lastTry.get(id) ?? 0) < 30_000) return;
  lastTry.set(id, now);
  for (const backend of missing) {
    identify(backend, { id, handle }, headers).then((result) => {
      if (!result.identity) console.error(`Could not create the ${backend} account of ${handle} yet: ${result.detail}`);
    });
  }
}
events.seen = ensureAccounts;

/**
 * Throws away the credentials the app holds for a person. Used when an account is disabled
 * or deleted. `deleted` also forgets which backends know them. Nothing is removed on the backends.
 */
export function forgetCredentials(userId: string, deleted = false): void {
  db.run("DELETE FROM backend_credential WHERE user_id = ?", [userId]);
  if (deleted) db.run("DELETE FROM backend_account WHERE user_id = ?", [userId]);
  complete.delete(userId);
  lastTry.delete(userId);
}
