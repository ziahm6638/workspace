// What /api/tasks sends, and the calls the page makes.

export type Permission = "read" | "write" | "admin";

export interface Person {
  handle: string;
  name: string;
}

export interface Project {
  id: number;
  title: string;
  archived: boolean;
  permission: Permission;
  owner: Person | null;
  mine: boolean;
  inbox: boolean;
  hasBoard: boolean;
}

export interface Task {
  id: number;
  title: string;
  done: boolean;
  /** An ISO time, or null for no due date. */
  due: string | null;
  overdue: boolean;
  /** 0 none, 1 low, 2 medium, 3 high, 4 urgent. */
  priority: number;
  hasNotes: boolean;
  projectId: number;
  projectTitle: string;
  canEdit: boolean;
}

export interface TaskDetail extends Task {
  notes: string;
  /** The notes carry formatting this page cannot show. */
  notesFormatted: boolean;
  created: string;
  createdBy: Person | null;
  doneAt: string | null;
  projectArchived: boolean;
}

export interface TaskGroup {
  id: string;
  label: string;
  tasks: Task[];
}

export interface MyTasks {
  groups: TaskGroup[];
  total: number;
  truncated: boolean;
  inboxId: number | null;
}

export interface ProjectTasks {
  project: Project;
  filter: "open" | "done";
  tasks: Task[];
  truncated: boolean;
}

export interface BoardColumn {
  id: number;
  title: string;
  marksDone: boolean;
  tasks: Task[];
}

export interface Board {
  project: Project;
  columns: BoardColumn[];
}

export interface Member extends Person {
  permission: Permission;
}

export interface Members {
  owner: Person | null;
  members: Member[];
  canShare: boolean;
}

export type TaskChange = Partial<Pick<TaskDetail, "title" | "notes" | "due" | "priority" | "done">>;

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/tasks${path}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch {
    throw new ApiError(0, "The app server did not answer. Check your connection.");
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || data === null) throw new ApiError(res.status, data?.error || "Something went wrong. Try again.");
  return data;
}

const query = (params: Record<string, string | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) search.set(key, value);
  const text = search.toString();
  return text ? `?${text}` : "";
};

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

export const api = {
  projects: () => request<{ projects: Project[] }>("/projects").then((r) => r.projects),
  createProject: (title: string) => request<{ project: Project }>("/projects", "POST", { title }).then((r) => r.project),
  updateProject: (id: number, change: { title?: string; archived?: boolean }) =>
    request<{ project: Project }>(`/projects/${id}`, "PATCH", change).then((r) => r.project),
  deleteProject: (id: number) => request<{ ok: true }>(`/projects/${id}`, "DELETE"),

  myTasks: (q: string) => request<MyTasks>(`/my${query({ tz: timeZone, q })}`),
  projectTasks: (id: number, filter: "open" | "done", q: string) =>
    request<ProjectTasks>(`/projects/${id}/tasks${query({ filter, q })}`),
  board: (id: number) => request<Board>(`/projects/${id}/board`),
  moveOnBoard: (id: number, taskId: number, columnId: number, index: number) =>
    request<{ ok: true }>(`/projects/${id}/board/move`, "POST", { taskId, columnId, index }),

  createTask: (projectId: number, title: string, due: string | null) =>
    request<{ task: Task }>(`/projects/${projectId}/tasks`, "POST", { title, due }).then((r) => r.task),
  task: (id: number, signal?: AbortSignal) =>
    request<{ task: TaskDetail }>(`/tasks/${id}`, "GET", undefined, signal).then((r) => r.task),
  updateTask: (id: number, change: TaskChange) =>
    request<{ task: TaskDetail }>(`/tasks/${id}`, "PATCH", change).then((r) => r.task),
  deleteTask: (id: number) => request<{ ok: true }>(`/tasks/${id}`, "DELETE"),

  members: (id: number) => request<Members>(`/projects/${id}/members`),
  share: (id: number, handle: string, permission: "read" | "write") =>
    request<{ member: Member }>(`/projects/${id}/members/${encodeURIComponent(handle)}`, "PUT", { permission }),
  unshare: (id: number, handle: string) =>
    request<{ ok: true }>(`/projects/${id}/members/${encodeURIComponent(handle)}`, "DELETE"),
};

export const errorText = (error: unknown) =>
  error instanceof ApiError ? error.message : "Something went wrong. Try again.";

// ---- Dates ----

/** The end of a calendar day in this browser's time zone, which is when a task due that day is late. */
export const endOfDay = (day: Date) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), 23, 59, 59).toISOString();

const startOfDay = (day: Date) => new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();

/** "Today", "Tomorrow", a weekday for the coming week, otherwise a short date. */
export function dueLabel(due: string): string {
  const date = new Date(due);
  const days = Math.round((startOfDay(date) - startOfDay(new Date())) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days === -1) return "Yesterday";
  if (days > 1 && days < 7) return date.toLocaleDateString(undefined, { weekday: "long" });
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: sameYear ? undefined : "numeric" });
}

export const PRIORITIES = ["None", "Low", "Medium", "High", "Urgent"] as const;
