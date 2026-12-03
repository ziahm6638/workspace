// A list of people that drops under a text box as someone types a name, a handle or an address.
// It offers the accounts on this server and the person's own contacts (GET /api/home/people).
// Mail uses it for the To, Cc and Bcc rows, and the calendar for an event's guests.

import { type KeyboardEvent, type ReactNode, useEffect, useId, useState } from "react";
import { cn } from "@/lib/utils";

export interface Suggestion {
  name: string;
  email: string;
  /** Set for someone with an account on this server. */
  handle: string | null;
}

/** What the text box needs for the list to work. Call `onKeyDown` first, and stop when it answers true. */
export interface SuggestBinding {
  role: "combobox";
  "aria-autocomplete": "list";
  "aria-expanded": boolean;
  "aria-controls": string;
  "aria-activedescendant": string | undefined;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => boolean;
  onBlur: () => void;
  onFocus: () => void;
}

export function PeopleSuggest({
  query,
  onPick,
  children,
  className,
}: {
  /** The piece of text being typed right now. */
  query: string;
  onPick: (person: Suggestion) => void;
  children: (bind: SuggestBinding) => ReactNode;
  className?: string;
}) {
  const [people, setPeople] = useState<Suggestion[]>([]);
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState("");
  const id = useId();
  const q = query.trim();

  useEffect(() => {
    if (!q || !focused) {
      setPeople([]);
      return;
    }
    const stop = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/home/people?q=${encodeURIComponent(q)}`, { signal: stop.signal });
        if (!res.ok) return;
        setPeople(((await res.json()) as { people: Suggestion[] }).people);
        setActive(0);
      } catch {}
    }, 150);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [q, focused]);

  // Someone who typed a whole address that is the only match does not need it offered back.
  const only = people.length === 1 && people[0]!.email.toLowerCase() === q.toLowerCase();
  const open = focused && q !== "" && people.length > 0 && dismissed !== q && !only;
  const pick = (person: Suggestion) => {
    setPeople([]);
    onPick(person);
  };

  const bind: SuggestBinding = {
    role: "combobox",
    "aria-autocomplete": "list",
    "aria-expanded": open,
    "aria-controls": `${id}-list`,
    "aria-activedescendant": open ? `${id}-${Math.min(active, people.length - 1)}` : undefined,
    onKeyDown: (event) => {
      if (!open) return false;
      const n = people.length;
      if (event.key === "ArrowDown") setActive((i) => (i + 1) % n);
      else if (event.key === "ArrowUp") setActive((i) => (i - 1 + n) % n);
      else if (event.key === "Enter" || event.key === "Tab") pick(people[Math.min(active, n - 1)]!);
      else if (event.key === "Escape") {
        setDismissed(q);
        event.stopPropagation();
      } else return false;
      event.preventDefault();
      return true;
    },
    onBlur: () => setFocused(false),
    onFocus: () => setFocused(true),
  };

  return (
    <div className={cn("relative min-w-0 flex-1", className)}>
      {children(bind)}
      {open && (
        <ul
          aria-label="People"
          className="absolute inset-x-0 top-full z-50 mt-1 max-h-56 overflow-y-auto rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg/10"
          id={`${id}-list`}
          role="listbox"
        >
          {people.map((person, index) => (
            <li
              aria-selected={index === active}
              className={cn("flex cursor-pointer items-baseline gap-2 rounded-lg px-2 py-1.5 text-sm", index === active && "bg-accent")}
              id={`${id}-${index}`}
              key={person.email}
              // Keeps the text box focused, so the click lands before the list closes.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(person)}
              onMouseMove={() => index !== active && setActive(index)}
              role="option"
            >
              <span className="min-w-0 shrink truncate font-medium">{person.name || person.email}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">{person.handle ? `@${person.handle}` : person.email}</span>
              {!person.handle && <span className="shrink-0 text-muted-foreground text-xs">Contact</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
