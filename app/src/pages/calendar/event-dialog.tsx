import { CalendarDaysIcon, ClockIcon, MapPinIcon, RepeatIcon, TextIcon, UsersIcon, VideoIcon, XIcon } from "lucide-react";
import { type FormEvent, useState } from "react";
import { LinkedText } from "@/components/linked-text";
import { PeopleSuggest } from "@/components/people-suggest";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { type ApiCalendar, type ApiEvent, type Repeat, addDays, api, at, clock, dayLabel, dayOf, minutesIn, repeatLabel, timeLabel, timeZone } from "./api";
import { Field, Pick } from "./fields";

/** Where a new event starts out when the editor opens. */
export interface Draft {
  calendarId: string;
  title: string;
  date: string;
  start: number;
  end: number;
}

interface Form {
  title: string;
  calendarId: string;
  allDay: boolean;
  date: string;
  endDate: string;
  start: number;
  end: number;
  repeat: "none" | Repeat["freq"];
  ends: "never" | "on" | "after";
  until: string;
  count: number;
  location: string;
  description: string;
  guests: string[];
}

function formOf(event: ApiEvent | null, draft: Draft | null): Form {
  if (event) {
    const s = new Date(event.start);
    const e = new Date(event.end);
    const date = event.allDay ? event.date! : dayOf(s);
    return {
      title: event.title,
      calendarId: event.calendarId,
      allDay: event.allDay,
      date,
      endDate: event.allDay ? addDays(date, (event.days ?? 1) - 1) : dayOf(e),
      start: event.allDay ? 9 * 60 : minutesIn(s),
      end: event.allDay ? 10 * 60 : minutesIn(e),
      repeat: event.repeat?.freq ?? "none",
      ends: event.repeat?.until ? "on" : event.repeat?.count ? "after" : "never",
      until: event.repeat?.until ?? addDays(date, 28),
      count: event.repeat?.count ?? 10,
      location: event.location,
      description: event.description,
      guests: event.people.filter((p) => !p.me).map((p) => p.email),
    };
  }
  const d = draft!;
  return {
    title: d.title,
    calendarId: d.calendarId,
    allDay: false,
    date: d.date,
    endDate: d.end >= 1440 ? addDays(d.date, 1) : d.date,
    start: d.start,
    end: d.end % 1440,
    repeat: "none",
    ends: "never",
    until: addDays(d.date, 28),
    count: 10,
    location: "",
    description: "",
    guests: [],
  };
}

const minutesOf = (value: string) => {
  const [h, m] = value.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};
const statusLabel: Record<string, string> = { accepted: "Going", declined: "Not going", tentative: "Maybe", "needs-action": "No answer yet" };
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** The full editor for a new or existing event. For an invitation, or an event on a read-only calendar, it shows the details instead. */
export function EventDialog({
  event,
  draft,
  calendars,
  mailDomain,
  onClose,
  onSaved,
  onDelete,
}: {
  event: ApiEvent | null;
  draft: Draft | null;
  calendars: ApiCalendar[];
  /** The part after the @ of everyone's address on this server. */
  mailDomain: string;
  onClose: () => void;
  /** Called after the server accepted a change, with a line to show. */
  onSaved: (text: string) => void;
  onDelete: (event: ApiEvent) => void;
}) {
  const [initial] = useState(() => formOf(event, draft));
  const [form, setForm] = useState(initial);
  const [scope, setScope] = useState<"one" | "all">("one");
  const [guest, setGuest] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (p: Partial<Form>) => setForm((f) => ({ ...f, ...p }));

  const repeats = Boolean(event?.seriesId);
  // One occurrence of a series can change its own time and text. The rest belongs to the series.
  const seriesOnly = repeats && scope === "one";
  const account = event?.calendarId.split(".")[0];
  const choices = calendars.filter((c) => c.canWrite && (!account || c.id.startsWith(`${account}.`)));
  const calendarName = calendars.find((c) => c.id === (event?.calendarId ?? form.calendarId))?.name ?? "";

  const [checking, setChecking] = useState(false);
  const addGuest = async (picked?: string) => {
    const value = (picked ?? guest).trim().toLowerCase().replace(/^@/, "").replace(/[,;]$/, "");
    if (!value || checking) return;
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(value) && !/^[^\s@]+@[^\s@]+$/.test(value)) {
      setError("Enter a handle or an email address for the guest.");
      return;
    }
    const address = value.includes("@") ? value : `${value}@${mailDomain}`;
    // A name on this server has to be someone's handle. A slip would invite nobody without saying so.
    if (!picked && address.endsWith(`@${mailDomain}`) && !form.guests.includes(address)) {
      const handle = address.split("@")[0]!;
      setChecking(true);
      const known = await fetch(`/api/home/people?handle=${encodeURIComponent(handle)}`)
        .then((res) => (res.ok ? (res.json() as Promise<{ person: unknown }>) : null))
        .catch(() => null);
      setChecking(false);
      if (known && !known.person) {
        setError(`Nobody here has the handle ${handle}.`);
        return;
      }
    }
    setError(null);
    setGuest("");
    setForm((f) => (f.guests.includes(address) ? f : { ...f, guests: [...f.guests, address] }));
  };

  // Makes a meeting room and puts its link where guests will see it.
  const [meeting, setMeeting] = useState(false);
  const hasMeeting = /\/join\/[\w-]{22}/.test(`${form.location} ${form.description}`);
  const addMeeting = async () => {
    setMeeting(true);
    setError(null);
    try {
      const res = await fetch("/api/meet", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: form.title.trim().slice(0, 120) || "Meeting" }) });
      const made = (await res.json().catch(() => null)) as { code?: string; error?: string } | null;
      if (!res.ok || !made?.code) throw new Error(made?.error ?? "The meeting could not be made.");
      const link = `${location.origin}/join/${made.code}`;
      setForm((f) => (f.location.trim() ? { ...f, description: `${f.description.trim() ? `${f.description.trim()}\n\n` : ""}Meeting link: ${link}` } : { ...f, location: link }));
    } catch (err) {
      setError((err as Error).message);
    }
    setMeeting(false);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const startAt = at(form.date, form.start);
    const endAt = at(form.endDate, form.end);
    if (form.allDay ? form.endDate < form.date : endAt <= startAt) {
      setError("The end must be after the start.");
      return;
    }
    const days = Math.round((at(form.endDate).getTime() - at(form.date).getTime()) / 86_400_000) + 1;
    const time = form.allDay
      ? { allDay: true, date: form.date, days, tz: timeZone }
      : { allDay: false, start: startAt.toISOString(), end: endAt.toISOString(), tz: timeZone };
    const repeat =
      form.repeat === "none"
        ? null
        : { freq: form.repeat, until: form.ends === "on" ? form.until : undefined, count: form.ends === "after" ? form.count : undefined };
    const guests = guest.trim() ? null : form.guests;
    if (!guests) {
      setError("Press Add to put the guest on the list, or clear the box.");
      return;
    }

    setBusy(true);
    setError(null);
    try {
      if (!event) {
        await api("/events", "POST", { calendarId: form.calendarId, title: form.title, ...time, location: form.location, description: form.description, repeat, invite: guests });
        onSaved(guests.length ? "Saved. Guests on this server get it on their calendar." : "Saved");
      } else {
        const whole = repeats && scope === "all";
        const body: Record<string, unknown> = { title: form.title, location: form.location, description: form.description };
        const timeChanged = (["allDay", "date", "endDate", "start", "end"] as const).some((k) => form[k] !== initial[k]);
        if (timeChanged) Object.assign(body, time, whole ? { shiftFrom: event.allDay ? event.date : event.start } : null);
        if (!seriesOnly) {
          const repeatChanged = (["repeat", "ends", "until", "count"] as const).some((k) => form[k] !== initial[k]);
          if (repeatChanged) body.repeat = repeat;
          if (!sameList(guests, initial.guests)) body.invite = guests;
          if (form.calendarId !== initial.calendarId) body.calendarId = form.calendarId;
        }
        await api(`/events/${whole ? event.seriesId : event.id}`, "PATCH", body);
        onSaved(whole ? "Saved for every event in the series" : repeats ? "Saved for this event only" : "Saved");
      }
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  const answer = async (status: string) => {
    if (!event || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/events/${event.id}/rsvp`, "POST", { status });
      onSaved(`Answered: ${statusLabel[status].toLowerCase()}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  const readOnly = event !== null && !event.canEdit;

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle className="pe-8">{readOnly ? event.title || "Untitled" : event ? "Edit event" : "New event"}</DialogTitle>
        </DialogHeader>
        {readOnly ? (
          <>
            <DialogPanel className="flex flex-col gap-3 text-sm">
              <Row icon={<ClockIcon />}>
                {event.allDay
                  ? `${dayLabel(form.date, true)}${form.endDate !== form.date ? ` to ${dayLabel(form.endDate, true)}` : ""}, all day`
                  : `${dayLabel(form.date, true)}, ${timeLabel(new Date(event.start))} to ${form.endDate !== form.date ? `${dayLabel(form.endDate)} ` : ""}${timeLabel(new Date(event.end))}`}
              </Row>
              {event.repeat && <Row icon={<RepeatIcon />}>{repeatLabel(event.repeat)}</Row>}
              {event.location && (
                <Row icon={<MapPinIcon />}>
                  <LinkedText text={event.location} />
                </Row>
              )}
              {event.people.length > 0 && (
                <Row icon={<UsersIcon />}>
                  <ul className="flex flex-col gap-1">
                    {event.people.map((p) => (
                      <li className="flex flex-wrap items-center gap-x-2" key={p.email}>
                        <span className="min-w-0 break-all">{p.me ? "You" : p.name}</span>
                        <span className="text-muted-foreground text-xs">{p.organizer ? "Organiser" : (statusLabel[p.status] ?? p.status)}</span>
                      </li>
                    ))}
                  </ul>
                </Row>
              )}
              {event.description && (
                <Row icon={<TextIcon />}>
                  <span className="whitespace-pre-line break-words">
                    <LinkedText text={event.description} />
                  </span>
                </Row>
              )}
              <Row icon={<CalendarDaysIcon />}>{calendarName}</Row>
              {event.cancelled ? (
                <p className="text-muted-foreground text-xs">The organiser cancelled this event. Remove it to clear it from your calendar.</p>
              ) : (
                !event.invited && <p className="text-muted-foreground text-xs">You can read this calendar but not change it.</p>
              )}
              {error && (
                <p className="text-destructive-foreground text-sm" role="alert">
                  {error}
                </p>
              )}
            </DialogPanel>
            <DialogFooter>
              {event.canDelete && (
                <Button className="sm:me-auto" disabled={busy} onClick={() => onDelete(event)} variant="destructive-outline">
                  Remove
                </Button>
              )}
              {event.invited && !event.cancelled ? (
                (["accepted", "tentative", "declined"] as const).map((status) => (
                  <Button disabled={busy} key={status} onClick={() => answer(status)} variant={event.myStatus === status ? "default" : "outline"}>
                    {{ accepted: "Accept", tentative: "Maybe", declined: "Decline" }[status]}
                  </Button>
                ))
              ) : (
                <Button onClick={onClose} variant="outline">
                  Close
                </Button>
              )}
            </DialogFooter>
          </>
        ) : (
          <form className="contents" onSubmit={submit}>
            <DialogPanel className="flex flex-col gap-4">
              {repeats && (
                <div aria-label="Apply changes to" className="flex rounded-lg bg-muted p-0.5 text-sm" role="group">
                  {(["one", "all"] as const).map((s) => (
                    <button
                      aria-pressed={scope === s}
                      className={`h-7 flex-1 cursor-pointer rounded-md px-2 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring ${scope === s ? "bg-background shadow-xs/5 dark:bg-accent" : "text-muted-foreground"}`}
                      key={s}
                      onClick={() => setScope(s)}
                      type="button"
                    >
                      {s === "one" ? "This event" : "All events in the series"}
                    </button>
                  ))}
                </div>
              )}
              {repeats && scope === "all" && (
                <p className="-mt-2 text-muted-foreground text-xs">A new time or repeat for all events undoes changes made to single ones.</p>
              )}
              <Field htmlFor="ev-title" label="Title">
                <Input autoFocus id="ev-title" maxLength={200} onChange={(e) => set({ title: e.target.value })} placeholder="Add a title" value={form.title} />
              </Field>

              <div className="flex items-center gap-2">
                <Switch checked={form.allDay} disabled={repeats} id="ev-allday" onCheckedChange={(allDay) => set({ allDay })} />
                <Label htmlFor="ev-allday">All day</Label>
                {repeats && <span className="text-muted-foreground text-xs">Fixed for a repeating event</span>}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <Field htmlFor="ev-date" label="Starts">
                  <Input
                    id="ev-date"
                    onChange={(e) => e.target.value && set({ date: e.target.value, endDate: form.endDate < e.target.value || form.endDate === form.date ? e.target.value : form.endDate })}
                    required
                    type="date"
                    value={form.date}
                  />
                </Field>
                {form.allDay ? (
                  <Field htmlFor="ev-enddate" label="Ends">
                    <Input id="ev-enddate" min={form.date} onChange={(e) => e.target.value && set({ endDate: e.target.value })} required type="date" value={form.endDate} />
                  </Field>
                ) : (
                  <Field htmlFor="ev-start" label="From">
                    <Input
                      id="ev-start"
                      onChange={(e) => {
                        const start = minutesOf(e.target.value);
                        // Keep the length when the start moves within one day.
                        const length = form.endDate === form.date ? form.end - form.start : 0;
                        set(length > 0 && start + length < 1440 ? { start, end: start + length } : { start });
                      }}
                      required
                      type="time"
                      value={clock(form.start)}
                    />
                  </Field>
                )}
                {!form.allDay && (
                  <>
                    <Field htmlFor="ev-enddate" label="Ends">
                      <Input id="ev-enddate" min={form.date} onChange={(e) => e.target.value && set({ endDate: e.target.value })} required type="date" value={form.endDate} />
                    </Field>
                    <Field htmlFor="ev-end" label="To">
                      <Input id="ev-end" onChange={(e) => set({ end: minutesOf(e.target.value) })} required type="time" value={clock(form.end)} />
                    </Field>
                  </>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <Field label="Repeats">
                  <Pick
                    disabled={seriesOnly}
                    items={[
                      { value: "none", label: "Does not repeat" },
                      { value: "daily", label: "Every day" },
                      { value: "weekly", label: "Every week" },
                      { value: "monthly", label: "Every month" },
                      { value: "yearly", label: "Every year" },
                    ]}
                    label="Repeats"
                    onChange={(repeat) => set({ repeat })}
                    value={form.repeat}
                  />
                </Field>
                {form.repeat !== "none" && (
                  <Field label="Stops">
                    <Pick
                      disabled={seriesOnly}
                      items={[
                        { value: "never", label: "Never" },
                        { value: "on", label: "On a date" },
                        { value: "after", label: "After a number of times" },
                      ]}
                      label="Stops"
                      onChange={(ends) => set({ ends })}
                      value={form.ends}
                    />
                  </Field>
                )}
                {form.repeat !== "none" && form.ends === "on" && (
                  <Field className="col-start-2" htmlFor="ev-until" label="Last day">
                    <Input disabled={seriesOnly} id="ev-until" min={form.date} onChange={(e) => e.target.value && set({ until: e.target.value })} type="date" value={form.until} />
                  </Field>
                )}
                {form.repeat !== "none" && form.ends === "after" && (
                  <Field className="col-start-2" htmlFor="ev-count" label="Times">
                    <Input disabled={seriesOnly} id="ev-count" max={730} min={1} onChange={(e) => set({ count: Math.max(1, Math.min(730, Number(e.target.value) || 1)) })} type="number" value={form.count} />
                  </Field>
                )}
              </div>

              {choices.length > 1 && (
                <Field label="Calendar">
                  <Pick
                    disabled={seriesOnly}
                    items={choices.map((c) => ({ value: c.id, label: c.name, tone: c.tone }))}
                    label="Calendar"
                    onChange={(calendarId) => set({ calendarId })}
                    value={form.calendarId}
                  />
                </Field>
              )}

              <Field htmlFor="ev-location" label="Location">
                <div className="flex gap-2">
                  <Input id="ev-location" maxLength={200} onChange={(e) => set({ location: e.target.value })} value={form.location} />
                  {!hasMeeting && (
                    <Button className="shrink-0" loading={meeting} onClick={addMeeting} type="button" variant="outline">
                      <VideoIcon />
                      Add meeting
                    </Button>
                  )}
                </div>
              </Field>

              <Field
                hint={seriesOnly ? "Guests belong to the whole series. Choose all events to change them." : `A handle or a full address. People on ${mailDomain} get the event on their calendar.`}
                htmlFor="ev-guest"
                label="Guests"
              >
                {form.guests.length > 0 && (
                  <ul className="flex flex-wrap gap-1.5">
                    {form.guests.map((address) => {
                      const known = event?.people.find((p) => p.email === address);
                      return (
                        <li key={address}>
                          <Badge className="max-w-full gap-1 pe-0.5" variant="outline">
                            <span className="truncate">{address.endsWith(`@${mailDomain}`) ? address.split("@")[0] : address}</span>
                            {known && <span className="text-muted-foreground">· {statusLabel[known.status] ?? known.status}</span>}
                            <button
                              aria-label={`Remove ${address}`}
                              className="flex size-4 cursor-pointer items-center justify-center rounded-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                              disabled={seriesOnly}
                              onClick={() => set({ guests: form.guests.filter((g) => g !== address) })}
                              type="button"
                            >
                              <XIcon className="size-3" />
                            </button>
                          </Badge>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <div className="flex gap-2">
                  <PeopleSuggest onPick={(person) => addGuest(person.email)} query={seriesOnly ? "" : guest}>
                    {(bind) => (
                      <Input
                        {...bind}
                        autoCapitalize="none"
                        autoComplete="off"
                        disabled={seriesOnly}
                        id="ev-guest"
                        onChange={(e) => setGuest(e.target.value)}
                        onKeyDown={(e) => {
                          if (bind.onKeyDown(e)) return;
                          if (e.key === "Enter" || e.key === ",") {
                            e.preventDefault();
                            addGuest();
                          }
                        }}
                        placeholder="Handle or address"
                        value={guest}
                      />
                    )}
                  </PeopleSuggest>
                  <Button disabled={seriesOnly || !guest.trim()} loading={checking} onClick={() => addGuest()} type="button" variant="outline">
                    Add
                  </Button>
                </div>
              </Field>

              <Field htmlFor="ev-description" label="Description">
                <Textarea id="ev-description" maxLength={5000} onChange={(e) => set({ description: e.target.value })} rows={3} value={form.description} />
              </Field>

              {error && (
                <p className="text-destructive-foreground text-sm" role="alert">
                  {error}
                </p>
              )}
            </DialogPanel>
            <DialogFooter>
              {event?.canDelete && (
                <Button className="sm:me-auto" disabled={busy} onClick={() => onDelete(event)} type="button" variant="destructive-outline">
                  Delete
                </Button>
              )}
              <Button disabled={busy} onClick={onClose} type="button" variant="ghost">
                Cancel
              </Button>
              <Button loading={busy} type="submit">
                Save
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogPopup>
    </Dialog>
  );
}

function Row({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <span className="mt-0.5 shrink-0 text-muted-foreground [&_svg]:size-4">{icon}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
