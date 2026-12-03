// The call itself. Layout and controls are adapted from the devl "video-call" screen
// (https://devl.dev/screens/video-call), edited: the sample people and messages are
// replaced by a LiveKit room, and the reactions, feedback and layout switch are gone.

import {
  isTrackReference,
  RoomAudioRenderer,
  RoomContext,
  type TrackReferenceOrPlaceholder,
  useChat,
  useConnectionState,
  useDataChannel,
  useIsSpeaking,
  useLocalParticipant,
  useMediaDeviceSelect,
  useParticipantAttribute,
  useParticipants,
  useRoomContext,
  useTracks,
  VideoTrack,
} from "@livekit/components-react";
import { ConnectionState, DisconnectReason, type Participant, Room, RoomEvent, setLogLevel, Track } from "livekit-client";
import {
  CheckIcon,
  ChevronUpIcon,
  EllipsisIcon,
  HandIcon,
  LinkIcon,
  MessageSquareIcon,
  MicIcon,
  MicOffIcon,
  MonitorUpIcon,
  PhoneOffIcon,
  SendHorizontalIcon,
  UsersIcon,
  VideoIcon,
  VideoOffIcon,
  XIcon,
} from "lucide-react";
import { type CSSProperties, type FormEvent, type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "@/components/ui/menu";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { type Admission, api, copyText, initials, joinLink, type Waiting } from "./api";

export type ExitReason = "left" | "ended" | "removed" | "lost" | "failed";

export interface Choices {
  mic: boolean;
  cam: boolean;
  micId: string;
  camId: string;
}

// The library narrates every connection step in the console otherwise.
setLogLevel("warn");

const press = "transition-[color,background-color,box-shadow,scale] duration-150 ease-out active:scale-[0.97]";
const round =
  "flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background [&_svg]:size-[18px]";
const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

/** Connects to the room with a token just issued, and tells the page why the call stopped. */
export function MeetingRoom({
  admission,
  choices,
  code,
  signedIn,
  onExit,
}: {
  admission: Admission;
  choices: Choices;
  code: string;
  signedIn: boolean;
  onExit: (why: ExitReason) => void;
}) {
  const [room, setRoom] = useState<Room | null>(null);
  const [deviceProblem, setDeviceProblem] = useState<string | null>(null);
  const exit = useRef(onExit);
  exit.current = onExit;

  // biome-ignore lint/correctness/useExhaustiveDependencies: one connection per admission; the choices are read once
  useEffect(() => {
    let live = true;
    const next = new Room({
      adaptiveStream: true,
      dynacast: true,
      audioCaptureDefaults: { deviceId: choices.micId || undefined },
      videoCaptureDefaults: { deviceId: choices.camId || undefined },
    });
    next.on(RoomEvent.Disconnected, (reason) => {
      if (!live) return;
      exit.current(
        reason === DisconnectReason.PARTICIPANT_REMOVED
          ? "removed"
          : reason === DisconnectReason.ROOM_DELETED
            ? "ended"
            : reason === DisconnectReason.CLIENT_INITIATED
              ? "left"
              : "lost",
      );
    });
    setRoom(next);
    next
      .connect(admission.url, admission.token)
      .then(async () => {
        if (!live) return;
        const results = await Promise.allSettled([
          next.localParticipant.setMicrophoneEnabled(choices.mic),
          next.localParticipant.setCameraEnabled(choices.cam),
        ]);
        if (live && results.some((r) => r.status === "rejected")) setDeviceProblem("Your camera or microphone could not be started.");
      })
      .catch(() => live && exit.current("failed"));
    return () => {
      live = false;
      next.disconnect();
    };
  }, [admission]);

  if (!room) return null;
  return (
    <RoomContext.Provider value={room}>
      <RoomAudioRenderer />
      <Call admission={admission} code={code} deviceProblem={deviceProblem} signedIn={signedIn} />
    </RoomContext.Provider>
  );
}

function useWide() {
  const [wide, setWide] = useState(() => matchMedia("(min-width: 900px)").matches);
  useEffect(() => {
    const query = matchMedia("(min-width: 900px)");
    const update = () => setWide(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return wide;
}

/** Columns and rows for n tiles: on a wide stage, and on a narrow one. */
function gridShape(n: number) {
  const wide = n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : 4;
  const narrow = n <= 3 ? 1 : 2;
  return { c: wide, r: Math.ceil(n / wide), cs: narrow, rs: Math.ceil(n / narrow) };
}

function Call({ admission, code, signedIn, deviceProblem }: { admission: Admission; code: string; signedIn: boolean; deviceProblem: string | null }) {
  const room = useRoomContext();
  const connection = useConnectionState();
  const { localParticipant, isMicrophoneEnabled, isCameraEnabled, isScreenShareEnabled } = useLocalParticipant();
  const participants = useParticipants();
  const cameras = useTracks([{ source: Track.Source.Camera, withPlaceholder: true }]);
  const screens = useTracks([Track.Source.ScreenShare]);
  const { chatMessages, send } = useChat();
  const wide = useWide();
  const { meeting } = admission;

  const [panel, setPanel] = useState<"chat" | "people" | null>(null);
  const [notice, setNotice] = useState<string | null>(deviceProblem);
  const [waiting, setWaiting] = useState<Waiting[]>([]);
  const [lobby, setLobby] = useState(meeting.lobby);
  const [read, setRead] = useState(0);
  const hand = useParticipantAttribute("hand", { participant: localParticipant }) === "1";
  const canShare = typeof navigator.mediaDevices?.getDisplayMedia === "function";

  useEffect(() => setNotice(deviceProblem), [deviceProblem]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    if (panel === "chat") setRead(chatMessages.length);
  }, [panel, chatMessages.length]);

  // The waiting list lives on the app server, which sends a "lobby" message into the room when it changes.
  const loadWaiting = useCallback(() => {
    if (!signedIn) return;
    api<{ waiting: Waiting[] }>(`/${meeting.id}/lobby`)
      .then((data) => setWaiting(data.waiting))
      .catch(() => {});
  }, [signedIn, meeting.id]);
  useDataChannel("lobby", loadWaiting);
  useEffect(() => {
    if (connection !== ConnectionState.Connected) return;
    loadWaiting();
    const timer = setInterval(loadWaiting, 10_000);
    return () => clearInterval(timer);
  }, [connection, loadWaiting]);

  /** Asks the app server to do something to the meeting, and says so when it refuses. */
  const ask = async (path: string, body?: unknown, method = "POST") => {
    try {
      await api(`/${meeting.id}${path}`, method, body);
      return true;
    } catch (err) {
      setNotice((err as Error).message);
      return false;
    }
  };
  const decide = async (id: string, admit: boolean) => {
    setWaiting((all) => all.filter((w) => w.id !== id));
    await ask(`/lobby/${id}`, { admit });
    loadWaiting();
  };

  const device = (work: Promise<unknown>, what: string) =>
    work.catch((err: Error) => {
      // Closing the browser's own screen picker is not a failure.
      if (what === "screen" && err.name === "NotAllowedError") return;
      setNotice(err.name === "NotAllowedError" ? `The browser blocked your ${what}. Allow it for this site and try again.` : `Your ${what} could not be started.`);
    });

  const screen = screens[0];
  const tiles = screen ? [...screens.slice(1), ...cameras] : cameras;
  const shape = gridShape(tiles.length);
  const unread = panel === "chat" ? 0 : Math.max(0, chatMessages.length - read);
  const connecting = connection === ConnectionState.Connecting;

  const panelBody =
    panel === "chat" ? (
      <ChatPanel messages={chatMessages} onSend={(text) => send(text).catch(() => setNotice("Your message was not sent."))} />
    ) : (
      <PeoplePanel
        code={code}
        hostIdentity={meeting.hostIdentity}
        isHost={meeting.host}
        lobby={lobby}
        onDecide={decide}
        onLobby={async (next) => {
          setLobby(next);
          if (!(await ask("", { lobby: next }, "PATCH"))) setLobby(!next);
        }}
        onMute={(p) => ask("/mute", { identity: p.identity })}
        onRemove={(p) => ask("/remove", { identity: p.identity })}
        participants={participants}
        waiting={waiting}
      />
    );

  return (
    <TooltipProvider delay={500}>
      <div className="relative isolate flex h-dvh w-full flex-col overflow-hidden bg-background text-foreground text-sm">
        <header className="flex h-14 shrink-0 items-center gap-3 px-4">
          <div className="flex min-w-0 flex-col">
            <h1 className="truncate font-semibold">{meeting.title}</h1>
            <span aria-live="polite" className="truncate text-muted-foreground text-xs">
              {connecting
                ? "Joining"
                : connection === ConnectionState.Reconnecting || connection === ConnectionState.SignalReconnecting
                  ? "Connection lost. Trying again."
                  : `${participants.length} in the meeting`}
            </span>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 gap-3 px-3 md:px-4">
          <section aria-label="Participants" className="@container/stage relative min-w-0 flex-1">
            {connecting ? (
              <div className="flex h-full items-center justify-center text-muted-foreground">
                <Spinner />
              </div>
            ) : screen ? (
              <div className="flex h-full flex-col gap-2">
                <Tile className="min-h-0 w-full flex-1" trackRef={screen} />
                <div className="flex h-24 shrink-0 justify-center-safe gap-2 overflow-x-auto [scrollbar-width:none] @xl/stage:h-30">
                  {tiles.map((t) => (
                    <Tile className="aspect-[4/3] h-full" compact key={tileKey(t)} trackRef={t} />
                  ))}
                </div>
              </div>
            ) : (
              <div
                className="flex h-full flex-wrap content-center justify-center gap-2 [--cc:var(--cs)] [--rr:var(--rs)] @xl/stage:[--cc:var(--c)] @xl/stage:[--rr:var(--r)]"
                style={{ "--c": shape.c, "--r": shape.r, "--cs": shape.cs, "--rs": shape.rs } as CSSProperties}
              >
                {tiles.map((t) => (
                  <Tile
                    key={tileKey(t)}
                    style={{
                      width: "calc((100% - (var(--cc) - 1) * var(--spacing) * 2) / var(--cc))",
                      height: "calc((100% - (var(--rr) - 1) * var(--spacing) * 2) / var(--rr))",
                    }}
                    trackRef={t}
                  />
                ))}
              </div>
            )}

            <div className="pointer-events-none absolute inset-x-0 top-3 z-30 flex flex-col items-center gap-2 px-3">
              {waiting[0] && (
                <div className="pointer-events-auto flex max-w-full flex-wrap items-center gap-2 rounded-xl border bg-popover py-1.5 ps-3 pe-1.5 text-popover-foreground shadow-lg/5" role="status">
                  <span className="min-w-0 flex-1 basis-40">
                    <span className="font-medium">{waiting[0].name}</span> wants to join
                    {waiting.length > 1 && <span className="text-muted-foreground">, and {waiting.length - 1} more</span>}
                  </span>
                  <span className="flex gap-1.5">
                    <Button onClick={() => decide(waiting[0]!.id, false)} size="sm" variant="ghost">
                      Deny
                    </Button>
                    <Button onClick={() => decide(waiting[0]!.id, true)} size="sm">
                      Admit
                    </Button>
                  </span>
                </div>
              )}
              {notice && (
                <div className="pointer-events-auto max-w-full rounded-full border bg-popover px-3 py-1.5 text-popover-foreground text-xs shadow-lg/5" role="alert">
                  {notice}
                </div>
              )}
            </div>
          </section>

          {wide && panel && (
            <aside aria-label={panel === "chat" ? "Chat" : "People"} className="flex w-80 shrink-0 flex-col overflow-hidden rounded-2xl border bg-card">
              <PanelHeader messages={chatMessages.length} onClose={() => setPanel(null)} onTab={setPanel} panel={panel} people={participants.length} />
              {panelBody}
            </aside>
          )}
        </div>

        <footer className="flex h-[72px] shrink-0 items-center justify-center px-3">
          <div aria-label="Call controls" className="flex items-center gap-2" role="toolbar">
            <DeviceSplit kind="audioinput" label="Microphone">
              <ControlButton
                className={isMicrophoneEnabled ? "bg-transparent" : undefined}
                label={isMicrophoneEnabled ? "Mute" : "Unmute"}
                onClick={() => device(localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled), "microphone")}
                pressed={!isMicrophoneEnabled}
                tone={isMicrophoneEnabled ? "default" : "off"}
              >
                {isMicrophoneEnabled ? <MicIcon /> : <MicOffIcon />}
              </ControlButton>
            </DeviceSplit>
            <DeviceSplit kind="videoinput" label="Camera">
              <ControlButton
                className={isCameraEnabled ? "bg-transparent" : undefined}
                label={isCameraEnabled ? "Turn camera off" : "Turn camera on"}
                onClick={() => device(localParticipant.setCameraEnabled(!isCameraEnabled), "camera")}
                pressed={!isCameraEnabled}
                tone={isCameraEnabled ? "default" : "off"}
              >
                {isCameraEnabled ? <VideoIcon /> : <VideoOffIcon />}
              </ControlButton>
            </DeviceSplit>
            {canShare && (
              <ControlButton
                label={isScreenShareEnabled ? "Stop sharing your screen" : "Share your screen"}
                onClick={() => device(localParticipant.setScreenShareEnabled(!isScreenShareEnabled, { audio: true }), "screen")}
                pressed={isScreenShareEnabled}
                tone={isScreenShareEnabled ? "on" : "default"}
              >
                <MonitorUpIcon />
              </ControlButton>
            )}
            <ControlButton
              label={hand ? "Lower hand" : "Raise hand"}
              onClick={() => localParticipant.setAttributes({ hand: hand ? "" : "1" }).catch(() => setNotice("Your hand could not be raised."))}
              pressed={hand}
              tone={hand ? "on" : "default"}
            >
              <HandIcon />
            </ControlButton>
            <ControlButton
              badge={unread}
              label="Chat"
              onClick={() => setPanel(panel === "chat" ? null : "chat")}
              pressed={panel === "chat"}
              tone={panel === "chat" ? "on" : "default"}
            >
              <MessageSquareIcon />
            </ControlButton>
            <ControlButton
              badge={signedIn ? waiting.length : 0}
              label="People"
              onClick={() => setPanel(panel === "people" ? null : "people")}
              pressed={panel === "people"}
              tone={panel === "people" ? "on" : "default"}
            >
              <UsersIcon />
            </ControlButton>
            {meeting.host ? (
              <Menu>
                <MenuTrigger aria-label="Leave or end the meeting" className={cn(round, press, "ms-1 w-auto gap-2 bg-destructive px-3.5 font-medium text-white hover:bg-destructive/90")}>
                  <PhoneOffIcon />
                  <span className="hidden md:inline">Leave</span>
                </MenuTrigger>
                <MenuPopup align="end" className="w-56" side="top" sideOffset={10}>
                  <MenuItem onClick={() => room.disconnect()}>Leave the meeting</MenuItem>
                  <MenuItem onClick={() => ask("/end")} variant="destructive">
                    End the meeting for everyone
                  </MenuItem>
                </MenuPopup>
              </Menu>
            ) : (
              <button
                aria-label="Leave the meeting"
                className={cn(round, press, "ms-1 w-auto gap-2 bg-destructive px-3.5 font-medium text-white hover:bg-destructive/90")}
                onClick={() => room.disconnect()}
                type="button"
              >
                <PhoneOffIcon />
                <span className="hidden md:inline">Leave</span>
              </button>
            )}
          </div>
        </footer>

        {!wide && panel && (
          <>
            <div aria-hidden className="absolute inset-0 z-40 bg-black/32" onClick={() => setPanel(null)} />
            <aside
              aria-label={panel === "chat" ? "Chat" : "People"}
              className="absolute inset-x-0 top-16 bottom-0 z-50 flex flex-col overflow-hidden rounded-t-2xl border-t bg-card shadow-lg/10"
              onKeyDown={(e) => e.key === "Escape" && setPanel(null)}
              role="dialog"
            >
              <PanelHeader messages={chatMessages.length} onClose={() => setPanel(null)} onTab={setPanel} panel={panel} people={participants.length} />
              {panelBody}
            </aside>
          </>
        )}
      </div>
    </TooltipProvider>
  );
}

const tileKey = (t: TrackReferenceOrPlaceholder) => `${t.participant.identity}:${t.source}`;

function Tile({ trackRef, compact, className, style }: { trackRef: TrackReferenceOrPlaceholder; compact?: boolean; className?: string; style?: CSSProperties }) {
  const person = trackRef.participant;
  const speaking = useIsSpeaking(person);
  const hand = useParticipantAttribute("hand", { participant: person }) === "1";
  const screen = trackRef.source === Track.Source.ScreenShare;
  const live = isTrackReference(trackRef) && !trackRef.publication.isMuted;
  const muted = !person.isMicrophoneEnabled;
  const name = person.name || "Someone";
  const label = screen ? (person.isLocal ? "Your screen" : `${name}'s screen`) : person.isLocal ? "You" : name;

  return (
    <div
      aria-label={screen ? label : `${name}${muted ? ", muted" : ""}${speaking ? ", speaking" : ""}`}
      className={cn("relative shrink-0 rounded-2xl", className)}
      data-identity={person.identity}
      data-source={trackRef.source}
      data-speaking={speaking && !screen ? "" : undefined}
      role="group"
      style={style}
    >
      <div className="@container/tile absolute inset-0 overflow-hidden rounded-[inherit] bg-muted">
        {live ? (
          <VideoTrack className={cn("size-full", screen ? "object-contain" : "object-cover", person.isLocal && !screen && "-scale-x-100")} trackRef={trackRef} />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center">
            <span
              className={cn(
                "flex size-12 items-center justify-center rounded-full bg-teal-500/16 font-semibold text-base text-teal-800 tracking-tight dark:text-teal-400",
                !compact && "@[15rem]/tile:size-18 @[15rem]/tile:text-2xl",
              )}
            >
              {initials(name)}
            </span>
          </div>
        )}

        {hand && !screen && (
          <span className="absolute top-2 left-2 flex h-6 items-center gap-1 rounded-full bg-amber-400 px-2 font-medium text-amber-950 text-xs">
            <HandIcon className="size-3.5" />
            {!compact && <span className="hidden @[10rem]/tile:inline">Hand raised</span>}
          </span>
        )}
        {muted && !screen && (
          <span className="absolute top-2 right-2 flex size-6 items-center justify-center rounded-full bg-background/85 text-destructive-foreground shadow-xs/5 backdrop-blur-sm">
            <MicOffIcon aria-hidden className="size-3.5" />
          </span>
        )}
        <span className="absolute bottom-2 left-2 flex h-6 max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-md bg-background/85 px-2 font-medium text-foreground text-xs shadow-xs/5 backdrop-blur-sm">
          {screen && <MonitorUpIcon className="size-3.5 shrink-0 text-muted-foreground" />}
          <span className={cn("truncate", compact && "max-w-16")}>{label}</span>
        </span>
      </div>
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-0 z-10 rounded-[inherit] ring-2 ring-emerald-500 ring-inset transition-opacity duration-200 dark:ring-emerald-400",
          speaking && !screen ? "opacity-100" : "opacity-0",
        )}
      />
    </div>
  );
}

function ControlButton({
  label,
  onClick,
  tone = "default",
  children,
  badge,
  className,
  pressed,
}: {
  label: string;
  onClick: () => void;
  tone?: "default" | "off" | "on";
  children: ReactNode;
  badge?: number;
  className?: string;
  pressed?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            aria-label={label}
            aria-pressed={pressed}
            className={cn(
              round,
              press,
              "relative",
              tone === "off" && "bg-destructive text-white hover:bg-destructive/90",
              tone === "on" && "bg-primary text-primary-foreground hover:bg-primary/90",
              tone === "default" && "bg-secondary text-secondary-foreground hover:bg-accent",
              className,
            )}
            onClick={onClick}
            type="button"
          />
        }
      >
        {children}
        {badge ? (
          <span className="absolute -top-0.5 -right-0.5 flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-primary px-1 font-medium text-[10px] text-primary-foreground tabular-nums ring-2 ring-background">
            {badge}
          </span>
        ) : null}
      </TooltipTrigger>
      <TooltipPopup side="top" sideOffset={8}>
        {label}
      </TooltipPopup>
    </Tooltip>
  );
}

/** A control with a small menu beside it for choosing which device it uses. The menu is left out on a phone. */
function DeviceSplit({ kind, label, children }: { kind: "audioinput" | "videoinput"; label: string; children: ReactNode }) {
  const { devices, activeDeviceId, setActiveMediaDevice } = useMediaDeviceSelect({ kind, requestPermissions: false });
  const named = devices.filter((d) => d.label);
  return (
    <div className="flex shrink-0 items-center rounded-full bg-secondary">
      {children}
      {named.length > 0 && (
        <Menu>
          <MenuTrigger
            aria-label={`Choose a ${label.toLowerCase()}`}
            className="-ms-0.5 hidden h-10 w-7 cursor-pointer items-center justify-center rounded-e-full pe-1 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-popup-open:text-foreground md:flex [&_svg]:size-4"
          >
            <ChevronUpIcon />
          </MenuTrigger>
          <MenuPopup align="start" className="w-64" side="top" sideOffset={10}>
            <MenuGroup>
              <MenuGroupLabel>{label}</MenuGroupLabel>
              <MenuRadioGroup onValueChange={(id) => setActiveMediaDevice(id as string).catch(() => {})} value={activeDeviceId}>
                {named.map((d) => (
                  <MenuRadioItem key={d.deviceId} value={d.deviceId}>
                    <span className="truncate">{d.label}</span>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuGroup>
          </MenuPopup>
        </Menu>
      )}
    </div>
  );
}

function PanelHeader({
  panel,
  onTab,
  onClose,
  messages,
  people,
}: {
  panel: "chat" | "people";
  onTab: (p: "chat" | "people") => void;
  onClose: () => void;
  messages: number;
  people: number;
}) {
  const tabs = [
    { value: "chat" as const, label: "Chat", count: messages },
    { value: "people" as const, label: "People", count: people },
  ];
  return (
    <div className="flex h-13 shrink-0 items-center gap-2 border-b px-2">
      <div className="flex items-center gap-0.5" role="tablist">
        {tabs.map((t) => (
          <button
            aria-selected={panel === t.value}
            className={cn(
              "flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
              panel === t.value ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
            key={t.value}
            onClick={() => onTab(t.value)}
            role="tab"
            type="button"
          >
            {t.label}
            <span className="text-muted-foreground text-xs tabular-nums">{t.count}</span>
          </button>
        ))}
      </div>
      <Button aria-label="Close panel" className="ms-auto" onClick={onClose} size="icon-sm" variant="ghost">
        <XIcon />
      </Button>
    </div>
  );
}

function ChatPanel({ messages, onSend }: { messages: ReturnType<typeof useChat>["chatMessages"]; onSend: (text: string) => void }) {
  const [draft, setDraft] = useState("");
  const end = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when a message arrives
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    onSend(text.slice(0, 2000));
    setDraft("");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <span className="flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">
              <MessageSquareIcon className="size-4.5" />
            </span>
            <span className="font-medium">No messages yet</span>
            <span className="text-pretty text-muted-foreground text-xs">Only people in the meeting see the chat. It is not kept afterwards, and people who join later do not see earlier messages.</span>
          </div>
        ) : (
          <ul className="flex flex-col gap-4">
            {messages.map((m, i) => {
              const author = m.from;
              const grouped = messages[i - 1]?.from?.identity === author?.identity;
              return (
                <li className={cn("flex min-w-0 flex-col gap-0.5", grouped && "-mt-3")} key={m.id}>
                  {!grouped && (
                    <span className="flex items-baseline gap-2">
                      <span className="truncate font-medium text-xs">{author?.isLocal ? "You" : author?.name || "Someone"}</span>
                      <span className="text-muted-foreground text-xs tabular-nums">{time.format(m.timestamp)}</span>
                    </span>
                  )}
                  <p className="whitespace-pre-wrap text-pretty break-words">{m.message}</p>
                </li>
              );
            })}
          </ul>
        )}
        <div ref={end} />
      </div>
      <form className="border-t p-3" onSubmit={submit}>
        <InputGroup>
          <InputGroupInput aria-label="Message everyone" maxLength={2000} onChange={(e) => setDraft(e.target.value)} placeholder="Message everyone" value={draft} />
          <InputGroupAddon align="inline-end">
            <Button aria-label="Send message" disabled={!draft.trim()} size="icon-xs" type="submit" variant="ghost">
              <SendHorizontalIcon />
            </Button>
          </InputGroupAddon>
        </InputGroup>
      </form>
    </div>
  );
}

function PeoplePanel({
  participants,
  waiting,
  hostIdentity,
  isHost,
  lobby,
  code,
  onDecide,
  onMute,
  onRemove,
  onLobby,
}: {
  participants: Participant[];
  waiting: Waiting[];
  hostIdentity: string;
  isHost: boolean;
  lobby: boolean;
  code: string;
  onDecide: (id: string, admit: boolean) => void;
  onMute: (p: Participant) => void;
  onRemove: (p: Participant) => void;
  onLobby: (lobby: boolean) => void;
}) {
  const [copied, setCopied] = useState(false);
  const lobbyId = useId();
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        {waiting.length > 0 && (
          <>
            <div className="px-4 pt-3 pb-1 font-medium text-muted-foreground text-xs">Waiting to join · {waiting.length}</div>
            <ul className="px-2">
              {waiting.map((w) => (
                <li className="flex min-h-11 items-center gap-2.5 rounded-lg px-2 py-1" key={w.id}>
                  <span className="min-w-0 flex-1 truncate font-medium">{w.name}</span>
                  <Button aria-label={`Deny ${w.name}`} onClick={() => onDecide(w.id, false)} size="xs" variant="ghost">
                    Deny
                  </Button>
                  <Button aria-label={`Admit ${w.name}`} onClick={() => onDecide(w.id, true)} size="xs">
                    Admit
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="px-4 pt-3 pb-1 font-medium text-muted-foreground text-xs">In the meeting · {participants.length}</div>
        <ul className="px-2 pb-2">
          {participants.map((p) => (
            <PersonRow hostIdentity={hostIdentity} isHost={isHost} key={p.identity} onMute={onMute} onRemove={onRemove} person={p} />
          ))}
        </ul>
      </div>
      <div className="flex flex-col gap-3 border-t p-3">
        {isHost && (
          <div className="flex items-center gap-2">
            <Switch checked={lobby} id={lobbyId} onCheckedChange={onLobby} />
            <Label className="font-normal" htmlFor={lobbyId}>
              Guests wait to be let in
            </Label>
          </div>
        )}
        <Button className="w-full" onClick={async () => setCopied(await copyText(joinLink(code)))} variant="outline">
          {copied ? <CheckIcon /> : <LinkIcon />}
          {copied ? "Link copied" : "Copy the meeting link"}
        </Button>
      </div>
    </div>
  );
}

function PersonRow({
  person,
  hostIdentity,
  isHost,
  onMute,
  onRemove,
}: {
  person: Participant;
  hostIdentity: string;
  isHost: boolean;
  onMute: (p: Participant) => void;
  onRemove: (p: Participant) => void;
}) {
  const hand = useParticipantAttribute("hand", { participant: person }) === "1";
  const name = person.name || "Someone";
  // Guests get an identity that starts with "g_" from the app server; a name cannot fake it.
  const tag = person.identity === hostIdentity ? "Host" : person.identity.startsWith("g_") ? "Guest" : null;
  return (
    <li className="flex min-h-11 items-center gap-2.5 rounded-lg px-2 py-1">
      <Avatar className="size-7 shrink-0">
        <AvatarFallback className="bg-teal-500/16 text-[11px] text-teal-800 dark:text-teal-400">{initials(name)}</AvatarFallback>
      </Avatar>
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className="truncate font-medium">{name}</span>
        {person.isLocal && <span className="text-muted-foreground text-xs">you</span>}
        {tag && <span className="rounded-full bg-muted px-1.5 py-px font-medium text-[10px] text-muted-foreground">{tag}</span>}
      </span>
      <span className="flex items-center gap-1.5 text-muted-foreground [&_svg]:size-4">
        {hand && <HandIcon aria-label="Hand raised" className="text-amber-500 dark:text-amber-400" />}
        {!person.isCameraEnabled && <VideoOffIcon aria-label="Camera off" />}
        {person.isMicrophoneEnabled ? <MicIcon aria-label="Microphone on" /> : <MicOffIcon aria-label="Muted" className="text-destructive-foreground" />}
      </span>
      {isHost && !person.isLocal && (
        <Menu>
          <MenuTrigger aria-label={`Options for ${name}`} render={<Button className="-me-1" size="icon-sm" variant="ghost" />}>
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end" className="w-48">
            <MenuItem disabled={!person.isMicrophoneEnabled} onClick={() => onMute(person)}>
              <MicOffIcon /> Mute
            </MenuItem>
            <MenuItem onClick={() => onRemove(person)} variant="destructive">
              <XIcon /> Remove from the meeting
            </MenuItem>
          </MenuPopup>
        </Menu>
      )}
    </li>
  );
}
