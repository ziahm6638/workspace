import { Database } from "bun:sqlite";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { oauthProvider } from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { getMigrations } from "better-auth/db/migration";
import { jwt } from "better-auth/plugins";
import { backendUrl, dataDir, production, publicUrl, secret, signupOpen, tasksOidcSecret } from "./config.ts";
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
  return null;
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
  trustedOrigins: production ? [] : ["http://localhost:5173"],
  emailAndPassword: { enabled: true, minPasswordLength: 10 },
  user: {
    additionalFields: {
      role: { type: "string", required: false, defaultValue: "member", input: false },
      handle: { type: "string", required: false },
    },
  },
  advanced: { useSecureCookies: publicUrl.startsWith("https://") },
  disabledPaths: ["/token"], // the jwt plugin's own session-token route; only the OAuth endpoints issue tokens
  plugins: [
    // RS256 because every backend's OpenID library accepts it.
    jwt({ disableSettingJwtHeader: true, jwks: { keyPairConfig: { alg: "RS256" } } }),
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
    user: {
      create: {
        // Runs for every new user, whichever endpoint created it.
        before: async (user) => {
          const first = userCount() === 0;
          if (!first && !signupOpen) {
            throw new APIError("FORBIDDEN", { message: "Sign-up is closed on this server." });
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
