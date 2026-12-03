import { Hono } from "hono";

// The chat feature's server routes, mounted at /api/chat by the list in ../index.ts.
// To call Tuwunel as the signed-in user: `const chat = await chatFor(c)` from ../backends.ts.
const routes = new Hono();

export default routes;
