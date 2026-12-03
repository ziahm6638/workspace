import { existsSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import { secureHeaders } from "hono/secure-headers";
import { auth, signupAllowed, userCount } from "./auth.ts";
import { port, publicUrl } from "./config.ts";
import { checkServices } from "./services.ts";

// The built server sits in dist/ beside client/. Run from source, it sits in server/.
const bundled = join(import.meta.dir, "client");
const dist = existsSync(bundled) ? bundled : join(import.meta.dir, "..", "dist", "client");
const app = new Hono();

app.use(secureHeaders());

app.get("/api/health", (c) => c.json({ ok: true }));

// Tells the sign-in page whether to offer account creation. The rule itself is enforced in auth.ts.
app.get("/api/setup", (c) => c.json({ signupAllowed: signupAllowed(), firstRun: userCount() === 0 }));

app.all("/api/auth/*", (c) => auth.handler(c.req.raw));

app.get("/api/services", async (c) => {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: "Sign in first." }, 401);
  c.header("Cache-Control", "no-store");
  return c.json({ services: await checkServices() });
});

app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

app.use(
  "/assets/*",
  serveStatic({
    root: dist,
    onFound: (_path, c) => c.header("Cache-Control", "public, max-age=31536000, immutable"),
  }),
);
app.use("*", serveStatic({ root: dist }));
// Every other path is a page of the single-page app.
app.get(
  "*",
  serveStatic({ root: dist, path: "index.html", onFound: (_path, c) => c.header("Cache-Control", "no-cache") }),
);

console.log(`Workspace app listening on port ${port} (${publicUrl})`);

export default { port, fetch: app.fetch };
