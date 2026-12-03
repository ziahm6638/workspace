// Calls to the app server's /api/files routes. The shapes match app/server/routes/files.ts.

export type Preview = "image" | "text" | "pdf" | null;
export type Role = "view" | "edit";

export interface FileItem {
  id: string;
  name: string;
  path: string;
  kind: "folder" | "file";
  size: number;
  modified: string | null;
  preview: Preview;
  shared: boolean;
  canChange: boolean;
  /** Search results only: the folder the item sits in. */
  folderPath?: string;
}

export interface Listing {
  root: string;
  path: string;
  crumbs: { name: string; path: string }[];
  canAdd: boolean;
  items: FileItem[];
}

export interface SharedItem {
  id: string;
  name: string;
  kind: "folder" | "file";
  size: number;
  modified: string | null;
  preview: Preview;
  path: string;
  by: string | null;
  with: string[];
  role: Role | null;
}

export interface TrashItem {
  key: string;
  name: string;
  location: string;
  kind: "folder" | "file";
  size: number;
  deleted: string | null;
}

export interface Share {
  id: string;
  name: string;
  role: Role | "other";
}

export interface Space {
  root: string;
  quota: { used: number; total: number | null };
  chunkSize: number;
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

const query = (params: Record<string, string | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, v);
  return q.toString();
};

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/files${path}`, init);
  } catch {
    throw new ApiError("The app server did not answer.", 0);
  }
  const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !body) throw new ApiError(body?.error ?? `That did not work (HTTP ${res.status}).`, res.status);
  return body;
}

const post = <T>(path: string, body: unknown) =>
  call<T>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export const api = {
  space: () => call<Space>("/space"),
  list: (root: string, path: string, sort: string, dir: string, signal?: AbortSignal) =>
    call<Listing>(`/list?${query({ root, path, sort, dir })}`, { signal }),
  folders: (root: string, path: string) =>
    call<{ path: string; parent: string | null; folders: { name: string; path: string }[] }>(`/folders?${query({ root, path })}`),
  search: (root: string, q: string, signal?: AbortSignal) => call<{ items: FileItem[] }>(`/search?${query({ root, q })}`, { signal }),
  newFolder: (root: string, path: string, name: string) => post<{ path: string }>("/folder", { root, path, name }),
  move: (root: string, path: string, change: { to?: string; name?: string }) => post<{ path: string }>("/move", { root, path, ...change }),
  remove: (root: string, path: string) => post<{ ok: true }>("/delete", { root, path }),
  trash: (root: string) => call<{ items: TrashItem[] }>(`/trash?${query({ root })}`),
  restore: (root: string, key: string) => post<{ path: string }>("/trash/restore", { root, key }),
  /** Without a key, empties the trash. */
  purge: (root: string, key?: string) => post<{ ok: true }>("/trash/delete", { root, key }),
  shared: (withWhom: "me" | "others") => call<{ items: SharedItem[] }>(`/shared?with=${withWhom}`),
  shares: (id: string) => call<{ shares: Share[]; roles: Role[] }>(`/shares?${query({ id })}`),
  share: (id: string, handle: string, role: Role) => post<{ shares: Share[] }>("/shares", { id, handle, role }),
  unshare: (id: string, permission: string) => call<{ ok: true }>(`/shares?${query({ id, permission })}`, { method: "DELETE" }),
};

/** The address of a file's content. `inline` is shown by the browser, `thumb` is a small picture, `download` is saved. */
export const contentUrl = (root: string, path: string, mode: "download" | "inline" | "thumb" = "download") =>
  `/api/files/content?${query({ root, path, mode })}`;

export function formatSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1000;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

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
