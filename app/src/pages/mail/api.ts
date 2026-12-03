// What the mail page asks the app server for, and the shapes it gets back (server/routes/mail.ts).

export type Role = "inbox" | "drafts" | "sent" | "junk" | "trash" | "archive";

export interface Mailbox {
  id: string;
  name: string;
  role: Role | null;
  parentId: string | null;
  /** Unread conversations, or for Drafts the number of drafts. */
  count: number;
  total: number;
}

export interface Account {
  address: string;
  mailboxes: Mailbox[];
  /** Changes whenever any mail or mailbox does. */
  state: string;
  limits: { fileBytes: number; messageBytes: number };
}

export interface ThreadSummary {
  id: string;
  emailId: string;
  subject: string;
  who: string[];
  outgoing: boolean;
  snippet: string;
  date: string;
  unread: boolean;
  flagged: boolean;
  attachment: boolean;
  draft: boolean;
  count: number;
  mailboxIds: string[];
}

export interface ThreadPage {
  threads: ThreadSummary[];
  total: number;
  next: number | null;
}

export interface Person {
  name: string;
  email: string;
}

export interface Attachment {
  blobId: string;
  name: string;
  type: string;
  size: number;
  cid?: string | null;
  inline?: boolean;
}

export interface Message {
  id: string;
  threadId: string;
  mailboxIds: string[];
  from: Person[];
  to: Person[];
  cc: Person[];
  bcc: Person[];
  replyTo: Person[];
  subject: string;
  date: string;
  unread: boolean;
  flagged: boolean;
  draft: boolean;
  preview: string;
  text: string;
  html: string | null;
  truncated: boolean;
  attachments: Attachment[];
}

export interface Thread {
  id: string;
  subject: string;
  messages: Message[];
}

export type Action = "read" | "unread" | "flag" | "unflag" | "move" | "archive" | "trash" | "delete" | "junk" | "notjunk";
export type Placements = Record<string, string[]>;

export interface Outgoing {
  to: Person[];
  cc: Person[];
  bcc: Person[];
  subject: string;
  text: string;
  attachments: Attachment[];
  draftId?: string;
  replyToId?: string;
  forwardOfId?: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public draftId?: string,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/mail${path}`, {
      ...init,
      ...(init?.json !== undefined
        ? { method: init.method ?? "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(init.json) }
        : {}),
    });
  } catch {
    throw new ApiError("The app server did not answer.", 0);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const message = typeof body?.error === "string" ? body.error : `That did not work (HTTP ${res.status}).`;
    throw new ApiError(message, res.status, typeof body?.draftId === "string" ? body.draftId : undefined);
  }
  return body as T;
}

export const blobUrl = (a: Attachment, inline = false) =>
  `/api/mail/blob/${a.blobId}/${encodeURIComponent(a.name)}${inline ? `?inline=1&type=${encodeURIComponent(a.type)}` : ""}`;

export async function upload(file: File): Promise<Attachment> {
  let res: Response;
  try {
    res = await fetch("/api/mail/upload", { method: "POST", headers: { "content-type": file.type || "application/octet-stream" }, body: file });
  } catch {
    throw new ApiError("The app server did not answer.", 0);
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(typeof body?.error === "string" ? body.error : `The upload did not work (HTTP ${res.status}).`, res.status);
  return { blobId: body.blobId, name: file.name || "attachment", type: body.type, size: body.size };
}

const ADDRESS = /^[^\s@<>(),;:"]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*$/;

/** Reads a typed list such as `Ana <ana@example.com>, bo@example.com`. `bad` holds the entries that are not addresses. */
export function parseAddresses(input: string): { people: Person[]; bad: string[] } {
  const people: Person[] = [];
  const bad: string[] = [];
  for (const raw of input.split(/[,;\n]+/)) {
    const entry = raw.trim();
    if (!entry) continue;
    const named = entry.match(/^(.*?)<([^<>]+)>$/);
    const email = (named ? named[2]! : entry).trim();
    const name = named ? named[1]!.trim().replace(/^"(.*)"$/, "$1") : "";
    if (!ADDRESS.test(email) || email.length > 254) bad.push(entry);
    else if (!people.some((p) => p.email.toLowerCase() === email.toLowerCase())) people.push({ name, email });
  }
  return { people, bad };
}

export const formatAddresses = (people: Person[]) => people.map((p) => (p.name ? `${p.name} <${p.email}>` : p.email)).join(", ");

export const displayName = (p: Person | undefined, me?: string) =>
  !p ? "Unknown sender" : me && p.email.toLowerCase() === me.toLowerCase() ? "me" : p.name || p.email;

export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Short for lists: the time today, the day this year, the full date before that. */
export function shortDate(iso: string) {
  const date = new Date(iso);
  const now = new Date();
  if (Number.isNaN(date.getTime())) return "";
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (date.getFullYear() === now.getFullYear()) return date.toLocaleDateString([], { month: "short", day: "numeric" });
  return date.toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
}

export function longDate(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString([], { weekday: "short", year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
