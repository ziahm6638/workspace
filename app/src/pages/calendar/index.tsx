import { ContactIcon, Settings2Icon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type CalendarEvent, type CalendarView, CalendarWeek } from "@/components/calendar-week";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { useDeepLink } from "@/lib/nav";
import { type ApiCalendar, type ApiEvent, addDays, api, at, dayOf, minutesIn, timeZone } from "./api";
import { CalendarsDialog } from "./calendars-dialog";
import { ContactsSheet } from "./contacts";
import { type Draft, EventDialog } from "./event-dialog";
import { MonthView, monthGridStart } from "./month-view";

/** How the week grid draws one event from the server: one block, or two when it runs past midnight. */
function blocksOf(e: ApiEvent): CalendarEvent[] {
  const base = {
    id: e.id,
    title: e.cancelled ? `Cancelled: ${e.title}` : e.title,
    calendar: e.calendarId,
    location: e.location || undefined,
    note: e.description || undefined,
    people: e.people.filter((p) => !p.me).map((p) => p.name),
    repeats: Boolean(e.seriesId),
    locked: !e.canEdit,
    readOnly: !e.canDelete,
  };
  if (e.allDay) return [{ ...base, date: e.date!, start: 0, end: 0, allDay: true, days: e.days ?? 1 }];
  const s = new Date(e.start);
  const end = new Date(e.end);
  const first = dayOf(s);
  const last = dayOf(end);
  const endMin = minutesIn(end);
  if (first === last) return [{ ...base, date: first, start: minutesIn(s), end: Math.max(endMin, minutesIn(s) + 1) }];
  if (addDays(first, 1) === last && endMin === 0) return [{ ...base, date: first, start: minutesIn(s), end: 1440 }];
  // Past midnight. A day or longer goes in the all-day row; shorter is drawn as a piece on each day.
  if (end.getTime() - s.getTime() >= 86_400_000) {
    const days = Math.round((at(last).getTime() - at(first).getTime()) / 86_400_000) + (endMin > 0 ? 1 : 0);
    return [{ ...base, date: first, start: 0, end: 0, allDay: true, days, locked: true }];
  }
  return [
    { ...base, date: first, start: minutesIn(s), end: 1440, locked: true },
    { ...base, id: `${e.id}~1`, date: last, start: 0, end: endMin, locked: true },
  ];
}

export default function Calendar() {
  const [calendars, setCalendars] = useState<ApiCalendar[] | null>(null);
  const [address, setAddress] = useState("");
  const [events, setEvents] = useState<ApiEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<CalendarView>("week");
  const [focusDay, setFocusDay] = useState(() => dayOf(new Date()));
  const [today, setToday] = useState(() => dayOf(new Date()));
  const [notice, setNotice] = useState<{ key: number; text: string; undo?: () => void } | null>(null);
  const [editor, setEditor] = useState<{ event: ApiEvent | null; draft: Draft | null } | null>(null);
  const [removing, setRemoving] = useState<ApiEvent | null>(null);
  const [managing, setManaging] = useState(false);
  const [contacts, setContacts] = useState<{ open?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  /** What a link from elsewhere asked for, until the data it needs is here. */
  const [wanted, setWanted] = useState<{ event?: string; fresh?: boolean } | null>(null);
  const [eventsFrom, setEventsFrom] = useState("");

  // /calendar?event=<id>&date=<day> opens one event, ?new=1 starts one, ?contact=<id> and ?contacts=1 open the address book.
  useDeepLink("calendar", ["event", "date", "new", "contact", "contacts"], (query) => {
    const date = query.get("date");
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) setFocusDay(date);
    const event = query.get("event");
    if (event) setWanted({ event });
    else if (query.has("new")) setWanted({ fresh: true });
    else if (query.has("contact") || query.has("contacts")) setContacts({ open: query.get("contact") ?? undefined });
  });

  // Six weeks around the month in view: enough for the week grid, the month grid and the dots in the small month.
  const from = monthGridStart(focusDay);
  const to = addDays(from, 42);
  const asked = useRef(0);

  const flash = useCallback((text: string, undo?: () => void) => setNotice({ key: Date.now(), text, undo }), []);

  const loadCalendars = useCallback(async () => {
    try {
      const data = await api<{ calendars: ApiCalendar[]; address: string }>("/calendars");
      setCalendars(data.calendars);
      setAddress(data.address);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  const loadEvents = useCallback(
    async (quiet = false) => {
      const turn = ++asked.current;
      if (!quiet) setLoading(true);
      try {
        const data = await api<{ events: ApiEvent[] }>(`/events?from=${from}&to=${to}&tz=${encodeURIComponent(timeZone)}`);
        if (turn !== asked.current) return;
        setEvents(data.events);
        setEventsFrom(from);
        setError(null);
      } catch (err) {
        if (turn === asked.current) setError((err as Error).message);
      }
      if (turn === asked.current) setLoading(false);
    },
    [from, to],
  );

  useEffect(() => {
    loadCalendars();
  }, [loadCalendars]);
  useEffect(() => {
    loadEvents();
  }, [loadEvents]);

  // Invitations and other people's changes arrive on their own, so look again now and then.
  useEffect(() => {
    const again = () => {
      if (document.visibilityState !== "visible") return;
      setToday(dayOf(new Date()));
      loadEvents(true);
      loadCalendars();
    };
    const timer = setInterval(again, 60_000);
    window.addEventListener("focus", again);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", again);
    };
  }, [loadEvents, loadCalendars]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: waits for the calendars, and for the events of the weeks in view.
  useEffect(() => {
    if (!wanted || !calendars) return;
    if (wanted.fresh) {
      setWanted(null);
      const target = calendars.find((c) => c.isDefault && c.canWrite) ?? calendars.find((c) => c.canWrite);
      if (!target) return flash("You have no calendar you can add events to.");
      const start = Math.min(22 * 60, (Math.floor(minutesIn(new Date()) / 60) + 1) * 60);
      setEditor({ event: null, draft: { calendarId: target.id, title: "", date: dayOf(new Date()), start, end: start + 60 } });
      return;
    }
    if (loading || eventsFrom !== from) return;
    setWanted(null);
    const found = events.find((e) => e.id === wanted.event || e.seriesId === wanted.event);
    if (found) setEditor({ event: found, draft: null });
    else flash("That event is not on the calendar any more, or not in these weeks.");
  }, [wanted, calendars, loading, eventsFrom, from, events]);

  const blocks = useMemo(() => events.flatMap(blocksOf), [events]);
  const sources = useMemo(() => (calendars ?? []).map((c) => ({ id: c.id, name: c.name, tone: c.tone, visible: c.visible, writable: c.canWrite })), [calendars]);
  const eventOf = (block: CalendarEvent) => events.find((e) => e.id === block.id.replace(/~\d+$/, ""));
  const visible = new Set(sources.filter((c) => c.visible).map((c) => c.id));

  /** Runs one change, says what went wrong if it failed, and reads the events again either way. */
  const change = async (work: () => Promise<unknown>, done?: string, undo?: () => void) => {
    let ok = true;
    try {
      await work();
      if (done) flash(done, undo);
    } catch (err) {
      ok = false;
      flash((err as Error).message);
    }
    await loadEvents(true);
    return ok;
  };

  const span = (block: { date: string; start: number; end: number }) => ({
    start: at(block.date, block.start).toISOString(),
    end: at(block.date, block.end).toISOString(),
    tz: timeZone,
  });

  const remove = async (event: ApiEvent, whole: boolean) => {
    setBusy(true);
    const simple = !event.seriesId && event.people.length === 0;
    // A plain event can be put back as it was. A series or an event with guests cannot, so those were confirmed first.
    const undo = simple
      ? () =>
          change(() =>
            api("/events", "POST", {
              calendarId: event.calendarId,
              title: event.title,
              location: event.location,
              description: event.description,
              ...(event.allDay ? { allDay: true, date: event.date, days: event.days } : { start: event.start, end: event.end }),
              tz: timeZone,
            }),
          )
      : undefined;
    await change(() => api(`/events/${whole && event.seriesId ? event.seriesId : event.id}`, "DELETE"), `Deleted “${event.title || "Untitled"}”`, undo);
    setBusy(false);
    setRemoving(null);
    setEditor(null);
  };

  const askRemove = (event: ApiEvent) => {
    if (event.seriesId || event.people.length > 0) setRemoving(event);
    else remove(event, false);
  };

  if (!calendars) {
    return (
      <div className="flex h-full min-h-60 flex-col items-center justify-center gap-3 px-6 text-center text-muted-foreground">
        {error ? (
          <>
            <p className="text-destructive-foreground" role="alert">
              {error}
            </p>
            <Button onClick={loadCalendars} size="sm" variant="outline">
              Try again
            </Button>
          </>
        ) : (
          <Spinner />
        )}
      </div>
    );
  }

  const shownBlocks = blocks.filter((b) => visible.has(b.calendar));

  return (
    <div className="flex h-full flex-col">
      {error && (
        <p className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b bg-destructive/8 px-4 py-2 text-destructive-foreground text-sm" role="alert">
          {error} This page may be out of date.
          <Button
            onClick={() => {
              loadCalendars();
              loadEvents();
            }}
            size="xs"
            variant="outline"
          >
            Try again
          </Button>
        </p>
      )}
      <CalendarWeek
        calendars={sources}
        className="h-auto min-h-0 flex-1"
        events={blocks}
        focusDay={focusDay}
        loading={loading}
        monthView={
          <MonthView
            calendars={sources}
            events={shownBlocks}
            focusDay={focusDay}
            onDay={(day) => {
              setFocusDay(day);
              setView("day");
            }}
            onOpen={(block) => {
              const event = eventOf(block);
              if (event) setEditor({ event, draft: null });
            }}
            today={today}
          />
        }
        notice={notice}
        onChange={(block, before) => {
          const event = eventOf(block);
          if (!event) return;
          if (block.date === before.date && block.start === before.start && block.end === before.end) return;
          change(() => api(`/events/${event.id}`, "PATCH", span(block)));
        }}
        onCreate={(draft) => change(() => api("/events", "POST", { calendarId: draft.calendar, title: draft.title, ...span(draft) }))}
        onDelete={(block) => {
          const event = eventOf(block);
          if (event) askRemove(event);
        }}
        onFocusDay={setFocusDay}
        onOpen={(block, draft) => {
          if (draft) setEditor({ event: null, draft: { calendarId: block.calendar, title: block.title, date: block.date, start: block.start, end: block.end } });
          else {
            const event = eventOf(block);
            if (event) setEditor({ event, draft: null });
          }
        }}
        onToggleCalendar={(id, on) => {
          setCalendars((list) => list && list.map((c) => (c.id === id ? { ...c, visible: on } : c)));
          api(`/calendars/${id}`, "PATCH", { visible: on }).catch((err: Error) => {
            flash(err.message);
            loadCalendars();
          });
        }}
        onView={setView}
        sidebarExtra={
          <>
            <Button className="justify-start" onClick={() => setManaging(true)} size="sm" variant="ghost">
              <Settings2Icon />
              Manage calendars
            </Button>
            <Button className="justify-start" onClick={() => setContacts({})} size="sm" variant="ghost">
              <ContactIcon />
              Contacts
            </Button>
          </>
        }
        view={view}
      />

      {editor && (
        <EventDialog
          calendars={calendars}
          draft={editor.draft}
          event={editor.event}
          mailDomain={address.split("@")[1] ?? ""}
          onClose={() => setEditor(null)}
          onDelete={askRemove}
          onSaved={(text) => {
            setEditor(null);
            flash(text);
            loadEvents(true);
          }}
        />
      )}

      {removing && (
        <Dialog onOpenChange={(open) => !open && setRemoving(null)} open>
          <DialogPopup className="max-w-sm">
            <DialogHeader>
              <DialogTitle>Delete “{removing.title || "Untitled"}”?</DialogTitle>
              <DialogDescription>
                {removing.seriesId ? "This event repeats. " : ""}
                {removing.invited
                  ? "It comes off your calendar. The organiser keeps it."
                  : removing.people.length > 0
                    ? "The guests are told it is cancelled."
                    : removing.seriesId
                      ? "Delete this one, or every event in the series."
                      : ""}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button disabled={busy} onClick={() => setRemoving(null)} variant="ghost">
                Keep
              </Button>
              {removing.seriesId && (
                <Button disabled={busy} onClick={() => remove(removing, true)} variant="destructive-outline">
                  All events
                </Button>
              )}
              <Button disabled={busy} onClick={() => remove(removing, false)} variant="destructive">
                {removing.seriesId ? "This event" : "Delete"}
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      )}

      {managing && (
        <CalendarsDialog
          calendars={calendars}
          onChanged={async () => {
            await loadCalendars();
            loadEvents(true);
          }}
          onClose={() => setManaging(false)}
        />
      )}
      {contacts && <ContactsSheet onClose={() => setContacts(null)} openId={contacts.open} />}
    </div>
  );
}
