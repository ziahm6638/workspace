import { Database } from "bun:sqlite";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { getMigrations } from "better-auth/db/migration";
import { dataDir, production, publicUrl, secret, signupOpen } from "./config.ts";

const file = join(dataDir, "auth.sqlite");
const db = new Database(file, { create: true });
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

export const auth = betterAuth({
  baseURL: publicUrl,
  secret,
  database: db,
  trustedOrigins: production ? [] : ["http://localhost:5173"],
  emailAndPassword: { enabled: true, minPasswordLength: 10 },
  user: {
    additionalFields: {
      role: { type: "string", required: false, defaultValue: "member", input: false },
    },
  },
  advanced: { useSecureCookies: publicUrl.startsWith("https://") },
  databaseHooks: {
    user: {
      create: {
        // Runs for every new user, whichever endpoint created it.
        before: async (user) => {
          const first = userCount() === 0;
          if (!first && !signupOpen) {
            throw new APIError("FORBIDDEN", { message: "Sign-up is closed on this server." });
          }
          return { data: { ...user, role: first ? "owner" : "member" } };
        },
      },
    },
  },
});

const { runMigrations } = await getMigrations(auth.options);
await runMigrations();
// Two first sign-ups racing each other cannot both become the owner.
db.run("CREATE UNIQUE INDEX IF NOT EXISTS user_single_owner ON user (role) WHERE role = 'owner'");
