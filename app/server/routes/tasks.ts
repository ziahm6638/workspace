import { Hono } from "hono";

// The tasks feature's server routes, mounted at /api/tasks by the list in ../index.ts.
// To call Vikunja as the signed-in user: `const tasks = await tasksFor(c)` from ../backends.ts.
const routes = new Hono();

export default routes;
