import { Hono } from "hono";

// The mail feature's server routes, mounted at /api/mail by the list in ../index.ts.
// To call Stalwart as the signed-in user: `const mail = await mailFor(c)` from ../backends.ts.
const routes = new Hono();

export default routes;
