// Turns Matrix events into the small records the chat page draws.

import { plainToHtml, sanitise, stripTags } from "./format.ts";

export interface MatrixEvent {
  type: string;
  event_id?: string;
  sender?: string;
  state_key?: string;
  origin_server_ts?: number;
  redacts?: string;
  content?: Record<string, unknown>;
  unsigned?: { prev_content?: Record<string, unknown>; redacted_because?: unknown };
}

export interface FileInfo {
  name: string;
  size: number | null;
  mime: string;
  /** Path on this server that returns the file. */
  src: string;
  /** For images: a path that returns a smaller copy, and the size of the original in pixels. */
  thumb?: string;
  w?: number;
  h?: number;
}

export interface QuotedParent {
  id: string;
  senderName: string;
  text: string;
}

export type Item =
  | {
      kind: "message";
      id: string;
      ts: number;
      sender: string;
      senderName: string;
      /** What was typed, used to fill the box when editing. */
      text: string;
      html: string;
      emote?: true;
      file?: FileInfo;
      replyTo?: string;
      reply?: QuotedParent;
    }
  | { kind: "edit"; id: string; ts: number; sender: string; target: string; text: string; html: string }
  | { kind: "reaction"; id: string; ts: number; sender: string; senderName: string; target: string; key: string }
  | { kind: "redaction"; id: string; ts: number; target: string }
  | { kind: "notice"; id: string; ts: number; text: string };

// Display names seen in member events, kept so every reply can name people without another call.
const names = new Map<string, string>();
export const localpart = (userId: string) => userId.slice(1).split(":")[0] || userId;
export const nameOf = (userId: string) => names.get(userId) ?? localpart(userId);

/** Remembers the display name in a member event. An empty name falls back to the handle. */
export function learnName(event: MatrixEvent) {
  if (event.type !== "m.room.member" || !event.state_key) return;
  const name = event.content?.displayname;
  if (typeof name === "string" && name.trim()) {
    if (names.size > 20_000) names.clear();
    names.set(event.state_key, name.trim().slice(0, 80));
  } else if (event.content?.membership === "join") names.delete(event.state_key);
}
export function setName(userId: string, name: string) {
  names.set(userId, name);
}

const str = (value: unknown) => (typeof value === "string" ? value : "");
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined);

/** Image types the browser may show in the page. Everything else is offered as a download. */
export const INLINE_IMAGES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);

const MXC = /^mxc:\/\/([A-Za-z0-9.:-]{1,255})\/([A-Za-z0-9_-]{1,255})$/;

function fileOf(content: Record<string, unknown>): FileInfo | undefined {
  const mxc = MXC.exec(str(content.url));
  if (!mxc) return undefined;
  const info = (content.info ?? {}) as Record<string, unknown>;
  const name = (str(content.filename) || str(content.body) || "file").slice(0, 200);
  const mime = str(info.mimetype).toLowerCase() || "application/octet-stream";
  const src = `/api/chat/media/${encodeURIComponent(mxc[1]!)}/${mxc[2]}?name=${encodeURIComponent(name)}`;
  const file: FileInfo = { name, size: num(info.size) ?? null, mime, src };
  if (content.msgtype === "m.image" && INLINE_IMAGES.has(mime)) {
    file.thumb = `${src}&thumb=1`;
    file.w = num(info.w);
    file.h = num(info.h);
  }
  return file;
}

/** The body without the quoted parent that older clients put in front of a reply. */
function ownText(body: string, isReply: boolean) {
  if (!isReply || !body.startsWith("> ")) return body;
  const lines = body.split("\n");
  let i = 0;
  while (i < lines.length && lines[i]!.startsWith(">")) i++;
  if (lines[i] === "") i++;
  return lines.slice(i).join("\n");
}

function textAndHtml(content: Record<string, unknown>, isReply: boolean) {
  const text = ownText(str(content.body), isReply).slice(0, 40_000);
  const formatted = content.format === "org.matrix.custom.html" ? str(content.formatted_body) : "";
  return { text, html: formatted ? sanitise(formatted) : plainToHtml(text) };
}

/** One line for the room list. */
export function preview(item: Item): string | null {
  if (item.kind !== "message") return null;
  if (item.file) return item.file.thumb ? "Sent an image" : `Sent a file: ${item.file.name}`;
  return item.text.replace(/\s+/g, " ").trim().slice(0, 140);
}

function memberNotice(event: MatrixEvent): string | null {
  const who = event.state_key!;
  const by = event.sender ?? who;
  const now = event.content?.membership;
  const before = event.unsigned?.prev_content?.membership;
  if (now === before) return null; // a new display name or picture
  if (now === "join") return `${nameOf(who)} joined`;
  if (now === "invite") return `${nameOf(by)} invited ${nameOf(who)}`;
  if (now === "leave") {
    if (by !== who) return before === "invite" ? `${nameOf(by)} withdrew the invite for ${nameOf(who)}` : `${nameOf(by)} removed ${nameOf(who)}`;
    return before === "invite" ? `${nameOf(who)} declined the invite` : `${nameOf(who)} left`;
  }
  if (now === "ban") return `${nameOf(by)} banned ${nameOf(who)}`;
  return null;
}

/** The record for one event, or null when the page has nothing to show for it. */
export function shape(event: MatrixEvent): Item | null {
  const id = event.event_id;
  const sender = event.sender;
  if (!id || !sender) return null;
  const ts = event.origin_server_ts ?? 0;
  const content = event.content ?? {};
  const notice = (text: string): Item => ({ kind: "notice", id, ts, text: text.slice(0, 300) });

  switch (event.type) {
    case "m.room.message": {
      if (event.unsigned?.redacted_because || !content.msgtype) return null;
      const relates = (content["m.relates_to"] ?? {}) as Record<string, unknown>;
      if (relates.rel_type === "m.replace" && typeof relates.event_id === "string") {
        const next = (content["m.new_content"] ?? {}) as Record<string, unknown>;
        return { kind: "edit", id, ts, sender, target: relates.event_id, ...textAndHtml(next, false) };
      }
      const replyTo = str((relates["m.in_reply_to"] as Record<string, unknown> | undefined)?.event_id) || undefined;
      const file = content.msgtype === "m.text" || content.msgtype === "m.emote" || content.msgtype === "m.notice" ? undefined : fileOf(content);
      const item: Item = { kind: "message", id, ts, sender, senderName: nameOf(sender), ...textAndHtml(content, !!replyTo) };
      if (file) {
        item.file = file;
        // A file's body is its name unless a caption was given.
        if (!str(content.filename) || content.filename === content.body) item.html = item.text = "";
      }
      if (content.msgtype === "m.emote") item.emote = true;
      if (replyTo) item.replyTo = replyTo;
      return item;
    }
    case "m.reaction": {
      const relates = (content["m.relates_to"] ?? {}) as Record<string, unknown>;
      const key = str(relates.key);
      if (relates.rel_type !== "m.annotation" || typeof relates.event_id !== "string" || !key || key.length > 40) return null;
      return { kind: "reaction", id, ts, sender, senderName: nameOf(sender), target: relates.event_id, key };
    }
    case "m.room.redaction": {
      const target = str(event.redacts) || str(content.redacts);
      return target ? { kind: "redaction", id, ts, target } : null;
    }
    case "m.room.member": {
      const text = event.state_key ? memberNotice(event) : null;
      return text ? notice(text) : null;
    }
    case "m.room.name":
      return str(content.name) ? notice(`${nameOf(sender)} named this channel ${str(content.name)}`) : null;
    case "m.room.topic":
      return notice(str(content.topic) ? `${nameOf(sender)} set the topic: ${str(content.topic)}` : `${nameOf(sender)} cleared the topic`);
    case "m.room.encrypted":
      return notice(`${nameOf(sender)} sent an encrypted message, which this app cannot read`);
    default:
      return null;
  }
}

/** The quoted parent of a reply, from the parent's own event. */
export function quote(event: MatrixEvent): QuotedParent | null {
  const item = shape(event);
  if (!item || item.kind !== "message") return null;
  return { id: item.id, senderName: item.senderName, text: (preview(item) ?? stripTags(item.html)).slice(0, 140) };
}
