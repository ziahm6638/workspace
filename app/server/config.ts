import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const env = process.env;
const url = (value: string | undefined) => value?.trim().replace(/\/+$/, "") || null;

export const production = env.NODE_ENV === "production";
export const port = Number(env.PORT) || 3000;
export const publicUrl = url(env.PUBLIC_URL) ?? `http://localhost:${port}`;
export const dataDir = resolve(env.DATA_DIR?.trim() || "./data");
export const signupOpen = env.SIGNUP_OPEN === "true";
/** Outside production, the address of the Vite dev server, whose pages may call this server. */
export const devUiOrigin = production ? null : new URL(url(env.DEV_UI_URL) ?? "http://localhost:5173").origin;

// Handles become mailboxes on this domain and Matrix names on this server name.
// Both default to the app's own hostname.
const host = new URL(publicUrl).hostname;
export const mailDomain = env.MAIL_DOMAIN?.trim().toLowerCase() || host;
export const chatServerName = env.CHAT_SERVER_NAME?.trim().toLowerCase() || host;

/** The largest picture, in megabytes, that can be put in a document. */
export const docsImageMaxMb = Math.min(Math.max(Number(env.DOCS_IMAGE_MAX_MB) || 5, 1), 50);

export const backends = [
  { id: "mail", name: "Stalwart", job: "Mail, calendar, contacts", url: url(env.MAIL_URL), probe: "/healthz/live" },
  { id: "files", name: "OpenCloud", job: "Files", url: url(env.FILES_URL), probe: "/.well-known/openid-configuration" },
  { id: "chat", name: "Tuwunel", job: "Chat", url: url(env.CHAT_URL), probe: "/_matrix/client/versions" },
  { id: "tasks", name: "Vikunja", job: "Tasks", url: url(env.TASKS_URL), probe: "/api/v1/info" },
];

export type BackendId = "mail" | "files" | "chat" | "tasks";
export const backendUrl = (id: BackendId) => backends.find((b) => b.id === id)?.url ?? null;

// Secrets the app shares with a backend. Production needs each one whose backend has an address.
function shared(name: string, needed: boolean): string | null {
  const given = env[name]?.trim() || null;
  if (given && given.length < 32) {
    console.error(`${name} must be at least 32 characters. Generate one with: openssl rand -hex 32`);
    process.exit(1);
  }
  if (!given && needed && production) {
    console.error(`${name} is required in production. Generate one with: openssl rand -hex 32`);
    process.exit(1);
  }
  return given;
}

/** Signs the short-lived tokens Tuwunel accepts as a login. Tuwunel holds the same value. */
export const chatJwtSecret = shared("CHAT_JWT_SECRET", backendUrl("chat") !== null);
/** The OpenID client secret Vikunja presents to this app. Vikunja holds the same value. */
export const tasksOidcSecret = shared("TASKS_OIDC_CLIENT_SECRET", backendUrl("tasks") !== null);

// Outgoing email, for password resets and invitations. It is on when both
// SMTP_HOST and SMTP_FROM are set. Port 465 is TLS from the first byte; any
// other port upgrades with STARTTLS unless SMTP_STARTTLS=false.
const smtpHost = env.SMTP_HOST?.trim();
const smtpFrom = env.SMTP_FROM?.trim();
if (smtpHost && !smtpFrom) console.error("SMTP_HOST is set without SMTP_FROM, so the app sends no email.");
export const smtp =
  smtpHost && smtpFrom
    ? {
        host: smtpHost,
        port: Number(env.SMTP_PORT) || 587,
        from: smtpFrom,
        user: env.SMTP_USER?.trim() || null,
        pass: env.SMTP_PASS || null,
        startTls: env.SMTP_STARTTLS !== "false",
        rejectUnauthorized: env.SMTP_TLS_REJECT_UNAUTHORIZED !== "false",
      }
    : null;

/** Sign-in limits are on in production. RATE_LIMIT=true turns them on elsewhere, to try them. */
export const rateLimited = production || env.RATE_LIMIT === "true";

/** The header a trusted proxy puts the visitor's address in, lowercased, or null. Read by ./client-ip.ts. */
export const clientIpHeader = env.CLIENT_IP_HEADER?.trim().toLowerCase() || null;

/**
 * The LiveKit server Meet runs on, or null when it is not set up. Browsers connect
 * to `url` (ws:// or wss://); the key and secret sign access tokens and never leave this process.
 */
export const livekit = (() => {
  const address = url(env.LIVEKIT_URL);
  const key = env.LIVEKIT_API_KEY?.trim();
  const keySecret = env.LIVEKIT_API_SECRET?.trim();
  return address && key && keySecret ? { url: address, key, secret: keySecret } : null;
})();

mkdirSync(dataDir, { recursive: true });

// Production must be given a secret. Outside production one is generated once
// and kept next to the database, so sessions survive a restart.
function loadSecret(): string {
  const given = env.BETTER_AUTH_SECRET?.trim();
  if (given) {
    if (production && given.length < 32) {
      console.error("BETTER_AUTH_SECRET must be at least 32 characters. Generate one with: openssl rand -base64 32");
      process.exit(1);
    }
    return given;
  }
  if (production) {
    console.error("BETTER_AUTH_SECRET is required in production. Generate one with: openssl rand -base64 32");
    process.exit(1);
  }
  const file = join(dataDir, "dev-secret");
  if (!existsSync(file)) {
    writeFileSync(file, crypto.getRandomValues(new Uint8Array(32)).toHex(), { mode: 0o600 });
    chmodSync(file, 0o600);
  }
  return readFileSync(file, "utf8").trim();
}

export const secret = loadSecret();
