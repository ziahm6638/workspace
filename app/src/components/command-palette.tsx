// The command palette: one box that runs a command or searches every section.
// Adapted from the devl "Launcher" component (https://devl.dev/components/launcher, MIT).
// Edited: it opens as a dialog instead of growing from a button, its second kind of
// row comes from the app server's search, and the pages, recents and morphing are removed.

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { CornerDownLeftIcon, SearchIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { DialogBackdrop, DialogPortal, DialogViewport } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

export interface PaletteCommand {
  id: string;
  label: string;
  icon: ReactNode;
  /** Other words that find this command. */
  keywords?: string[];
  run: () => void;
}

interface Found {
  title: string;
  context: string;
  date: string | null;
  url: string;
}
interface Group {
  id: string;
  label: string;
  items: Found[];
  error: string | null;
}

interface Row {
  key: string;
  group: string;
  icon: ReactNode;
  title: string;
  context?: string;
  date?: string;
  run: () => void;
}

function score(command: PaletteCommand, q: string) {
  const label = command.label.toLowerCase();
  if (label.startsWith(q)) return 3;
  if (label.split(/\s+/).some((word) => word.startsWith(q))) return 2;
  if (label.includes(q) || command.keywords?.some((k) => k.toLowerCase().includes(q))) return 1;
  return 0;
}

function when(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return date.toLocaleDateString([], date.getFullYear() === now.getFullYear() ? { month: "short", day: "numeric" } : { year: "numeric", month: "short", day: "numeric" });
}

export function CommandPalette({
  open,
  onClose,
  commands,
  icons,
  onOpenResult,
}: {
  open: boolean;
  onClose: () => void;
  commands: PaletteCommand[];
  /** The icon for each group of search results, by the group's id. */
  icons: Record<string, ReactNode>;
  onOpenResult: (url: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [groups, setGroups] = useState<Group[]>([]);
  const [searched, setSearched] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const baseId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const q = query.trim();

  useEffect(() => {
    if (open) return;
    setQuery("");
    setGroups([]);
    setSearched("");
    setFailed(false);
  }, [open]);

  // Search waits for a pause in typing. An answer to an older question is dropped.
  useEffect(() => {
    if (!open || q.length < 2) {
      setBusy(false);
      return;
    }
    setBusy(true);
    const stop = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal: stop.signal });
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as { groups: Group[] };
        setGroups(body.groups);
        setSearched(q);
        setFailed(false);
        setBusy(false);
      } catch {
        if (stop.signal.aborted) return;
        setFailed(true);
        setBusy(false);
      }
    }, 220);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [open, q]);

  const rows = useMemo(() => {
    const out: Row[] = [];
    const needle = q.toLowerCase();
    const matching = needle
      ? commands
          .map((command) => ({ command, rank: score(command, needle) }))
          .filter((hit) => hit.rank > 0)
          .sort((a, b) => b.rank - a.rank)
          .map((hit) => hit.command)
      : commands;
    for (const command of matching) out.push({ key: `c-${command.id}`, group: "Commands", icon: command.icon, title: command.label, run: command.run });
    if (q.length >= 2) {
      for (const group of groups) {
        group.items.forEach((item, i) =>
          out.push({
            key: `${group.id}-${i}-${item.url}`,
            group: group.label,
            icon: icons[group.id],
            title: item.title,
            context: item.context,
            date: item.date ? when(item.date) : undefined,
            run: () => onOpenResult(item.url),
          }),
        );
      }
    }
    return out;
  }, [commands, groups, icons, onOpenResult, q]);

  useEffect(() => setActive(0), [q, groups]);

  const current = rows[Math.min(active, rows.length - 1)];
  const optionId = (index: number) => `${baseId}-option-${index}`;

  useEffect(() => {
    const list = listRef.current;
    const el = list?.querySelector<HTMLElement>(`[data-index="${Math.min(active, rows.length - 1)}"]`);
    if (!list || !el) return;
    const top = el.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    if (top < list.scrollTop + 32) list.scrollTop = Math.max(0, top - 38);
    else if (top + el.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = top + el.offsetHeight - list.clientHeight + 6;
  }, [active, rows.length]);

  const run = (row: Row) => {
    onClose();
    row.run();
  };

  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    const n = rows.length;
    if (event.key === "ArrowDown" && n) {
      event.preventDefault();
      setActive((i) => (Math.min(i, n - 1) + 1) % n);
    } else if (event.key === "ArrowUp" && n) {
      event.preventDefault();
      setActive((i) => (Math.min(i, n - 1) - 1 + n) % n);
    } else if (event.key === "Home" && n) {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End" && n) {
      event.preventDefault();
      setActive(n - 1);
    } else if (event.key === "Enter" && current && !event.nativeEvent.isComposing) {
      event.preventDefault();
      run(current);
    }
  };

  const unreachable = q.length >= 2 && searched === q ? groups.filter((group) => group.error) : [];
  const nothing = rows.length === 0 && q.length >= 2 && searched === q && !busy && !failed;

  return (
    <DialogPrimitive.Root onOpenChange={(next) => !next && onClose()} open={open}>
      <DialogPortal>
        <DialogBackdrop />
        <DialogViewport className="grid-rows-[minmax(0,12vh)_auto_1fr] max-sm:p-2">
          <DialogPrimitive.Popup
            aria-label="Search and commands"
            className="row-start-2 flex max-h-full min-h-0 w-full max-w-xl flex-col overflow-hidden rounded-2xl border bg-popover text-popover-foreground shadow-lg/10 outline-none transition-[scale,opacity] duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0 motion-safe:data-starting-style:scale-98"
          >
            <div className="flex shrink-0 items-center gap-2 border-b px-3">
              {busy ? <Spinner className="size-4 shrink-0 text-muted-foreground" /> : <SearchIcon className="size-4 shrink-0 text-muted-foreground" />}
              <input
                aria-activedescendant={current ? optionId(Math.min(active, rows.length - 1)) : undefined}
                aria-autocomplete="list"
                aria-controls={`${baseId}-list`}
                aria-expanded
                aria-label="Search everything, or type a command"
                autoComplete="off"
                autoFocus
                className="h-12 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground/72 sm:text-sm"
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onKey}
                placeholder="Search mail, events, files, chat, tasks and docs"
                role="combobox"
                spellCheck={false}
                value={query}
              />
              <Kbd>esc</Kbd>
            </div>

            <div className="max-h-[min(60vh,26rem)] min-h-0 overflow-y-auto overscroll-contain p-1.5" id={`${baseId}-list`} ref={listRef} role="listbox">
              {rows.map((row, index) => {
                const first = index === 0 || rows[index - 1]!.group !== row.group;
                const on = index === Math.min(active, rows.length - 1);
                return (
                  <div key={row.key}>
                    {first && (
                      <div className={cn("px-2 pt-1.5 pb-1 font-medium text-muted-foreground text-xs", index > 0 && "mt-1.5")} role="presentation">
                        {row.group}
                      </div>
                    )}
                    <div
                      aria-selected={on}
                      className={cn(
                        "flex min-h-9 cursor-pointer select-none items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm [&_svg:not([class*='size-'])]:size-4",
                        on ? "bg-accent text-foreground" : "text-foreground/85",
                      )}
                      data-index={index}
                      id={optionId(index)}
                      onClick={() => run(row)}
                      onMouseMove={() => index !== active && setActive(index)}
                      role="option"
                      tabIndex={-1}
                    >
                      <span className="flex shrink-0 text-muted-foreground">{row.icon}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{row.title}</span>
                        {row.context && <span className="block truncate text-muted-foreground text-xs">{row.context}</span>}
                      </span>
                      {row.date && <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{row.date}</span>}
                    </div>
                  </div>
                );
              })}
              {nothing && <p className="px-3 py-8 text-center text-muted-foreground text-sm">Nothing found for “{q}”.</p>}
              {rows.length === 0 && q.length < 2 && q.length > 0 && <p className="px-3 py-8 text-center text-muted-foreground text-sm">Type one more letter to search.</p>}
              {rows.length === 0 && busy && searched !== q && <p className="px-3 py-8 text-center text-muted-foreground text-sm">Searching.</p>}
              {failed && (
                <p className="px-3 py-3 text-destructive-foreground text-sm" role="alert">
                  The search did not answer. Commands still work.
                </p>
              )}
              {unreachable.length > 0 && (
                <p className="px-2 pt-2 pb-1 text-muted-foreground text-xs" role="status">
                  Not searched just now: {unreachable.map((group) => group.label).join(", ")}.
                </p>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-3 border-t px-3 py-2 text-muted-foreground text-xs">
              <span className="flex items-center gap-1">
                <Kbd>↑</Kbd>
                <Kbd>↓</Kbd>
                move
              </span>
              <span className="flex items-center gap-1">
                <Kbd>
                  <CornerDownLeftIcon />
                </Kbd>
                open
              </span>
              <span className="ms-auto hidden sm:inline">Mail, events and chat messages match whole words</span>
            </div>
          </DialogPrimitive.Popup>
        </DialogViewport>
      </DialogPortal>
    </DialogPrimitive.Root>
  );
}
