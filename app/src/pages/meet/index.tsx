import { CheckIcon, LinkIcon, PencilIcon, PlusIcon, Trash2Icon, VideoIcon } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useDeepLink } from "@/lib/nav";
import { cn } from "@/lib/utils";
import { type ApiMeeting, api, copyText, joinLink, joinPath } from "./api";

const day = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });

export default function Meet() {
  const [meetings, setMeetings] = useState<ApiMeeting[] | null>(null);
  const [configured, setConfigured] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  // /meet?meeting=<id> points at one meeting in the list. /meet?new=1 starts a new one.
  const [marked, setMarked] = useState<string | null>(null);
  useDeepLink("meet", ["meeting", "new"], (query) => {
    if (query.has("new")) setCreating(true);
    setMarked(query.get("meeting"));
  });

  const load = useCallback(async () => {
    try {
      const data = await api<{ configured: boolean; meetings: ApiMeeting[] }>("");
      setConfigured(data.configured);
      setMeetings(data.meetings);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  // The count of people in each meeting changes without this page doing anything.
  useEffect(() => {
    load();
    const timer = setInterval(() => document.visibilityState === "visible" && load(), 15_000);
    return () => clearInterval(timer);
  }, [load]);

  /** Runs one change and shows what the server said when it fails. */
  const run = async (work: () => Promise<unknown>) => {
    let problem: string | null = null;
    try {
      await work();
    } catch (err) {
      problem = (err as Error).message;
    }
    await load();
    if (problem) setError(problem);
  };

  if (!configured) {
    return (
      <Empty className="h-full">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <VideoIcon />
          </EmptyMedia>
          <EmptyTitle>Meetings are not configured</EmptyTitle>
          <EmptyDescription>
            Meetings need a LiveKit server. Set LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET on the app server.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 py-8 sm:px-6 sm:py-12">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-64">
            <h1 className="font-semibold text-xl tracking-tight">Meet</h1>
            <p className="mt-1 text-muted-foreground">A meeting keeps its link, so you can use it again. People without an account can join with it.</p>
          </div>
          <Button onClick={() => setCreating(true)}>
            <PlusIcon />
            New meeting
          </Button>
        </div>

        {error && (
          <p className="text-destructive-foreground text-sm" role="alert">
            {error}
            {meetings ? "" : " The list could not be loaded."}
          </p>
        )}

        {meetings === null ? (
          !error && (
            <ul className="divide-y rounded-xl border bg-card">
              {[0, 1, 2].map((i) => (
                <li className="flex items-center gap-3 px-4 py-3.5" key={i}>
                  <div className="flex-1 space-y-1.5">
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-3 w-44" />
                  </div>
                  <Skeleton className="h-8 w-14" />
                </li>
              ))}
            </ul>
          )
        ) : meetings.length === 0 ? (
          <Empty className="rounded-xl border border-dashed md:py-12">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <VideoIcon />
              </EmptyMedia>
              <EmptyTitle>No meetings yet</EmptyTitle>
              <EmptyDescription>Make one to get a link you can send to anyone.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ul className="divide-y rounded-xl border bg-card">
            {meetings.map((m) => (
              <MeetingRow
                key={m.id}
                marked={marked === m.id}
                meeting={m}
                onRename={(title) => run(() => api(`/${m.id}`, "PATCH", { title }))}
                onDelete={() => run(() => api(`/${m.id}`, "DELETE"))}
                onLobby={(lobby) => run(() => api(`/${m.id}`, "PATCH", { lobby }))}
              />
            ))}
          </ul>
        )}
      </div>

      {creating && <NewMeeting onClose={() => setCreating(false)} onCreated={load} />}
    </div>
  );
}

function MeetingRow({
  meeting,
  marked,
  onDelete,
  onLobby,
  onRename,
}: {
  meeting: ApiMeeting;
  /** A link from elsewhere pointed at this one. */
  marked: boolean;
  onDelete: () => Promise<void>;
  onLobby: (lobby: boolean) => Promise<void>;
  onRename: (title: string) => Promise<void>;
}) {
  const [copied, setCopied] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const switchId = useId();
  const row = useRef<HTMLLIElement>(null);

  useEffect(() => {
    if (marked) row.current?.scrollIntoView({ block: "center" });
  }, [marked]);

  const rename = async (event: FormEvent) => {
    event.preventDefault();
    const title = renaming?.trim() ?? "";
    if (!title || title === meeting.title) return setRenaming(null);
    setBusy(true);
    await onRename(title);
    setBusy(false);
    setRenaming(null);
  };

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <li className={cn("flex flex-col gap-2.5 px-4 py-3.5", marked && "bg-accent/50")} ref={row}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {renaming !== null ? (
          <form className="flex min-w-40 flex-1 items-center gap-2" onSubmit={rename}>
            <Input
              aria-label="Meeting title"
              autoFocus
              maxLength={120}
              onChange={(e) => setRenaming(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setRenaming(null)}
              value={renaming}
            />
            <Button disabled={!renaming.trim()} loading={busy} size="sm" type="submit">
              Save
            </Button>
            <Button onClick={() => setRenaming(null)} size="sm" type="button" variant="ghost">
              Cancel
            </Button>
          </form>
        ) : (
          <div className="min-w-40 flex-1">
            <div className="flex items-center gap-1">
              <span className="truncate font-medium">{meeting.title}</span>
              <Button aria-label={`Rename ${meeting.title}`} className="text-muted-foreground" onClick={() => setRenaming(meeting.title)} size="icon-xs" variant="ghost">
                <PencilIcon />
              </Button>
              {meeting.people > 0 && <Badge variant="success">{meeting.people} in it now</Badge>}
            </div>
            <div className="truncate text-muted-foreground text-xs">Made {day.format(meeting.createdAt)}</div>
          </div>
        )}
        <div className="flex items-center gap-1.5">
          <Button onClick={async () => setCopied(await copyText(joinLink(meeting.code)))} size="sm" variant="outline">
            {copied ? <CheckIcon /> : <LinkIcon />}
            {copied ? "Copied" : "Copy link"}
          </Button>
          <Button render={<a href={joinPath(meeting.code)} />} size="sm">
            Join
          </Button>
          <Button aria-label={`Delete ${meeting.title}`} onClick={() => setRemoving(!removing)} size="icon-sm" variant="ghost">
            <Trash2Icon />
          </Button>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Switch
          checked={meeting.lobby}
          disabled={busy}
          id={switchId}
          onCheckedChange={async (lobby) => {
            setBusy(true);
            await onLobby(lobby);
            setBusy(false);
          }}
        />
        <Label className="font-normal text-muted-foreground" htmlFor={switchId}>
          {meeting.lobby ? "Guests wait until someone lets them in" : "Anyone with the link joins straight away"}
        </Label>
      </div>
      {removing && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/60 p-2 text-sm">
          <span className="min-w-0 flex-1 basis-48">Delete this meeting? Its link stops working and anyone in it is disconnected.</span>
          <Button onClick={() => setRemoving(false)} size="sm" variant="ghost">
            Keep
          </Button>
          <Button
            loading={busy}
            onClick={async () => {
              setBusy(true);
              await onDelete();
              setBusy(false);
            }}
            size="sm"
            variant="destructive"
          >
            Delete
          </Button>
        </div>
      )}
    </li>
  );
}

function NewMeeting({ onClose, onCreated }: { onClose: () => void; onCreated: () => Promise<void> }) {
  const [title, setTitle] = useState("");
  const [lobby, setLobby] = useState(false);
  const [busy, setBusy] = useState<"create" | "join" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const titleId = useId();
  const lobbyId = useId();

  const create = async (join: boolean) => {
    if (busy) return;
    setBusy(join ? "join" : "create");
    setError(null);
    try {
      const meeting = await api<ApiMeeting>("", "POST", { title: title.trim(), lobby });
      if (join) {
        location.assign(joinPath(meeting.code));
        return;
      }
      await onCreated();
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setBusy(null);
    }
  };

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogPopup>
        <form
          className="contents"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            create(true);
          }}
        >
          <DialogHeader>
            <DialogTitle>New meeting</DialogTitle>
            <DialogDescription>Join it now, or keep it as a room to use later. The link stays the same.</DialogDescription>
          </DialogHeader>
          <DialogPanel className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={titleId}>Title</Label>
              <Input autoFocus id={titleId} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder="Meeting" value={title} />
            </div>
            <div className="flex items-start gap-2.5">
              <Switch checked={lobby} className="mt-0.5" id={lobbyId} onCheckedChange={setLobby} />
              <div className="flex flex-col gap-0.5">
                <Label htmlFor={lobbyId}>Guests wait to be let in</Label>
                <p className="text-muted-foreground text-xs">People without an account wait until someone signed in admits them. You can change this later.</p>
              </div>
            </div>
            {error && (
              <p className="text-destructive-foreground text-sm" role="alert">
                {error}
              </p>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button disabled={busy !== null} loading={busy === "create"} onClick={() => create(false)} type="button" variant="outline">
              Create
            </Button>
            <Button disabled={busy !== null} loading={busy === "join"} type="submit">
              Create and join
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
