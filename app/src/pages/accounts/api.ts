// Calls to /api/accounts. A failed call throws an Error whose message can be shown as it is.

export async function call<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/accounts${path}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error("The app server did not answer. Try again.");
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error || "That did not work. Try again.");
  return data;
}

export type Role = "owner" | "admin" | "member";

export interface Me {
  user: { id: string; name: string; email: string; handle: string | null; role: Role; twoFactor: boolean };
  canSeePeople: boolean;
  canInvite: boolean;
  emailConfigured: boolean;
  mailDomain: string;
}

export interface Session {
  id: string;
  current: boolean;
  device: string;
  address: string | null;
  signedInAt: number | null;
  lastUsedAt: number | null;
}

export interface Person {
  id: string;
  name: string;
  email: string;
  handle: string | null;
  role: Role;
  disabled: boolean;
  twoFactor: boolean;
  createdAt: number | null;
  lastSeenAt: number | null;
  you: boolean;
  canManage: boolean;
  canChangeRole: boolean;
}

export interface Invite {
  id: string;
  email: string | null;
  createdAt: number;
  expiresAt: number;
  expired: boolean;
  emailed: boolean;
}

/** What Better Auth's client hands back when a call fails. */
export const authError = (error: { message?: string } | null | undefined, fallback = "That did not work. Try again.") =>
  error?.message || fallback;

const day = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });

export const onDay = (time: number | null) => (time ? day.format(time) : "Unknown");

/** "5 minutes ago", and a date once it is more than a week back. */
export function ago(time: number | null): string {
  if (!time) return "Never";
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 2) return "Just now";
  if (minutes < 60) return `${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return days === 1 ? "Yesterday" : `${days} days ago`;
  return day.format(time);
}
