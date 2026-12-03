import { Hono } from "hono";

// The files feature's server routes, mounted at /api/files by the list in ../index.ts.
// To call OpenCloud as the signed-in user: `const files = await filesFor(c)` from ../backends.ts.
const routes = new Hono();

export default routes;
