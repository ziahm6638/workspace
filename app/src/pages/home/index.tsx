// Home: what needs the person today, drawn from every section. Each card asks its own
// section's routes, so one backend that is slow or down leaves the other cards working.

import { CalendarIcon, CheckSquareIcon, FilePlusIcon, FileTextIcon, FolderIcon, type LucideIcon, MailIcon, MessageSquareIcon, PenSquareIcon, PlusIcon, VideoIcon } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { navigate } from "@/lib/nav";
import { cn } from "@/lib/utils";
import type { PageProps } from "@/pages/page";

// ---- Loading one card ----

async function get<T>(path: string): Promise<T> {
  const res = await fetch(path).catch(() => null);
  const body = await res?.json().catch(() => null);
  if (!res?.ok) throw new Error(typeof body?.error === "string" ? body.error : "The app server did not answer.");
  return body as T;
}

interface Loaded<T> {
  data: T | null;
  error: string | null;
  reload: () => void;
}

/** Loads a card's data when the page opens, again when its tab comes back into view, and every two minutes while it stays there. */
function useLoad<T>(load: () => Promise<T>): Loaded<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(load);
  latest.current = load;
  const asked = useRef(0);
  const reload = useCallback(() => {
    asked.current = Date.now();
    latest.current().then(
      (next) => {
        setData(next);
        setError(null);
      },
      (problem: Error) => setError(problem.message),
    );
  }, []);
  useEffect(() => {
    reload();
    const again = () => document.visibilityState === "visible" && Date.now() - asked.current > 15_000 && reload();
    const timer = setInterval(again, 120_000);
    addEventListener("focus", again);
    return () => {
      clearInterval(timer);
      removeEventListener("focus", again);
    };
  }, [reload]);
  return { data, error, reload };
}

// ---- The card ----

function Card<T>({
  title,
  icon: Icon,
  to,
  count,
  state,
  empty,
  children,
}: {
  title: string;
  icon: LucideIcon;
  /** Where the card's heading leads. */
  to: string;
  /** A number beside the heading, such as unread mail. */
  count?: number | null;
  state: Loaded<T>;
  /** What to say when there is nothing to list. */
  empty: (data: T) => string | null;
  children: (data: T) => ReactNode;
}) {
  const { data, error, reload } = state;
  const nothing = data ? empty(data) : null;
  return (
    <section aria-label={title} className="flex min-w-0 flex-col rounded-xl border bg-card">
      <h2 className="flex items-center gap-2 border-b px-4 py-2.5">
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <Link className="min-w-0 flex-1 truncate font-medium text-sm hover:underline" to={to}>
          {title}
        </Link>
        {!!count && <span className="shrink-0 rounded-full bg-primary px-1.5 py-px font-medium text-[11px] text-primary-foreground tabular-nums">{count}</span>}
      </h2>
      <div className="min-h-24 flex-1 p-1.5">
        {error && !data ? (
          <div className="flex flex-col items-start gap-2 px-2.5 py-2 text-sm">
            <p className="text-destructive-foreground" role="alert">
              {error}
            </p>
            <Button onClick={reload} size="xs" variant="outline">
              Try again
            </Button>
          </div>
        ) : !data ? (
          <div aria-busy="true" className="flex flex-col gap-2.5 px-2.5 py-2.5">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        ) : nothing ? (
          <p className="px-2.5 py-2.5 text-muted-foreground text-sm">{nothing}</p>
        ) : (
          children(data)
        )}
      </div>
    </section>
  );
}

function Link({ to, className, children }: { to: string; className?: string; children: ReactNode }) {
  return (
    <a
      className={cn("rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring", className)}
      href={to}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        navigate(to);
      }}
    >
      {children}
    </a>
  );
}

/** One line of a card: what it is, a quieter second part, and something short on the right. */
function Item({ to, title, detail, aside, strong }: { to: string; title: string; detail?: string; aside?: string; strong?: boolean }) {
  return (
    <li>
      <Link className="flex items-baseline gap-2 rounded-lg px-2.5 py-1.5 text-sm hover:bg-accent/60" to={to}>
        <span className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className={cn("min-w-0 shrink truncate", strong && "font-medium")}>{title}</span>
          {detail && <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">{detail}</span>}
        </span>
        {aside && <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{aside}</span>}
      </Link>
    </li>
  );
}

// ---- What each section answers with ----

interface EventRow {
  id: string;
  title: string;
  allDay: boolean;
  start: string;
  date: string | null;
  days: number | null;
  location: string;
  cancelled: boolean;
  myStatus: string | null;
}
interface ThreadRow {
  id: string;
  subject: string;
  who: string[];
  date: string;
}
interface TaskRow {
  id: number;
  title: string;
  due: string | null;
  overdue: boolean;
  projectTitle: string;
}
interface ChatSummary {
  unread: number;
  invites: number;
  rooms: { id: string; name: string; unread: number; last: string }[];
}
interface DocRow {
  id: string;
  title: string;
  updatedAt: string | null;
  owner: { name: string };
  role: string;
}
interface FileRow {
  id: string;
  name: string;
  folderPath: string;
  modified: string | null;
}

const pad = (n: number) => String(n).padStart(2, "0");
const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const plusDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, 12);
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

function ago(iso: string | null): string {
  if (!iso) return "";
  const then = new Date(iso);
  const minutes = Math.round((Date.now() - then.getTime()) / 60_000);
  if (minutes < 1) return "Now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.round(minutes / 60)}h`;
  if (minutes < 10080) return `${Math.round(minutes / 1440)}d`;
  return then.toLocaleDateString([], { month: "short", day: "numeric" });
}

/** Whether an event is on a day: a timed one by its local start, an all-day one by the days it covers. */
function onDay(e: EventRow, day: string): boolean {
  if (!e.allDay) return dayOf(new Date(e.start)) === day;
  if (!e.date) return false;
  const [y, m, d] = e.date.split("-").map(Number);
  const last = dayOf(new Date(y!, m! - 1, d! + Math.max(1, e.days ?? 1) - 1, 12));
  return e.date <= day && day <= last;
}

export default function Home({ user }: PageProps) {
  const now = new Date();
  const today = dayOf(now);
  const tomorrow = dayOf(plusDays(now, 1));
  const [making, setMaking] = useState(false);

  const events = useLoad(async () => {
    const from = dayOf(new Date());
    const to = dayOf(plusDays(new Date(), 2));
    return (await get<{ events: EventRow[] }>(`/api/calendar/events?from=${from}&to=${to}&tz=${encodeURIComponent(timeZone)}`)).events.filter((e) => !e.cancelled && e.myStatus !== "declined");
  });
  const mail = useLoad(async () => {
    const { mailboxes } = await get<{ mailboxes: { id: string; role: string | null; count: number }[] }>("/api/mail/mailboxes");
    const inbox = mailboxes.find((box) => box.role === "inbox");
    if (!inbox) return { count: 0, threads: [] as ThreadRow[] };
    const { threads } = await get<{ threads: ThreadRow[] }>(`/api/mail/threads?mailbox=${inbox.id}&unread=1&limit=5`);
    return { count: inbox.count, threads };
  });
  const tasks = useLoad(async () => {
    const my = await get<{ groups: { id: string; tasks: TaskRow[] }[] }>(`/api/tasks/my?tz=${encodeURIComponent(timeZone)}`);
    return my.groups.find((group) => group.id === "today")?.tasks ?? [];
  });
  const chat = useLoad(() => get<ChatSummary>("/api/chat/summary"));
  const docs = useLoad(async () => {
    const list = await get<{ mine: DocRow[]; shared: DocRow[] }>("/api/docs");
    return [...list.mine, ...list.shared].sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "")).slice(0, 5);
  });
  const files = useLoad(async () => {
    const { root } = await get<{ root: string }>("/api/files/space");
    return (await get<{ items: FileRow[] }>(`/api/files/recent?root=${encodeURIComponent(root)}`)).items.slice(0, 5);
  });

  const newDocument = async () => {
    setMaking(true);
    try {
      const res = await fetch("/api/docs", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      if (!res.ok) throw new Error();
      navigate(`/docs/${((await res.json()) as { id: string }).id}`);
    } catch {
      navigate("/docs");
    }
  };

  const hour = now.getHours();
  const greeting = hour < 5 ? "Hello" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-4 py-6 sm:px-6 sm:py-8">
      <div>
        <h1 className="font-semibold text-xl tracking-tight">
          {greeting}, {user.name.split(/\s+/)[0]}
        </h1>
        <p className="mt-0.5 text-muted-foreground text-sm">{now.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}</p>
      </div>

      <div aria-label="Quick actions" className="flex flex-wrap gap-2" role="group">
        <Button onClick={() => navigate("/mail?compose=1")} size="sm" variant="outline">
          <PenSquareIcon />
          Compose mail
        </Button>
        <Button onClick={() => navigate("/calendar?new=1")} size="sm" variant="outline">
          <PlusIcon />
          New event
        </Button>
        <Button onClick={() => navigate("/tasks?new=1")} size="sm" variant="outline">
          <PlusIcon />
          New task
        </Button>
        <Button loading={making} onClick={newDocument} size="sm" variant="outline">
          <FilePlusIcon />
          New document
        </Button>
        <Button onClick={() => navigate("/meet?new=1")} size="sm" variant="outline">
          <VideoIcon />
          Start a meeting
        </Button>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card empty={(list) => (list.length === 0 ? "Nothing on your calendar today or tomorrow." : null)} icon={CalendarIcon} state={events} title="Today and tomorrow" to="/calendar">
          {(all) => (
            <div className="flex flex-col gap-1">
              {[
                { day: today, label: "Today" },
                { day: tomorrow, label: "Tomorrow" },
              ].map(({ day, label }) => {
                const list = all.filter((e) => onDay(e, day));
                return (
                  <div key={day}>
                    <h3 className="px-2.5 pt-1.5 pb-0.5 font-medium text-muted-foreground text-xs">{label}</h3>
                    {list.length === 0 ? (
                      <p className="px-2.5 py-1 text-muted-foreground text-sm">Nothing planned.</p>
                    ) : (
                      <ul>
                        {list.map((e) => (
                          <Item
                            aside={e.allDay ? "All day" : clock(e.start)}
                            detail={e.myStatus === "needs-action" ? "Invitation to answer" : e.location.startsWith("http") ? "Has a meeting link" : e.location}
                            key={`${day}-${e.id}`}
                            title={e.title || "Untitled"}
                            to={`/calendar?event=${encodeURIComponent(e.id)}&date=${day}`}
                          />
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </Card>

        <Card count={mail.data?.count} empty={(m) => (m.threads.length === 0 ? "No unread mail." : null)} icon={MailIcon} state={mail} title="Unread mail" to="/mail">
          {(m) => (
            <ul>
              {m.threads.map((t) => (
                <Item aside={ago(t.date)} detail={t.subject || "(no subject)"} key={t.id} strong title={t.who.join(", ") || "Unknown sender"} to={`/mail?thread=${encodeURIComponent(t.id)}`} />
              ))}
              {m.count > m.threads.length && (
                <li className="px-2.5 py-1.5 text-muted-foreground text-xs">
                  and {m.count - m.threads.length} more in the{" "}
                  <Link className="underline underline-offset-2" to="/mail">
                    inbox
                  </Link>
                </li>
              )}
            </ul>
          )}
        </Card>

        <Card count={tasks.data?.length} empty={(list) => (list.length === 0 ? "Nothing is due today, and nothing is overdue." : null)} icon={CheckSquareIcon} state={tasks} title="Tasks due" to="/tasks">
          {(list) => (
            <ul>
              {list.slice(0, 6).map((t) => (
                <Item aside={t.overdue ? "Overdue" : t.due ? clock(t.due) : ""} detail={t.projectTitle} key={t.id} title={t.title} to={`/tasks?task=${t.id}`} />
              ))}
              {list.length > 6 && (
                <li className="px-2.5 py-1.5 text-muted-foreground text-xs">
                  and {list.length - 6} more in{" "}
                  <Link className="underline underline-offset-2" to="/tasks">
                    My tasks
                  </Link>
                </li>
              )}
            </ul>
          )}
        </Card>

        <Card
          count={chat.data ? chat.data.unread + chat.data.invites : null}
          empty={(c) => (c.rooms.length === 0 && c.invites === 0 ? "No unread messages." : null)}
          icon={MessageSquareIcon}
          state={chat}
          title="Unread chats"
          to="/chat"
        >
          {(c) => (
            <ul>
              {c.invites > 0 && <Item strong title={c.invites === 1 ? "1 invitation to answer" : `${c.invites} invitations to answer`} to="/chat" />}
              {c.rooms.map((room) => (
                <Item aside={String(room.unread)} detail={room.last} key={room.id} strong title={room.name} to={`/chat?room=${encodeURIComponent(room.id)}`} />
              ))}
            </ul>
          )}
        </Card>

        <Card empty={(list) => (list.length === 0 ? "No documents yet." : null)} icon={FileTextIcon} state={docs} title="Recent documents" to="/docs">
          {(list) => (
            <ul>
              {list.map((d) => (
                <Item aside={ago(d.updatedAt)} detail={d.role === "owner" ? "" : `Shared by ${d.owner.name}`} key={d.id} title={d.title} to={`/docs/${d.id}`} />
              ))}
            </ul>
          )}
        </Card>

        <Card empty={(list) => (list.length === 0 ? "No files changed in the last 30 days." : null)} icon={FolderIcon} state={files} title="Recent files" to="/files">
          {(list) => (
            <ul>
              {list.map((f) => (
                <Item
                  aside={ago(f.modified)}
                  detail={f.folderPath ? `In ${f.folderPath}` : ""}
                  key={f.id}
                  title={f.name}
                  to={`/files?${new URLSearchParams({ ...(f.folderPath ? { p: f.folderPath } : {}), file: f.name })}`}
                />
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
