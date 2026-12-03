import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const env = process.env;
const url = (value: string | undefined) => value?.trim().replace(/\/+$/, "") || null;

export const production = env.NODE_ENV === "production";
export const port = Number(env.PORT) || 3000;
export const publicUrl = url(env.PUBLIC_URL) ?? `http://localhost:${port}`;
export const dataDir = resolve(env.DATA_DIR?.trim() || "./data");
export const signupOpen = env.SIGNUP_OPEN === "true";

export const backends = [
  { id: "mail", name: "Stalwart", job: "Mail, calendar, contacts", url: url(env.MAIL_URL), probe: "/healthz/live" },
  { id: "files", name: "OpenCloud", job: "Files", url: url(env.FILES_URL), probe: "/.well-known/openid-configuration" },
  { id: "chat", name: "Tuwunel", job: "Chat", url: url(env.CHAT_URL), probe: "/_matrix/client/versions" },
  { id: "tasks", name: "Vikunja", job: "Tasks", url: url(env.TASKS_URL), probe: "/api/v1/info" },
];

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
