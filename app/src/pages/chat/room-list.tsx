// The list of conversations. Adapted from the channel list of the devl "Team Chat"
// screen (https://devl.dev/screens/team-chat, MIT): one list ordered by recent
// activity with a preview line, and invites shown on top.

import { HashIcon, LockIcon, PlusIcon, SearchIcon, UserIcon, UserPlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { InviteRow, RoomRow } from "./api";
import { PersonAvatar, whenShort } from "./parts";

export type ListAction = "channel" | "browse" | "dm" | "profile";

function Invite({ invite, busy, onAnswer }: { invite: InviteRow; busy: boolean; onAnswer: (accept: boolean) => void }) {
  return (
    <li className="rounded-xl border bg-card p-3 shadow-xs/5">
      <div className="flex items-center gap-2.5">
        <PersonAvatar id={invite.from.id} name={invite.from.name} size="size-8" />
        <div className="min-w-0 flex-1 leading-tight">
          <div className="truncate font-medium">{invite.direct ? invite.from.name : invite.name}</div>
          <div className="truncate text-muted-foreground text-xs">
            {invite.direct ? "Wants to message you directly" : `${invite.from.name} invited you to this channel`}
          </div>
        </div>
      </div>
      {invite.topic && <p className="mt-2 line-clamp-2 text-muted-foreground text-xs">{invite.topic}</p>}
      <div className="mt-2.5 flex gap-2">
        <Button className="flex-1" disabled={busy} onClick={() => onAnswer(true)} size="sm">
          Accept
        </Button>
        <Button className="flex-1" disabled={busy} onClick={() => onAnswer(false)} size="sm" variant="outline">
          Decline
        </Button>
      </div>
    </li>
  );
}

export function RoomList({
  rooms,
  invites,
  loading,
  active,
  me,
  answering,
  onSelect,
  onAnswer,
  onAction,
  className,
}: {
  rooms: RoomRow[];
  invites: InviteRow[];
  loading: boolean;
  active: string | null;
  me: string;
  answering: string | null;
  onSelect: (id: string) => void;
  onAnswer: (invite: InviteRow, accept: boolean) => void;
  onAction: (action: ListAction) => void;
  className?: string;
}) {
  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      <div className="flex h-13 shrink-0 items-center gap-2 border-b px-3">
        <h1 className="flex-1 px-1 font-semibold">Conversations</h1>
        <Menu>
          <MenuTrigger render={<Button aria-label="New conversation and settings" size="icon-sm" variant="outline" />}>
            <PlusIcon />
          </MenuTrigger>
          <MenuPopup align="end" className="w-56">
            <MenuItem onClick={() => onAction("channel")}>
              <HashIcon />
              New channel
            </MenuItem>
            <MenuItem onClick={() => onAction("dm")}>
              <UserPlusIcon />
              New direct message
            </MenuItem>
            <MenuItem onClick={() => onAction("browse")}>
              <SearchIcon />
              Browse channels
            </MenuItem>
            <MenuSeparator />
            <MenuItem onClick={() => onAction("profile")}>
              <UserIcon />
              Your name in chat
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>

      <nav aria-label="Conversations" className="min-h-0 flex-1 overflow-y-auto p-2 [scrollbar-width:thin]">
        {invites.length > 0 && (
          <section aria-label="Invites" className="mb-3">
            <h2 className="px-2 pt-1 pb-1.5 font-medium text-muted-foreground text-xs">
              {invites.length === 1 ? "1 invite" : `${invites.length} invites`}
            </h2>
            <ul className="flex flex-col gap-2">
              {invites.map((invite) => (
                <Invite busy={answering === invite.id} invite={invite} key={invite.id} onAnswer={(accept) => onAnswer(invite, accept)} />
              ))}
            </ul>
          </section>
        )}

        {loading ? (
          <ul aria-busy="true" className="flex flex-col gap-1">
            {[0, 1, 2, 3].map((i) => (
              <li className="flex items-center gap-3 px-2 py-2" key={i}>
                <Skeleton className="size-9 rounded-lg" />
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-4 w-28" />
                  <Skeleton className="h-3 w-40" />
                </div>
              </li>
            ))}
          </ul>
        ) : rooms.length === 0 ? (
          <div className="px-3 py-8 text-center">
            <p className="font-medium">No conversations yet</p>
            <p className="mt-1 text-pretty text-muted-foreground text-xs">Start a channel for a group, or message one person directly.</p>
            <div className="mt-4 flex flex-col gap-2">
              <Button onClick={() => onAction("channel")} size="sm">
                New channel
              </Button>
              <Button onClick={() => onAction("dm")} size="sm" variant="outline">
                New direct message
              </Button>
              <Button onClick={() => onAction("browse")} size="sm" variant="ghost">
                Browse channels
              </Button>
            </div>
          </div>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {rooms.map((room) => {
              const on = room.id === active;
              const unread = on ? 0 : room.unread;
              return (
                <li key={room.id}>
                  <button
                    aria-current={on ? "page" : undefined}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-3 rounded-lg px-2 py-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                      on ? "bg-accent" : "hover:bg-accent/60",
                    )}
                    onClick={() => onSelect(room.id)}
                    type="button"
                  >
                    {room.with ? (
                      <PersonAvatar id={room.with.id} name={room.with.name} />
                    ) : (
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-background text-muted-foreground dark:bg-input/32">
                        {room.private ? <LockIcon className="size-4" /> : <HashIcon className="size-4" />}
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2">
                        <span className={cn("min-w-0 flex-1 truncate", unread ? "font-semibold" : "font-medium")}>{room.name}</span>
                        <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{whenShort(room.ts)}</span>
                      </span>
                      <span className="flex items-center gap-2">
                        <span className={cn("min-w-0 flex-1 truncate text-xs", unread ? "text-foreground" : "text-muted-foreground")}>
                          {room.last
                            ? `${room.last.sender === me ? "You: " : room.kind === "channel" ? `${room.last.senderName}: ` : ""}${room.last.text}`
                            : "No messages yet"}
                        </span>
                        {unread > 0 && (
                          <span
                            aria-label={`${unread} unread`}
                            className="flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full bg-foreground px-1 font-semibold text-[11px] text-background tabular-nums"
                          >
                            {unread > 99 ? "99+" : unread}
                          </span>
                        )}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </nav>
    </div>
  );
}
