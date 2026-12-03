import { existsSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import { secureHeaders } from "hono/secure-headers";
import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import { auth, claimHandle, signupAllowed, userCount } from "./auth.ts";
import { identifyAll } from "./broker.ts";
import { backendUrl, chatServerName, mailDomain, port, production, publicUrl } from "./config.ts";
import { checkServices } from "./services.ts";

// The built server sits in dist/ beside client/. Run from source, it sits in server/.
const bundled = join(import.meta.dir, "client");
const dist = existsSync(bundled) ? bundled : join(import.meta.dir, "..", "dist", "client");
const app = new Hono();

app.use(secureHeaders());

app.get("/api/health", (c) => c.json({ ok: true }));

// Tells the sign-in page whether to offer account creation. The rule itself is enforced in auth.ts.
app.get("/api/setup", (c) => c.json({ signupAllowed: signupAllowed(), firstRun: userCount() === 0, mailDomain }));

// The backends read these to learn where this server's sign-in endpoints and keys are.
const openidConfig = oauthProviderOpenIdConfigMetadata(auth);
const authServerConfig = oauthProviderAuthServerMetadata(auth);
app.get("/api/auth/.well-known/openid-configuration", (c) => openidConfig(c.req.raw));
app.get("/api/auth/.well-known/oauth-authorization-server", (c) => authServerConfig(c.req.raw));
app.get("/.well-known/oauth-authorization-server/api/auth", (c) => authServerConfig(c.req.raw));

app.all("/api/auth/*", (c) => auth.handler(c.req.raw));

// Matrix names end in this server's hostname, so Matrix clients ask here where the chat server is.
const chatUrl = backendUrl("chat");
if (chatUrl) {
  const { hostname, port: chatPort, protocol } = new URL(chatUrl);
  app.get("/.well-known/matrix/client", (c) => {
    c.header("Access-Control-Allow-Origin", "*");
    return c.json({ "m.homeserver": { base_url: chatUrl } });
  });
  app.get("/.well-known/matrix/server", (c) =>
    c.json({ "m.server": `${hostname}:${chatPort || (protocol === "https:" ? 443 : 80)}` }),
  );
}

// Accounts made before handles existed pick one here, once.
app.post("/api/me/handle", async (c) => {
  // The backends live on sibling hostnames, which browsers treat as the same site, so check who is asking.
  const origin = c.req.header("origin");
  if (origin && origin !== new URL(publicUrl).origin && (production || origin !== "http://localhost:5173")) {
    return c.json({ error: "Not allowed from this page." }, 403);
  }
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: "Sign in first." }, 401);
  const body = (await c.req.json().catch(() => null)) as { handle?: unknown } | null;
  const problem = claimHandle(session.user.id, body?.handle);
  if (problem) return c.json({ error: problem }, 400);
  return c.json({ handle: body?.handle });
});

// Who each backend says the signed-in user is, from one real call to each.
app.get("/api/me/backends", async (c) => {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: "Sign in first." }, 401);
  const { id, handle } = session.user;
  if (!handle) return c.json({ error: "Choose a handle first." }, 409);
  c.header("Cache-Control", "no-store");
  return c.json({ handle, chatServerName, mailDomain, backends: await identifyAll({ id, handle }, c.req.raw.headers) });
});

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
