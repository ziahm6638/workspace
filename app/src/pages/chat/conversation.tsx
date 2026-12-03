// One conversation: its header, its messages and the box to write in. Adapted from
// the devl "Team Chat" screen (https://devl.dev/screens/team-chat, MIT). The demo
// data, threads panel, pins, search and saved items are removed; messages come from
// the chat server, and replies, edits, deletes, files and read state are added.

import {
  ArrowLeftIcon,
  BoldIcon,
  CodeIcon,
  CornerUpLeftIcon,
  DownloadIcon,
  FileTextIcon,
  HashIcon,
  ItalicIcon,
  LockIcon,
  PaperclipIcon,
  PencilIcon,
  SendHorizontalIcon,
  SmilePlusIcon,
  Trash2Icon,
  UsersIcon,
  VideoIcon,
  XIcon,
} from "lucide-react";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverPopup, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { api, ApiError, type RoomRow } from "./api";
import { Body, dayKey, dayLabel, fileSize, PersonAvatar, timeOf } from "./parts";
import { type Chat, type MessageRow, type Reaction, type Row, rowsOf } from "./use-chat";

const emojiChoices = ["👍", "❤️", "😂", "🎉", "👀", "🙏", "✅", "😮"];
const quickEmoji = ["👍", "✅", "👀"];
const say = (error: unknown) => (error instanceof ApiError ? error.message : "Something went wrong.");
const tool =
  "flex size-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";

function Reactions({ reactions, onToggle }: { reactions: Reaction[]; onToggle: (reaction: Reaction) => void }) {
  if (!reactions.length) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1">
      {reactions.map((r) => (
        <button
          aria-label={`${r.key} ${r.names.length}: ${r.names.join(", ")}`}
          aria-pressed={r.mine !== null}
          className={cn(
            "flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
            r.mine ? "border-info/40 bg-info/10 text-info-foreground" : "bg-background hover:border-foreground/20 dark:bg-input/32",
          )}
          key={r.key}
          onClick={() => onToggle(r)}
          title={r.names.join(", ")}
          type="button"
        >
          <span className="text-[13px] leading-none">{r.key}</span>
          <span className="font-medium tabular-nums">{r.names.length}</span>
        </button>
      ))}
    </div>
  );
}

function EmojiPicker({ onPick }: { onPick: (emoji: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger aria-label="Add a reaction" className={cn(tool, "data-popup-open:bg-accent")}>
        <SmilePlusIcon className="size-4" />
      </PopoverTrigger>
      <PopoverPopup align="end" className="p-0" side="top" sideOffset={6}>
        <div className="grid grid-cols-4 gap-0.5 p-1">
          {emojiChoices.map((emoji) => (
            <button
              aria-label={`React with ${emoji}`}
              className="flex size-9 cursor-pointer items-center justify-center rounded-lg text-lg outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
              key={emoji}
              onClick={() => {
                onPick(emoji);
                setOpen(false);
              }}
              type="button"
            >
              {emoji}
            </button>
          ))}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function Attachment({ file }: { file: NonNullable<MessageRow["item"]["file"]> }) {
  if (file.thumb) {
    return (
      <a className="mt-1 inline-block max-w-full rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring" href={file.src} rel="noreferrer" target="_blank">
        <img
          alt={file.name}
          className="max-h-80 w-auto max-w-full rounded-lg border bg-muted object-contain sm:max-w-sm"
          height={file.h}
          loading="lazy"
          src={file.thumb}
          width={file.w}
        />
      </a>
    );
  }
  return (
    <a
      className="mt-1 flex w-full max-w-sm items-center gap-3 rounded-xl border bg-card p-2.5 shadow-xs/5 outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring"
      download={file.name}
      href={`${file.src}&download=1`}
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
        <FileTextIcon className="size-5" />
      </span>
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate font-medium">{file.name}</span>
        <span className="mt-0.5 block text-muted-foreground text-xs tabular-nums">{fileSize(file.size) || "File"}</span>
      </span>
      <DownloadIcon aria-label="Download" className="size-4 shrink-0 text-muted-foreground" />
    </a>
  );
}

function Message({
  row,
  grouped,
  mine,
  open,
  quoted,
  onOpen,
  onReact,
  onToggle,
  onReply,
  onEdit,
  onDelete,
  onJump,
}: {
  row: MessageRow;
  grouped: boolean;
  mine: boolean;
  /** Shows the actions without a pointer hovering, for touch screens. */
  open: boolean;
  /** The parent as it is now, when it is loaded; otherwise the copy the server sent along. */
  quoted: { senderName: string; text: string } | null;
  onOpen: () => void;
  onReact: (emoji: string) => void;
  onToggle: (reaction: Reaction) => void;
  onReply: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onJump: () => void;
}) {
  const { item } = row;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a tap only reveals the buttons, which are reachable by keyboard on their own
    <div
      className={cn(
        "group/msg relative flex gap-3 rounded-xl px-3 transition-colors hover:bg-accent/50 focus-within:bg-accent/50",
        grouped ? "py-0.5" : "mt-1.5 pt-2 pb-1",
        open && "bg-accent/50",
      )}
      data-msg={row.id}
      onClick={onOpen}
    >
      <div className="w-9 shrink-0">
        {grouped ? (
          <span className="block pt-0.5 text-right text-[10px] text-muted-foreground tabular-nums leading-5 opacity-0 group-hover/msg:opacity-100">
            {timeOf(item.ts).replace(/\s?[AP]M$/i, "")}
          </span>
        ) : (
          <PersonAvatar id={item.sender} name={item.senderName} />
        )}
      </div>
      <div className="min-w-0 flex-1">
        {!grouped && (
          <div className="flex items-baseline gap-2">
            <span className="min-w-0 truncate font-semibold">{item.senderName}</span>
            <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{timeOf(item.ts)}</span>
          </div>
        )}
        {item.replyTo && (
          <button
            className="mt-0.5 mb-0.5 flex max-w-full cursor-pointer items-center gap-1.5 border-s-2 border-s-border ps-2 text-left text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            onClick={(e) => {
              e.stopPropagation();
              onJump();
            }}
            type="button"
          >
            <CornerUpLeftIcon className="size-3 shrink-0" />
            {quoted ? (
              <span className="min-w-0 truncate">
                <span className="font-medium text-foreground">{quoted.senderName}</span> {quoted.text}
              </span>
            ) : (
              <span>A message that is no longer available</span>
            )}
          </button>
        )}
        {row.html && <Body className={item.emote ? "italic" : undefined} html={row.html} />}
        {item.file && <Attachment file={item.file} />}
        {row.edited && <span className="text-[11px] text-muted-foreground">Edited</span>}
        <Reactions onToggle={onToggle} reactions={row.reactions} />
      </div>

      {/* biome-ignore lint/a11y/noStaticElementInteractions: keeps a tap on a button from toggling the row */}
      <div
        className={cn(
          "absolute -top-7 right-3 z-10 flex items-center gap-0.5 rounded-lg border bg-popover p-0.5 shadow-xs/5 transition-opacity duration-100",
          "pointer-events-none opacity-0 group-hover/msg:pointer-events-auto group-hover/msg:opacity-100 group-focus-within/msg:pointer-events-auto group-focus-within/msg:opacity-100",
          open && "pointer-events-auto opacity-100",
        )}
        onClick={(e) => e.stopPropagation()}
      >
        {quickEmoji.map((emoji) => (
          <button aria-label={`React with ${emoji}`} className={cn(tool, "text-sm")} key={emoji} onClick={() => onReact(emoji)} type="button">
            {emoji}
          </button>
        ))}
        <EmojiPicker onPick={onReact} />
        <span className="mx-0.5 h-4 w-px bg-border" />
        <button aria-label="Reply" className={tool} onClick={onReply} title="Reply" type="button">
          <CornerUpLeftIcon className="size-4" />
        </button>
        {mine && !item.file && (
          <button aria-label="Edit" className={tool} onClick={onEdit} title="Edit" type="button">
            <PencilIcon className="size-4" />
          </button>
        )}
        {mine && (
          <button aria-label="Delete" className={tool} onClick={onDelete} title="Delete" type="button">
            <Trash2Icon className="size-4" />
          </button>
        )}
      </div>
    </div>
  );
}

/** The size of a picture in pixels, so the page can hold its place before it loads. */
async function pixelsOf(file: File): Promise<{ w: number; h: number } | undefined> {
  if (!file.type.startsWith("image/")) return undefined;
  try {
    const bitmap = await createImageBitmap(file);
    const size = { w: bitmap.width, h: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return undefined;
  }
}

function Composer({
  room,
  chat,
  maxUpload,
  replyTo,
  editing,
  onClear,
  onSent,
}: {
  room: RoomRow;
  chat: Chat;
  maxUpload: number;
  replyTo: MessageRow | null;
  editing: MessageRow | null;
  onClear: () => void;
  onSent: () => void;
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const typingSent = useRef(0);
  const canSend = !!value.trim() && !busy;

  // Editing puts the message's text in the box; leaving edit mode empties it again.
  const editingId = editing?.id;
  const editingText = editing?.text;
  useEffect(() => {
    setValue(editingId ? (editingText ?? "") : "");
    setError(null);
    if (editingId) ref.current?.focus();
  }, [editingId, editingText]);
  const replyId = replyTo?.id;
  useEffect(() => {
    if (replyId) ref.current?.focus();
  }, [replyId]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [value]);

  const typing = (on: boolean) => {
    if (on && Date.now() - typingSent.current < 4000) return;
    if (!on && !typingSent.current) return;
    typingSent.current = on ? Date.now() : 0;
    api.typing(room.id, on).catch(() => {});
  };
  // Stop the "is typing" line when the person moves to another conversation.
  const roomId = room.id;
  useEffect(
    () => () => {
      if (typingSent.current) api.typing(roomId, false).catch(() => {});
    },
    [roomId],
  );

  const wrap = (mark: string) => {
    const el = ref.current;
    if (!el) return;
    const [start, end] = [el.selectionStart, el.selectionEnd];
    setValue(value.slice(0, start) + mark + value.slice(start, end) + mark + value.slice(end));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + mark.length, end + mark.length);
    });
  };

  const send = async () => {
    const text = value.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { item } = editing ? await api.edit(room.id, editing.id, text) : await api.send(room.id, text, replyTo?.id);
      chat.local(room.id, item);
      typing(false);
      setValue("");
      onClear();
      if (!editing) onSent();
    } catch (problem) {
      setError(say(problem));
    }
    setBusy(false);
    ref.current?.focus();
  };

  const upload = async (file: File) => {
    if (file.size > maxUpload) {
      setError(`${file.name} is too large. Files can be at most ${Math.floor(maxUpload / 1024 / 1024)} MB.`);
      return;
    }
    setUploading(file.name);
    setError(null);
    try {
      const { item } = await api.upload(room.id, file, await pixelsOf(file), replyTo?.id);
      chat.local(room.id, item);
      onClear();
      onSent();
    } catch (problem) {
      setError(say(problem));
    }
    setUploading(null);
  };

  const banner = editing ? { label: "Editing your message", text: editing.text } : replyTo ? { label: `Replying to ${replyTo.item.senderName}`, text: replyTo.text || replyTo.item.file?.name || "" } : null;
  const placeholder = room.kind === "dm" ? `Message ${room.name}` : `Message #${room.name}`;

  return (
    <div>
      {error && (
        <p className="mb-1.5 px-1 text-destructive-foreground text-xs" role="alert">
          {error}
        </p>
      )}
      <div className="rounded-2xl border bg-card shadow-xs/5 transition-shadow focus-within:border-ring/60 focus-within:ring-3 focus-within:ring-ring/16">
        {banner && (
          <div className="flex items-center gap-2 border-b px-3 py-1.5 text-xs">
            {editing ? <PencilIcon className="size-3.5 shrink-0 text-muted-foreground" /> : <CornerUpLeftIcon className="size-3.5 shrink-0 text-muted-foreground" />}
            <span className="min-w-0 flex-1 truncate">
              <span className="font-medium">{banner.label}</span> <span className="text-muted-foreground">{banner.text}</span>
            </span>
            <button aria-label={editing ? "Stop editing" : "Cancel reply"} className={cn(tool, "size-6")} onClick={onClear} type="button">
              <XIcon className="size-3.5" />
            </button>
          </div>
        )}
        <textarea
          aria-label={placeholder}
          className="block w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-base leading-6 outline-none placeholder:text-muted-foreground/70 sm:text-sm"
          onChange={(e) => {
            setValue(e.target.value);
            if (!editing) typing(!!e.target.value.trim());
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            } else if (e.key === "Escape" && (editing || replyTo)) {
              e.preventDefault();
              onClear();
            } else if ((e.metaKey || e.ctrlKey) && ["b", "i", "e"].includes(e.key.toLowerCase())) {
              e.preventDefault();
              wrap(e.key.toLowerCase() === "b" ? "**" : e.key.toLowerCase() === "i" ? "_" : "`");
            }
          }}
          placeholder={placeholder}
          ref={ref}
          rows={1}
          value={value}
        />
        {uploading && (
          <div className="flex items-center gap-2 px-3.5 pb-1 text-muted-foreground text-xs" role="status">
            <Spinner className="size-3.5" />
            <span className="min-w-0 truncate">Sending {uploading}</span>
          </div>
        )}
        <div className="flex items-center gap-0.5 px-2 pb-2">
          <button aria-label="Bold" className={tool} onClick={() => wrap("**")} title="Bold" type="button">
            <BoldIcon className="size-4" />
          </button>
          <button aria-label="Italic" className={tool} onClick={() => wrap("_")} title="Italic" type="button">
            <ItalicIcon className="size-4" />
          </button>
          <button aria-label="Code" className={tool} onClick={() => wrap("`")} title="Code" type="button">
            <CodeIcon className="size-4" />
          </button>
          {!editing && (
            <>
              <span className="mx-1 h-4 w-px bg-border" />
              <input
                aria-hidden
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) upload(file);
                }}
                ref={fileInput}
                tabIndex={-1}
                type="file"
              />
              <button aria-label="Send a file" className={tool} disabled={uploading !== null} onClick={() => fileInput.current?.click()} title="Send a file" type="button">
                <PaperclipIcon className="size-4" />
              </button>
            </>
          )}
          <div className="ms-auto flex items-center gap-2">
            <span className="hidden text-muted-foreground text-xs @xl/chat:inline">Enter to send, Shift and Enter for a new line</span>
            <Button aria-label={editing ? "Save" : "Send"} disabled={!canSend} loading={busy} onClick={send} size="icon-sm" variant={canSend ? "default" : "ghost"}>
              <SendHorizontalIcon />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function typingLine(names: string[]) {
  if (names.length === 0) return null;
  if (names.length === 1) return `${names[0]} is typing`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing`;
  return "Several people are typing";
}

export function Conversation({
  room,
  chat,
  maxUpload,
  onBack,
  onDetails,
  focusEvent,
}: {
  room: RoomRow;
  chat: Chat;
  maxUpload: number;
  onBack: () => void;
  onDetails: () => void;
  /** A message to scroll to, from a link. Older pages are read until it turns up, within reason. */
  focusEvent?: string;
}) {
  const me = chat.me?.id ?? "";
  const timeline = chat.timelines[room.id];
  const rows = useMemo(() => rowsOf(timeline?.items ?? [], me), [timeline?.items, me]);
  const byId = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const anchor = useRef<{ first: string | undefined; height: number }>({ first: undefined, height: 0 });
  const readSent = useRef<string | null>(null);

  const { load, seen } = chat;
  const loaded = timeline?.prev !== undefined;
  const hasTimeline = !!timeline;
  useEffect(() => {
    // Also runs again when the loaded messages were dropped after a gap in the live updates.
    if (!hasTimeline || !loaded) load(room.id);
  }, [room.id, hasTimeline, loaded, load]);

  // Keep the view at the bottom as messages arrive, and in place when older ones are put in front.
  const firstId = rows[0]?.id;
  const lastId = rows[rows.length - 1]?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the rows change
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (anchor.current.first && firstId !== anchor.current.first && !stick.current) el.scrollTop += el.scrollHeight - anchor.current.height;
    else if (stick.current) el.scrollTop = el.scrollHeight;
    anchor.current = { first: firstId, height: el.scrollHeight };
  }, [firstId, lastId, rows]);

  const older = useCallback(() => {
    const el = scroller.current;
    if (el && el.scrollTop < 160) load(room.id, true);
  }, [load, room.id]);
  // A first page shorter than the window cannot be scrolled, so ask for more straight away.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after each page
  useEffect(() => {
    const el = scroller.current;
    if (el && timeline?.prev && !timeline.loading && el.scrollHeight <= el.clientHeight + 160) load(room.id, true);
  }, [timeline?.prev, timeline?.loading, rows.length]);

  // Tell the server how far this person has read, once they can actually see the latest message.
  const lastItemId = timeline?.items.at(-1)?.id;
  const markRead = useCallback(() => {
    if (!lastItemId || !loaded || document.visibilityState !== "visible" || !stick.current || readSent.current === lastItemId) return;
    readSent.current = lastItemId;
    seen(room.id);
    api.read(room.id, lastItemId).catch(() => {
      readSent.current = null;
    });
  }, [lastItemId, loaded, room.id, seen]);
  useEffect(() => {
    markRead();
    document.addEventListener("visibilitychange", markRead);
    return () => document.removeEventListener("visibilitychange", markRead);
  }, [markRead]);

  const act = async (work: () => Promise<{ item: Parameters<Chat["local"]>[1] }>) => {
    setProblem(null);
    try {
      chat.local(room.id, (await work()).item);
    } catch (error) {
      setProblem(say(error));
    }
  };
  const react = (row: MessageRow, emoji: string) => {
    const mine = row.reactions.find((r) => r.key === emoji)?.mine;
    act(() => (mine ? api.remove(room.id, mine) : api.react(room.id, row.id, emoji)));
  };
  const jump = (id: string) => {
    const el = scroller.current?.querySelector<HTMLElement>(`[data-msg="${CSS.escape(id)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    setFlash(id);
    setTimeout(() => setFlash((now) => (now === id ? null : now)), 1600);
  };

  const [wanted, setWanted] = useState(focusEvent);
  useEffect(() => setWanted(focusEvent), [focusEvent]);
  const pagesTried = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: looks again after each page of older messages.
  useEffect(() => {
    if (!wanted || !loaded || timeline?.loading) return;
    if (byId.has(wanted)) {
      setWanted(undefined);
      stick.current = false;
      requestAnimationFrame(() => jump(wanted));
    } else if (timeline?.prev && pagesTried.current < 8) {
      pagesTried.current++;
      load(room.id, true);
    } else {
      setWanted(undefined);
      setProblem("That message is too far back to show here, or was deleted.");
    }
  }, [wanted, loaded, byId, timeline?.prev, timeline?.loading]);

  // Makes a meeting room named after this conversation and posts its link here.
  const [calling, setCalling] = useState(false);
  const startMeeting = async () => {
    setCalling(true);
    setProblem(null);
    try {
      const res = await fetch("/api/meet", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: room.name.slice(0, 120) }) });
      const made = (await res.json().catch(() => null)) as { code?: string; error?: string } | null;
      if (!res.ok || !made?.code) throw new ApiError(made?.error ?? "The meeting could not be made.", res.status);
      const sent = await api.send(room.id, `I started a meeting. Join here: ${location.origin}/join/${made.code}`);
      chat.local(room.id, sent.item);
    } catch (error) {
      setProblem(say(error));
    }
    setCalling(false);
  };

  // "Seen by" under the last message, when it is this person's own.
  const seenBy = useMemo(() => {
    const last = [...rows].reverse().find((row): row is MessageRow => row.type === "message");
    if (!last || last.item.sender !== me || !timeline) return null;
    const order = new Map(timeline.items.map((item, index) => [item.id, index]));
    const at = order.get(last.id) ?? 0;
    const names = (chat.readers[room.id] ?? []).filter((reader) => (order.get(reader.eventId) ?? -1) >= at).map((reader) => reader.name);
    return names.length ? { id: last.id, names } : null;
  }, [rows, timeline, chat.readers, room.id, me]);

  const replyRow = replyTo ? byId.get(replyTo) : undefined;
  const editRow = editing ? byId.get(editing) : undefined;
  const typing = typingLine(chat.typing[room.id] ?? []);
  const title = room.kind === "dm" ? room.name : `#${room.name}`;

  return (
    <section aria-label={title} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex h-13 shrink-0 items-center gap-2 border-b px-3 @2xl/chat:px-4">
        <Button aria-label="Back to conversations" className="@2xl/chat:hidden" onClick={onBack} size="icon-sm" variant="ghost">
          <ArrowLeftIcon />
        </Button>
        {room.with ? (
          <PersonAvatar id={room.with.id} name={room.with.name} size="size-6" />
        ) : room.private ? (
          <LockIcon className="size-4 shrink-0 text-muted-foreground" />
        ) : (
          <HashIcon className="size-4 shrink-0 text-muted-foreground" />
        )}
        <div className="flex min-w-0 flex-1 items-baseline gap-2">
          <h2 className="truncate font-semibold">{room.name}</h2>
          <span className="hidden min-w-0 truncate text-muted-foreground text-xs @lg/chat:block">{room.with ? `@${room.with.handle}` : room.topic}</span>
        </div>
        <Button aria-label="Start a meeting and post its link here" loading={calling} onClick={startMeeting} size="sm" title="Start a meeting and post its link here" variant="outline">
          <VideoIcon />
          <span className="hidden @xl/chat:inline">Meet</span>
        </Button>
        <Button aria-label={room.kind === "dm" ? "Conversation details" : `${room.members} members, channel details`} onClick={onDetails} size="sm" variant="outline">
          <UsersIcon />
          <span className="tabular-nums">{room.members}</span>
        </Button>
      </header>

      <div
        className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:thin]"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          if (stick.current) markRead();
          older();
        }}
        ref={scroller}
      >
        <div className="flex min-h-full flex-col justify-end px-1 pt-4 pb-2 @lg/chat:px-2">
          {timeline?.error && !loaded ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 py-10 text-center" role="alert">
              <p className="text-muted-foreground">{timeline.error}</p>
              <Button onClick={() => load(room.id)} size="sm" variant="outline">
                Try again
              </Button>
            </div>
          ) : !loaded ? (
            <div className="flex flex-1 items-center justify-center py-10 text-muted-foreground">
              <Spinner />
            </div>
          ) : (
            <>
              {timeline?.error && (
                <div className="flex items-center justify-center gap-3 py-2 text-xs" role="alert">
                  <span className="text-muted-foreground">Older messages did not load. {timeline.error}</span>
                  <Button onClick={() => load(room.id, true)} size="xs" variant="outline">
                    Try again
                  </Button>
                </div>
              )}
              {timeline?.loading && (
                <div className="flex justify-center py-2 text-muted-foreground">
                  <Spinner className="size-4" />
                </div>
              )}
              {timeline?.prev === null && (
                <div className="mb-2 px-3">
                  <span className="flex size-10 items-center justify-center rounded-xl border bg-card text-muted-foreground shadow-xs/5">
                    {room.with ? <PersonAvatar id={room.with.id} name={room.with.name} size="size-10" /> : room.private ? <LockIcon className="size-5" /> : <HashIcon className="size-5" />}
                  </span>
                  <h3 className="mt-3 font-heading font-semibold text-base">{room.kind === "dm" ? room.name : `This is the start of #${room.name}`}</h3>
                  <p className="mt-0.5 text-pretty text-muted-foreground text-xs">
                    {room.kind === "dm"
                      ? `This is the start of your direct messages with ${room.name}.`
                      : room.topic || (room.private ? "Only people who are invited can read this channel." : "Anyone on this server can find and join this channel.")}
                  </p>
                </div>
              )}
              {rows.map((row, i) => {
                const prev = rows[i - 1];
                const ts = row.type === "message" ? row.item.ts : row.ts;
                const prevTs = prev ? (prev.type === "message" ? prev.item.ts : prev.ts) : 0;
                const newDay = !prev || dayKey(prevTs) !== dayKey(ts);
                return (
                  <Fragment key={row.id}>
                    {newDay && (
                      <>
                        <div aria-hidden className="mx-3 mt-4 h-px bg-border" />
                        <div className="pointer-events-none sticky top-2 z-10 -mt-[11px] mb-2 flex justify-center">
                          <span className="h-[22px] rounded-full border bg-background px-2.5 font-medium text-muted-foreground text-xs leading-5">{dayLabel(ts)}</span>
                        </div>
                      </>
                    )}
                    {row.type === "notice" ? (
                      <p className="px-3 py-1 text-center text-muted-foreground text-xs [overflow-wrap:anywhere]">{row.text}</p>
                    ) : (
                      <div className={cn("rounded-xl transition-colors duration-500", flash === row.id && "bg-warning/16")}>
                        <Message
                          grouped={!newDay && prev?.type === "message" && prev.item.sender === row.item.sender && !row.item.replyTo && ts - prevTs < 5 * 60_000}
                          mine={row.item.sender === me}
                          onDelete={() => setDeleting(row.id)}
                          onEdit={() => {
                            setReplyTo(null);
                            setEditing(row.id);
                          }}
                          onJump={() => row.item.replyTo && jump(row.item.replyTo)}
                          onOpen={() => setOpened((now) => (now === row.id ? null : row.id))}
                          onReact={(emoji) => react(row, emoji)}
                          onReply={() => {
                            setEditing(null);
                            setReplyTo(row.id);
                          }}
                          onToggle={(reaction) => react(row, reaction.key)}
                          open={opened === row.id}
                          quoted={quotedOf(row, byId)}
                          row={row}
                        />
                        {seenBy?.id === row.id && <p className="px-3 pb-1 text-right text-[11px] text-muted-foreground">Seen by {seenBy.names.join(", ")}</p>}
                      </div>
                    )}
                  </Fragment>
                );
              })}
              {rows.length === 0 && timeline?.prev !== null && <p className="py-10 text-center text-muted-foreground">No messages yet.</p>}
            </>
          )}
        </div>
      </div>

      <div className="shrink-0 px-3 pb-3 @lg/chat:px-4">
        <div aria-live="polite" className="flex h-6 items-center gap-2 px-1 text-xs">
          {problem ? <span className="text-destructive-foreground">{problem}</span> : typing && <span className="truncate text-muted-foreground">{typing}</span>}
        </div>
        <Composer
          chat={chat}
          editing={editRow?.type === "message" ? editRow : null}
          maxUpload={maxUpload}
          onClear={() => {
            setReplyTo(null);
            setEditing(null);
          }}
          onSent={() => {
            stick.current = true;
          }}
          replyTo={replyRow?.type === "message" ? replyRow : null}
          room={room}
        />
      </div>

      <Dialog onOpenChange={(open) => !open && setDeleting(null)} open={deleting !== null}>
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Delete this message</DialogTitle>
            <DialogDescription>It is removed for everyone in the conversation and cannot be brought back.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button onClick={() => setDeleting(null)} variant="outline">
              Keep it
            </Button>
            <Button
              onClick={() => {
                const id = deleting;
                setDeleting(null);
                if (id) act(() => api.remove(room.id, id));
              }}
              variant="destructive"
            >
              Delete
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </section>
  );
}

function quotedOf(row: MessageRow, byId: Map<string, Row>) {
  const parent = row.item.replyTo ? byId.get(row.item.replyTo) : undefined;
  if (parent?.type === "message") return { senderName: parent.item.senderName, text: parent.text || parent.item.file?.name || "" };
  return row.item.reply ?? null;
}
