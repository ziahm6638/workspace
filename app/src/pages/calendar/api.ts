// What the calendar page asks the app server for, and the shapes it gets back.

import { type CalendarTone, fmtTime } from "@/components/calendar-week";

export interface ApiCalendar {
  id: string;
  name: string;
  tone: CalendarTone;
  visible: boolean;
  isDefault: boolean;
  /** The handle of the person who shared it, or null for the user's own. */
  owner: string | null;
  canWrite: boolean;
  canManage: boolean;
  shares: { id: string; who: string; access: "read" | "write" }[];
}

export interface Repeat {
  freq: "daily" | "weekly" | "monthly" | "yearly";
  interval: number;
  until: string | null;
  count: number | null;
}

export interface ApiEvent {
  /** One occurrence when the event repeats. */
  id: string;
  /** The whole series, when the event repeats. */
  seriesId: string | null;
  calendarId: string;
  title: string;
  allDay: boolean;
  start: string;
  end: string;
  date: string | null;
  days: number | null;
  location: string;
  description: string;
  repeat: Repeat | null;
  people: { name: string; email: string; status: string; organizer: boolean; me: boolean }[];
  invited: boolean;
  /** The organiser called it off. */
  cancelled: boolean;
  myStatus: string | null;
  canEdit: boolean;
  canDelete: boolean;
}

export interface Contact {
  id: string;
  name: string;
  email: string;
  emails: string[];
  phones: string[];
  note: string;
}

export const TONES: CalendarTone[] = ["teal", "violet", "sky", "amber", "rose"];
export const toneDot: Record<CalendarTone, string> = {
  teal: "bg-teal-500",
  violet: "bg-violet-500",
  sky: "bg-sky-500",
  amber: "bg-amber-500",
  rose: "bg-rose-500",
};

export const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** Calls a calendar route. Throws an Error whose message can be shown as it is. */
export async function api<T = { ok: true }>(path: string, method = "GET", body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/calendar${path}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error("The app server did not answer.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(typeof data?.error === "string" ? data.error : "That did not work. Try again.");
  return data as T;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** The local day of a Date, as YYYY-MM-DD. */
export const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** Midnight local time on a YYYY-MM-DD day, plus minutes. */
export function at(day: string, minutes = 0): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d, 0, minutes);
}
export const addDays = (day: string, n: number) => dayOf(at(day, n * 1440 + 720));
export const clock = (minutes: number) => `${pad(Math.floor(minutes / 60) % 24)}:${pad(minutes % 60)}`;
export const minutesIn = (d: Date) => d.getHours() * 60 + d.getMinutes();

/** A time of day, written the way the week grid writes it. */
export const timeLabel = (d: Date) => fmtTime(minutesIn(d));
export function dayLabel(day: string, long = false) {
  return at(day).toLocaleDateString([], long ? { weekday: "long", month: "long", day: "numeric" } : { weekday: "short", month: "short", day: "numeric" });
}

export const repeatLabel = (r: Repeat) => {
  const unit = { daily: "day", weekly: "week", monthly: "month", yearly: "year" }[r.freq];
  const every = r.interval > 1 ? `Every ${r.interval} ${unit}s` : { daily: "Every day", weekly: "Every week", monthly: "Every month", yearly: "Every year" }[r.freq];
  return r.until ? `${every} until ${dayLabel(r.until)}` : r.count ? `${every}, ${r.count} times` : every;
};
