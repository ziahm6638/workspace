// The Chat section: channels and direct messages on the workspace's Matrix server.
// The layout follows the devl "Team Chat" screen (https://devl.dev/screens/team-chat, MIT),
// edited to two panes that become one at phone width.

import { MessageSquareIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { setBadge, useDeepLink } from "@/lib/nav";
import { cn } from "@/lib/utils";
import { api, ApiError, type InviteRow } from "./api";
import { Conversation } from "./conversation";
import { BrowseDialog, DetailsDialog, NewChannelDialog, NewDmDialog, ProfileDialog } from "./dialogs";
import { type ListAction, RoomList } from "./room-list";
import { useChat } from "./use-chat";

const REMEMBERED = "chat.conversation";
const remembered = () => {
  try {
    return sessionStorage.getItem(REMEMBERED);
  } catch {
    return null;
  }
};
/** Wide enough for the list and a conversation side by side. */
const wide = () => window.matchMedia("(min-width: 960px)").matches;

export default function Chat() {
  const chat = useChat();
  const [active, setActive] = useState<string | null>(remembered);
  const [dialog, setDialog] = useState<ListAction | null>(null);
  const [details, setDetails] = useState(false);
  const [answering, setAnswering] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [maxUpload, setMaxUpload] = useState(20 * 1024 * 1024);

  useEffect(() => {
    api.me().then((me) => setMaxUpload(me.maxUpload), () => {});
  }, []);

  const select = (id: string | null) => {
    setActive(id);
    setDetails(false);
    try {
      if (id) sessionStorage.setItem(REMEMBERED, id);
      else sessionStorage.removeItem(REMEMBERED);
    } catch {}
  };

  // /chat?room=<id> opens one conversation, and with &event=<id> scrolls to one message in it.
  const [focus, setFocus] = useState<{ room: string; event: string } | null>(null);
  useDeepLink("chat", ["room", "event"], (query) => {
    const id = query.get("room");
    if (!id) return;
    pending.add(id);
    select(id);
    const event = query.get("event");
    setFocus(event ? { room: id, event } : null);
  });

  // The shell shows what is unread beside Chat: messages, plus invitations not yet answered.
  const unread = chat.roomList.reduce((sum, row) => sum + row.unread, 0) + chat.invites.length;
  const connected = chat.me !== null;
  useEffect(() => {
    if (connected) setBadge("chat", unread);
  }, [connected, unread]);

  // With room for two panes, open the most recent conversation instead of leaving the second one empty.
  const live = chat.me !== null;
  const first = chat.roomList[0]?.id;
  const known = active !== null && active in chat.rooms;
  useEffect(() => {
    if (live && !known && first && wide() && (active === null || !pending.has(active))) select(first);
  }, [live, known, first, active]);

  const room = active ? chat.rooms[active] : undefined;
  const joined = useMemo(() => new Set(Object.keys(chat.rooms)), [chat.rooms]);

  /** Opens a conversation this browser just made or joined, which the live list may not have yet. */
  const open = (id: string) => {
    pending.add(id);
    setDialog(null);
    select(id);
  };

  const answer = async (invite: InviteRow, accept: boolean) => {
    setAnswering(invite.id);
    setNotice(null);
    try {
      if (accept) {
        await api.join(invite.id, invite.direct ? invite.from.id : undefined);
        open(invite.id);
      } else {
        await api.leave(invite.id);
        chat.forget(invite.id);
      }
    } catch (error) {
      setNotice(error instanceof ApiError ? error.message : "Something went wrong.");
    }
    setAnswering(null);
  };

  if (!live && chat.error) {
    return (
      <Empty className="h-full">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <MessageSquareIcon />
          </EmptyMedia>
          <EmptyTitle>Chat is not reachable</EmptyTitle>
          <EmptyDescription>{chat.error} The page keeps trying by itself.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button onClick={() => location.reload()} size="sm" variant="outline">
            Reload the page
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  return (
    <div className="@container/chat flex h-full min-h-0 flex-col">
      {chat.status === "waiting" && (
        <div className="flex shrink-0 items-center justify-center gap-2 border-b bg-warning/8 px-3 py-1.5 text-warning-foreground text-xs" role="status">
          <Spinner className="size-3.5" />
          Connection lost. Reconnecting, and new messages will appear when it is back.
        </div>
      )}
      {notice && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-1.5 text-destructive-foreground text-xs" role="alert">
          {notice}
          <Button onClick={() => setNotice(null)} size="xs" variant="ghost">
            Dismiss
          </Button>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        <RoomList
          active={active}
          answering={answering}
          className={cn("w-full shrink-0 @2xl/chat:w-80 @2xl/chat:border-e", active && "hidden @2xl/chat:flex")}
          invites={chat.invites}
          loading={!live}
          me={chat.me?.id ?? ""}
          onAction={setDialog}
          onAnswer={answer}
          onSelect={select}
          rooms={chat.roomList}
        />
        <div className={cn("min-w-0 flex-1", active ? "flex" : "hidden @2xl/chat:flex")}>
          {room ? (
            <Conversation chat={chat} focusEvent={focus?.room === room.id ? focus.event : undefined} key={room.id} maxUpload={maxUpload} onBack={() => select(null)} onDetails={() => setDetails(true)} room={room} />
          ) : active && (pending.has(active) || !live) ? (
            <div className="flex flex-1 items-center justify-center text-muted-foreground">
              <Spinner />
            </div>
          ) : (
            <Empty className="h-full">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <MessageSquareIcon />
                </EmptyMedia>
                <EmptyTitle>{live && chat.roomList.length === 0 ? "No conversations yet" : "Choose a conversation"}</EmptyTitle>
                <EmptyDescription>
                  {live && chat.roomList.length === 0
                    ? "Start a channel for a group, or message one person directly."
                    : "Pick one from the list, or start a new one."}
                </EmptyDescription>
              </EmptyHeader>
              {active && (
                <EmptyContent>
                  <Button onClick={() => select(null)} size="sm" variant="outline">
                    Back to conversations
                  </Button>
                </EmptyContent>
              )}
            </Empty>
          )}
        </div>
      </div>

      <NewChannelDialog onClose={() => setDialog(null)} onCreated={open} open={dialog === "channel"} />
      <NewDmDialog onClose={() => setDialog(null)} onOpened={open} open={dialog === "dm"} server={chat.server} />
      <BrowseDialog joined={joined} onClose={() => setDialog(null)} onOpen={open} open={dialog === "browse"} />
      <ProfileDialog onClose={() => setDialog(null)} open={dialog === "profile"} />
      <DetailsDialog
        onClose={() => setDetails(false)}
        onLeft={(id) => {
          chat.forget(id);
          select(null);
        }}
        room={details && room ? room : null}
        server={chat.server}
      />
    </div>
  );
}

// Conversations opened a moment ago that the live list has not caught up with.
const pending = new Set<string>();
