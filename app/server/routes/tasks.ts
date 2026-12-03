import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { type BackendClient, tasksFor } from "../backends.ts";
import { devUiOrigin, publicUrl } from "../config.ts";

// The tasks feature's server routes, mounted at /api/tasks by the list in ../index.ts.
// Everything here calls Vikunja as the signed-in user and answers with JSON shaped for the page.
const routes = new Hono();

// ---- What Vikunja sends ----

/** Vikunja's "no date". */
const NO_DATE = "0001-01-01T00:00:00Z";
/** The most items Vikunja returns per page, and how many pages a list here reads at most. */
const PAGE_SIZE = 50;
const MAX_PAGES = 6;

interface VUser {
  id: number;
  username: string;
  name: string;
}
interface VView {
  id: number;
  view_kind: string;
  done_bucket_id: number;
}
interface VProject {
  id: number;
  title: string;
  is_archived: boolean;
  position: number;
  max_permission?: number | null;
  owner?: VUser | null;
  views?: VView[] | null;
  [key: string]: unknown;
}
interface VTask {
  id: number;
  title: string;
  description: string;
  done: boolean;
  done_at: string;
  due_date: string;
  priority: number;
  project_id: number;
  position: number;
  created: string;
  created_by?: VUser | null;
  [key: string]: unknown;
}
interface VBucket {
  id: number;
  title: string;
  position: number;
  tasks?: VTask[] | null;
}

// ---- Helpers ----

const fail = (status: 400 | 403 | 404 | 409 | 502, error: string): never => {
  throw new HTTPException(status, { res: Response.json({ error }, { status }) });
};

/**
 * One call to Vikunja. A refusal becomes a short message of our own: the backend's
 * error body is never passed on.
 */
async function call<T>(tasks: BackendClient, path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await tasks(`/api/v1${path}`, {
    method: init?.method ?? "GET",
    headers: init?.body === undefined ? undefined : { "content-type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (res.ok) return (await res.json().catch(() => null)) as T;
  const code = ((await res.json().catch(() => null)) as { code?: number } | null)?.code;
  if (code === 3008) fail(409, "This project is archived. Restore it to change its tasks.");
  if (code === 7002) fail(409, "That person already has access.");
  if (code === 1005) fail(404, "No one here has that handle.");
  if (res.status === 403) fail(403, "You do not have permission to do that.");
  if (res.status === 404) fail(404, "That no longer exists.");
  if (res.status === 400 || res.status === 412) fail(400, "The tasks server did not accept that.");
  return fail(502, "The tasks server could not do that.");
}

/** Reads every page of a list, up to MAX_PAGES. `truncated` says there was more. */
async function all<T>(tasks: BackendClient, path: string): Promise<{ items: T[]; truncated: boolean }> {
  const items: T[] = [];
  const sep = path.includes("?") ? "&" : "?";
  for (let page = 1; page <= MAX_PAGES; page++) {
    const batch = (await call<T[] | null>(tasks, `${path}${sep}per_page=${PAGE_SIZE}&page=${page}`)) ?? [];
    items.push(...batch);
    if (batch.length < PAGE_SIZE) return { items, truncated: false };
  }
  return { items, truncated: true };
}

const idParam = (c: Context, name: string): number => {
  const value = Number(c.req.param(name));
  if (!Number.isSafeInteger(value) || value <= 0) fail(404, "That no longer exists.");
  return value;
};

async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "Send a JSON object.");
  return body as Record<string, unknown>;
}

const titleFrom = (value: unknown, what: string): string => {
  const title = typeof value === "string" ? value.trim() : "";
  if (!title) fail(400, `Give the ${what} a name.`);
  if (title.length > 250) fail(400, "That name is too long. Keep it under 250 characters.");
  return title;
};

/** A due date from the page: an ISO time, or null for none. */
const dueFrom = (value: unknown): string => {
  if (value === null || value === "") return NO_DATE;
  const time = typeof value === "string" ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(time)) fail(400, "That due date is not a date.");
  return new Date(time).toISOString();
};

const PERMISSIONS = ["read", "write", "admin"] as const;
type Permission = (typeof PERMISSIONS)[number];
const permissionName = (level: number | null | undefined): Permission => PERMISSIONS[level ?? 0] ?? "read";

const person = (user: VUser | null | undefined) => (user ? { handle: user.username, name: user.name || user.username } : null);

// Vikunja keeps descriptions as HTML. The page edits plain text, so convert both ways.
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };
function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|blockquote|pre)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name: string) => ENTITIES[name] ?? "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
/** True when a description holds more than paragraphs and line breaks: lists, bold, links and so on. */
const isFormatted = (html: string) => /<(?!\/?(p|br)\b)[a-z]/i.test(html);
function textToHtml(text: string): string {
  const escape = (line: string) => line.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const trimmed = text.trim();
  if (!trimmed) return "";
  return trimmed
    .split(/\n/)
    .map((line) => `<p>${escape(line)}</p>`)
    .join("");
}

interface ProjectInfo {
  id: number;
  title: string;
  permission: Permission;
}

/** A task as the page lists it. */
function shapeTask(task: VTask, project: ProjectInfo | undefined, now: number) {
  const due = task.due_date && task.due_date !== NO_DATE ? task.due_date : null;
  return {
    id: task.id,
    title: task.title,
    done: task.done,
    due,
    overdue: !task.done && due !== null && Date.parse(due) < now,
    priority: Math.min(Math.max(task.priority ?? 0, 0), 4),
    hasNotes: htmlToText(task.description ?? "") !== "",
    projectId: task.project_id,
    projectTitle: project?.title ?? "",
    canEdit: project ? project.permission !== "read" : false,
  };
}

function shapeProject(project: VProject, me: string, inboxId: number) {
  const views = project.views ?? [];
  return {
    id: project.id,
    title: project.title,
    archived: project.is_archived,
    permission: permissionName(project.max_permission),
    owner: person(project.owner),
    mine: project.owner?.username === me,
    inbox: project.id === inboxId,
    hasBoard: views.some((v) => v.view_kind === "kanban"),
  };
}

/** The user's projects, archived ones included, with what they may do in each. */
async function loadProjects(tasks: BackendClient) {
  const [{ items }, user] = await Promise.all([
    all<VProject>(tasks, "/projects?is_archived=true&expand=permissions"),
    call<{ settings?: { default_project_id?: number } }>(tasks, "/user"),
  ]);
  const inboxId = user.settings?.default_project_id ?? 0;
  return items
    .map((p) => ({ shaped: shapeProject(p, tasks.user.handle, inboxId), position: p.position, raw: p }))
    .sort(
      (a, b) =>
        Number(a.shaped.archived) - Number(b.shaped.archived) ||
        Number(b.shaped.inbox) - Number(a.shaped.inbox) ||
        Number(b.shaped.mine) - Number(a.shaped.mine) ||
        a.position - b.position ||
        a.shaped.id - b.shaped.id,
    );
}

/** One project with the caller's permission, which Vikunja only reports in the list. */
async function loadProject(tasks: BackendClient, id: number) {
  const project = (await loadProjects(tasks)).find((p) => p.shaped.id === id);
  if (!project) return fail(404, "That project no longer exists, or is not shared with you.");
  return project;
}

const viewOf = (project: VProject, kind: string): VView => {
  const view = (project.views ?? []).find((v) => v.view_kind === kind);
  if (!view) return fail(404, kind === "kanban" ? "This project has no board." : "This project has no list.");
  return view;
};

const search = (c: Context): string => {
  const q = (c.req.query("q") ?? "").trim().slice(0, 100);
  return q ? `&s=${encodeURIComponent(q)}` : "";
};

/** The calendar day of a time in a time zone, as YYYY-MM-DD. */
function dayIn(zone: string): (time: number) => string {
  const options = { year: "numeric", month: "2-digit", day: "2-digit" } as const;
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-CA", { ...options, timeZone: zone });
  } catch {
    format = new Intl.DateTimeFormat("en-CA", { ...options, timeZone: "UTC" });
  }
  return (time) => format.format(time);
}

// ---- Routes ----

// The backends sit on sibling hostnames, which browsers count as the same site, so a
// change has to come from the app's own pages.
routes.use(async (c, next) => {
  if (!["GET", "HEAD"].includes(c.req.method)) {
    const origin = c.req.header("origin");
    if (origin && origin !== new URL(publicUrl).origin && origin !== devUiOrigin) {
      return c.json({ error: "Not allowed from this page." }, 403);
    }
  }
  c.header("Cache-Control", "no-store");
  await next();
});

routes.get("/projects", async (c) => {
  const tasks = await tasksFor(c);
  return c.json({ projects: (await loadProjects(tasks)).map((p) => p.shaped) });
});

routes.post("/projects", async (c) => {
  const tasks = await tasksFor(c);
  const title = titleFrom((await jsonBody(c)).title, "project");
  const created = await call<VProject>(tasks, "/projects", { method: "PUT", body: { title } });
  return c.json({ project: (await loadProject(tasks, created.id)).shaped }, 201);
});

// Rename, archive or restore. Vikunja replaces the whole project, so start from what it has.
routes.patch("/projects/:id", async (c) => {
  const tasks = await tasksFor(c);
  const id = idParam(c, "id");
  const body = await jsonBody(c);
  const change: { title?: string; is_archived?: boolean } = {};
  if (body.title !== undefined) change.title = titleFrom(body.title, "project");
  if (body.archived !== undefined) {
    if (typeof body.archived !== "boolean") fail(400, "archived must be true or false.");
    change.is_archived = body.archived as boolean;
  }
  if (Object.keys(change).length === 0) fail(400, "Nothing to change.");
  const { raw, shaped } = await loadProject(tasks, id);
  if (shaped.inbox && change.is_archived) fail(400, "The inbox cannot be archived. New tasks without a project go there.");
  const saved = await call<VProject>(tasks, `/projects/${id}`, { method: "POST", body: { ...raw, ...change } });
  return c.json({ project: { ...shaped, title: saved.title, archived: saved.is_archived } });
});

// Vikunja moves the project to its trash and removes it for good 30 days later.
routes.delete("/projects/:id", async (c) => {
  const tasks = await tasksFor(c);
  const id = idParam(c, "id");
  const { shaped } = await loadProject(tasks, id);
  if (shaped.inbox) fail(400, "The inbox cannot be deleted. New tasks without a project go there.");
  await call(tasks, `/projects/${id}`, { method: "DELETE" });
  return c.json({ ok: true });
});

// Open tasks from every project, grouped by when they are due in the reader's time zone.
routes.get("/my", async (c) => {
  const tasks = await tasksFor(c);
  const day = dayIn(c.req.query("tz") ?? "UTC");
  const [projects, open] = await Promise.all([
    loadProjects(tasks),
    all<VTask>(tasks, `/tasks?filter=${encodeURIComponent("done = false")}&sort_by=due_date&order_by=asc${search(c)}`),
  ]);
  const byId = new Map(projects.map((p) => [p.shaped.id, p.shaped]));
  const now = Date.now();
  const today = day(now);
  const groups = [
    { id: "today", label: "Today", tasks: [] as ReturnType<typeof shapeTask>[] },
    { id: "upcoming", label: "Upcoming", tasks: [] as ReturnType<typeof shapeTask>[] },
    { id: "none", label: "No date", tasks: [] as ReturnType<typeof shapeTask>[] },
  ];
  for (const task of open.items) {
    const project = byId.get(task.project_id);
    // Tasks in archived projects cannot be changed, so they are not work to do.
    if (!project || project.archived) continue;
    const shaped = shapeTask(task, project, now);
    const group = shaped.due === null ? 2 : day(Date.parse(shaped.due)) <= today ? 0 : 1;
    groups[group]!.tasks.push(shaped);
  }
  groups[2]!.tasks.sort((a, b) => b.priority - a.priority || b.id - a.id);
  const inbox = projects.find((p) => p.shaped.inbox && !p.shaped.archived)?.shaped.id ?? null;
  return c.json({ groups, total: groups.reduce((n, g) => n + g.tasks.length, 0), truncated: open.truncated, inboxId: inbox });
});

// Tasks whose title or notes contain `q`, open ones first, from every project the user can open.
routes.get("/search", async (c) => {
  const tasks = await tasksFor(c);
  const q = (c.req.query("q") ?? "").trim().slice(0, 100);
  if (q.length < 2) return c.json({ tasks: [] });
  const [projects, found] = await Promise.all([
    loadProjects(tasks),
    call<VTask[] | null>(tasks, `/tasks?s=${encodeURIComponent(q)}&sort_by=done&sort_by=id&order_by=asc&order_by=desc&per_page=20`),
  ]);
  const byId = new Map(projects.map((p) => [p.shaped.id, p.shaped]));
  const now = Date.now();
  return c.json({ tasks: (found ?? []).filter((t) => byId.has(t.project_id)).map((t) => shapeTask(t, byId.get(t.project_id), now)) });
});

// One project's tasks: open ones in the project's own order, or done ones, newest first.
routes.get("/projects/:id/tasks", async (c) => {
  const tasks = await tasksFor(c);
  const id = idParam(c, "id");
  const done = c.req.query("filter") === "done";
  const { raw, shaped } = await loadProject(tasks, id);
  const path = done
    ? `/tasks?filter=${encodeURIComponent(`done = true && project = ${id}`)}&sort_by=done_at&order_by=desc${search(c)}`
    : `/projects/${id}/views/${viewOf(raw, "list").id}/tasks?filter=${encodeURIComponent("done = false")}${search(c)}`;
  const list = await all<VTask>(tasks, path);
  const now = Date.now();
  return c.json({
    project: shaped,
    filter: done ? "done" : "open",
    tasks: list.items.filter((t) => t.done === done).map((t) => shapeTask(t, shaped, now)),
    truncated: list.truncated,
  });
});

routes.post("/projects/:id/tasks", async (c) => {
  const tasks = await tasksFor(c);
  const id = idParam(c, "id");
  const body = await jsonBody(c);
  const title = titleFrom(body.title, "task");
  const due = body.due === undefined ? NO_DATE : dueFrom(body.due);
  const created = await call<VTask>(tasks, `/projects/${id}/tasks`, { method: "PUT", body: { title, due_date: due } });
  return c.json({ task: shapeTask(created, { id, title: "", permission: "write" }, Date.now()) }, 201);
});

async function taskDetail(tasks: BackendClient, task: VTask) {
  const project = (await loadProjects(tasks)).find((p) => p.shaped.id === task.project_id)?.shaped;
  return {
    ...shapeTask(task, project, Date.now()),
    notes: htmlToText(task.description ?? ""),
    /** The notes carry formatting this page cannot show, made in another client. Editing them here saves plain text. */
    notesFormatted: isFormatted(task.description ?? ""),
    created: task.created,
    createdBy: person(task.created_by),
    doneAt: task.done && task.done_at !== NO_DATE ? task.done_at : null,
    projectArchived: project?.archived ?? false,
  };
}

routes.get("/tasks/:id", async (c) => {
  const tasks = await tasksFor(c);
  const task = await call<VTask>(tasks, `/tasks/${idParam(c, "id")}`);
  return c.json({ task: await taskDetail(tasks, task) });
});

// Vikunja replaces the whole task on update, so read it, change the fields sent, and write it back.
routes.patch("/tasks/:id", async (c) => {
  const tasks = await tasksFor(c);
  const id = idParam(c, "id");
  const body = await jsonBody(c);
  const change: Partial<VTask> = {};
  if (body.title !== undefined) change.title = titleFrom(body.title, "task");
  if (body.notes !== undefined) {
    if (typeof body.notes !== "string" || body.notes.length > 20_000) fail(400, "Those notes are too long.");
    change.description = textToHtml(body.notes as string);
  }
  if (body.due !== undefined) change.due_date = dueFrom(body.due);
  if (body.priority !== undefined) {
    if (!Number.isInteger(body.priority) || (body.priority as number) < 0 || (body.priority as number) > 4) {
      fail(400, "Priority goes from 0 (none) to 4 (urgent).");
    }
    change.priority = body.priority as number;
  }
  if (body.done !== undefined) {
    if (typeof body.done !== "boolean") fail(400, "done must be true or false.");
    change.done = body.done as boolean;
  }
  if (Object.keys(change).length === 0) fail(400, "Nothing to change.");
  const current = await call<VTask>(tasks, `/tasks/${id}`);
  // The page edits notes as plain text. Notes that read the same as before were not edited, so
  // what Vikunja holds is kept, with any formatting made in another client.
  if (change.description !== undefined && htmlToText(current.description ?? "") === htmlToText(change.description)) delete change.description;
  const saved = await call<VTask>(tasks, `/tasks/${id}`, { method: "POST", body: { ...current, ...change } });
  return c.json({ task: await taskDetail(tasks, { ...saved, created_by: saved.created_by ?? current.created_by }) });
});

routes.delete("/tasks/:id", async (c) => {
  const tasks = await tasksFor(c);
  await call(tasks, `/tasks/${idParam(c, "id")}`, { method: "DELETE" });
  return c.json({ ok: true });
});

// ---- Sharing ----

interface VMember extends VUser {
  permission: number;
}

const handleParam = (c: Context): string => {
  const handle = (c.req.param("handle") ?? "").trim().replace(/^@/, "").toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{0,62}$/.test(handle)) fail(400, "That is not a handle.");
  return handle;
};

// Who can open the project: its owner, then the people it is shared with.
routes.get("/projects/:id/members", async (c) => {
  const tasks = await tasksFor(c);
  const id = idParam(c, "id");
  const [{ shaped }, shared] = await Promise.all([loadProject(tasks, id), all<VMember>(tasks, `/projects/${id}/users`)]);
  const members = shared.items
    .map((m) => ({ handle: m.username, name: m.name || m.username, permission: permissionName(m.permission) }))
    .sort((a, b) => a.handle.localeCompare(b.handle));
  return c.json({ owner: shaped.owner, members, canShare: shaped.permission === "admin" });
});

// Share with someone by handle, or change what they may do.
routes.put("/projects/:id/members/:handle", async (c) => {
  const tasks = await tasksFor(c);
  const id = idParam(c, "id");
  const handle = handleParam(c);
  const wanted = (await jsonBody(c)).permission;
  if (wanted !== "read" && wanted !== "write") fail(400, "Permission is read or write.");
  if (handle === tasks.user.handle) fail(400, "You already have this project.");
  const permission = wanted === "write" ? 1 : 0;
  const added = await tasks(`/api/v1/projects/${id}/users`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: handle, permission }),
  });
  if (added.status === 409) {
    await call(tasks, `/projects/${id}/users/${encodeURIComponent(handle)}`, { method: "POST", body: { permission } });
  } else if (!added.ok) {
    if (added.status === 404) fail(404, "No one here has that handle.");
    if (added.status === 403) fail(403, "Only someone who manages the project can share it.");
    fail(502, "The tasks server could not share the project.");
  }
  return c.json({ member: { handle, permission: wanted } });
});

routes.delete("/projects/:id/members/:handle", async (c) => {
  const tasks = await tasksFor(c);
  await call(tasks, `/projects/${idParam(c, "id")}/users/${encodeURIComponent(handleParam(c))}`, { method: "DELETE" });
  return c.json({ ok: true });
});

// ---- Board ----

// The project's board: its columns, each with its tasks in order.
routes.get("/projects/:id/board", async (c) => {
  const tasks = await tasksFor(c);
  const id = idParam(c, "id");
  const { raw, shaped } = await loadProject(tasks, id);
  const view = viewOf(raw, "kanban");
  const buckets = (await call<VBucket[] | null>(tasks, `/projects/${id}/views/${view.id}/tasks?per_page=${PAGE_SIZE}`)) ?? [];
  const now = Date.now();
  return c.json({
    project: shaped,
    columns: buckets
      .sort((a, b) => a.position - b.position)
      .map((b) => ({
        id: b.id,
        title: b.title,
        marksDone: b.id === view.done_bucket_id,
        tasks: (b.tasks ?? []).map((t) => shapeTask(t, shaped, now)),
      })),
  });
});

// Move a task to a column, at `index` among that column's tasks (the end when left out).
// Moving into the done column marks the task done, and moving out of it reopens it.
routes.post("/projects/:id/board/move", async (c) => {
  const tasks = await tasksFor(c);
  const id = idParam(c, "id");
  const body = await jsonBody(c);
  const taskId = Number(body.taskId);
  const columnId = Number(body.columnId);
  if (!Number.isSafeInteger(taskId) || taskId <= 0 || !Number.isSafeInteger(columnId) || columnId <= 0) {
    fail(400, "Say which task and which column.");
  }
  const { raw } = await loadProject(tasks, id);
  const view = viewOf(raw, "kanban");
  const buckets = (await call<VBucket[] | null>(tasks, `/projects/${id}/views/${view.id}/tasks?per_page=${PAGE_SIZE}`)) ?? [];
  const target = buckets.find((b) => b.id === columnId);
  if (!target) return fail(404, "That column no longer exists.");
  const source = buckets.find((b) => (b.tasks ?? []).some((t) => t.id === taskId));
  if (!source) return fail(404, "That task is not on this board.");

  // A position between the neighbours it lands between.
  const others = (target.tasks ?? []).filter((t) => t.id !== taskId);
  const index = Number.isInteger(body.index) ? Math.min(Math.max(body.index as number, 0), others.length) : others.length;
  const before = others[index - 1]?.position;
  const after = others[index]?.position;
  const position =
    before === undefined && after === undefined
      ? 65536
      : before === undefined
        ? after! / 2
        : after === undefined
          ? before + 65536
          : (before + after) / 2;

  if (source.id !== target.id) {
    await call(tasks, `/projects/${id}/views/${view.id}/buckets/${columnId}/tasks`, { method: "POST", body: { task_id: taskId } });
  }
  await call(tasks, `/tasks/${taskId}/position`, {
    method: "POST",
    body: { task_id: taskId, project_view_id: view.id, position },
  });
  return c.json({ ok: true });
});

export default routes;
