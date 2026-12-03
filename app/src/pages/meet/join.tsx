// The page behind a meeting link, /join/<code>. It works with or without an account:
// someone signed in joins as themselves, anyone else types a name and joins as a guest.

import { createLocalAudioTrack, createLocalVideoTrack, type LocalAudioTrack, type LocalVideoTrack, Room } from "livekit-client";
import { MicIcon, MicOffIcon, PhoneOffIcon, VideoIcon, VideoOffIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { type Admission, ApiError, api, initials, type JoinAnswer } from "./api";
import { type Choices, type ExitReason, MeetingRoom } from "./room";

type Stage =
  | { at: "loading" }
  | { at: "unavailable"; title: string; text: string }
  | { at: "prejoin" }
  | { at: "waiting"; ticket: string }
  | { at: "room"; admission: Admission }
  | { at: "after"; why: ExitReason | "denied" | "expired" };

const AFTER: Record<ExitReason | "denied" | "expired", { title: string; text: string; again: string | null }> = {
  left: { title: "You left the meeting", text: "You can come back while the meeting is still going.", again: "Rejoin" },
  ended: { title: "The meeting has ended", text: "The host ended it for everyone.", again: null },
  removed: { title: "You were removed from the meeting", text: "The host removed you.", again: null },
  lost: { title: "The connection was lost", text: "Check your network, then join again.", again: "Join again" },
  failed: { title: "Could not connect to the meeting", text: "The meeting server did not answer. Try again in a moment.", again: "Try again" },
  denied: { title: "You were not let in", text: "Someone in the meeting declined your request to join.", again: null },
  expired: { title: "Your request ran out", text: "Nobody answered in time, or this page was in the background for too long.", again: "Ask again" },
};

const saved = (): Partial<Choices & { name: string }> => {
  try {
    return JSON.parse(localStorage.getItem("meet-choices") ?? "{}") ?? {};
  } catch {
    return {};
  }
};

export default function JoinMeeting({ user }: { user: { name: string } | null }) {
  const code = location.pathname.split("/")[2] ?? "";
  const [stage, setStage] = useState<Stage>({ at: "loading" });
  const [info, setInfo] = useState<{ title: string; lobby: boolean } | null>(null);
  const [choices, setChoices] = useState<Choices>(() => {
    const s = saved();
    return { mic: s.mic !== false, cam: s.cam !== false, micId: s.micId ?? "", camId: s.camId ?? "" };
  });
  const [name, setName] = useState(() => saved().name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ configured: boolean; title: string; lobby: boolean }>(`/public/${encodeURIComponent(code)}`)
      .then((data) => {
        setInfo(data);
        document.title = data.title;
        setStage(
          data.configured ? { at: "prejoin" } : { at: "unavailable", title: "Meetings are not configured", text: "This server has no meeting server set up yet." },
        );
      })
      .catch((err: ApiError) =>
        setStage(
          err.status === 404
            ? { at: "unavailable", title: "This meeting does not exist", text: "The link may be wrong, or the meeting was deleted." }
            : { at: "unavailable", title: "The meeting could not be opened", text: err.message },
        ),
      );
  }, [code]);

  const answer = (reply: JoinAnswer) => {
    if (reply.status === "admitted") setStage({ at: "room", admission: reply });
    else if (reply.status === "denied") setStage({ at: "after", why: "denied" });
    else if (reply.ticket) setStage({ at: "waiting", ticket: reply.ticket });
  };

  // While waiting, ask every two seconds whether someone has let us in.
  const ticket = stage.at === "waiting" ? stage.ticket : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: one loop per ticket
  useEffect(() => {
    if (!ticket) return;
    let live = true;
    const timer = setInterval(async () => {
      try {
        const reply = await api<JoinAnswer>(`/public/${encodeURIComponent(code)}/wait`, "POST", { ticket });
        if (live && reply.status !== "waiting") answer(reply);
      } catch (err) {
        if (live && (err as ApiError).status === 404) setStage({ at: "after", why: "expired" });
      }
    }, 2000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [ticket, code]);

  const join = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      localStorage.setItem("meet-choices", JSON.stringify({ ...choices, name }));
    } catch {}
    try {
      answer(user ? await api<JoinAnswer>(`/join/${encodeURIComponent(code)}`, "POST") : await api<JoinAnswer>(`/public/${encodeURIComponent(code)}/join`, "POST", { name }));
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  };

  if (stage.at === "room") {
    return <MeetingRoom admission={stage.admission} choices={choices} code={code} onExit={(why) => setStage({ at: "after", why })} signedIn={user !== null} />;
  }

  if (stage.at === "loading") {
    return (
      <Shell>
        <Spinner className="text-muted-foreground" />
      </Shell>
    );
  }

  if (stage.at === "unavailable" || stage.at === "after") {
    const view = stage.at === "after" ? AFTER[stage.why] : { ...stage, again: null };
    return (
      <Shell>
        <div className="flex max-w-sm flex-col items-center gap-5 text-center">
          <span className="flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
            <PhoneOffIcon className="size-5" />
          </span>
          <div className="flex flex-col gap-1">
            <h1 className="text-balance font-semibold text-lg">{view.title}</h1>
            <p className="text-pretty text-muted-foreground">{view.text}</p>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            {view.again && <Button onClick={() => setStage({ at: "prejoin" })}>{view.again}</Button>}
            {user && (
              <Button render={<a href="/meet" />} variant="outline">
                Back to your meetings
              </Button>
            )}
          </div>
        </div>
      </Shell>
    );
  }

  if (stage.at === "waiting") {
    return (
      <Shell>
        <div aria-live="polite" className="flex max-w-sm flex-col items-center gap-5 text-center">
          <Spinner className="text-muted-foreground" />
          <div className="flex flex-col gap-1">
            <h1 className="text-balance font-semibold text-lg">Waiting to be let in</h1>
            <p className="text-pretty text-muted-foreground">Someone in {info?.title ?? "the meeting"} has to admit you. Keep this page open.</p>
          </div>
          <Button onClick={() => setStage({ at: "prejoin" })} variant="outline">
            Stop waiting
          </Button>
        </div>
      </Shell>
    );
  }

  return (
    <Shell>
      <PreJoin
        busy={busy}
        choices={choices}
        error={error}
        lobby={info?.lobby === true && !user}
        name={name}
        onChoices={setChoices}
        onJoin={join}
        onName={setName}
        title={info?.title ?? "Meeting"}
        user={user}
      />
    </Shell>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return <div className="flex min-h-dvh w-full items-center justify-center bg-background px-4 py-8 text-foreground text-sm">{children}</div>;
}

const deviceProblem = (err: Error, what: string) =>
  err.name === "NotAllowedError"
    ? `The browser blocked your ${what}. Allow it for this site to use it.`
    : err.name === "NotFoundError"
      ? `No ${what} was found.`
      : `Your ${what} could not be started.`;

/** Opens the camera or the microphone for the preview, and closes it when the choice changes. */
function usePreview<T extends LocalVideoTrack | LocalAudioTrack>(on: boolean, deviceId: string, make: (deviceId: string | undefined) => Promise<T>, what: string) {
  const [track, setTrack] = useState<T | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `make` and `what` are fixed per call site
  useEffect(() => {
    setProblem(null);
    if (!on) return;
    let live = true;
    let made: T | null = null;
    make(deviceId || undefined)
      .then((t) => {
        if (!live) return t.stop();
        made = t;
        setTrack(t);
      })
      .catch((err: Error) => live && setProblem(deviceProblem(err, what)));
    return () => {
      live = false;
      made?.stop();
      setTrack(null);
    };
  }, [on, deviceId]);
  return [track, problem] as const;
}

/** The cameras or microphones the browser will name. It names them only after one has been allowed. */
function useDevices(kind: MediaDeviceKind, allowed: boolean) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again once permission is given
  useEffect(() => {
    let live = true;
    const read = () =>
      Room.getLocalDevices(kind, false)
        .then((all) => live && setDevices(all.filter((d) => d.label)))
        .catch(() => {});
    read();
    navigator.mediaDevices?.addEventListener("devicechange", read);
    return () => {
      live = false;
      navigator.mediaDevices?.removeEventListener("devicechange", read);
    };
  }, [kind, allowed]);
  return devices;
}

/** How loud the microphone is, from 0 to 1, a few times a second. */
function useLevel(track: LocalAudioTrack | null) {
  const [level, setLevel] = useState(0);
  useEffect(() => {
    if (!track) return setLevel(0);
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 256;
    context.createMediaStreamSource(new MediaStream([track.mediaStreamTrack])).connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    const timer = setInterval(() => {
      analyser.getByteTimeDomainData(samples);
      let peak = 0;
      for (const s of samples) peak = Math.max(peak, Math.abs(s - 128) / 128);
      setLevel(peak);
    }, 120);
    return () => {
      clearInterval(timer);
      context.close().catch(() => {});
    };
  }, [track]);
  return level;
}

function PreJoin({
  title,
  user,
  lobby,
  name,
  onName,
  choices,
  onChoices,
  onJoin,
  busy,
  error,
}: {
  title: string;
  user: { name: string } | null;
  lobby: boolean;
  name: string;
  onName: (name: string) => void;
  choices: Choices;
  onChoices: (choices: Choices) => void;
  onJoin: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [camera, cameraProblem] = usePreview(choices.cam, choices.camId, (deviceId) => createLocalVideoTrack({ deviceId }), "camera");
  const [mic, micProblem] = usePreview(choices.mic, choices.micId, (deviceId) => createLocalAudioTrack({ deviceId }), "microphone");
  const cameras = useDevices("videoinput", camera !== null);
  const mics = useDevices("audioinput", mic !== null);
  const level = useLevel(mic);
  const video = useRef<HTMLVideoElement>(null);
  const nameId = useId();
  const camId = useId();
  const muteId = useId();
  const shown = user?.name ?? name;

  useEffect(() => {
    const el = video.current;
    if (!camera || !el) return;
    camera.attach(el);
    return () => {
      camera.detach(el);
    };
  }, [camera]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    onJoin();
  };

  return (
    <form className="flex w-full max-w-md flex-col gap-5" onSubmit={submit}>
      <div>
        <h1 className="text-balance font-semibold text-xl tracking-tight">{title}</h1>
        <p className="mt-1 text-muted-foreground">
          {user ? `You will join as ${user.name}.` : lobby ? "Someone in the meeting lets guests in. You will wait until they do." : "Check your camera and microphone, then join."}
        </p>
      </div>

      <div className="relative aspect-video w-full overflow-hidden rounded-2xl bg-muted">
        {/* biome-ignore lint/a11y/useMediaCaption: a live camera preview has no captions */}
        <video aria-label="Camera preview" className={cn("size-full -scale-x-100 object-cover", !camera && "hidden")} muted playsInline ref={video} />
        {!camera && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center">
            {shown.trim() ? (
              <span className="flex size-16 items-center justify-center rounded-full bg-teal-500/16 font-semibold text-teal-800 text-xl dark:text-teal-400">{initials(shown.trim())}</span>
            ) : (
              <VideoOffIcon className="size-6 text-muted-foreground" />
            )}
            <span className="text-muted-foreground text-xs">{choices.cam ? (cameraProblem ?? "Starting the camera") : "Your camera is off"}</span>
          </div>
        )}
        <div className="absolute bottom-2 left-2 flex h-6 items-center gap-1.5 rounded-md bg-background/85 px-2 text-xs shadow-xs/5 backdrop-blur-sm">
          {choices.mic && mic ? (
            <>
              <MicIcon className="size-3.5" />
              <span aria-label="Microphone level" className="flex h-1.5 w-14 overflow-hidden rounded-full bg-muted-foreground/20" role="img">
                <span className="h-full rounded-full bg-emerald-500 transition-[width] duration-100" style={{ width: `${Math.min(100, Math.round(level * 160))}%` }} />
              </span>
            </>
          ) : (
            <>
              <MicOffIcon className="size-3.5 text-destructive-foreground" />
              <span>{choices.mic ? (micProblem ? "No microphone" : "Starting") : "Muted"}</span>
            </>
          )}
        </div>
      </div>

      {micProblem && choices.mic && (
        <p className="text-muted-foreground text-xs" role="status">
          {micProblem}
        </p>
      )}

      <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex items-center gap-2">
            <Switch checked={choices.cam} id={camId} onCheckedChange={(cam) => onChoices({ ...choices, cam })} />
            <Label htmlFor={camId}>
              <VideoIcon className="size-4 text-muted-foreground" /> Camera on
            </Label>
          </div>
          <DevicePick devices={cameras} label="Camera" onChange={(id) => onChoices({ ...choices, camId: id })} value={choices.camId} />
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex items-center gap-2">
            <Switch checked={!choices.mic} id={muteId} onCheckedChange={(muted) => onChoices({ ...choices, mic: !muted })} />
            <Label htmlFor={muteId}>
              <MicOffIcon className="size-4 text-muted-foreground" /> Join muted
            </Label>
          </div>
          <DevicePick devices={mics} label="Microphone" onChange={(id) => onChoices({ ...choices, micId: id })} value={choices.micId} />
        </div>
      </div>

      {!user && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={nameId}>Your name</Label>
          <Input autoComplete="name" autoFocus id={nameId} maxLength={60} onChange={(e) => onName(e.target.value)} placeholder="Shown to everyone in the meeting" required value={name} />
        </div>
      )}

      {error && (
        <p className="text-destructive-foreground text-sm" role="alert">
          {error}
        </p>
      )}

      <Button disabled={!user && !name.trim()} loading={busy} size="lg" type="submit">
        {lobby ? "Ask to join" : "Join the meeting"}
      </Button>
    </form>
  );
}

/** A picker over the named devices. Hidden until the browser names at least one. */
function DevicePick({ devices, value, onChange, label }: { devices: MediaDeviceInfo[]; value: string; onChange: (id: string) => void; label: string }) {
  if (devices.length === 0) return null;
  const items = devices.map((d) => ({ value: d.deviceId, label: d.label }));
  const current = items.some((i) => i.value === value) ? value : items[0]!.value;
  return (
    <Select items={items} onValueChange={(v) => v && onChange(v as string)} value={current}>
      <SelectTrigger aria-label={label} className="min-w-0" size="sm">
        <SelectValue />
      </SelectTrigger>
      <SelectPopup>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            <span className="truncate">{item.label}</span>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
