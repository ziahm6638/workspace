import { CalendarDaysIcon } from "lucide-react";
import { type CalendarEvent, type CalendarSource, fmtTime } from "@/components/calendar-week";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { cn } from "@/lib/utils";
import { addDays, at, dayLabel, dayOf, toneDot } from "./api";

const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** The first day shown by a month grid that starts on Monday. */
export function monthGridStart(day: string) {
  const first = at(`${day.slice(0, 7)}-01`);
  return addDays(dayOf(first), -((first.getDay() + 6) % 7));
}

/** A month as a grid of days on a wide screen, and as a list of the days that have events on a narrow one. */
export function MonthView({
  focusDay,
  today,
  events,
  calendars,
  onDay,
  onOpen,
}: {
  focusDay: string;
  today: string;
  events: CalendarEvent[];
  calendars: CalendarSource[];
  onDay: (day: string) => void;
  onOpen: (ev: CalendarEvent) => void;
}) {
  const toneOf = (id: string) => calendars.find((c) => c.id === id)?.tone ?? "teal";
  const start = monthGridStart(focusDay);
  const month = focusDay.slice(0, 7);
  const byDay = new Map<string, CalendarEvent[]>();
  for (const ev of events) {
    for (let i = 0; i < (ev.allDay ? (ev.days ?? 1) : 1); i++) {
      const day = addDays(ev.date, i);
      byDay.set(day, [...(byDay.get(day) ?? []), ev]);
    }
  }
  for (const list of byDay.values()) list.sort((a, b) => Number(b.allDay ?? false) - Number(a.allDay ?? false) || a.start - b.start);
  const days = Array.from({ length: 42 }, (_, i) => addDays(start, i));
  const listed = days.filter((d) => d.startsWith(month) && byDay.has(d));

  return (
    <div className="@container/month h-full">
      <div className="hidden h-full min-h-[30rem] grid-rows-[auto_repeat(6,minmax(0,1fr))] @2xl/month:grid">
        <div className="grid grid-cols-7 border-b">
          {DOW.map((d) => (
            <div className="border-s px-2.5 py-2 text-muted-foreground text-xs first:border-s-0" key={d}>
              {d}
            </div>
          ))}
        </div>
        {Array.from({ length: 6 }, (_, week) => (
          <div className="grid min-h-0 grid-cols-7 border-b last:border-b-0" key={week}>
            {days.slice(week * 7, week * 7 + 7).map((day, i) => {
              const list = byDay.get(day) ?? [];
              const more = list.length > 3 ? list.length - 2 : 0;
              return (
                <div className={cn("flex min-h-0 min-w-0 flex-col gap-0.5 overflow-hidden border-s p-1 first:border-s-0", i >= 5 && "bg-muted/40")} key={day}>
                  <button
                    aria-label={dayLabel(day, true)}
                    className={cn(
                      "flex h-6 min-w-6 cursor-pointer items-center justify-center self-start rounded-full px-1 font-medium text-xs tabular-nums outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
                      !day.startsWith(month) && "text-muted-foreground",
                      day === today && "bg-red-600 text-white hover:bg-red-600",
                    )}
                    onClick={() => onDay(day)}
                    type="button"
                  >
                    {Number(day.slice(8))}
                  </button>
                  {list.slice(0, more ? 2 : 3).map((ev) => (
                    <button
                      className="flex h-5 min-w-0 shrink-0 cursor-pointer items-center gap-1.5 rounded px-1 text-left text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                      key={ev.id}
                      onClick={() => onOpen(ev)}
                      type="button"
                    >
                      <span className={cn("size-1.5 shrink-0 rounded-full", toneDot[toneOf(ev.calendar)])} />
                      {!ev.allDay && <span className="hidden shrink-0 text-muted-foreground tabular-nums @4xl/month:inline">{fmtTime(ev.start, false)}</span>}
                      <span className="truncate">{ev.title || "Untitled"}</span>
                    </button>
                  ))}
                  {more > 0 && (
                    <button
                      className="h-5 shrink-0 cursor-pointer rounded px-1 text-left text-muted-foreground text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => onDay(day)}
                      type="button"
                    >
                      {more} more
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>

      <div className="@2xl/month:hidden">
        {listed.length === 0 ? (
          <Empty className="py-16">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <CalendarDaysIcon />
              </EmptyMedia>
              <EmptyTitle>No events this month</EmptyTitle>
              <EmptyDescription>Use the plus button to add one.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ul className="divide-y">
            {listed.map((day) => (
              <li className="px-3 py-2.5" key={day}>
                <button
                  className={cn("cursor-pointer rounded font-medium text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring", day === today ? "text-destructive-foreground" : "text-muted-foreground")}
                  onClick={() => onDay(day)}
                  type="button"
                >
                  {dayLabel(day)}
                  {day === today && " · Today"}
                </button>
                <ul className="mt-1 flex flex-col">
                  {(byDay.get(day) ?? []).map((ev) => (
                    <li key={ev.id}>
                      <button
                        className="-mx-1.5 flex w-[calc(100%+0.75rem)] cursor-pointer items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={() => onOpen(ev)}
                        type="button"
                      >
                        <span className={cn("size-2 shrink-0 rounded-full", toneDot[toneOf(ev.calendar)])} />
                        <span className="min-w-0 flex-1 truncate">{ev.title || "Untitled"}</span>
                        <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                          {ev.allDay ? "All day" : `${fmtTime(ev.start)} – ${fmtTime(ev.end)}`}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
