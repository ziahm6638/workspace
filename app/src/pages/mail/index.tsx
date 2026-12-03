// The Mail section. The three-pane frame is adapted from the devl "Mail" screen
// (https://devl.dev/screens/mail, MIT). Edited: it shows the signed-in person's mailbox on the
// mail server, with search, paging, bulk selection, mailbox management and a composer.

import { ArchiveIcon, CheckIcon, FolderInputIcon, InboxIcon, MailIcon, MailOpenIcon, MenuIcon, OctagonAlertIcon, PenSquareIcon, SearchIcon, Trash2Icon, XIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "@/components/ui/menu";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipProvider } from "@/components/ui/tooltip";
import { navigate, setBadge, useDeepLink } from "@/lib/nav";
import { cn } from "@/lib/utils";
import type { PageProps } from "@/pages/page";
import { type Account, type Action, ApiError, api, type Mailbox, type Message, type Placements, type Thread, type ThreadPage, type ThreadSummary } from "./api";
import { Composer, type Draft, forwardDraft, newDraft, replyDraft, storedDraft } from "./compose";
import { Blank, FolderNav, ThreadRow, Tip } from "./parts";
import { Reader } from "./reader";

interface List {
  key: string;
  items: ThreadSummary[];
  next: number | null;
  total: number;
}
type Ask =
  | { kind: "new" }
  | { kind: "rename"; box: Mailbox }
  | { kind: "delete"; box: Mailbox }
  | { kind: "purge"; ids: string[] };
interface Toast {
  key: number;
  text: string;
  undo?: Placements;
  /** Somewhere in the app to go and look at what was just made. */
  link?: { label: string; url: string };
  bad?: boolean;
}

const MOVES: Action[] = ["archive", "trash", "junk", "notjunk", "move", "delete"];
const message = (e: unknown) => (e instanceof ApiError ? e.message : "Something went wrong.");
const typing = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
};

export default function Mail(_props: PageProps) {
  const [account, setAccount] = useState<Account | null>(null);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [boxId, setBoxId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [list, setList] = useState<List | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);
  const [readerOpen, setReaderOpen] = useState(false);
  const [thread, setThread] = useState<Thread | null>(null);
  const [threadError, setThreadError] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const [draft, setDraft] = useState<{ key: number; value: Draft } | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [askName, setAskName] = useState("");
  const [askBusy, setAskBusy] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [wide, setWide] = useState(true);

  const rootRef = useRef<HTMLDivElement>(null);
  const listEl = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const searchRef = useRef<HTMLInputElement>(null);

  const scope = q ? undefined : (boxId ?? undefined);
  const key = `${q ? `q:${q}` : `box:${boxId}`}|${unreadOnly}`;
  const current = (!q && account?.mailboxes.find((box) => box.id === boxId)) || null;
  const items = list?.key === key ? list.items : null;
  // A conversation opened from a link may sit further down than the list has loaded.
  const [linked, setLinked] = useState<ThreadSummary | null>(null);
  const selected = items?.find((t) => t.id === cursor) ?? (linked && linked.id === cursor ? linked : null);
  const index = selected && items ? items.indexOf(selected) : -1;

  const say = (text: string, extra: Partial<Toast> = {}) => setToast({ key: Date.now(), text, ...extra });

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => entry && setWide(entry.contentRect.width >= 768));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.undo || toast.link ? 8000 : 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  // ---- Loading -------------------------------------------------------------

  const listSeq = useRef(0);
  const live = useRef({ list, scope, cursor, shown: thread?.id });
  live.current = { list, scope, cursor, shown: thread?.id };

  const loadList = useCallback(
    async (mode: "fresh" | "quiet" | "more") => {
      if (!q && !boxId) return;
      const seq = ++listSeq.current;
      const wanted = `${q ? `q:${q}` : `box:${boxId}`}|${unreadOnly}`;
      const had = live.current.list?.key === wanted ? live.current.list : null;
      const params = new URLSearchParams(q ? { q } : { mailbox: boxId ?? "" });
      if (unreadOnly) params.set("unread", "1");
      if (mode === "more") params.set("position", String(had?.next ?? 0));
      if (mode === "quiet") params.set("limit", String(Math.min(100, Math.max(30, had?.items.length ?? 30))));
      if (mode === "more") setLoadingMore(true);
      try {
        const page = await api<ThreadPage>(`/threads?${params}`);
        if (seq !== listSeq.current) return;
        const seen = new Set(mode === "more" ? had?.items.map((t) => t.id) : []);
        const merged = mode === "more" ? [...(had?.items ?? []), ...page.threads.filter((t) => !seen.has(t.id))] : page.threads;
        setList({ key: wanted, items: merged, next: page.next, total: page.total });
        setListError(null);
      } catch (e) {
        if (seq !== listSeq.current) return;
        if (mode === "quiet" && had) return;
        if (mode === "more") say(message(e), { bad: true });
        else setListError(message(e));
      } finally {
        if (mode === "more") setLoadingMore(false);
      }
    },
    [boxId, q, unreadOnly],
  );

  const threadSeq = useRef(0);
  const loadThread = useCallback(async (id: string, quiet = false) => {
    const seq = ++threadSeq.current;
    if (!quiet) {
      setThread(null);
      setThreadError(null);
    }
    const mailbox = live.current.scope;
    try {
      const got = await api<Thread>(`/threads/${id}${mailbox ? `?mailbox=${mailbox}` : ""}`);
      if (seq !== threadSeq.current) return;
      setThread(got);
      setThreadError(null);
      // Opening a conversation reads it. A quiet reload does not, so "mark as unread" sticks.
      const unread = got.messages.filter((m) => m.unread && !m.draft).map((m) => m.id);
      if (!quiet && unread.length) {
        setList((l) => l && { ...l, items: l.items.map((t) => (t.id === id ? { ...t, unread: false } : t)) });
        await api("/actions", { json: { action: "read", emailIds: unread } }).catch(() => null);
        refreshRef.current(false);
      }
    } catch (e) {
      if (seq !== threadSeq.current) return;
      if (quiet && e instanceof ApiError && e.status === 404) {
        setReaderOpen(false);
        setCursor(null);
      } else if (!quiet) setThreadError(message(e));
    }
  }, []);

  const stateRef = useRef<string | null>(null);
  const refresh = useCallback(
    async (force: boolean) => {
      try {
        const got = await api<Account>("/mailboxes");
        setAccount(got);
        setAccountError(null);
        setBoxId((id) => (id && got.mailboxes.some((box) => box.id === id) ? id : (got.mailboxes.find((box) => box.role === "inbox")?.id ?? got.mailboxes[0]?.id ?? null)));
        const changed = stateRef.current !== null && stateRef.current !== got.state;
        stateRef.current = got.state;
        if (changed || force) {
          loadListRef.current("quiet");
          // Only a conversation that is already on show is reloaded. One still loading is left to finish.
          const { cursor: at, shown } = live.current;
          if (at && shown === at) loadThread(at, true);
        }
      } catch (e) {
        setAccountError(message(e));
      }
    },
    [loadThread],
  );
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const loadListRef = useRef(loadList);
  loadListRef.current = loadList;

  useEffect(() => {
    refresh(false);
    // New mail shows up without asking: a light check while the page is in view, and whenever it comes back into view.
    const check = () => document.visibilityState === "visible" && refreshRef.current(false);
    const timer = setInterval(check, 20_000);
    addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [refresh]);

  const pendingLink = useRef<ThreadSummary | null>(null);
  const openLinked = useCallback(
    (summary: ThreadSummary) => {
      setLinked(summary);
      setCursor(summary.id);
      setReaderOpen(true);
      loadThread(summary.id);
    },
    [loadThread],
  );

  useEffect(() => {
    setChecked(new Set());
    setCursor(null);
    setReaderOpen(false);
    setThread(null);
    threadSeq.current++;
    listEl.current?.scrollTo({ top: 0 });
    loadList("fresh");
    // A link to a conversation in another mailbox changed the mailbox first, which led here.
    const waiting = pendingLink.current;
    pendingLink.current = null;
    if (waiting) openLinked(waiting);
  }, [loadList, openLinked]);

  // ---- Links from elsewhere in the app --------------------------------------

  // /mail?thread=<id> opens one conversation. /mail?compose=1 starts a message, with to, subject and body if given.
  const [wanted, setWanted] = useState<{ thread?: string; compose?: Draft } | null>(null);
  useDeepLink("mail", ["thread", "compose", "to", "subject", "body"], (query) => {
    const thread = query.get("thread");
    if (thread) setWanted({ thread });
    else if (query.has("compose")) setWanted({ compose: { ...newDraft(), to: query.get("to") ?? "", subject: query.get("subject") ?? "", text: query.get("body") ?? "", focus: query.get("to") ? "body" : "to" } });
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per link, when the mailboxes are known.
  useEffect(() => {
    if (!wanted || !account) return;
    setWanted(null);
    if (wanted.compose) return setDraft({ key: Date.now(), value: wanted.compose });
    const id = wanted.thread;
    if (!id) return;
    (async () => {
      try {
        const got = await api<Thread>(`/threads/${id}`);
        const last = [...got.messages].reverse().find((m) => !m.draft) ?? got.messages[got.messages.length - 1]!;
        const inbox = account.mailboxes.find((box) => box.role === "inbox")?.id;
        const home = inbox && last.mailboxIds.includes(inbox) ? inbox : (last.mailboxIds.find((box) => account.mailboxes.some((known) => known.id === box)) ?? inbox ?? null);
        const summary: ThreadSummary = {
          id,
          emailId: last.id,
          subject: got.subject,
          who: [last.from[0]?.name || last.from[0]?.email || ""].filter(Boolean),
          outgoing: false,
          snippet: last.preview,
          date: last.date,
          unread: false,
          flagged: got.messages.some((m) => m.flagged),
          attachment: got.messages.some((m) => m.attachments.length > 0),
          draft: false,
          count: got.messages.length,
          mailboxIds: last.mailboxIds,
        };
        if (!q && !unreadOnly && home === boxId) return openLinked(summary);
        pendingLink.current = summary;
        setSearch("");
        setQ("");
        setUnreadOnly(false);
        setBoxId(home);
      } catch (e) {
        say(e instanceof ApiError && e.status === 404 ? "That conversation is not here any more." : message(e), { bad: true });
      }
    })();
  }, [wanted, account]);

  // The shell shows the inbox's unread count beside Mail.
  const inboxCount = account?.mailboxes.find((box) => box.role === "inbox")?.count;
  useEffect(() => {
    if (inboxCount !== undefined) setBadge("mail", inboxCount);
  }, [inboxCount]);

  // ---- Doing things --------------------------------------------------------

  const focusRow = (id: string) => {
    const el = rowRefs.current.get(id);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "nearest" });
  };

  const openDraft = async (emailId: string) => {
    try {
      const stored = await api<Message>(`/messages/${emailId}`);
      setDraft({ key: Date.now(), value: storedDraft(stored) });
    } catch (e) {
      say(message(e), { bad: true });
    }
  };

  const open = (t: ThreadSummary, opts: { reader?: boolean; focus?: boolean } = {}) => {
    // A draft on its own opens for writing, not for reading.
    if (t.draft && t.count === 1) {
      setCursor(t.id);
      return openDraft(t.emailId);
    }
    setCursor(t.id);
    const show = opts.reader !== false;
    if (show) setReaderOpen(true);
    if (show || wide) loadThread(t.id);
    if (opts.focus) requestAnimationFrame(() => focusRow(t.id));
  };

  const step = (delta: number) => {
    if (!items?.length) return;
    const next = items[Math.min(items.length - 1, Math.max(0, index < 0 ? (delta > 0 ? 0 : items.length - 1) : index + delta))];
    if (next && next.id !== cursor) open(next, { reader: readerOpen || wide, focus: true });
    else if (next) focusRow(next.id);
  };

  const DONE: Record<Action, [one: string, many: string]> = {
    archive: ["Conversation archived", "conversations archived"],
    trash: ["Moved to Trash", "conversations moved to Trash"],
    junk: ["Marked as junk", "conversations marked as junk"],
    notjunk: ["Moved to Inbox", "conversations moved to Inbox"],
    move: ["Conversation moved", "conversations moved"],
    delete: ["Deleted for good", "conversations deleted for good"],
    read: ["Marked as read", "conversations marked as read"],
    unread: ["Marked as unread", "conversations marked as unread"],
    flag: ["Flagged", "conversations flagged"],
    unflag: ["Flag removed", "flags removed"],
  };

  const act = async (action: Action, ids: string[], to?: string) => {
    if (!ids.length || !items) return;
    if (action === "delete" && ask?.kind !== "purge") return openAsk({ kind: "purge", ids });
    const hit = new Set(ids);
    const moving = MOVES.includes(action);
    if (moving) {
      const rest = items.filter((t) => !hit.has(t.id));
      setList((l) => l && { ...l, items: l.items.filter((t) => !hit.has(t.id)), total: Math.max(0, l.total - ids.length) });
      setChecked(new Set());
      if (cursor && hit.has(cursor)) {
        const after = items.slice(index + 1).find((t) => !hit.has(t.id)) ?? rest[rest.length - 1];
        if (after && wide && !(after.draft && after.count === 1)) open(after, { focus: true });
        else {
          setCursor(after?.id ?? null);
          setReaderOpen(false);
          setThread(null);
          threadSeq.current++;
        }
      }
    } else {
      const patch: Partial<ThreadSummary> = action === "read" ? { unread: false } : action === "unread" ? { unread: true } : { flagged: action === "flag" };
      setList((l) => l && { ...l, items: l.items.map((t) => (hit.has(t.id) ? { ...t, ...patch } : t)) });
      if (thread && hit.has(thread.id) && (action === "flag" || action === "unflag")) {
        const lastId = thread.messages[thread.messages.length - 1]?.id;
        setThread({ ...thread, messages: thread.messages.map((m) => ({ ...m, flagged: action === "flag" ? m.flagged || m.id === lastId : false })) });
      }
      // A conversation marked unread is closed, or it would be read again at once.
      if (action === "unread" && cursor && hit.has(cursor)) setReaderOpen(false);
    }
    try {
      const done = await api<{ changed: number; undo?: Placements }>("/actions", { json: { action, threadIds: ids, mailbox: scope, to } });
      const [one, many] = DONE[action];
      if (moving || ids.length > 1) say(ids.length === 1 ? one : `${ids.length} ${many}`, { undo: done.undo });
    } catch (e) {
      say(message(e), { bad: true });
    }
    refresh(true);
  };

  const undo = async (placements: Placements) => {
    setToast(null);
    try {
      await api("/actions", { json: { action: "restore", placements } });
    } catch (e) {
      say(message(e), { bad: true });
    }
    refresh(true);
  };

  const compose = (value: Draft) => {
    setDrawer(false);
    setDraft({ key: Date.now(), value });
  };
  const lastToAnswer = () => (thread ? [...thread.messages].reverse().find((m) => !m.draft) : undefined);

  const pick = (id: string) => {
    setSearch("");
    setQ("");
    setBoxId(id);
    setDrawer(false);
  };

  const submitAsk = async () => {
    if (!ask || askBusy) return;
    setAskBusy(true);
    setAskError(null);
    try {
      if (ask.kind === "new") {
        const made = await api<{ id: string }>("/mailboxes", { json: { name: askName } });
        await refresh(false);
        pick(made.id);
      } else if (ask.kind === "rename") {
        await api(`/mailboxes/${ask.box.id}`, { method: "PATCH", json: { name: askName } });
        await refresh(false);
      } else if (ask.kind === "delete") {
        await api(`/mailboxes/${ask.box.id}`, { method: "DELETE" });
        await refresh(true);
        say(`${ask.box.name} deleted`);
      } else {
        const ids = ask.ids;
        setAsk(null);
        setAskBusy(false);
        return act("delete", ids);
      }
      setAsk(null);
    } catch (e) {
      setAskError(message(e));
    }
    setAskBusy(false);
  };
  const openAsk = (next: Ask) => {
    setDrawer(false);
    setAskName(next.kind === "rename" ? next.box.name : "");
    setAskError(null);
    setAsk(next);
  };

  // ---- Keyboard ------------------------------------------------------------

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (draft || ask || e.defaultPrevented) return;
    const inPopup = (e.target as HTMLElement | null)?.closest?.('[role="menu"],[role="dialog"]');
    if (e.key === "Escape") {
      if (inPopup) return;
      if (typing(e.target)) return (e.target as HTMLElement).blur();
      if (drawer) return setDrawer(false);
      if (checked.size) return setChecked(new Set());
      if (readerOpen) {
        setReaderOpen(false);
        if (cursor) focusRow(cursor);
      }
      return;
    }
    if (typing(e.target) || inPopup || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    const done = () => e.preventDefault();
    if (k === "j" || e.key === "ArrowDown") return done(), step(1);
    if (k === "k" || e.key === "ArrowUp") return done(), step(-1);
    if (k === "c") return done(), compose(newDraft());
    if (e.key === "/") return done(), searchRef.current?.focus();
    if (!selected) return;
    const reads = !!thread && thread.id === selected.id;
    const answer = lastToAnswer();
    if (e.key === "Enter" || k === "o") {
      if ((e.target as HTMLElement | null)?.closest?.("button,a,[role=checkbox]") && e.key === "Enter") return;
      return done(), open(selected);
    }
    if (k === "x") return done(), toggleCheck(selected.id);
    if (k === "e" && current?.role !== "archive" && !selected.draft) return done(), act("archive", [selected.id]);
    if (e.key === "#" && current?.role !== "trash") return done(), act("trash", [selected.id]);
    if (k === "u") return done(), act(selected.unread ? "read" : "unread", [selected.id]);
    if (k === "s") return done(), act(selected.flagged ? "unflag" : "flag", [selected.id]);
    if (k === "r" && reads && answer && account) return done(), compose(replyDraft(answer, account.address, false));
    if (k === "a" && reads && answer && account) return done(), compose(replyDraft(answer, account.address, true));
    if (k === "f" && reads && answer) return done(), compose(forwardDraft(answer));
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current(e);
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  const toggleCheck = (id: string) =>
    setChecked((set) => {
      const next = new Set(set);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // ---- Drawing -------------------------------------------------------------

  if (!account) {
    return accountError ? (
      <Blank icon={MailIcon} title="Mail did not load">
        <p role="alert">{accountError}</p>
        <Button className="mt-3" onClick={() => refresh(false)} size="sm" variant="outline">
          Try again
        </Button>
      </Blank>
    ) : (
      <div aria-busy="true" aria-label="Loading mail" className="flex h-full flex-col gap-3 p-4">
        {[0, 1, 2, 3, 4].map((i) => (
          <div className="flex items-center gap-3" key={i}>
            <Skeleton className="size-8 rounded-full" />
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-4 w-1/3" />
              <Skeleton className="h-3 w-2/3" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  const title = q ? "Search" : (current?.name ?? "Mail");
  const picked = items?.filter((t) => checked.has(t.id)) ?? [];
  const pickedIds = picked.map((t) => t.id);
  const allPicked = !!items?.length && picked.length === items.length;
  const role = current?.role ?? null;
  const targets = account.mailboxes.filter((box) => box.id !== current?.id && (box.role === "inbox" || box.role === "archive" || !box.role));
  const boxName = (t: ThreadSummary) => account.mailboxes.find((box) => t.mailboxIds.includes(box.id))?.name;
  const nav = {
    address: account.address,
    mailboxes: account.mailboxes,
    current: q ? null : boxId,
    onPick: pick,
    onCompose: () => compose(newDraft()),
    onNew: () => openAsk({ kind: "new" }),
    onRename: (box: Mailbox) => openAsk({ kind: "rename", box }),
    onDelete: (box: Mailbox) => openAsk({ kind: "delete", box }),
  };
  const bulk = (label: string, icon: React.ReactNode, onClick: () => void) => (
    <Tip label={label}>
      <Button aria-label={label} onClick={onClick} size="icon-sm" variant="ghost">
        {icon}
      </Button>
    </Tip>
  );

  return (
    <TooltipProvider delay={500}>
      <div className="@container relative isolate flex h-full min-h-0 w-full overflow-hidden text-foreground text-sm" ref={rootRef}>
        <aside aria-label="Mailboxes" className="hidden w-52 shrink-0 border-e bg-sidebar/60 @4xl:block">
          <FolderNav {...nav} />
        </aside>

        {drawer && (
          <>
            <div aria-hidden className="absolute inset-0 z-40 bg-black/32 @4xl:hidden" onClick={() => setDrawer(false)} />
            <div
              aria-label="Mailboxes"
              aria-modal="true"
              className="absolute inset-y-2 left-2 z-50 w-[264px] max-w-[calc(100%-3rem)] overflow-hidden rounded-2xl border bg-sidebar shadow-lg/10 @4xl:hidden"
              role="dialog"
            >
              <FolderNav {...nav} onClose={() => setDrawer(false)} />
            </div>
          </>
        )}

        <main className="relative flex min-w-0 flex-1 overflow-hidden bg-background">
          <section aria-label={`${title} conversations`} className="flex w-full min-w-0 flex-col @3xl:w-[340px] @3xl:shrink-0 @3xl:border-e @6xl:w-[380px]">
            <header className="flex shrink-0 flex-col gap-3 px-3 pt-3 pb-2">
              {picked.length > 0 ? (
                <div aria-label="Actions for the selected conversations" className="flex h-8 items-center gap-0.5" role="toolbar">
                  {bulk("Clear selection", <XIcon />, () => setChecked(new Set()))}
                  <span className="me-auto ps-1 font-medium tabular-nums">{picked.length} selected</span>
                  {role !== "archive" && role !== "drafts" && role !== "junk" && bulk("Archive", <ArchiveIcon />, () => act("archive", pickedIds))}
                  {role === "trash" ? bulk("Delete for good", <Trash2Icon />, () => act("delete", pickedIds)) : bulk("Move to Trash", <Trash2Icon />, () => act("trash", pickedIds))}
                  {role === "junk"
                    ? bulk("Not junk", <InboxIcon />, () => act("notjunk", pickedIds))
                    : role !== "drafts" && role !== "sent" && role !== "trash" && bulk("Mark as junk", <OctagonAlertIcon />, () => act("junk", pickedIds))}
                  {picked.some((t) => t.unread)
                    ? bulk("Mark as read", <MailOpenIcon />, () => act("read", pickedIds))
                    : bulk("Mark as unread", <MailIcon />, () => act("unread", pickedIds))}
                  {role !== "drafts" && (
                    <Menu>
                      <Tip label="Move to a mailbox">
                        <MenuTrigger render={<Button aria-label="Move to a mailbox" size="icon-sm" variant="ghost" />}>
                          <FolderInputIcon />
                        </MenuTrigger>
                      </Tip>
                      <MenuPopup align="end" className="max-h-72 w-52">
                        {targets.map((box) => (
                          <MenuItem key={box.id} onClick={() => act("move", pickedIds, box.id)}>
                            <span className="truncate">{box.name}</span>
                          </MenuItem>
                        ))}
                      </MenuPopup>
                    </Menu>
                  )}
                  {bulk(allPicked ? "Select none" : "Select all", <CheckIcon />, () => setChecked(allPicked ? new Set() : new Set(items?.map((t) => t.id))))}
                </div>
              ) : (
                <div className="flex h-8 items-center gap-1.5">
                  <Button aria-label="Open mailboxes" className="@4xl:hidden" onClick={() => setDrawer(true)} size="icon-sm" variant="ghost">
                    <MenuIcon />
                  </Button>
                  <h2 className="min-w-0 truncate ps-1 font-heading font-semibold text-base">{title}</h2>
                  {items && list && <span className="text-muted-foreground text-xs tabular-nums">{list.total}</span>}
                  <div aria-label="Show" className="ms-auto flex shrink-0 rounded-lg bg-muted p-0.5" role="group">
                    {([false, true] as const).map((only) => (
                      <button
                        aria-pressed={unreadOnly === only}
                        className={cn(
                          "h-6 cursor-pointer rounded-md px-2 font-medium text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          unreadOnly === only ? "bg-background text-foreground shadow-xs/5 dark:bg-accent" : "text-muted-foreground hover:text-foreground",
                        )}
                        key={String(only)}
                        onClick={() => setUnreadOnly(only)}
                        type="button"
                      >
                        {only ? "Unread" : "All"}
                      </button>
                    ))}
                  </div>
                  <Button aria-label="Compose" className="@4xl:hidden" onClick={() => compose(newDraft())} size="icon-sm" variant="outline">
                    <PenSquareIcon />
                  </Button>
                </div>
              )}
              <label className="flex h-9 items-center gap-2 rounded-lg border bg-background px-2.5 text-muted-foreground shadow-xs/5 transition-shadow focus-within:border-ring/60 focus-within:ring-3 focus-within:ring-ring/16 sm:h-8 dark:bg-input/32">
                <SearchIcon className="size-4 shrink-0" />
                <input
                  aria-label="Search all mail"
                  className="min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground sm:text-sm"
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      setSearch("");
                      e.currentTarget.blur();
                    }
                    if ((e.key === "ArrowDown" || e.key === "Enter") && items?.[0]) {
                      e.preventDefault();
                      e.currentTarget.blur();
                      open(items[0], { reader: e.key === "Enter" || wide, focus: true });
                    }
                  }}
                  placeholder="Search all mail"
                  ref={searchRef}
                  value={search}
                />
                {search ? (
                  <button aria-label="Clear search" className="cursor-pointer rounded text-muted-foreground hover:text-foreground" onClick={() => setSearch("")} type="button">
                    <XIcon className="size-3.5" />
                  </button>
                ) : (
                  <Kbd className="pointer-coarse:hidden">/</Kbd>
                )}
              </label>
            </header>

            <div className="relative min-h-0 flex-1 overflow-y-auto px-1.5 pb-2 [scrollbar-width:thin]" ref={listEl}>
              {listError && !items ? (
                <Blank icon={MailIcon} title="This list did not load">
                  <p role="alert">{listError}</p>
                  <Button className="mt-3" onClick={() => loadList("fresh")} size="sm" variant="outline">
                    Try again
                  </Button>
                </Blank>
              ) : !items ? (
                <div aria-busy="true" aria-label="Loading conversations" className="flex flex-col gap-0.5">
                  {[0, 1, 2, 3, 4, 5].map((i) => (
                    <div className="flex items-start gap-3 py-2.5 ps-3.5 pe-3" key={i}>
                      <Skeleton className="size-8 rounded-full" />
                      <div className="flex-1 space-y-2 pt-0.5">
                        <Skeleton className="h-3.5 w-2/5" />
                        <Skeleton className="h-3.5 w-4/5" />
                        <Skeleton className="h-3.5 w-3/5" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : items.length === 0 ? (
                <Blank icon={q ? SearchIcon : MailOpenIcon} title={q ? "No matches" : unreadOnly ? "Nothing unread" : role === "inbox" ? "The inbox is empty" : "Nothing here"}>
                  {q
                    ? `No ${unreadOnly ? "unread " : ""}mail mentions "${q}". Trash and Junk are not searched.`
                    : unreadOnly
                      ? `Every conversation in ${title} has been read.`
                      : role === "inbox"
                        ? "New mail lands here."
                        : role === "drafts"
                          ? "Messages you start and do not send are kept here."
                          : "Conversations you move here will show up in this list."}
                </Blank>
              ) : (
                <>
                  <ul className="flex flex-col gap-0.5">
                    {items.map((t) => (
                      <li key={t.id}>
                        <ThreadRow
                          checked={checked.has(t.id)}
                          chip={q ? boxName(t) : undefined}
                          onCheck={() => toggleCheck(t.id)}
                          onFlag={() => act(t.flagged ? "unflag" : "flag", [t.id])}
                          onOpen={() => open(t)}
                          picking={checked.size > 0}
                          rowRef={(el) => {
                            if (el) rowRefs.current.set(t.id, el);
                            else rowRefs.current.delete(t.id);
                          }}
                          selected={t.id === cursor}
                          thread={t}
                        />
                      </li>
                    ))}
                  </ul>
                  {list?.next !== null && (
                    <div className="flex justify-center py-3">
                      <Button loading={loadingMore} onClick={() => loadList("more")} size="sm" variant="outline">
                        Load more
                      </Button>
                    </div>
                  )}
                </>
              )}
            </div>

            <footer className="hidden shrink-0 items-center gap-3 border-t px-4 py-2 text-muted-foreground text-xs @3xl:flex pointer-coarse:hidden">
              <span className="flex items-center gap-1">
                <Kbd>J</Kbd>
                <Kbd>K</Kbd>
                move
              </span>
              <span className="flex items-center gap-1">
                <Kbd>E</Kbd>
                archive
              </span>
              <span className="flex items-center gap-1">
                <Kbd>R</Kbd>
                reply
              </span>
              <span className="flex items-center gap-1">
                <Kbd>X</Kbd>
                select
              </span>
            </footer>
          </section>

          <section
            aria-label="Conversation"
            className={cn(
              "absolute inset-0 z-20 flex min-w-0 flex-col bg-background transition-transform duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] @3xl:static @3xl:z-auto @3xl:flex-1 @3xl:translate-x-0 motion-reduce:transition-none",
              readerOpen ? "translate-x-0" : "pointer-events-none translate-x-full @3xl:pointer-events-auto",
            )}
            inert={!wide && !readerOpen ? true : undefined}
          >
            {selected && (thread || threadError || readerOpen) && !(selected.draft && selected.count === 1) ? (
              <Reader
                current={current}
                error={threadError}
                mailboxes={account.mailboxes}
                me={account.address}
                onAct={(action, to) => act(action, [selected.id], to)}
                onBack={() => {
                  setReaderOpen(false);
                  focusRow(selected.id);
                }}
                onEdit={(m) => openDraft(m.id)}
                onNote={say}
                onReply={(m, how) => compose(how === "forward" ? forwardDraft(m) : replyDraft(m, account.address, how === "all"))}
                onRetry={() => loadThread(selected.id)}
                onStep={step}
                place={{ index, of: items?.length ?? 0 }}
                thread={thread?.id === selected.id ? thread : null}
              />
            ) : (
              <Blank icon={InboxIcon} title="No conversation selected">
                <span className="pointer-coarse:hidden">
                  Press <Kbd>J</Kbd> to open the next one.
                </span>
              </Blank>
            )}
          </section>

          {draft && (
            <Composer
              initial={draft.value}
              key={draft.key}
              limits={account.limits}
              onClose={(note) => {
                setDraft(null);
                if (note) say(note);
                refresh(true);
              }}
              onSent={() => {
                setDraft(null);
                say("Message sent");
                refresh(true);
              }}
            />
          )}

          <div aria-live="polite" className="pointer-events-none absolute inset-x-0 bottom-4 z-50 flex justify-center px-4 @3xl:right-auto @3xl:bottom-12 @3xl:w-[340px] @6xl:w-[380px]">
            {toast && (
              <div
                className={cn("pointer-events-auto flex min-h-10 max-w-full items-center gap-3 rounded-full border bg-popover py-1.5 ps-4 pe-1.5 shadow-lg/10", toast.bad && "border-destructive/40")}
                key={toast.key}
                role={toast.bad ? "alert" : "status"}
              >
                <span className="min-w-0 text-pretty text-sm">{toast.text}</span>
                {toast.undo ? (
                  <Button className="rounded-full" onClick={() => toast.undo && undo(toast.undo)} size="xs" variant="secondary">
                    Undo
                  </Button>
                ) : toast.link ? (
                  <Button className="rounded-full" onClick={() => toast.link && navigate(toast.link.url)} size="xs" variant="secondary">
                    {toast.link.label}
                  </Button>
                ) : (
                  <span className="w-1" />
                )}
              </div>
            )}
          </div>
        </main>

        <Dialog onOpenChange={(isOpen) => !isOpen && !askBusy && setAsk(null)} open={ask !== null}>
          <DialogPopup className="sm:max-w-sm">
            <form
              className="contents"
              onSubmit={(e) => {
                e.preventDefault();
                submitAsk();
              }}
            >
              <DialogHeader>
                <DialogTitle>
                  {ask?.kind === "new" && "New mailbox"}
                  {ask?.kind === "rename" && `Rename ${ask.box.name}`}
                  {ask?.kind === "delete" && `Delete ${ask.box.name}?`}
                  {ask?.kind === "purge" && (ask.ids.length === 1 ? "Delete this conversation for good?" : `Delete ${ask.ids.length} conversations for good?`)}
                </DialogTitle>
                <DialogDescription>
                  {ask?.kind === "new" && "A mailbox is a place to file conversations."}
                  {ask?.kind === "rename" && "The conversations in it stay where they are."}
                  {ask?.kind === "delete" && "The mailbox is removed. The conversations in it move to Trash."}
                  {ask?.kind === "purge" && "This cannot be undone."}
                </DialogDescription>
              </DialogHeader>
              {(ask?.kind === "new" || ask?.kind === "rename") && (
                <DialogPanel>
                  <Input aria-label="Mailbox name" autoFocus maxLength={100} onChange={(e) => setAskName(e.target.value)} placeholder="Name" value={askName} />
                </DialogPanel>
              )}
              {askError && (
                <p className="px-6 pb-3 text-destructive-foreground text-sm" role="alert">
                  {askError}
                </p>
              )}
              <DialogFooter>
                <Button disabled={askBusy} onClick={() => setAsk(null)} variant="ghost">
                  Cancel
                </Button>
                <Button
                  disabled={(ask?.kind === "new" || ask?.kind === "rename") && !askName.trim()}
                  loading={askBusy}
                  type="submit"
                  variant={ask?.kind === "delete" || ask?.kind === "purge" ? "destructive" : "default"}
                >
                  {ask?.kind === "new" && "Create"}
                  {ask?.kind === "rename" && "Rename"}
                  {(ask?.kind === "delete" || ask?.kind === "purge") && "Delete"}
                </Button>
              </DialogFooter>
            </form>
          </DialogPopup>
        </Dialog>
      </div>
    </TooltipProvider>
  );
}
