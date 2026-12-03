// The reading pane. Its frame is adapted from the reader of the devl "Mail" screen
// (https://devl.dev/screens/mail, MIT). Edited: real messages, HTML bodies shown in a locked
// frame with remote pictures held back, downloads, and the full set of message actions.

import {
  ArchiveIcon,
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  DownloadIcon,
  FolderPlusIcon,
  FileIcon,
  FolderInputIcon,
  ForwardIcon,
  ImageIcon,
  InboxIcon,
  ListPlusIcon,
  MailIcon,
  OctagonAlertIcon,
  PencilIcon,
  ReplyAllIcon,
  ReplyIcon,
  StarIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "@/components/ui/menu";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { type Action, blobUrl, displayName, fileSize, longDate, type Mailbox, type Message, type Person, shortDate, type Thread } from "./api";
import { safeHtml } from "./html";
import { Blank, Face, roleIcon, Tip } from "./parts";

function HtmlBody({ message }: { message: Message }) {
  const [images, setImages] = useState(false);
  const [height, setHeight] = useState(160);
  const frame = useRef<HTMLIFrameElement>(null);
  const { doc, remote } = useMemo(() => safeHtml(message.html ?? "", message.attachments, images), [message.html, message.attachments, images]);

  // The frame is as tall as its content, so the pane scrolls and the message does not.
  const fit = () => {
    const body = frame.current?.contentDocument?.body;
    if (!body) return;
    const root = body.ownerDocument.documentElement;
    const bar = root.scrollWidth > root.clientWidth ? 16 : 0;
    setHeight(Math.min(30_000, Math.max(40, body.scrollHeight + bar)));
  };
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    let watch: ResizeObserver | undefined;
    const onLoad = () => {
      fit();
      const body = el.contentDocument?.body;
      if (!body) return;
      watch?.disconnect();
      watch = new ResizeObserver(fit);
      watch.observe(body);
    };
    el.addEventListener("load", onLoad);
    if (el.contentDocument?.readyState === "complete") onLoad();
    return () => {
      el.removeEventListener("load", onLoad);
      watch?.disconnect();
    };
  }, [doc]);

  return (
    <div className="flex flex-col gap-2">
      {remote && !images && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border bg-muted/50 px-3 py-2 text-muted-foreground text-xs">
          <ImageIcon className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1">Pictures from the internet are hidden. Loading them can tell the sender you opened this.</span>
          <Button onClick={() => setImages(true)} size="xs" variant="outline">
            Show images
          </Button>
        </div>
      )}
      {/* No allow-scripts: nothing in the message can run. allow-same-origin only lets this page measure the frame. */}
      <iframe
        className="w-full rounded-lg border bg-white"
        ref={frame}
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        srcDoc={doc}
        style={{ height }}
        title={`Message from ${displayName(message.from[0])}`}
      />
    </div>
  );
}

const names = (list: Person[], me: string) => list.map((p) => displayName(p, me)).join(", ");

/** What a link to another section reports back: a line for the toast, and where to look. */
export type Note = (text: string, extra?: { bad?: boolean; link?: { label: string; url: string } }) => void;

async function send<T>(path: string, method: string, body?: unknown): Promise<T> {
  const res = await fetch(path, { method, headers: body === undefined ? undefined : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }).catch(() => null);
  const data = await res?.json().catch(() => null);
  if (!res?.ok) throw new Error(typeof data?.error === "string" ? data.error : "That did not work. Try again.");
  return data as T;
}

/** Makes a task in the person's inbox project, named after the message, whose notes lead back to the conversation. */
async function addToTasks(message: Message, subject: string): Promise<number> {
  const { projects } = await send<{ projects: { id: number; inbox: boolean; archived: boolean; permission: string }[] }>("/api/tasks/projects", "GET");
  const project = projects.find((p) => p.inbox && !p.archived) ?? projects.find((p) => !p.archived && p.permission !== "read");
  if (!project) throw new Error("There is no project to put the task in.");
  const { task } = await send<{ task: { id: number } }>(`/api/tasks/projects/${project.id}/tasks`, "POST", { title: (subject || message.preview || "Mail to deal with").slice(0, 250) });
  const from = message.from[0];
  const notes = `From ${from?.name ? `${from.name} <${from.email}>` : (from?.email ?? "an unknown sender")}, ${longDate(message.date)}\n${location.origin}/mail?thread=${encodeURIComponent(message.threadId)}`;
  await send(`/api/tasks/tasks/${task.id}`, "PATCH", { notes });
  return task.id;
}

function MessageBlock({
  message,
  me,
  open,
  onToggle,
  onReply,
  onEdit,
  subject,
  onNote,
}: {
  message: Message;
  me: string;
  open: boolean;
  onToggle: () => void;
  onReply: (message: Message, how: "reply" | "all" | "forward") => void;
  onEdit: (message: Message) => void;
  /** The conversation's subject, for a task made from this message. */
  subject: string;
  onNote: Note;
}) {
  const sender = displayName(message.from[0], me);
  const [working, setWorking] = useState<string | null>(null);
  const toTasks = async () => {
    setWorking("task");
    try {
      const id = await addToTasks(message, subject);
      onNote("Added to your tasks", { link: { label: "Open", url: `/tasks?task=${id}` } });
    } catch (e) {
      onNote((e as Error).message, { bad: true });
    }
    setWorking(null);
  };
  const toFiles = async (a: Message["attachments"][number]) => {
    setWorking(a.blobId);
    try {
      const saved = await send<{ name: string }>("/api/files/from-mail", "POST", { blobId: a.blobId, name: a.name });
      onNote(`Saved to My files as ${saved.name}`, { link: { label: "Show", url: `/files?file=${encodeURIComponent(saved.name)}` } });
    } catch (e) {
      onNote((e as Error).message, { bad: true });
    }
    setWorking(null);
  };
  if (!open) {
    return (
      <button
        aria-expanded={false}
        className="flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring"
        onClick={onToggle}
        type="button"
      >
        <Face name={sender} size="size-7" />
        <span className={cn("w-24 shrink-0 truncate @lg:w-36", message.unread ? "font-semibold" : "font-medium")}>{sender}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {message.draft && <span className="text-destructive-foreground">Draft </span>}
          {message.preview}
        </span>
        <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{shortDate(message.date)}</span>
      </button>
    );
  }
  const several = message.to.length + message.cc.length > 1;
  const files = message.attachments.filter((a) => !(a.inline && a.cid && message.html));
  return (
    <article className="rounded-xl px-3 py-3">
      <button
        aria-expanded
        className="-m-1 flex w-[calc(100%+0.5rem)] cursor-pointer items-start gap-3 rounded-lg p-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={onToggle}
        type="button"
      >
        <Face name={sender} />
        <span className="min-w-0 flex-1 leading-tight">
          <span className="flex items-baseline gap-1.5">
            <span className="truncate font-medium">{sender}</span>
            <span className="hidden truncate text-muted-foreground text-xs @lg:inline">&lt;{message.from[0]?.email}&gt;</span>
          </span>
          <span className="mt-0.5 block break-words text-muted-foreground text-xs">
            to {names(message.to, me) || "nobody"}
            {message.cc.length > 0 && `, cc ${names(message.cc, me)}`}
            {message.bcc.length > 0 && `, bcc ${names(message.bcc, me)}`}
          </span>
        </span>
        <span className="shrink-0 text-muted-foreground text-xs tabular-nums" title={longDate(message.date)}>
          <span className="@lg:hidden">{shortDate(message.date)}</span>
          <span className="hidden @lg:inline">{longDate(message.date)}</span>
        </span>
      </button>
      <div className="mt-3 flex min-w-0 flex-col gap-3 @lg:ps-11">
        {message.html ? (
          <HtmlBody message={message} />
        ) : message.text ? (
          <p className="whitespace-pre-wrap text-pretty break-words leading-6">{message.text}</p>
        ) : (
          <p className="text-muted-foreground">This message has no text.</p>
        )}
        {message.truncated && <p className="text-muted-foreground text-xs">This message is very long. Only its first part is shown.</p>}
        {files.length > 0 && (
          <ul aria-label="Attachments" className="mt-1 flex flex-wrap gap-2">
            {files.map((a) => (
              <li className="flex min-w-0 max-w-full items-center gap-1" key={a.blobId}>
                <a
                  className="flex min-w-0 cursor-pointer items-center gap-2.5 rounded-xl border bg-card py-2 ps-2 pe-3 text-left shadow-xs/5 outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring"
                  download={a.name}
                  href={blobUrl(a)}
                >
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                    <FileIcon className="size-4" />
                  </span>
                  <span className="min-w-0 leading-tight">
                    <span className="block truncate font-medium text-xs">{a.name}</span>
                    <span className="block text-muted-foreground text-xs tabular-nums">{fileSize(a.size)}</span>
                  </span>
                  <DownloadIcon aria-label="Download" className="ms-1 size-3.5 shrink-0 text-muted-foreground" />
                </a>
                <Tip label="Save to Files">
                  <Button aria-label={`Save ${a.name} to Files`} disabled={working !== null} loading={working === a.blobId} onClick={() => toFiles(a)} size="icon-sm" variant="ghost">
                    <FolderPlusIcon />
                  </Button>
                </Tip>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-1.5 pt-1">
          {message.draft ? (
            <Button onClick={() => onEdit(message)} size="sm" variant="outline">
              <PencilIcon />
              Edit draft
            </Button>
          ) : (
            <>
              <Button onClick={() => onReply(message, "reply")} size="sm" variant="outline">
                <ReplyIcon />
                Reply
              </Button>
              {several && (
                <Button onClick={() => onReply(message, "all")} size="sm" variant="outline">
                  <ReplyAllIcon />
                  Reply all
                </Button>
              )}
              <Button onClick={() => onReply(message, "forward")} size="sm" variant="outline">
                <ForwardIcon />
                Forward
              </Button>
              <Button disabled={working !== null} loading={working === "task"} onClick={toTasks} size="sm" variant="outline">
                <ListPlusIcon />
                Add to tasks
              </Button>
            </>
          )}
        </div>
      </div>
    </article>
  );
}

export function Reader({
  thread,
  error,
  me,
  mailboxes,
  current,
  place,
  onBack,
  onRetry,
  onAct,
  onStep,
  onReply,
  onEdit,
  onNote,
}: {
  /** The open conversation, or null while it loads. */
  thread: Thread | null;
  error: string | null;
  me: string;
  mailboxes: Mailbox[];
  /** The mailbox the list is showing, or null for search results. */
  current: Mailbox | null;
  /** Where the conversation sits in the list, counted from 0. */
  place: { index: number; of: number };
  onBack: () => void;
  onRetry: () => void;
  onAct: (action: Action, to?: string) => void;
  onStep: (delta: number) => void;
  onReply: (message: Message, how: "reply" | "all" | "forward") => void;
  onEdit: (message: Message) => void;
  onNote: Note;
}) {
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const scroller = useRef<HTMLDivElement>(null);
  const id = thread?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: start at the top of each conversation
  useEffect(() => {
    setToggled({});
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [id]);
  // Open what is new, and always the latest. Read once per conversation, so opening it does not fold them away.
  const fresh = useRef<{ id?: string; open: Set<string> }>({ open: new Set() });
  if (thread && fresh.current.id !== thread.id) {
    fresh.current = { id: thread.id, open: new Set(thread.messages.filter((m) => m.unread).map((m) => m.id)) };
  }

  const role = current?.role ?? null;
  const inbox = mailboxes.find((box) => box.role === "inbox")?.id;
  const flagged = !!thread?.messages.some((m) => m.flagged);
  const targets = mailboxes.filter((box) => box.id !== current?.id && (box.role === "inbox" || box.role === "archive" || !box.role));
  const tool = (label: string, icon: React.ReactNode, onClick: () => void, keys?: string, pressed?: boolean) => (
    <Tip keys={keys} label={label}>
      <Button aria-label={label} aria-pressed={pressed} disabled={!thread} onClick={onClick} size="icon-sm" variant="ghost">
        {icon}
      </Button>
    </Tip>
  );

  return (
    <>
      <header className="flex h-12 shrink-0 items-center gap-0.5 border-b px-2 @lg:gap-1 @lg:px-3">
        <Button aria-label="Back to list" className="@3xl:hidden" onClick={onBack} size="icon-sm" variant="ghost">
          <ArrowLeftIcon />
        </Button>
        {role === "archive" || role === "trash"
          ? tool("Move to Inbox", <InboxIcon />, () => onAct("move", inbox))
          : role !== "junk" && role !== "drafts" && tool("Archive", <ArchiveIcon />, () => onAct("archive"), "E")}
        {role === "trash"
          ? tool("Delete for good", <Trash2Icon />, () => onAct("delete"))
          : tool("Move to Trash", <Trash2Icon />, () => onAct("trash"), "#")}
        {role === "junk"
          ? tool("Not junk", <InboxIcon />, () => onAct("notjunk"))
          : role !== "drafts" && role !== "sent" && role !== "trash" && tool("Mark as junk", <OctagonAlertIcon />, () => onAct("junk"))}
        {tool("Mark as unread", <MailIcon />, () => onAct("unread"), "U")}
        {tool(flagged ? "Remove flag" : "Flag", <StarIcon className={cn(flagged && "fill-amber-500 text-amber-500 opacity-100")} />, () => onAct(flagged ? "unflag" : "flag"), "S", flagged)}
        {role !== "drafts" && (
          <Menu>
            <Tip label="Move to a mailbox">
              <MenuTrigger render={<Button aria-label="Move to a mailbox" disabled={!thread} size="icon-sm" variant="ghost" />}>
                <FolderInputIcon />
              </MenuTrigger>
            </Tip>
            <MenuPopup align="start" className="max-h-72 w-52">
              {targets.map((box) => {
                const Icon = box.role ? roleIcon[box.role] : FolderInputIcon;
                return (
                  <MenuItem key={box.id} onClick={() => onAct("move", box.id)}>
                    <Icon />
                    <span className="truncate">{box.name}</span>
                  </MenuItem>
                );
              })}
            </MenuPopup>
          </Menu>
        )}
        <span className="ms-auto me-1 hidden text-muted-foreground text-xs tabular-nums @md:inline">
          {place.index >= 0 ? `${place.index + 1} of ${place.of}` : ""}
        </span>
        <span className="ms-auto @md:ms-0" />
        <Tip keys="K" label="Newer">
          <Button aria-label="Newer conversation" disabled={place.index <= 0} onClick={() => onStep(-1)} size="icon-sm" variant="ghost">
            <ChevronUpIcon />
          </Button>
        </Tip>
        <Tip keys="J" label="Older">
          <Button aria-label="Older conversation" disabled={place.index < 0 || place.index >= place.of - 1} onClick={() => onStep(1)} size="icon-sm" variant="ghost">
            <ChevronDownIcon />
          </Button>
        </Tip>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:thin]" ref={scroller}>
        {error ? (
          <Blank icon={MailIcon} title="This conversation did not load">
            <p role="alert">{error}</p>
            <Button className="mt-3" onClick={onRetry} size="sm" variant="outline">
              Try again
            </Button>
          </Blank>
        ) : !thread ? (
          <div aria-busy="true" aria-label="Loading the conversation" className="mx-auto flex max-w-3xl flex-col gap-4 px-5 pt-6">
            <Skeleton className="h-6 w-2/3" />
            <div className="flex items-center gap-3">
              <Skeleton className="size-8 rounded-full" />
              <Skeleton className="h-4 w-40" />
            </div>
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-11/12" />
            <Skeleton className="h-4 w-3/5" />
          </div>
        ) : (
          <div className="mx-auto flex max-w-3xl flex-col px-2 pt-5 pb-6 @lg:px-4">
            <h1 className="text-balance break-words px-3 pb-3 font-heading font-semibold text-lg tracking-tight">{thread.subject || "(no subject)"}</h1>
            <div className="flex flex-col gap-1">
              {thread.messages.map((m, i) => {
                const last = i === thread.messages.length - 1;
                const open = toggled[m.id] ?? (last || fresh.current.open.has(m.id));
                return (
                  <div className={cn(i > 0 && "border-t pt-1")} key={m.id}>
                    <MessageBlock me={me} message={m} onEdit={onEdit} onNote={onNote} onReply={onReply} subject={thread.subject} onToggle={() => setToggled((t) => ({ ...t, [m.id]: !open }))} open={open} />
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
