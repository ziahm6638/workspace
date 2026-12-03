// Calls to this app's own /api/chat routes. The browser never talks to the chat server itself.

import type { FileInfo, Item, QuotedParent } from "../../../server/routes/chat/shape.ts";
import type { InviteRow, RoomRow, SyncOut } from "../../../server/routes/chat/sync.ts";

export type { FileInfo, InviteRow, Item, QuotedParent, RoomRow, SyncOut };
export type MessageItem = Extract<Item, { kind: "message" }>;

export interface Person {
  id: string;
  handle: string;
  name: string;
}
export interface Me extends Person {
  server: string;
  maxUpload: number;
}
export interface Member extends Person {
  invited: boolean;
  role: string | null;
  me: boolean;
}
export interface DirectoryChannel {
  id: string;
  name: string;
  topic: string;
  members: number;
}

/** A refusal from the server, with a sentence that can be shown as it is. */
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/chat${path}`, {
      method,
      headers: body instanceof FormData || body === undefined ? undefined : { "content-type": "application/json" },
      body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("The app server did not answer. Check your connection.", 0);
  }
  const json = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || json === null) throw new ApiError(json?.error ?? `That did not work (HTTP ${res.status}).`, res.status);
  return json;
}

const room = (id: string) => `/rooms/${encodeURIComponent(id)}`;

export const api = {
  me: () => call<Me>("GET", "/me"),
  setName: (name: string) => call<{ name: string }>("PUT", "/me", { name }),
  createChannel: (input: { name: string; topic: string; visibility: "private" | "public" }) => call<{ id: string }>("POST", "/rooms", input),
  openDm: (handle: string) => call<{ id: string }>("POST", "/dms", { handle }),
  directory: (q: string) => call<{ channels: DirectoryChannel[] }>("GET", `/directory?q=${encodeURIComponent(q)}`),
  join: (id: string, directWith?: string) => call<{ id: string }>("POST", `${room(id)}/join`, directWith ? { directWith } : {}),
  leave: (id: string) => call<{ ok: true }>("POST", `${room(id)}/leave`, {}),
  update: (id: string, change: { name?: string; topic?: string }) => call<{ ok: true }>("PUT", room(id), change),
  invite: (id: string, handle: string) => call<Person>("POST", `${room(id)}/invite`, { handle }),
  members: (id: string) => call<{ members: Member[] }>("GET", `${room(id)}/members`),
  history: (id: string, from?: string) =>
    call<{ items: Item[]; prev: string | null }>("GET", `${room(id)}/messages${from ? `?from=${encodeURIComponent(from)}` : ""}`),
  send: (id: string, text: string, replyTo?: string) => call<{ item: Item }>("POST", `${room(id)}/messages`, { text, replyTo }),
  edit: (id: string, eventId: string, text: string) => call<{ item: Item }>("PUT", `${room(id)}/messages/${encodeURIComponent(eventId)}`, { text }),
  remove: (id: string, eventId: string) => call<{ item: Item }>("DELETE", `${room(id)}/events/${encodeURIComponent(eventId)}`),
  react: (id: string, eventId: string, key: string) => call<{ item: Item }>("POST", `${room(id)}/reactions`, { eventId, key }),
  read: (id: string, eventId: string) => call<{ ok: true }>("POST", `${room(id)}/read`, { eventId }),
  typing: (id: string, typing: boolean) => call<{ ok: true }>("PUT", `${room(id)}/typing`, { typing }),
  upload: (id: string, file: File, size?: { w: number; h: number }, replyTo?: string) => {
    const form = new FormData();
    form.set("file", file);
    if (size) {
      form.set("w", String(size.w));
      form.set("h", String(size.h));
    }
    if (replyTo) form.set("replyTo", replyTo);
    return call<{ item: Item }>("POST", `${room(id)}/files`, form);
  },
};
