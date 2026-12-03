import { AsyncLocalStorage } from "node:async_hooks";
import { Database } from "bun:sqlite";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { oauthProvider } from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { getMigrations } from "better-auth/db/migration";
import { jwt, twoFactor } from "better-auth/plugins";
import { backendUrl, dataDir, devUiOrigin, publicUrl, rateLimited, secret, signupOpen, tasksOidcSecret } from "./config.ts";
import { PRODUCT, sendMailLater } from "./mailer.ts";
import { derive, sha256 } from "./vault.ts";

const file = join(dataDir, "auth.sqlite");
export const db = new Database(file, { create: true });
chmodSync(file, 0o600); // the WAL files SQLite creates next copy this mode
db.run("PRAGMA journal_mode = WAL");
db.run("PRAGMA busy_timeout = 5000");

export function userCount(): number {
  return (db.query("SELECT count(*) AS n FROM user").get() as { n: number }).n;
}

/** Sign-up is allowed for the very first account, and afterwards only when SIGNUP_OPEN=true. */
export function signupAllowed(): boolean {
  return signupOpen || userCount() === 0;
}

// A handle is the user's name on every backend: the mailbox, the Matrix name
// and the username in OpenCloud and Vikunja. All four accept this shape.
const HANDLE = /^[a-z][a-z0-9-]{1,29}$/;
const RESERVED = new Set([
  "abuse", "admin", "administrator", "conduit", "hostmaster", "mailer-daemon", "noreply",
  "no-reply", "postmaster", "root", "security", "support", "system", "webmaster",
]);

/** Returns the reason a handle cannot be used, or null when it is free and valid. */
export function handleProblem(handle: unknown): string | null {
  if (typeof handle !== "string" || !HANDLE.test(handle)) {
    return "A handle is 2 to 30 characters: lowercase letters, digits and hyphens, starting with a letter.";
  }
  if (RESERVED.has(handle)) return "That handle is reserved.";
  if (db.query("SELECT 1 FROM user WHERE handle = ?").get(handle)) return "That handle is taken.";
  // A deleted account's handle still names its mailbox, files, chats and tasks on the backends.
  if (db.query("SELECT 1 FROM retired_handle WHERE handle = ?").get(handle)) return "That handle is taken.";
  return null;
}

// The handles of deleted accounts. Nobody can take one and inherit what its owner left on the backends.
db.run("CREATE TABLE IF NOT EXISTS retired_handle (handle TEXT PRIMARY KEY, retired_at INTEGER NOT NULL)");

/** Set while an invitation is being accepted, so the sign-up it makes is let through. `email` is the invited address, when the invitation names one. */
export const invitation = new AsyncLocalStorage<{ email: string | null }>();
/** Set while an owner or admin makes a reset link for someone. The link is handed back instead of being emailed. */
export const resetLinkFor = new AsyncLocalStorage<{ link?: string }>();
/** How long a password reset link works. It also stops working once used. */
export const RESET_LINK_MINUTES = 30;

/** The address a rate limit counts by. index.ts sets this header itself on every request it passes to Better Auth. */
export const VISITOR_IP_HEADER = "x-workspace-client-ip";

/**
 * Called whenever a signed-in person's session is read, so it has to be cheap.
 * broker.ts uses it to create the person's backend accounts ahead of first use.
 */
export const events: { seen: ((user: { id: string; handle?: string | null }, headers: Headers) => void) | null } = { seen: null };

const touched = new Map<string, number>();
function seen(sessionId: string, user: { id: string; handle?: string | null }, headers: Headers) {
  try {
    events.seen?.(user, headers);
    // When each session and person was last here, written at most once a minute.
    const now = Date.now();
    if (now - (touched.get(sessionId) ?? 0) < 60_000) return;
    if (touched.size > 10_000) touched.clear();
    touched.set(sessionId, now);
    db.run("UPDATE session SET lastUsedAt = ? WHERE id = ?", [now, sessionId]);
    db.run("UPDATE user SET lastSeenAt = ? WHERE id = ?", [now, user.id]);
  } catch (error) {
    console.error("Could not note that a session was used:", error); // never a reason to fail the request
  }
}

/** Gives an account its handle once. Used for accounts made before handles existed. */
export function claimHandle(userId: string, handle: unknown): string | null {
  const problem = handleProblem(handle);
  if (problem) return problem;
  try {
    const done = db.run("UPDATE user SET handle = ? WHERE id = ? AND handle IS NULL", [handle as string, userId]);
    return done.changes === 1 ? null : "This account already has a handle.";
  } catch {
    return "That handle is taken."; // lost a race to the unique index
  }
}

// The backends this app signs its users in to. Each one is a protected resource:
// an access token names the backend it is for, and the others refuse it.
export const MAIL_SCOPES = ["mail", "contacts", "calendars", "files"].map((s) => `urn:ietf:params:oauth:scope:${s}`);
const resources = (["mail", "files"] as const).flatMap((id) => backendUrl(id) ?? []);
const insecureOrigins = new Set(
  [publicUrl, backendUrl("tasks")].flatMap((u) => (u?.startsWith("http://") ? new URL(u).origin : [])),
);

/** The client the token broker uses on behalf of signed-in users. Its secret never leaves this process. */
export const brokerClient = {
  id: "workspace-broker",
  secret: derive("oauth client workspace-broker").toHex(),
  redirectUri: `${publicUrl}/api/broker/callback`,
};
/** The client Vikunja is configured with. */
export const tasksClient = {
  id: "workspace-tasks",
  provider: "workspace",
  redirectUri: `${backendUrl("tasks")}/auth/openid/workspace`,
};

const identityClaims = (user: Record<string, unknown> | null | undefined) => {
  if (!user) return {};
  if (typeof user.handle !== "string") {
    throw new APIError("FORBIDDEN", { error: "access_denied", error_description: "This account has no handle yet." });
  }
  return { preferred_username: user.handle, name: user.name };
};

export const auth = betterAuth({
  baseURL: publicUrl,
  secret,
  database: db,
  trustedOrigins: devUiOrigin ? [devUiOrigin] : [],
  appName: PRODUCT, // the name an authenticator app shows
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 10,
    resetPasswordTokenExpiresIn: RESET_LINK_MINUTES * 60,
    revokeSessionsOnPasswordReset: true,
    // The token rides in the part of the address after "#", which is never sent to a server or kept in its logs.
    sendResetPassword: async ({ user, token }) => {
      const link = `${publicUrl}/reset-password#${token}`;
      const asked = resetLinkFor.getStore();
      if (asked) {
        asked.link = link;
        return;
      }
      // Not awaited: the answer must take the same time whether or not the address has an account.
      sendMailLater({
        to: user.email,
        subject: `Reset your ${PRODUCT} password`,
        text: [
          `Someone asked to reset the password of your ${PRODUCT} account. If that was you, open this link and choose a new one:`,
          link,
          `The link works once, for ${RESET_LINK_MINUTES} minutes. If you did not ask for it, ignore this email and your password stays as it is.`,
        ].join("\n\n"),
      });
    },
  },
  user: {
    additionalFields: {
      role: { type: "string", required: false, defaultValue: "member", input: false },
      handle: { type: "string", required: false },
      disabled: { type: "boolean", required: false, defaultValue: false, input: false },
      // Milliseconds since 1970. Written by seen() above.
      lastSeenAt: { type: "number", required: false, input: false, returned: false },
    },
  },
  session: { additionalFields: { lastUsedAt: { type: "number", required: false, input: false, returned: false } } },
  advanced: {
    useSecureCookies: publicUrl.startsWith("https://"),
    ipAddress: { ipAddressHeaders: [VISITOR_IP_HEADER] },
  },
  // Counted per address, in memory. The defaults allow three sign-in attempts every
  // ten seconds; these are slower, which suits a server with a handful of people.
  rateLimit: {
    enabled: rateLimited,
    customRules: {
      "/sign-in/email": { window: 60, max: 10 },
      "/sign-up/email": { window: 60, max: 5 },
      "/request-password-reset": { window: 300, max: 3 },
      "/reset-password": { window: 60, max: 5 },
      "/change-password": { window: 60, max: 5 },
      "/two-factor/*": { window: 60, max: 6 },
    },
  },
  hooks: {
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path === "/get-session") {
        const got = ctx.context.returned as { session?: { id?: string }; user?: { id: string; handle?: string | null } } | null;
        if (got?.session?.id && got.user && ctx.headers) seen(got.session.id, got.user, ctx.headers);
        return;
      }
      // Sign-up and sign-in. The session cookie is on its way out, so it is read from the response.
      const made = ctx.context.newSession;
      const cookie = ctx.context.responseHeaders
        ?.getSetCookie()
        .map((line) => line.split(";")[0])
        .join("; ");
      if (made && cookie) seen(made.session.id, made.user, new Headers({ cookie }));
    }),
  },
  disabledPaths: ["/token"], // the jwt plugin's own session-token route; only the OAuth endpoints issue tokens
  plugins: [
    // RS256 because every backend's OpenID library accepts it.
    jwt({ disableSettingJwtHeader: true, jwks: { keyPairConfig: { alg: "RS256" } } }),
    // Codes from an authenticator app, with recovery codes. Each person turns it on for themselves.
    twoFactor(),
    oauthProvider({
      loginPage: "/",
      consentPage: "/",
      scopes: ["openid", "profile", "email", ...MAIL_SCOPES],
      resources,
      storeClientSecret: { hash: sha256 },
      allowInsecureRedirectUri: (url) => insecureOrigins.has(url.origin),
      customAccessTokenClaims: ({ user }) => identityClaims(user),
      customIdTokenClaims: ({ user }) => identityClaims(user),
      customUserInfoClaims: ({ user }) => identityClaims(user),
    }),
  ],
  databaseHooks: {
    session: {
      create: {
        // Every way of signing in ends here, so this is where a disabled account is stopped.
        before: async (session) => {
          const user = db.query<{ disabled: number | null }, [string]>("SELECT disabled FROM user WHERE id = ?").get(session.userId);
          if (user?.disabled) throw new APIError("FORBIDDEN", { message: "This account is disabled." });
        },
      },
    },
    user: {
      create: {
        // Runs for every new user, whichever endpoint created it.
        before: async (user) => {
          const first = userCount() === 0;
          const invited = invitation.getStore();
          if (!first && !signupOpen && !invited) {
            throw new APIError("FORBIDDEN", { message: "Sign-up is closed on this server." });
          }
          if (invited?.email && invited.email !== user.email.toLowerCase()) {
            throw new APIError("FORBIDDEN", { message: "This invitation is for another email address." });
          }
          const problem = handleProblem((user as { handle?: unknown }).handle);
          if (problem) throw new APIError("BAD_REQUEST", { message: problem });
          return { data: { ...user, role: first ? "owner" : "member" } };
        },
      },
      update: {
        // A handle is set once, through claimHandle, and never changed here.
        before: async (user) => {
          if ("handle" in user) throw new APIError("BAD_REQUEST", { message: "A handle cannot be changed." });
          if ("name" in user && (typeof user.name !== "string" || !user.name.trim() || user.name.length > 80)) {
            throw new APIError("BAD_REQUEST", { message: "A name is 1 to 80 characters." });
          }
        },
      },
    },
  },
});

const { runMigrations } = await getMigrations(auth.options);
await runMigrations();
// Two first sign-ups racing each other cannot both become the owner.
db.run("CREATE UNIQUE INDEX IF NOT EXISTS user_single_owner ON user (role) WHERE role = 'owner'");
db.run("CREATE UNIQUE INDEX IF NOT EXISTS user_handle ON user (handle)");

// Make the token-signing key now. Left to the first sign-in, several requests at once
// each make one, and a backend that read the key list before then refuses the tokens.
if (!db.query("SELECT 1 FROM jwks").get()) await auth.api.signJWT({ body: { payload: {} } });

// The OAuth clients are fixed and owned by this server, so they are written at
// startup instead of being registered by a person.
const { adapter } = await auth.$context;
async function seedClient(
  clientId: string,
  clientSecret: string,
  redirectUri: string,
  /** The broker proves itself with PKCE and sends its secret in the form. Vikunja does neither. */
  own: boolean,
  audiences: string[],
) {
  const now = new Date();
  const data = {
    clientSecret: await sha256(clientSecret),
    name: clientId,
    redirectUris: [redirectUri],
    scopes: ["openid", "profile", "email", ...MAIL_SCOPES],
    skipConsent: true,
    requirePKCE: own,
    tokenEndpointAuthMethod: own ? "client_secret_post" : "client_secret_basic",
    grantTypes: ["authorization_code"],
    responseTypes: ["code"],
    applicationType: "web",
    updatedAt: now,
  };
  const where = [{ field: "clientId", value: clientId }];
  if (await adapter.findOne({ model: "oauthClient", where })) await adapter.update({ model: "oauthClient", where, update: data });
  else await adapter.create({ model: "oauthClient", data: { ...data, clientId, createdAt: now } });

  for (const resourceId of audiences) {
    const link = [...where, { field: "resourceId", value: resourceId }];
    if (!(await adapter.findOne({ model: "oauthClientResource", where: link }))) {
      await adapter.create({ model: "oauthClientResource", data: { clientId, resourceId, createdAt: now } });
    }
  }
}
await seedClient(brokerClient.id, brokerClient.secret, brokerClient.redirectUri, true, resources);
if (backendUrl("tasks") && tasksOidcSecret) {
  await seedClient(tasksClient.id, tasksOidcSecret, tasksClient.redirectUri, false, []);
}
