// The chat page's dialogs: new channel, new direct message, browse channels,
// your name, and a conversation's details (members, invite, rename, leave).

import { HashIcon, LockIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { api, ApiError, type DirectoryChannel, type Member, type RoomRow } from "./api";
import { PersonAvatar } from "./parts";

const say = (error: unknown) => (error instanceof ApiError ? error.message : "Something went wrong.");

function Problem({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <p className="text-destructive-foreground text-sm" role="alert">
      {children}
    </p>
  );
}

/** A dialog whose contents are only mounted while it is open, so each opening starts clean. */
function Sheet({ open, onClose, children, className }: { open: boolean; onClose: () => void; children: ReactNode; className?: string }) {
  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open={open}>
      <DialogPopup className={className}>{open && children}</DialogPopup>
    </Dialog>
  );
}

interface DialogProps {
  open: boolean;
  onClose: () => void;
}

export function NewChannelDialog({ open, onClose, onCreated }: DialogProps & { onCreated: (id: string) => void }) {
  return (
    <Sheet onClose={onClose} open={open}>
      <NewChannel onClose={onClose} onCreated={onCreated} />
    </Sheet>
  );
}

function NewChannel({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const id = useId();
  const [name, setName] = useState("");
  const [topic, setTopic] = useState("");
  const [visibility, setVisibility] = useState<"private" | "public">("private");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setError("Give the channel a name.");
    setBusy(true);
    setError(null);
    try {
      onCreated((await api.createChannel({ name: name.trim(), topic: topic.trim(), visibility })).id);
    } catch (problem) {
      setError(say(problem));
      setBusy(false);
    }
  };
  const choice = (value: "private" | "public", Icon: typeof LockIcon, title: string, detail: string) => (
    <label
      className={cn(
        "flex cursor-pointer items-start gap-3 rounded-xl border p-3 has-focus-visible:ring-2 has-focus-visible:ring-ring",
        visibility === value ? "border-foreground/40 bg-accent/60" : "hover:bg-accent/40",
      )}
    >
      <input checked={visibility === value} className="sr-only" name={`${id}-visibility`} onChange={() => setVisibility(value)} type="radio" />
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0">
        <span className="block font-medium">{title}</span>
        <span className="block text-muted-foreground text-xs">{detail}</span>
      </span>
    </label>
  );

  return (
    <form className="contents" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>New channel</DialogTitle>
        <DialogDescription>A channel is a conversation with a name, for a team or a subject.</DialogDescription>
      </DialogHeader>
      <DialogPanel className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-name`}>Name</Label>
          <Input autoFocus id={`${id}-name`} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Launch plan" value={name} />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-topic`}>Topic (optional)</Label>
          <Input id={`${id}-topic`} maxLength={300} onChange={(e) => setTopic(e.target.value)} placeholder="What this channel is for" value={topic} />
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 font-medium text-sm">Who can see it</legend>
          {choice("private", LockIcon, "Private", "Only people who are invited can find it and read it.")}
          {choice("public", HashIcon, "Everyone on this server", "Anyone with an account here can find it and join.")}
        </fieldset>
        <Problem>{error}</Problem>
      </DialogPanel>
      <DialogFooter>
        <Button onClick={onClose} type="button" variant="outline">
          Cancel
        </Button>
        <Button loading={busy} type="submit">
          Create channel
        </Button>
      </DialogFooter>
    </form>
  );
}

/** A field for someone's handle, showing the fixed parts around it. */
function HandleField({ id, value, onChange, server }: { id: string; value: string; onChange: (value: string) => void; server: string }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <span aria-hidden className="text-muted-foreground">
        @
      </span>
      <Input
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect="off"
        autoFocus
        className="min-w-0 flex-1"
        id={id}
        onChange={(e) => onChange(e.target.value.replace(/^@/, "").split(":")[0]!.toLowerCase())}
        placeholder="handle"
        spellCheck={false}
        value={value}
      />
      <span aria-hidden className="min-w-0 max-w-[45%] truncate text-muted-foreground">
        :{server}
      </span>
    </div>
  );
}

export function NewDmDialog({ open, onClose, server, onOpened }: DialogProps & { server: string; onOpened: (id: string) => void }) {
  return (
    <Sheet className="max-w-md" onClose={onClose} open={open}>
      <NewDm onClose={onClose} onOpened={onOpened} server={server} />
    </Sheet>
  );
}

function NewDm({ onClose, server, onOpened }: { onClose: () => void; server: string; onOpened: (id: string) => void }) {
  const id = useId();
  const [handle, setHandle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!handle.trim()) return setError("Enter the handle of the person to message.");
    setBusy(true);
    setError(null);
    try {
      onOpened((await api.openDm(handle.trim())).id);
    } catch (problem) {
      setError(say(problem));
      setBusy(false);
    }
  };
  return (
    <form className="contents" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>New direct message</DialogTitle>
        <DialogDescription>A conversation between you and one other person. They get an invite to accept.</DialogDescription>
      </DialogHeader>
      <DialogPanel className="flex flex-col gap-2">
        <Label htmlFor={`${id}-handle`}>Their handle</Label>
        <HandleField id={`${id}-handle`} onChange={setHandle} server={server} value={handle} />
        <Problem>{error}</Problem>
      </DialogPanel>
      <DialogFooter>
        <Button onClick={onClose} type="button" variant="outline">
          Cancel
        </Button>
        <Button loading={busy} type="submit">
          Open conversation
        </Button>
      </DialogFooter>
    </form>
  );
}

export function BrowseDialog({ open, onClose, joined, onOpen }: DialogProps & { joined: Set<string>; onOpen: (id: string) => void }) {
  return (
    <Sheet onClose={onClose} open={open}>
      <Browse joined={joined} onOpen={onOpen} />
    </Sheet>
  );
}

function Browse({ joined, onOpen }: { joined: Set<string>; onOpen: (id: string) => void }) {
  const [term, setTerm] = useState("");
  const [channels, setChannels] = useState<DirectoryChannel[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    const timer = setTimeout(
      () => {
        api
          .directory(term.trim())
          .then((found) => {
            if (stale) return;
            setChannels(found.channels);
            setError(null);
          })
          .catch((problem) => !stale && setError(say(problem)));
      },
      term ? 250 : 0,
    );
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [term]);

  const join = async (id: string) => {
    setJoining(id);
    setError(null);
    try {
      await api.join(id);
      onOpen(id);
    } catch (problem) {
      setError(say(problem));
      setJoining(null);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Browse channels</DialogTitle>
        <DialogDescription>Channels that everyone on this server can join.</DialogDescription>
        <Input aria-label="Search channels" autoFocus onChange={(e) => setTerm(e.target.value)} placeholder="Search by name or topic" type="search" value={term} />
      </DialogHeader>
      <DialogPanel className="min-h-40">
        <Problem>{error}</Problem>
        {!channels && !error && (
          <ul aria-busy="true" className="flex flex-col gap-3">
            {[0, 1, 2].map((i) => (
              <li className="flex items-center gap-3" key={i}>
                <Skeleton className="size-9 rounded-lg" />
                <Skeleton className="h-4 flex-1" />
              </li>
            ))}
          </ul>
        )}
        {channels?.length === 0 && (
          <p className="py-8 text-center text-muted-foreground">
            {term.trim() ? "No channel matches that." : "There are no channels open to everyone yet. Create one and choose “Everyone on this server”."}
          </p>
        )}
        <ul className="flex flex-col gap-1">
          {channels?.map((channel) => (
            <li className="flex items-center gap-3 rounded-lg py-1.5" key={channel.id}>
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border text-muted-foreground">
                <HashIcon className="size-4" />
              </span>
              <span className="min-w-0 flex-1 leading-tight">
                <span className="block truncate font-medium">{channel.name}</span>
                <span className="block truncate text-muted-foreground text-xs">
                  {channel.members === 1 ? "1 member" : `${channel.members} members`}
                  {channel.topic && ` · ${channel.topic}`}
                </span>
              </span>
              {joined.has(channel.id) ? (
                <Button onClick={() => onOpen(channel.id)} size="sm" variant="outline">
                  Open
                </Button>
              ) : (
                <Button disabled={joining !== null} loading={joining === channel.id} onClick={() => join(channel.id)} size="sm">
                  Join
                </Button>
              )}
            </li>
          ))}
        </ul>
      </DialogPanel>
    </>
  );
}

export function ProfileDialog({ open, onClose }: DialogProps) {
  return (
    <Sheet className="max-w-md" onClose={onClose} open={open}>
      <Profile onClose={onClose} />
    </Sheet>
  );
}

function Profile({ onClose }: { onClose: () => void }) {
  const id = useId();
  const [me, setMe] = useState<{ handle: string; server: string } | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api
      .me()
      .then((found) => {
        setMe(found);
        setName(found.name);
      })
      .catch((problem) => setError(say(problem)));
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setError("Enter a name.");
    setBusy(true);
    setError(null);
    try {
      await api.setName(name.trim());
      onClose();
    } catch (problem) {
      setError(say(problem));
      setBusy(false);
    }
  };
  return (
    <form className="contents" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>Your name in chat</DialogTitle>
        <DialogDescription>
          Shown next to your messages. People reach you by your handle{me ? `, @${me.handle}:${me.server}` : ""}, which stays the same.
        </DialogDescription>
      </DialogHeader>
      <DialogPanel className="flex flex-col gap-2">
        <Label htmlFor={`${id}-name`}>Name</Label>
        {me ? <Input autoFocus id={`${id}-name`} maxLength={64} onChange={(e) => setName(e.target.value)} value={name} /> : !error && <Skeleton className="h-8.5 w-full" />}
        <Problem>{error}</Problem>
      </DialogPanel>
      <DialogFooter>
        <Button onClick={onClose} type="button" variant="outline">
          Cancel
        </Button>
        <Button disabled={!me} loading={busy} type="submit">
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}

export function DetailsDialog({ room, server, onClose, onLeft }: { room: RoomRow | null; server: string; onClose: () => void; onLeft: (id: string) => void }) {
  return (
    <Sheet onClose={onClose} open={room !== null}>
      {room && <Details onLeft={onLeft} room={room} server={server} />}
    </Sheet>
  );
}

function Details({ room, server, onLeft }: { room: RoomRow; server: string; onLeft: (id: string) => void }) {
  const id = useId();
  const channel = room.kind === "channel";
  const [members, setMembers] = useState<Member[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [handle, setHandle] = useState("");
  const [inviteState, setInviteState] = useState<{ busy?: boolean; error?: string; done?: string }>({});
  const [name, setName] = useState(room.name);
  const [topic, setTopic] = useState(room.topic);
  const [saveState, setSaveState] = useState<{ busy?: boolean; error?: string; done?: boolean }>({});
  const [leaving, setLeaving] = useState<"ask" | "busy" | null>(null);
  const [leaveError, setLeaveError] = useState<string | null>(null);

  // The count changes when someone joins or leaves, which is the moment to fetch the list again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refetch when the member count changes
  useEffect(() => {
    let stale = false;
    api
      .members(room.id)
      .then((found) => !stale && (setMembers(found.members), setLoadError(null)))
      .catch((problem) => !stale && setLoadError(say(problem)));
    return () => {
      stale = true;
    };
  }, [room.id, room.members]);

  const invite = async (e: FormEvent) => {
    e.preventDefault();
    if (!handle.trim()) return setInviteState({ error: "Enter a handle." });
    setInviteState({ busy: true });
    try {
      const person = await api.invite(room.id, handle.trim());
      setInviteState({ done: `${person.name} was invited.` });
      setHandle("");
      api.members(room.id).then((found) => setMembers(found.members), () => {});
    } catch (problem) {
      setInviteState({ error: say(problem) });
    }
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setSaveState({ error: "The channel needs a name." });
    const change: { name?: string; topic?: string } = {};
    if (name.trim() !== room.name) change.name = name.trim();
    if (topic.trim() !== room.topic) change.topic = topic.trim();
    if (!Object.keys(change).length) return setSaveState({ done: true });
    setSaveState({ busy: true });
    try {
      await api.update(room.id, change);
      setSaveState({ done: true });
    } catch (problem) {
      setSaveState({ error: say(problem) });
    }
  };
  const leave = async () => {
    setLeaving("busy");
    setLeaveError(null);
    try {
      await api.leave(room.id);
      onLeft(room.id);
    } catch (problem) {
      setLeaveError(say(problem));
      setLeaving(null);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle className="truncate pe-8">{channel ? `#${room.name}` : room.name}</DialogTitle>
        <DialogDescription>
          {channel
            ? room.private
              ? "A private channel. Only people who are invited can read it."
              : "Open to everyone on this server."
            : `A direct conversation${room.with ? ` with @${room.with.handle}` : ""}.`}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel className="flex flex-col gap-6">
        {channel && room.can.rename && (
          <form className="flex flex-col gap-3" onSubmit={save}>
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${id}-name`}>Name</Label>
              <Input id={`${id}-name`} maxLength={80} onChange={(e) => setName(e.target.value)} value={name} />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${id}-topic`}>Topic</Label>
              <Textarea id={`${id}-topic`} maxLength={300} onChange={(e) => setTopic(e.target.value)} rows={2} value={topic} />
            </div>
            <div className="flex items-center gap-3">
              <Button loading={saveState.busy} size="sm" type="submit" variant="outline">
                Save name and topic
              </Button>
              {saveState.done && (
                <span className="text-muted-foreground text-xs" role="status">
                  Saved
                </span>
              )}
            </div>
            <Problem>{saveState.error}</Problem>
          </form>
        )}
        {channel && !room.can.rename && room.topic && (
          <div>
            <h3 className="font-medium text-sm">Topic</h3>
            <p className="mt-1 text-pretty text-muted-foreground [overflow-wrap:anywhere]">{room.topic}</p>
          </div>
        )}

        <section aria-labelledby={`${id}-members`}>
          <h3 className="font-medium text-sm" id={`${id}-members`}>
            {members ? (members.length === 1 ? "1 person" : `${members.length} people`) : "People"}
          </h3>
          <Problem>{loadError}</Problem>
          <ul className="mt-2 flex flex-col gap-0.5">
            {!members &&
              !loadError &&
              [0, 1].map((i) => (
                <li className="flex h-10 items-center gap-2.5" key={i}>
                  <Skeleton className="size-7 rounded-lg" />
                  <Skeleton className="h-4 w-32" />
                </li>
              ))}
            {members?.map((member) => (
              <li className="flex min-h-10 items-center gap-2.5" key={member.id}>
                <PersonAvatar id={member.id} name={member.name} size="size-7" />
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="block truncate font-medium">
                    {member.name}
                    {member.me && <span className="font-normal text-muted-foreground"> (you)</span>}
                  </span>
                  <span className="block truncate text-muted-foreground text-xs">@{member.handle}</span>
                </span>
                {member.invited ? <Badge variant="outline">Invited</Badge> : member.role && <Badge variant="outline">{member.role}</Badge>}
              </li>
            ))}
          </ul>
        </section>

        {channel && room.can.invite && (
          <form className="flex flex-col gap-2" onSubmit={invite}>
            <Label htmlFor={`${id}-invite`}>Invite someone by handle</Label>
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-48 flex-1">
                <HandleField id={`${id}-invite`} onChange={setHandle} server={server} value={handle} />
              </div>
              <Button loading={inviteState.busy} size="sm" type="submit">
                Invite
              </Button>
            </div>
            <Problem>{inviteState.error}</Problem>
            {inviteState.done && (
              <p className="text-muted-foreground text-sm" role="status">
                {inviteState.done}
              </p>
            )}
          </form>
        )}
      </DialogPanel>
      <DialogFooter className="sm:justify-between">
        {leaving ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm">{channel ? "Leave this channel?" : "Leave this conversation?"}</span>
            <Button loading={leaving === "busy"} onClick={leave} size="sm" variant="destructive">
              Leave
            </Button>
            <Button disabled={leaving === "busy"} onClick={() => setLeaving(null)} size="sm" variant="outline">
              Stay
            </Button>
          </div>
        ) : (
          <Button onClick={() => setLeaving("ask")} variant="destructive-outline">
            {channel ? "Leave channel" : "Leave conversation"}
          </Button>
        )}
        <Problem>{leaveError}</Problem>
      </DialogFooter>
    </>
  );
}
