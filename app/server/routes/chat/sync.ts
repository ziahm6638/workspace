// What one open chat page knows about the user's rooms, built from Matrix /sync
// replies. It lives only as long as that page's event stream.

import { type Item, learnName, localpart, type MatrixEvent, nameOf, preview, shape } from "./shape.ts";

/** Only what the page draws: recent messages, room state, typing and read receipts, and the list of direct rooms. */
export const SYNC_FILTER = JSON.stringify({
  room: {
    // Rooms the user has left are listed too, so the page can drop them at once.
    include_leave: true,
    timeline: { limit: 20, lazy_load_members: true },
    state: { lazy_load_members: true },
    ephemeral: { types: ["m.typing", "m.receipt"] },
    account_data: { types: [] },
  },
  presence: { types: [] },
  account_data: { types: ["m.direct"] },
});

export interface RoomRow {
  id: string;
  kind: "channel" | "dm";
  name: string;
  topic: string;
  /** False when anyone on this server can find and join it. */
  private: boolean;
  unread: number;
  /** The newest message, for the preview line. */
  last: { id: string; text: string; sender: string; senderName: string } | null;
  /** When something last happened here, for ordering. */
  ts: number;
  members: number;
  /** In a direct message, the other person. */
  with?: { id: string; handle: string; name: string };
  can: { rename: boolean; invite: boolean };
}

export interface InviteRow {
  id: string;
  name: string;
  topic: string;
  direct: boolean;
  from: { id: string; handle: string; name: string };
}

export interface SyncOut {
  /** Rooms that are new or changed. In the first message, every room. */
  rooms: RoomRow[];
  removed: string[];
  /** The whole list of invites, present only when it changed. */
  invites?: InviteRow[];
  timelines: { roomId: string; items: Item[]; gap: boolean }[];
  typing: { roomId: string; names: string[] }[];
  receipts: { roomId: string; readers: { id: string; name: string; eventId: string }[] }[];
}

interface Room {
  name: string;
  topic: string;
  joinRule: string;
  creators: string[];
  power: Record<string, unknown>;
  heroes: string[];
  joined: number;
  invited: number;
  last: RoomRow["last"];
  ts: number;
  unread: number;
  receipts: Map<string, { eventId: string; ts: number }>;
}

export interface SyncBody {
  next_batch?: string;
  account_data?: { events?: MatrixEvent[] };
  rooms?: {
    join?: Record<string, JoinedRoom>;
    invite?: Record<string, { invite_state?: { events?: MatrixEvent[] } }>;
    leave?: Record<string, unknown>;
  };
}
interface JoinedRoom {
  summary?: { "m.heroes"?: string[]; "m.joined_member_count"?: number; "m.invited_member_count"?: number };
  state?: { events?: MatrixEvent[] };
  timeline?: { events?: MatrixEvent[]; limited?: boolean };
  ephemeral?: { events?: MatrixEvent[] };
  unread_notifications?: { notification_count?: number };
}

const str = (value: unknown) => (typeof value === "string" ? value : "");
const level = (value: unknown, fallback: number) => (typeof value === "number" ? value : fallback);

/** A user's power in a room. From room version 12 on, creators outrank every number. */
export function powerOf(userId: string, creators: string[], power: Record<string, unknown>, roomId: string): number {
  const creatorsRule = !roomId.includes(":");
  if (creators.includes(userId) && (creatorsRule || !("users" in power))) return creatorsRule ? Number.POSITIVE_INFINITY : 100;
  return level((power.users as Record<string, unknown> | undefined)?.[userId], level(power.users_default, 0));
}
export const needs = (power: Record<string, unknown>, eventType: string) =>
  level((power.events as Record<string, unknown> | undefined)?.[eventType], level(power.state_default, 50));

export class SyncState {
  private rooms = new Map<string, Room>();
  private invites = new Map<string, InviteRow>();
  /** Room id to the other person, from the user's list of direct rooms. */
  private direct = new Map<string, string>();

  constructor(private me: string) {}

  private person(id: string) {
    return { id, handle: localpart(id), name: nameOf(id) };
  }

  private row(id: string, room: Room): RoomRow {
    const others = room.heroes.filter((hero) => hero !== this.me);
    const listed = this.direct.get(id);
    const isDm = !!listed || (!room.name && others.length === 1 && room.joined + room.invited <= 2);
    const other = listed ?? others[0];
    const row: RoomRow = {
      id,
      kind: isDm ? "dm" : "channel",
      name: isDm && other ? nameOf(other) : room.name || others.map(nameOf).join(", ") || "Empty conversation",
      topic: room.topic,
      private: room.joinRule !== "public",
      unread: room.unread,
      last: room.last,
      ts: room.ts,
      members: room.joined,
      can: { rename: false, invite: false },
    };
    if (isDm && other) row.with = this.person(other);
    if (!isDm) {
      const mine = powerOf(this.me, room.creators, room.power, id);
      row.can = {
        rename: mine >= needs(room.power, "m.room.name") && mine >= needs(room.power, "m.room.topic"),
        invite: mine >= level(room.power.invite, 0),
      };
    }
    return row;
  }

  private state(room: Room, event: MatrixEvent) {
    const content = event.content ?? {};
    if (event.type === "m.room.member") learnName(event);
    if (event.state_key !== "") return;
    if (event.type === "m.room.name") room.name = str(content.name).slice(0, 200);
    else if (event.type === "m.room.topic") room.topic = str(content.topic).slice(0, 500);
    else if (event.type === "m.room.join_rules") room.joinRule = str(content.join_rule);
    else if (event.type === "m.room.power_levels") room.power = content;
    else if (event.type === "m.room.create") {
      const extra = Array.isArray(content.additional_creators) ? content.additional_creators.filter((id) => typeof id === "string") : [];
      room.creators = [event.sender ?? str(content.creator), ...extra].filter(Boolean);
    }
  }

  private invite(id: string, events: MatrixEvent[]): InviteRow {
    for (const event of events) learnName(event);
    const find = (type: string) => events.find((event) => event.type === type && event.state_key === "")?.content ?? {};
    const mine = events.find((event) => event.type === "m.room.member" && event.state_key === this.me);
    const from = mine?.sender ?? this.me;
    const direct = mine?.content?.is_direct === true;
    return {
      id,
      name: direct ? nameOf(from) : str(find("m.room.name").name).slice(0, 200) || "A conversation",
      topic: str(find("m.room.topic").topic).slice(0, 500),
      direct,
      from: this.person(from),
    };
  }

  /**
   * Takes one /sync reply. With `everything`, the result lists every room;
   * otherwise only what the reply changed. `quiet` leaves out the messages, for a first load.
   */
  apply(body: SyncBody, opts: { everything: boolean; quiet: boolean }): SyncOut {
    const out: SyncOut = { rooms: [], removed: [], timelines: [], typing: [], receipts: [] };
    const changed = new Set<string>();
    let invitesChanged = opts.everything;

    for (const event of body.account_data?.events ?? []) {
      if (event.type !== "m.direct") continue;
      const before = this.direct;
      this.direct = new Map();
      for (const [userId, roomIds] of Object.entries(event.content ?? {})) {
        if (Array.isArray(roomIds)) for (const roomId of roomIds) if (typeof roomId === "string") this.direct.set(roomId, userId);
      }
      for (const id of new Set([...before.keys(), ...this.direct.keys()])) {
        if (before.get(id) !== this.direct.get(id)) changed.add(id);
      }
    }

    for (const [id, joined] of Object.entries(body.rooms?.join ?? {})) {
      let room = this.rooms.get(id);
      if (!room) {
        room = { name: "", topic: "", joinRule: "invite", creators: [], power: {}, heroes: [], joined: 1, invited: 0, last: null, ts: 0, unread: 0, receipts: new Map() };
        this.rooms.set(id, room);
      }
      if (this.invites.delete(id)) invitesChanged = true;
      changed.add(id);

      for (const event of joined.state?.events ?? []) this.state(room, event);
      const summary = joined.summary;
      if (summary?.["m.heroes"]) room.heroes = summary["m.heroes"].filter((hero) => typeof hero === "string");
      if (typeof summary?.["m.joined_member_count"] === "number") room.joined = summary["m.joined_member_count"];
      if (typeof summary?.["m.invited_member_count"] === "number") room.invited = summary["m.invited_member_count"];
      if (typeof joined.unread_notifications?.notification_count === "number") room.unread = joined.unread_notifications.notification_count;

      const items: Item[] = [];
      for (const event of joined.timeline?.events ?? []) {
        if (typeof event.state_key === "string") this.state(room, event);
        room.ts = Math.max(room.ts, event.origin_server_ts ?? 0);
        const item = shape(event);
        if (!item) continue;
        items.push(item);
        const text = preview(item);
        if (text !== null && item.kind === "message") room.last = { id: item.id, text, sender: item.sender, senderName: item.senderName };
        // Keep the preview honest when the newest message is edited or deleted.
        else if (item.kind === "edit" && room.last?.id === item.target && room.last.sender === item.sender) room.last = { ...room.last, text: item.text.replace(/\s+/g, " ").slice(0, 140) };
        else if (item.kind === "redaction" && room.last?.id === item.target) room.last = { ...room.last, text: "Message deleted" };
      }
      if (!opts.quiet && (items.length || joined.timeline?.limited)) {
        out.timelines.push({ roomId: id, items, gap: joined.timeline?.limited === true });
      }

      for (const event of joined.ephemeral?.events ?? []) {
        if (event.type === "m.typing") {
          const ids = Array.isArray(event.content?.user_ids) ? event.content.user_ids : [];
          out.typing.push({ roomId: id, names: ids.filter((user) => typeof user === "string" && user !== this.me).map(nameOf) });
        } else if (event.type === "m.receipt") {
          for (const [eventId, kinds] of Object.entries(event.content ?? {})) {
            const readers = ((kinds ?? {}) as Record<string, unknown>)["m.read"];
            for (const [userId, info] of Object.entries((readers ?? {}) as Record<string, { ts?: number }>)) {
              const ts = typeof info?.ts === "number" ? info.ts : 0;
              const seen = room.receipts.get(userId);
              if (!seen || ts >= seen.ts) room.receipts.set(userId, { eventId, ts });
            }
          }
          out.receipts.push({
            roomId: id,
            readers: [...room.receipts].filter(([userId]) => userId !== this.me).map(([userId, seen]) => ({ id: userId, name: nameOf(userId), eventId: seen.eventId })),
          });
        }
      }
    }

    for (const [id, invited] of Object.entries(body.rooms?.invite ?? {})) {
      if (this.rooms.has(id)) continue;
      this.invites.set(id, this.invite(id, invited.invite_state?.events ?? []));
      invitesChanged = true;
    }

    for (const id of Object.keys(body.rooms?.leave ?? {})) {
      if (this.invites.delete(id)) invitesChanged = true;
      if (this.rooms.delete(id)) out.removed.push(id);
      changed.delete(id);
    }

    for (const [id, room] of this.rooms) {
      if (!opts.everything && !changed.has(id)) continue;
      // A direct message that was made a moment ago has no name and nobody else in it yet. Wait for the invite.
      const unfinished = !room.name && !this.direct.has(id) && !room.heroes.some((hero) => hero !== this.me);
      if (!unfinished) out.rooms.push(this.row(id, room));
    }
    if (invitesChanged) out.invites = [...this.invites.values()];
    return out;
  }
}
