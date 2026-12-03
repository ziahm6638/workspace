import { Hono } from "hono";

// The calendar feature's server routes, mounted at /api/calendar by the list in ../index.ts.
// To call Stalwart as the signed-in user: `const mail = await mailFor(c)` from ../backends.ts.
const routes = new Hono();

export default routes;
