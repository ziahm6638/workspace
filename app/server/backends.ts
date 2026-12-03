// What feature routes use to reach a backend as the person making the request.
//
//   const tasks = await tasksFor(c);            // c is the Hono context
//   const res = await tasks("/api/v1/projects");
//   return c.json(await res.json(), res.status as 200);
//
// The caller works like fetch. The path is relative to the backend's address,
// and the user's credential is attached. The first use signs the user in (and
// creates the account there); a credential the backend has stopped accepting
// is replaced once, and the request sent again.

import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { auth } from "./auth.ts";
import { type BrokerUser, backendFetch } from "./broker.ts";
import { type BackendId, backendUrl } from "./config.ts";

export interface BackendClient {
  /**
   * Like fetch. `path` starts with "/", or is a full address on the same backend,
   * such as the URLs a JMAP session hands out. Requests time out after 8 seconds
   * unless `init.signal` says otherwise. A body must be a string or bytes, not a
   * stream, so it can be sent a second time.
   */
  (path: string, init?: RequestInit): Promise<Response>;
  /** The backend's address, without a trailing slash. */
  url: string;
  /** The signed-in user. `handle` is their name on every backend. */
  user: BrokerUser;
}

const seen = new WeakMap<Request, Promise<BrokerUser>>();

/** The signed-in user of this request. Answers 401 without a session and 409 before a handle is chosen. */
export function currentUser(c: Context): Promise<BrokerUser> {
  let user = seen.get(c.req.raw);
  if (!user) {
    user = auth.api.getSession({ headers: c.req.raw.headers }).then((session) => {
      if (!session) throw new HTTPException(401, { res: Response.json({ error: "Sign in first." }, { status: 401 }) });
      const { id, handle } = session.user;
      if (!handle) throw new HTTPException(409, { res: Response.json({ error: "Choose a handle first." }, { status: 409 }) });
      return { id, handle };
    });
    seen.set(c.req.raw, user);
  }
  return user;
}

async function clientFor(id: BackendId, c: Context): Promise<BackendClient> {
  const user = await currentUser(c);
  const url = backendUrl(id);
  if (!url) throw new HTTPException(503, { res: Response.json({ error: `The ${id} backend is not configured.` }, { status: 503 }) });
  const call = async (path: string, init?: RequestInit) => (await backendFetch(id, user, c.req.raw.headers, path, init)).res;
  return Object.assign(call, { url, user });
}

/** Stalwart: JMAP for mail, calendars and contacts. Start at "/jmap/session". */
export const mailFor = (c: Context) => clientFor("mail", c);
/** OpenCloud: the Graph API under "/graph/v1.0" and WebDAV under "/remote.php/dav". */
export const filesFor = (c: Context) => clientFor("files", c);
/** Tuwunel: the Matrix client API under "/_matrix/client/v3". */
export const chatFor = (c: Context) => clientFor("chat", c);
/** Vikunja: REST under "/api/v1". */
export const tasksFor = (c: Context) => clientFor("tasks", c);
