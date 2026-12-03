// Calls to the docs routes on the app server (app/server/routes/docs.ts).

export type Role = "owner" | "edit" | "view";

export interface DocInfo {
  id: string;
  title: string;
  role: Role;
  owner: { handle: string; name: string };
  /** How many people it is shared with. Only known for your own documents. */
  sharedWith: number;
  createdAt: string | null;
  updatedAt: string | null;
  trashedAt: string | null;
}

export interface Share {
  handle: string;
  name: string;
  role: "edit" | "view";
}

export interface DocDetail extends DocInfo {
  /** Empty unless you own the document. */
  shares: Share[];
}

export interface Listing {
  mine: DocInfo[];
  shared: DocInfo[];
  trash: DocInfo[];
}

export interface Version {
  id: string;
  name: string | null;
  auto: boolean;
  createdAt: string | null;
  by: string | null;
}

/** A failed call. The message comes from the app server and can be shown as it is. */
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

async function send(path: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`/api/docs${path}`, init);
  } catch {
    throw new ApiError("The app server did not answer.", 0);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(body?.error ?? `That did not work (HTTP ${res.status}).`, res.status);
  }
  return res;
}

const call = async <T>(path: string, init?: RequestInit) => (await (await send(path, init)).json()) as T;
const json = <T>(method: string, path: string, body?: unknown) =>
  call<T>(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
const at = (id: string) => `/${encodeURIComponent(id)}`;

export const api = {
  list: () => call<Listing>(""),
  create: (title?: string) => json<DocInfo>("POST", "", { title }),
  get: (id: string) => call<DocDetail>(at(id)),
  rename: (id: string, title: string) => json<DocInfo>("PATCH", at(id), { title }),
  duplicate: (id: string) => json<DocInfo>("POST", `${at(id)}/duplicate`),
  trash: (id: string) => json<{ ok: true }>("POST", `${at(id)}/trash`),
  restore: (id: string) => json<{ ok: true }>("POST", `${at(id)}/restore`),
  remove: (id: string) => json<{ ok: true }>("DELETE", at(id)),
  emptyTrash: () => json<{ deleted: number }>("DELETE", "/trash"),
  people: (q: string, signal?: AbortSignal) => call<{ people: { handle: string; name: string }[] }>(`/people?q=${encodeURIComponent(q)}`, { signal }),
  share: (id: string, handle: string, role: "edit" | "view") => json<{ shares: Share[] }>("PUT", `${at(id)}/shares${at(handle)}`, { role }),
  unshare: (id: string, handle: string) => json<{ shares: Share[] }>("DELETE", `${at(id)}/shares${at(handle)}`),
  versions: (id: string) => call<{ versions: Version[] }>(`${at(id)}/versions`),
  addVersion: (id: string, name: string) => json<{ id: string | null }>("POST", `${at(id)}/versions`, { name }),
  /** The document as it was at a checkpoint, as Loro bytes. */
  versionContent: async (id: string, version: string) => new Uint8Array(await (await send(`${at(id)}/versions${at(version)}`)).arrayBuffer()),
  restoreVersion: (id: string, version: string) => json<{ ok: true }>("POST", `${at(id)}/versions${at(version)}/restore`),
  removeVersion: (id: string, version: string) => json<{ ok: true }>("DELETE", `${at(id)}/versions${at(version)}`),
  /** Stores a picture for the document and answers with its address. */
  uploadImage: (id: string, file: Blob) => call<{ url: string }>(`${at(id)}/images`, { method: "POST", body: file }),
};

export const message = (error: unknown) => (error instanceof Error ? error.message : "That did not work.");

export function formatWhen(iso: string | null): string {
  if (!iso) return "";
  const then = new Date(iso);
  const min = Math.round((Date.now() - then.getTime()) / 60_000);
  if (min < 1) return "Just now";
  if (min < 60) return `${min}m ago`;
  if (min < 1440) return `${Math.round(min / 60)}h ago`;
  if (min < 10080) return `${Math.round(min / 1440)}d ago`;
  return then.toLocaleDateString(undefined, { day: "numeric", month: "short", year: then.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

export const formatExact = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "";
