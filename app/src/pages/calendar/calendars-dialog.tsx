import { PlusIcon, Share2Icon, Trash2Icon, XIcon } from "lucide-react";
import { type FormEvent, useState } from "react";
import type { CalendarTone } from "@/components/calendar-week";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { type ApiCalendar, api, toneDot } from "./api";
import { Pick, TonePicker } from "./fields";

const ACCESS = [
  { value: "read" as const, label: "Can read" },
  { value: "write" as const, label: "Can change" },
];

/** Create, rename, recolour, share and delete calendars. */
export function CalendarsDialog({ calendars, onClose, onChanged }: { calendars: ApiCalendar[]; onClose: () => void; onChanged: () => Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [tone, setTone] = useState<CalendarTone>("violet");
  const [sharing, setSharing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  /** Runs one change, then reads the calendars again. */
  const run = async (work: () => Promise<unknown>) => {
    if (busy) return false;
    setBusy(true);
    setError(null);
    let ok = true;
    try {
      await work();
    } catch (err) {
      setError((err as Error).message);
      ok = false;
    }
    await onChanged();
    setBusy(false);
    return ok;
  };

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    if (await run(() => api("/calendars", "POST", { name, tone }))) setName("");
  };

  const mine = calendars.filter((c) => c.canManage);
  const others = calendars.filter((c) => !c.canManage);

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>Calendars</DialogTitle>
          <DialogDescription>Rename a calendar by typing over its name. Sharing lets someone else on this server read or change it.</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-5">
          {error && (
            <p className="text-destructive-foreground text-sm" role="alert">
              {error}
            </p>
          )}
          <ul className="flex flex-col gap-3">
            {mine.map((c) => (
              <li className="rounded-xl border p-2.5" key={c.id}>
                <div className="flex flex-wrap items-center gap-2">
                  <NameBox calendar={c} disabled={busy} onRename={(next) => run(() => api(`/calendars/${c.id}`, "PATCH", { name: next }))} />
                  <TonePicker disabled={busy} onChange={(next) => run(() => api(`/calendars/${c.id}`, "PATCH", { tone: next }))} value={c.tone} />
                  <div className="ms-auto flex">
                    <Button
                      aria-expanded={sharing === c.id}
                      aria-label={`Share ${c.name}`}
                      onClick={() => setSharing(sharing === c.id ? null : c.id)}
                      size="icon-sm"
                      variant={sharing === c.id || c.shares.length ? "secondary" : "ghost"}
                    >
                      <Share2Icon />
                    </Button>
                    <Button
                      aria-label={`Delete ${c.name}`}
                      disabled={c.isDefault || busy}
                      onClick={() => setRemoving(removing === c.id ? null : c.id)}
                      size="icon-sm"
                      title={c.isDefault ? "The default calendar cannot be deleted" : undefined}
                      variant="ghost"
                    >
                      <Trash2Icon />
                    </Button>
                  </div>
                </div>
                {c.isDefault && <p className="mt-1.5 ps-1 text-muted-foreground text-xs">Default calendar. Invitations land here.</p>}
                {removing === c.id && (
                  <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-muted/60 p-2 text-sm">
                    <span className="min-w-0 flex-1">Delete this calendar and every event in it?</span>
                    <Button onClick={() => setRemoving(null)} size="sm" variant="ghost">
                      Keep
                    </Button>
                    <Button loading={busy} onClick={() => run(() => api(`/calendars/${c.id}`, "DELETE")).then(() => setRemoving(null))} size="sm" variant="destructive">
                      Delete
                    </Button>
                  </div>
                )}
                {sharing === c.id && <Shares busy={busy} calendar={c} run={run} />}
              </li>
            ))}
          </ul>

          {others.length > 0 && (
            <div>
              <h3 className="mb-2 font-medium text-sm">Shared with you</h3>
              <ul className="flex flex-col gap-2">
                {others.map((c) => (
                  <li className="flex flex-wrap items-center gap-2 rounded-xl border p-2.5" key={c.id}>
                    <span className={cn("size-2.5 shrink-0 rounded-full", toneDot[c.tone])} />
                    <span className="min-w-0 flex-1 truncate">{c.name}</span>
                    <span className="text-muted-foreground text-xs">{c.canWrite ? "You can change it" : "Read only"}</span>
                    <TonePicker disabled={busy} onChange={(next) => run(() => api(`/calendars/${c.id}`, "PATCH", { tone: next }))} value={c.tone} />
                  </li>
                ))}
              </ul>
            </div>
          )}

          <form className="flex flex-col gap-2" onSubmit={add}>
            <h3 className="font-medium text-sm">New calendar</h3>
            <div className="flex flex-wrap items-center gap-2">
              <Input aria-label="Name of the new calendar" className="min-w-40 flex-1" maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Name" value={name} />
              <TonePicker onChange={setTone} value={tone} />
              <Button disabled={!name.trim()} loading={busy && name.trim() !== ""} type="submit" variant="outline">
                <PlusIcon />
                Add
              </Button>
            </div>
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button onClick={onClose} variant="outline">
            Done
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function NameBox({ calendar, disabled, onRename }: { calendar: ApiCalendar; disabled: boolean; onRename: (name: string) => void }) {
  const [value, setValue] = useState(calendar.name);
  const commit = () => {
    const next = value.trim();
    if (!next) setValue(calendar.name);
    else if (next !== calendar.name) onRename(next);
  };
  return (
    <Input
      aria-label="Calendar name"
      className="min-w-32 flex-1"
      disabled={disabled}
      maxLength={80}
      onBlur={commit}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
      value={value}
    />
  );
}

function Shares({ calendar, busy, run }: { calendar: ApiCalendar; busy: boolean; run: (work: () => Promise<unknown>) => Promise<boolean> }) {
  const [who, setWho] = useState("");
  const [access, setAccess] = useState<"read" | "write">("read");
  const path = `/calendars/${calendar.id}/shares`;
  const share = async (e: FormEvent) => {
    e.preventDefault();
    if (!who.trim()) return;
    if (await run(() => api(path, "PUT", { who, access }))) setWho("");
  };
  return (
    <div className="mt-2 flex flex-col gap-2 border-t pt-2">
      {calendar.shares.length === 0 ? (
        <p className="ps-1 text-muted-foreground text-xs">Not shared with anyone.</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {calendar.shares.map((s) => (
            <li className="flex items-center gap-2" key={s.id}>
              <span className="min-w-0 flex-1 truncate ps-1 text-sm">{s.who}</span>
              <Pick className="w-36" disabled={busy} items={ACCESS} label={`Access for ${s.who}`} onChange={(next) => run(() => api(path, "PUT", { id: s.id, access: next }))} size="sm" value={s.access} />
              <Button aria-label={`Stop sharing with ${s.who}`} disabled={busy} onClick={() => run(() => api(path, "PUT", { id: s.id, access: "none" }))} size="icon-sm" variant="ghost">
                <XIcon />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form className="flex flex-wrap items-center gap-2" onSubmit={share}>
        <Input aria-label="Handle to share with" autoCapitalize="none" autoComplete="off" className="min-w-32 flex-1" onChange={(e) => setWho(e.target.value)} placeholder="Handle" size="sm" value={who} />
        <Pick className="w-36" items={ACCESS} label="Access" onChange={setAccess} size="sm" value={access} />
        <Button disabled={!who.trim() || busy} size="sm" type="submit" variant="outline">
          Share
        </Button>
      </form>
    </div>
  );
}
