"use client";

// Edited from the devl "Drive" screen (https://devl.dev/screens/drive).
// The original held its own sample folders. This one shows whatever it is
// given: files as well as folders, a breadcrumb, a menu per item, loading,
// empty and error states, and a place to drop files. Templates, stars and the
// workspace switcher are gone. The layout, the card grid and the table are the original's.

import { AnimatePresence, LayoutGroup, MotionConfig, motion } from "motion/react";
import { ArrowDownUpIcon, CloudUploadIcon, EllipsisIcon, LayoutGridIcon, ListIcon, type LucideIcon, SearchIcon, UsersRoundIcon, XIcon } from "lucide-react";
import { type DragEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Kbd } from "@/components/ui/kbd";
import { Menu, MenuGroup, MenuGroupLabel, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export interface DriveItem {
  id: string;
  name: string;
  kind: "folder" | "file";
  /** Already formatted, such as "1.2 MB". Empty hides it. */
  size: string;
  /** Already formatted, such as "5m ago". */
  when: string;
  /** A short line about the item, such as who shared it or where it was. */
  note?: string;
  shared?: boolean;
  /** Address of a small picture of the file. */
  thumb?: string;
  /** True when clicking the item does nothing. */
  inert?: boolean;
}

export interface DrivePlace {
  id: string;
  label: string;
  icon: LucideIcon;
}

export type DriveSortKey = "name" | "modified" | "size";

export interface DriveProps {
  places: DrivePlace[];
  place: string;
  onPlace: (id: string) => void;
  /** The way to the current folder. The last entry is the folder shown. */
  crumbs: { label: string; onClick?: () => void }[];
  /** null while loading. */
  items: DriveItem[] | null;
  error?: string | null;
  onRetry?: () => void;
  empty: { title: string; text: string };
  listLabel?: string;
  noteLabel?: string;
  whenLabel?: string;
  query: string;
  onQuery: (query: string) => void;
  searchLabel?: string;
  /** Leave out where the order cannot be changed. */
  sort?: { key: DriveSortKey; dir: "asc" | "desc"; onChange: (key: DriveSortKey, dir: "asc" | "desc") => void };
  onOpen: (item: DriveItem) => void;
  /** Menu items for one entry. Return null for no menu. */
  menu?: (item: DriveItem) => ReactNode;
  /** Buttons at the right of the top bar. */
  actions?: ReactNode;
  /** Text for used space and, when the server sets a limit, the share used from 0 to 1. */
  storage?: { text: string; share: number | null } | null;
  notice?: string | null;
  onNoticeDone?: () => void;
  /** Given, files can be dropped on the list. */
  onDropFiles?: (files: File[]) => void;
  dropLabel?: string;
  /** Floats above the bottom edge, such as an upload list. */
  children?: ReactNode;
  className?: string;
}

const spring = { type: "spring", stiffness: 380, damping: 34 } as const;

function FolderGlyph({ className, layoutId }: { className?: string; layoutId?: string }) {
  return (
    <motion.span aria-hidden className={cn("relative block shrink-0 text-blue-500 dark:text-blue-400", className)} layoutId={layoutId} transition={spring}>
      <svg className="absolute inset-0 size-full" fill="none" preserveAspectRatio="none" viewBox="0 0 20 16">
        <path d="M0 2.5A2.5 2.5 0 0 1 2.5 0h4.3a2 2 0 0 1 1.5.7L9.6 2.2h7.9A2.5 2.5 0 0 1 20 4.7v8.8a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 0 13.5Z" fill="currentColor" opacity="0.45" />
        <path d="M0 6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v7.5a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 0 13.5Z" fill="currentColor" />
      </svg>
    </motion.span>
  );
}

const fileTones: [RegExp, string][] = [
  [/^pdf$/, "text-rose-600 dark:text-rose-400"],
  [/^(png|jpe?g|gif|webp|avif|bmp|svg|heic)$/, "text-teal-600 dark:text-teal-400"],
  [/^(mp4|mov|webm|mkv|mp3|wav|m4a|ogg|flac)$/, "text-violet-600 dark:text-violet-400"],
  [/^(zip|tar|gz|tgz|rar|7z)$/, "text-amber-700 dark:text-amber-400"],
  [/^(csv|tsv|xlsx?|ods|numbers)$/, "text-lime-700 dark:text-lime-500"],
];

/** A small sheet of paper with the file's extension on it, or its picture when there is one. */
function FileGlyph({ name, thumb, className, layoutId }: { name: string; thumb?: string; className?: string; layoutId?: string }) {
  const [broken, setBroken] = useState(false);
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  const toneClass = fileTones.find(([match]) => match.test(ext))?.[1] ?? "text-muted-foreground";
  return (
    <motion.span
      aria-hidden
      className={cn("relative flex shrink-0 items-end justify-center overflow-hidden rounded-[3px] border bg-background", toneClass, className)}
      layoutId={layoutId}
      transition={spring}
    >
      {thumb && !broken ? (
        <img alt="" className="absolute inset-0 size-full object-cover" decoding="async" loading="lazy" onError={() => setBroken(true)} src={thumb} />
      ) : (
        <span className="max-w-full truncate px-px pb-0.5 font-semibold text-[7px] uppercase leading-none">{ext.slice(0, 4) || "file"}</span>
      )}
    </motion.span>
  );
}

function useThemeRadius(scale: number) {
  const probe = useRef<HTMLSpanElement>(null);
  const [radius, setRadius] = useState(scale * 10);
  useLayoutEffect(() => {
    const el = probe.current;
    if (!el) return;
    const read = () => setRadius(el.offsetWidth);
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const marker = <span aria-hidden className="pointer-events-none invisible absolute h-0" ref={probe} style={{ width: `calc(var(--radius) * ${scale})` }} />;
  return [radius, marker] as const;
}

function savedView(): "grid" | "list" {
  try {
    return localStorage.getItem("files-view") === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

export function Drive({
  places,
  place,
  onPlace,
  crumbs,
  items,
  error,
  onRetry,
  empty,
  listLabel = "Files and folders",
  noteLabel = "",
  whenLabel = "Modified",
  query,
  onQuery,
  searchLabel = "Search",
  sort,
  onOpen,
  menu,
  actions,
  storage,
  notice,
  onNoticeDone,
  onDropFiles,
  dropLabel = "Drop files to upload",
  children,
  className,
}: DriveProps) {
  const [radius, radiusProbe] = useThemeRadius(1.2);
  const [view, setView] = useState(savedView);
  const [dropping, setDropping] = useState(false);
  const dragDepth = useRef(0);
  const search = useRef<HTMLInputElement>(null);
  const group = useId();

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => onNoticeDone?.(), 3200);
    return () => clearTimeout(t);
  }, [notice, onNoticeDone]);

  // "/" jumps to the search box, unless something is being typed already.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (target?.closest("input, textarea, select, [contenteditable=true], [role=dialog], [role=alertdialog]")) return;
      e.preventDefault();
      search.current?.focus();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  const chooseView = (next: "grid" | "list") => {
    setView(next);
    try {
      localStorage.setItem("files-view", next);
    } catch {}
  };

  const hasFiles = (e: DragEvent) => Boolean(onDropFiles) && e.dataTransfer.types.includes("Files");
  const drag = {
    onDragEnter: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current++;
      setDropping(true);
    },
    onDragOver: (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    },
    onDragLeave: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDropping(false);
    },
    onDrop: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setDropping(false);
      // A dropped folder arrives as an entry with no content, so it is left out.
      const dropped = [...e.dataTransfer.items].filter((it) => it.kind === "file" && !it.webkitGetAsEntry?.()?.isDirectory).map((it) => it.getAsFile());
      const files = dropped.filter((f): f is File => f !== null);
      if (files.length) onDropFiles?.(files);
    },
  };

  const sortLabel = sort ? { name: "Name", modified: "Modified", size: "Size" }[sort.key] : "";
  const grid = view === "grid";
  const here = crumbs.at(-1)?.label ?? "";
  const columns = "@2xl:grid-cols-[minmax(0,1fr)_10rem_6.5rem_5.5rem_2.5rem]";

  return (
    <MotionConfig reducedMotion="user">
      <div className={cn("@container relative flex h-[760px] w-full overflow-hidden bg-background text-foreground text-sm", className)}>
        <aside className="hidden w-56 shrink-0 flex-col border-r bg-muted/30 px-3 py-3 @3xl:flex">
          <LayoutGroup id={`${group}-nav`}>
            <nav aria-label="Places" className="flex flex-col gap-px">
              {places.map((p) => {
                const on = place === p.id;
                return (
                  <button
                    aria-current={on ? "page" : undefined}
                    className={cn(
                      "relative flex h-8 cursor-pointer items-center gap-2.5 rounded-md px-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      on ? "font-medium text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                    )}
                    key={p.id}
                    onClick={() => onPlace(p.id)}
                    type="button"
                  >
                    {on && <motion.span className="absolute inset-0 rounded-md bg-accent" layoutId={`${group}-nav-on`} transition={spring} />}
                    <p.icon className="relative size-4 shrink-0 opacity-80" />
                    <span className="relative flex-1 truncate">{p.label}</span>
                  </button>
                );
              })}
            </nav>
          </LayoutGroup>

          {storage && (
            <div className="mt-auto rounded-lg px-2 pt-4 pb-1">
              <div className="flex items-baseline justify-between text-xs">
                <span className="font-medium">Storage</span>
                {storage.share !== null && <span className="text-muted-foreground tabular-nums">{Math.round(storage.share * 100)}%</span>}
              </div>
              {storage.share !== null && (
                <span className="relative mt-2 block h-1 overflow-hidden rounded-full bg-foreground/8">
                  <motion.span
                    animate={{ scaleX: Math.min(1, storage.share) }}
                    className="absolute inset-0 origin-left rounded-full bg-primary/72"
                    initial={{ scaleX: 0 }}
                    transition={{ duration: 0.6, ease: [0.23, 1, 0.32, 1], delay: 0.1 }}
                  />
                </span>
              )}
              <p className="mt-2 text-muted-foreground text-xs tabular-nums">{storage.text}</p>
            </div>
          )}
        </aside>

        <div className="relative flex min-w-0 flex-1 flex-col" {...drag}>
          <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4 @3xl:px-6">
            <InputGroup className="max-w-md flex-1">
              <InputGroupAddon>
                <SearchIcon />
              </InputGroupAddon>
              <InputGroupInput aria-label={searchLabel} onChange={(e) => onQuery(e.target.value)} placeholder={searchLabel} ref={search} value={query} />
              <InputGroupAddon align="inline-end">
                {query ? (
                  <Button aria-label="Clear search" onClick={() => onQuery("")} size="icon-xs" variant="ghost">
                    <XIcon />
                  </Button>
                ) : (
                  <Kbd className="hidden @md:inline-flex">/</Kbd>
                )}
              </InputGroupAddon>
            </InputGroup>
            {actions && <div className="ms-auto flex items-center gap-2">{actions}</div>}
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto flex max-w-6xl flex-col px-4 pt-6 pb-24 @3xl:px-8 @3xl:pt-8">
              {crumbs.length > 1 && (
                <Breadcrumb className="mb-2">
                  <BreadcrumbList className="gap-1 sm:gap-1.5">
                    {crumbs.map((crumb, i) =>
                      i === crumbs.length - 1 ? (
                        <BreadcrumbItem className="min-w-0" key={i}>
                          <BreadcrumbPage className="truncate">{crumb.label}</BreadcrumbPage>
                        </BreadcrumbItem>
                      ) : (
                        [
                          <BreadcrumbItem className="min-w-0" key={i}>
                            <BreadcrumbLink
                              className="max-w-40 cursor-pointer truncate rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              render={<button onClick={crumb.onClick} type="button" />}
                            >
                              {crumb.label}
                            </BreadcrumbLink>
                          </BreadcrumbItem>,
                          <BreadcrumbSeparator key={`${i}-sep`} />,
                        ]
                      ),
                    )}
                  </BreadcrumbList>
                </Breadcrumb>
              )}
              <h1 className="truncate font-heading font-semibold text-2xl tracking-tight">{here}</h1>

              <LayoutGroup id={`${group}-pills`}>
                <div className="-mx-4 mt-4 flex gap-1.5 overflow-x-auto px-4 [scrollbar-width:none] @3xl:hidden" role="tablist">
                  {places.map((p) => (
                    <button
                      aria-selected={place === p.id}
                      className={cn(
                        "relative flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 font-medium text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        place === p.id ? "border-transparent text-background" : "text-muted-foreground",
                      )}
                      key={p.id}
                      onClick={(e) => {
                        e.currentTarget.scrollIntoView({ block: "nearest", inline: "center" });
                        onPlace(p.id);
                      }}
                      role="tab"
                      type="button"
                    >
                      {place === p.id && <motion.span className="absolute inset-0 rounded-full bg-foreground" layoutId={`${group}-pill`} transition={spring} />}
                      <span className="relative">{p.label}</span>
                    </button>
                  ))}
                </div>
              </LayoutGroup>

              <section aria-labelledby={`${group}-list-h`} className="mt-6 @3xl:mt-8">
                <div className="flex h-8 items-center gap-2">
                  <h2 className="truncate font-medium" id={`${group}-list-h`}>
                    {listLabel}
                  </h2>
                  {items && <span className="text-muted-foreground text-xs tabular-nums">{items.length}</span>}
                  <div className="ms-auto flex items-center gap-1">
                    {sort && (
                      <Menu>
                        <MenuTrigger render={<Button aria-label={`Sort by ${sortLabel}`} className="text-muted-foreground" size="sm" variant="ghost" />}>
                          <ArrowDownUpIcon />
                          <span className="hidden @md:inline">{sortLabel}</span>
                        </MenuTrigger>
                        <MenuPopup align="end" className="w-48">
                          <MenuGroup>
                            <MenuGroupLabel>Sort by</MenuGroupLabel>
                            <MenuRadioGroup onValueChange={(v) => sort.onChange(v as DriveSortKey, sort.dir)} value={sort.key}>
                              <MenuRadioItem value="name">Name</MenuRadioItem>
                              <MenuRadioItem value="modified">Modified</MenuRadioItem>
                              <MenuRadioItem value="size">Size</MenuRadioItem>
                            </MenuRadioGroup>
                          </MenuGroup>
                          <MenuSeparator />
                          <MenuGroup>
                            <MenuGroupLabel>Order</MenuGroupLabel>
                            <MenuRadioGroup onValueChange={(v) => sort.onChange(sort.key, v as "asc" | "desc")} value={sort.dir}>
                              <MenuRadioItem value="asc">{sort.key === "name" ? "A to Z" : sort.key === "modified" ? "Oldest first" : "Smallest first"}</MenuRadioItem>
                              <MenuRadioItem value="desc">{sort.key === "name" ? "Z to A" : sort.key === "modified" ? "Newest first" : "Largest first"}</MenuRadioItem>
                            </MenuRadioGroup>
                          </MenuGroup>
                        </MenuPopup>
                      </Menu>
                    )}
                    <LayoutGroup id={`${group}-view`}>
                      <div aria-label="Layout" className="flex rounded-lg bg-muted p-0.5" role="radiogroup">
                        {(
                          [
                            ["grid", LayoutGridIcon, "Grid"],
                            ["list", ListIcon, "List"],
                          ] as const
                        ).map(([v, Icon, label]) => (
                          <button
                            aria-checked={view === v}
                            aria-label={`${label} view`}
                            className={cn(
                              "relative flex size-7 cursor-pointer items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring",
                              view === v ? "text-foreground" : "text-muted-foreground hover:text-foreground",
                            )}
                            key={v}
                            onClick={() => chooseView(v)}
                            role="radio"
                            type="button"
                          >
                            {view === v && <motion.span className="absolute inset-0 rounded-md bg-background shadow-xs/5 dark:bg-input" layoutId={`${group}-view-on`} transition={spring} />}
                            <Icon className="relative size-3.5" />
                          </button>
                        ))}
                      </div>
                    </LayoutGroup>
                  </div>
                </div>

                {error ? (
                  <div className="mt-3 flex flex-col items-center gap-1 rounded-xl border border-dashed px-4 py-14 text-center" role="alert">
                    <span className="font-medium">This could not be loaded</span>
                    <span className="text-muted-foreground text-xs">{error}</span>
                    {onRetry && (
                      <Button className="mt-3" onClick={onRetry} size="sm" variant="outline">
                        Try again
                      </Button>
                    )}
                  </div>
                ) : !items ? (
                  <div aria-busy="true" aria-label="Loading" className={cn("mt-3", grid ? "grid grid-cols-2 gap-3 @2xl:grid-cols-3 @5xl:grid-cols-4" : "overflow-hidden rounded-xl border bg-card")}>
                    {[0, 1, 2, 3, 4, 5].map((i) =>
                      grid ? (
                        <div className="rounded-xl border bg-card p-3.5" key={i}>
                          <Skeleton className="h-6 w-7.5" />
                          <Skeleton className="mt-5 h-4 w-2/3" />
                          <Skeleton className="mt-1.5 h-3 w-1/3" />
                          <div className="mt-4 h-5" />
                        </div>
                      ) : (
                        <div className={cn("flex h-13 items-center gap-3 px-4", i > 0 && "border-t")} key={i}>
                          <Skeleton className="h-4 w-5" />
                          <Skeleton className="h-4 w-1/3" />
                        </div>
                      ),
                    )}
                  </div>
                ) : (
                  <LayoutGroup id={`${group}-items`}>
                    <motion.div className={cn("mt-3", !grid && items.length > 0 && "overflow-hidden rounded-xl border bg-card")} layout style={{ borderRadius: radius }} transition={spring}>
                      {radiusProbe}
                      {!grid && items.length > 0 && (
                        <div className={cn("hidden h-9 items-center gap-4 border-b bg-muted/40 ps-4 pe-2 font-medium text-muted-foreground text-xs @2xl:grid", columns)}>
                          <span>Name</span>
                          <span>{noteLabel}</span>
                          <span>{whenLabel}</span>
                          <span className="text-end">Size</span>
                          <span />
                        </div>
                      )}
                      <ul className={cn(grid ? "grid grid-cols-2 gap-3 @2xl:grid-cols-3 @5xl:grid-cols-4" : "flex flex-col")}>
                        <AnimatePresence initial={false} mode="popLayout">
                          {items.map((f, i) => {
                            const entryMenu = menu?.(f);
                            const glyphId = `${group}-glyph-${f.id}`;
                            const detail = [f.size, f.when].filter(Boolean).join(" · ");
                            return (
                              <motion.li
                                animate={{ opacity: 1, scale: 1 }}
                                className={cn(
                                  "group/item relative min-w-0 transition-[background-color,border-color,scale] duration-150 ease-out has-[>[data-hit]:active]:scale-[0.985]",
                                  grid ? "rounded-xl border bg-card hover:border-foreground/16" : cn("hover:bg-accent/40", i > 0 && "border-t"),
                                )}
                                exit={{ opacity: 0, scale: 0.96 }}
                                initial={{ opacity: 0, scale: 0.96 }}
                                key={f.id}
                                layout
                                style={{ borderRadius: grid ? radius : 0 }}
                                transition={spring}
                              >
                                {!f.inert && (
                                  <button
                                    aria-label={`Open ${f.name}`}
                                    className="absolute inset-0 z-0 cursor-pointer rounded-[inherit] outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                                    data-hit=""
                                    onClick={() => onOpen(f)}
                                    type="button"
                                  />
                                )}
                                {grid ? (
                                  <motion.div
                                    animate={{ opacity: 1 }}
                                    className="pointer-events-none relative flex min-w-0 flex-col p-3.5"
                                    initial={{ opacity: 0 }}
                                    key="grid"
                                    layout="position"
                                    transition={{ opacity: { duration: 0.2, delay: 0.06 }, layout: spring }}
                                  >
                                    {f.kind === "folder" ? (
                                      <FolderGlyph className="h-6 w-7.5" layoutId={glyphId} />
                                    ) : (
                                      <FileGlyph className={f.thumb ? "h-8 w-10 -mb-2" : "h-6 w-5"} layoutId={glyphId} name={f.name} thumb={f.thumb} />
                                    )}
                                    <span className="mt-5 truncate pe-6 font-medium" title={f.name}>
                                      {f.name}
                                    </span>
                                    <span className="mt-0.5 truncate text-muted-foreground text-xs tabular-nums">{f.size || (f.kind === "folder" ? "Folder" : "Empty")}</span>
                                    <div className="mt-4 flex h-5 min-w-0 items-center justify-between gap-2">
                                      <span className="flex min-w-0 items-center gap-1 truncate text-muted-foreground text-xs">
                                        {f.shared && <UsersRoundIcon aria-hidden className="size-3.5 shrink-0" />}
                                        <span className="truncate">{f.note}</span>
                                      </span>
                                      <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{f.when}</span>
                                    </div>
                                  </motion.div>
                                ) : (
                                  <motion.div
                                    animate={{ opacity: 1 }}
                                    className={cn("pointer-events-none relative grid h-13 grid-cols-[minmax(0,1fr)_2.5rem] items-center gap-4 ps-4 pe-2", columns)}
                                    initial={{ opacity: 0 }}
                                    key="list"
                                    layout="position"
                                    transition={{ opacity: { duration: 0.2, delay: 0.06 }, layout: spring }}
                                  >
                                    <span className="flex min-w-0 items-center gap-3">
                                      {f.kind === "folder" ? (
                                        <FolderGlyph className="h-4 w-5" layoutId={glyphId} />
                                      ) : (
                                        <FileGlyph className="h-5 w-5" layoutId={glyphId} name={f.name} thumb={f.thumb} />
                                      )}
                                      <span className="flex min-w-0 flex-col">
                                        <span className="truncate font-medium" title={f.name}>
                                          {f.name}
                                        </span>
                                        <span className="truncate text-muted-foreground text-xs tabular-nums @2xl:hidden">{[f.note, detail].filter(Boolean).join(" · ")}</span>
                                      </span>
                                    </span>
                                    <span className="hidden min-w-0 items-center gap-1 text-muted-foreground @2xl:flex">
                                      {f.shared && <UsersRoundIcon aria-hidden className="size-3.5 shrink-0" />}
                                      <span className="truncate" title={f.note}>
                                        {f.note}
                                      </span>
                                    </span>
                                    <span className="hidden truncate text-muted-foreground tabular-nums @2xl:block">{f.when}</span>
                                    <span className="hidden text-end text-muted-foreground tabular-nums @2xl:block">{f.size || "—"}</span>
                                  </motion.div>
                                )}
                                {entryMenu && (
                                  <Menu>
                                    <MenuTrigger
                                      render={
                                        <Button
                                          aria-label={`Actions for ${f.name}`}
                                          className={cn(
                                            "absolute z-10 text-muted-foreground opacity-0 focus-visible:opacity-100 group-hover/item:opacity-100 data-popup-open:opacity-100 pointer-coarse:opacity-100",
                                            grid ? "top-2 right-2" : "top-2.5 right-2",
                                          )}
                                          size="icon-sm"
                                          variant="ghost"
                                        />
                                      }
                                    >
                                      <EllipsisIcon />
                                    </MenuTrigger>
                                    <MenuPopup align="end" className="w-48">
                                      {entryMenu}
                                    </MenuPopup>
                                  </Menu>
                                )}
                              </motion.li>
                            );
                          })}
                        </AnimatePresence>
                      </ul>
                    </motion.div>
                    {items.length === 0 && (
                      <div className="mt-3 flex flex-col items-center gap-1 rounded-xl border border-dashed px-4 py-14 text-center">
                        <span className="font-medium">{empty.title}</span>
                        <span className="text-muted-foreground text-xs">{empty.text}</span>
                        {query && (
                          <Button className="mt-3" onClick={() => onQuery("")} size="sm" variant="outline">
                            Clear search
                          </Button>
                        )}
                      </div>
                    )}
                  </LayoutGroup>
                )}
              </section>

              {storage && <p className="mt-8 text-muted-foreground text-xs tabular-nums @3xl:hidden">Storage: {storage.text}</p>}
            </div>
          </div>

          {dropping && (
            <div className="pointer-events-none absolute inset-2 z-30 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-primary/60 border-dashed bg-background/88">
              <CloudUploadIcon className="size-6 text-muted-foreground" />
              <span className="px-4 text-center font-medium">{dropLabel}</span>
            </div>
          )}
        </div>

        <div className="pointer-events-none absolute inset-x-4 bottom-4 z-20 flex flex-col items-end gap-2 *:pointer-events-auto">
          {children}
          <AnimatePresence>
            {notice && (
              <motion.div
                animate={{ opacity: 1, y: 0 }}
                className="mx-auto flex w-full max-w-xs items-center gap-3 rounded-xl border bg-popover py-1.5 ps-3.5 pe-1.5 shadow-lg/10"
                exit={{ opacity: 0, y: 12 }}
                initial={{ opacity: 0, y: 12 }}
                role="status"
                transition={spring}
              >
                <span className="min-w-0 flex-1 truncate">{notice}</span>
                <Button onClick={() => onNoticeDone?.()} size="xs" variant="ghost">
                  Dismiss
                </Button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </MotionConfig>
  );
}
