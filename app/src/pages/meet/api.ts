// What the meet pages ask the app server for, and the shapes it gets back.

export interface ApiMeeting {
  id: string;
  /** The unguessable part of the join link. */
  code: string;
  title: string;
  /** Guests wait until someone signed in lets them in. */
  lobby: boolean;
  createdAt: number;
  /** How many people are in it right now. */
  people: number;
}

/** Everything needed to enter a room once. The token stops working about a minute after it is issued. */
export interface Admission {
  status: "admitted";
  token: string;
  url: string;
  identity: string;
  meeting: { id: string; title: string; lobby: boolean; host: boolean; hostIdentity: string };
}

export type JoinAnswer = Admission | { status: "waiting"; ticket?: string } | { status: "denied" };

export interface Waiting {
  id: string;
  name: string;
  guest: boolean;
  since: number;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/meet${path}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "The app server did not answer.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error ?? "That did not work. Try again.");
  return data as T;
}

export const joinPath = (code: string) => `/join/${code}`;
export const joinLink = (code: string) => `${location.origin}${joinPath(code)}`;

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function initials(name: string) {
  return name
    .split(/\s+/)
    .map((part) => part[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase();
}
