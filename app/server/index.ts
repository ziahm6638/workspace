import { existsSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { serveStatic } from "hono/bun";
import { secureHeaders } from "hono/secure-headers";
import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import { auth, claimHandle, signupAllowed, userCount } from "./auth.ts";
import { currentUser } from "./backends.ts";
import { BrokerError, identifyAll } from "./broker.ts";
import { mailConfigured } from "./mailer.ts";
import { backendUrl, chatServerName, devUiOrigin, mailDomain, port, publicUrl } from "./config.ts";
import { withClientIp } from "./client-ip.ts";
import { checkServices } from "./services.ts";

// The built server sits in dist/ beside client/. Run from source, it sits in server/.
const bundled = join(import.meta.dir, "client");
const dist = existsSync(bundled) ? bundled : join(import.meta.dir, "..", "dist", "client");
const app = new Hono();

// Feature modules. Each file in routes/ exports a Hono app, served under /api/<name>.
// A new feature adds its file and one line here.
const features: Record<string, Hono> = {
  mail: (await import("./routes/mail.ts")).default,
  calendar: (await import("./routes/calendar.ts")).default,
  files: (await import("./routes/files.ts")).default,
  chat: (await import("./routes/chat.ts")).default,
  tasks: (await import("./routes/tasks.ts")).default,
  accounts: (await import("./routes/accounts.ts")).default,
  meet: (await import("./routes/meet.ts")).default,
  docs: (await import("./routes/docs.ts")).default,
  search: (await import("./routes/search.ts")).default,
  home: (await import("./routes/home.ts")).default,
};

app.use(secureHeaders());

app.onError((error, c) => {
  if (error instanceof HTTPException) return error.getResponse();
  // A backend that could not be signed in to or reached.
  if (error instanceof BrokerError) return c.json({ error: error.message }, 502);
  const timedOut = error instanceof Error && error.name === "TimeoutError";
  if (timedOut) return c.json({ error: "The backend took too long to answer." }, 504);
  console.error(error);
  return c.json({ error: "Something went wrong on the server." }, 500);
});

app.get("/api/health", (c) => c.json({ ok: true }));

// Tells the sign-in page whether to offer account creation. The rule itself is enforced in auth.ts.
app.get("/api/setup", (c) => c.json({ signupAllowed: signupAllowed(), firstRun: userCount() === 0, mailDomain, email: mailConfigured }));

// The backends read these to learn where this server's sign-in endpoints and keys are.
const openidConfig = oauthProviderOpenIdConfigMetadata(auth);
const authServerConfig = oauthProviderAuthServerMetadata(auth);
app.get("/api/auth/.well-known/openid-configuration", (c) => openidConfig(c.req.raw));
app.get("/api/auth/.well-known/oauth-authorization-server", (c) => authServerConfig(c.req.raw));
app.get("/.well-known/oauth-authorization-server/api/auth", (c) => authServerConfig(c.req.raw));

app.all("/api/auth/*", (c) => auth.handler(withClientIp(c)));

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
  if (origin && origin !== new URL(publicUrl).origin && origin !== devUiOrigin) {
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
  const user = await currentUser(c);
  c.header("Cache-Control", "no-store");
  return c.json({ handle: user.handle, chatServerName, mailDomain, backends: await identifyAll(user, c.req.raw.headers) });
});

app.get("/api/services", async (c) => {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: "Sign in first." }, 401);
  c.header("Cache-Control", "no-store");
  return c.json({ services: await checkServices() });
});

for (const [name, routes] of Object.entries(features)) app.route(`/api/${name}`, routes);

app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

app.use(
  "/assets/*",
  serveStatic({
    root: dist,
    onFound: (_path, c) => c.header("Cache-Control", "public, max-age=31536000, immutable"),
  }),
);
app.use(
  "*",
  serveStatic({
    root: dist,
    // The page names its scripts by their content, so the page itself must be asked for again each time.
    onFound: (path, c) => {
      if (path.endsWith(".html")) c.header("Cache-Control", "no-cache");
    },
  }),
);
// Every other path is a page of the single-page app.
app.get(
  "*",
  serveStatic({ root: dist, path: "index.html", onFound: (_path, c) => c.header("Cache-Control", "no-cache") }),
);

console.log(`Workspace app listening on port ${port} (${publicUrl})`);

// Open documents are edited over a WebSocket. Its handlers are in routes/docs.ts.
const { websocket } = await import("./routes/docs.ts");

export default { port, fetch: app.fetch, websocket };
