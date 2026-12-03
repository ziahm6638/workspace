// Adapted from the devl "Kanban Board" block (https://devl.dev/blocks/kanban-board, MIT).
// Edited: the columns and tasks come from the server and every move is reported to the
// caller. The demo's labels, assignees, search, compact switch, add form and built-in
// detail panel are removed; the page has its own.

import { GripVerticalIcon } from "lucide-react";
import { animate, LayoutGroup, motion, useMotionValue, useReducedMotion } from "motion/react";
import { type KeyboardEvent, type PointerEvent, useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import type { BoardColumn, Task } from "./api";
import { TaskMeta } from "./task-list";

interface Card {
  task: Task;
  column: number;
}

interface DragState {
  id: number;
  width: number;
  height: number;
  over: number;
  dropping: boolean;
}

const spring = { type: "spring", stiffness: 520, damping: 40 } as const;
const glide = { type: "spring", stiffness: 380, damping: 39 } as const;

const flatten = (columns: BoardColumn[]): Card[] => columns.flatMap((c) => c.tasks.map((task) => ({ task, column: c.id })));

function place(prev: Card[], id: number, column: number, index: number): Card[] {
  const card = prev.find((c) => c.task.id === id);
  if (!card) return prev;
  const current = prev.filter((c) => c.column === column);
  if (card.column === column && current.indexOf(card) === index) return prev;
  const without = prev.filter((c) => c.task.id !== id);
  const peers = without.filter((c) => c.column === column);
  const at = index < peers.length ? without.indexOf(peers[Math.max(0, index)]!) : peers.length ? without.indexOf(peers[peers.length - 1]!) + 1 : without.length;
  const next = [...without];
  next.splice(at, 0, { ...card, column });
  return next;
}

function CardBody({ task }: { task: Task }) {
  return (
    <span className="block">
      <span className={cn("block break-words font-medium text-sm leading-snug", task.done && "text-muted-foreground line-through")}>
        {task.title}
      </span>
      <TaskMeta task={task} />
    </span>
  );
}

export function Board({
  columns,
  canEdit,
  selectedId,
  onOpen,
  onMove,
}: {
  columns: BoardColumn[];
  canEdit: boolean;
  selectedId: number | null;
  onOpen: (task: Task) => void;
  /** A task was dropped in `columnId` at `index` among that column's tasks. */
  onMove: (taskId: number, columnId: number, index: number) => void;
}) {
  const groupId = useId();
  const reduce = useReducedMotion();
  const [cards, setCards] = useState(() => flatten(columns));
  const [announcement, setAnnouncement] = useState("");
  const [drag, setDrag] = useState<DragState | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const columnRefs = useRef<Record<number, HTMLElement | null>>({});
  const listRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const pending = useRef<{ id: number; x: number; y: number; el: HTMLElement; pointerId: number } | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const cardsRef = useRef(cards);
  cardsRef.current = cards;
  const grab = useRef({ dx: 0, dy: 0 });
  const justDragged = useRef(false);
  const ox = useMotionValue(0);
  const oy = useMotionValue(0);

  // Take the server's arrangement whenever it changes, except in the middle of a drag.
  useEffect(() => {
    if (!dragRef.current) setCards(flatten(columns));
  }, [columns]);

  const columnTitle = (id: number) => columns.find((c) => c.id === id)?.title ?? "";

  const report = (id: number, next: Card[]) => {
    const card = next.find((c) => c.task.id === id);
    if (!card) return;
    const index = next.filter((c) => c.column === card.column).indexOf(card);
    const before = flatten(columns);
    const was = before.find((c) => c.task.id === id);
    const wasIndex = was ? before.filter((c) => c.column === was.column).indexOf(was) : -1;
    if (was && was.column === card.column && wasIndex === index) return;
    onMove(id, card.column, index);
  };

  const moveTo = (id: number, column: number, index: number, message: string) => {
    const next = place(cardsRef.current, id, column, index);
    setCards(next);
    setAnnouncement(message);
    report(id, next);
  };

  const refocus = (id: number) =>
    requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>(`[data-task-id="${id}"] [data-card]`)?.focus());

  const onCardKeyDown = (event: KeyboardEvent<HTMLButtonElement>, card: Card) => {
    if (!event.shiftKey || !canEdit) return;
    const colIndex = columns.findIndex((c) => c.id === card.column);
    const peers = cards.filter((c) => c.column === card.column);
    const index = peers.indexOf(card);
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      const next = columns[colIndex + (event.key === "ArrowRight" ? 1 : -1)];
      if (!next) return;
      event.preventDefault();
      const end = cards.filter((c) => c.column === next.id).length;
      moveTo(card.task.id, next.id, end, `Moved “${card.task.title}” to ${next.title}`);
      refocus(card.task.id);
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const target = index + (event.key === "ArrowDown" ? 1 : -1);
      if (target < 0 || target >= peers.length) return;
      event.preventDefault();
      moveTo(card.task.id, card.column, target, `Moved “${card.task.title}” to position ${target + 1} in ${columnTitle(card.column)}`);
      refocus(card.task.id);
    }
  };

  const onCardPointerDown = (event: PointerEvent<HTMLElement>, id: number) => {
    if (!canEdit || event.button !== 0 || dragRef.current) return;
    const fromHandle = (event.target as HTMLElement).closest("[data-drag-handle]");
    if (event.pointerType !== "mouse" && !fromHandle) return;
    const el = (event.currentTarget as HTMLElement).closest<HTMLElement>("[data-task-id]");
    if (!el) return;
    pending.current = { id, x: event.clientX, y: event.clientY, el, pointerId: event.pointerId };
    if (fromHandle) beginDrag(event.clientX, event.clientY);
  };

  const beginDrag = (clientX: number, clientY: number) => {
    const p = pending.current;
    const root = rootRef.current;
    if (!p || !root) return;
    const rootRect = root.getBoundingClientRect();
    const rect = p.el.getBoundingClientRect();
    grab.current = { dx: clientX - rect.left, dy: clientY - rect.top };
    ox.set(rect.left - rootRect.left);
    oy.set(rect.top - rootRect.top);
    const card = cards.find((c) => c.task.id === p.id);
    const state: DragState = { id: p.id, width: rect.width, height: rect.height, over: card?.column ?? 0, dropping: false };
    dragRef.current = state;
    setDrag(state);
    try {
      root.setPointerCapture(p.pointerId);
    } catch {}
  };

  const hitTest = (clientX: number, clientY: number, id: number) => {
    let best: number | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const col of columns) {
      const el = columnRefs.current[col.id];
      if (!el) continue;
      const r = el.getBoundingClientRect();
      const distance = clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = col.id;
      }
    }
    const list = best === null ? null : listRefs.current[best];
    if (best === null || !list) return;
    const listRect = list.getBoundingClientRect();
    const y = clientY - listRect.top + list.scrollTop;
    let index = 0;
    for (const card of list.querySelectorAll<HTMLElement>("[data-task-id]:not([data-placeholder])")) {
      if (card.offsetTop + card.offsetHeight / 2 < y) index++;
    }
    if (clientY > listRect.bottom - 36) list.scrollTop += 10;
    else if (clientY < listRect.top + 24) list.scrollTop -= 10;
    const column = best;
    if (dragRef.current && dragRef.current.over !== column) {
      dragRef.current = { ...dragRef.current, over: column };
      setDrag(dragRef.current);
    }
    setCards((prev) => place(prev, id, column, index));
  };

  const onRootPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const p = pending.current;
    if (!p || p.pointerId !== event.pointerId) return;
    if (!dragRef.current) {
      if (Math.hypot(event.clientX - p.x, event.clientY - p.y) < 5) return;
      beginDrag(event.clientX, event.clientY);
    }
    const d = dragRef.current;
    const root = rootRef.current;
    if (!d || d.dropping || !root) return;
    const rootRect = root.getBoundingClientRect();
    ox.set(event.clientX - rootRect.left - grab.current.dx);
    oy.set(event.clientY - rootRect.top - grab.current.dy);
    const scroller = scrollerRef.current;
    if (scroller) {
      const r = scroller.getBoundingClientRect();
      if (event.clientX > r.right - 48) scroller.scrollLeft += 14;
      else if (event.clientX < r.left + 48) scroller.scrollLeft -= 14;
    }
    hitTest(event.clientX, event.clientY, d.id);
  };

  const endDrag = () => {
    const d = dragRef.current;
    pending.current = null;
    if (!d || d.dropping) return;
    justDragged.current = true;
    setTimeout(() => {
      justDragged.current = false;
    }, 0);
    const root = rootRef.current;
    const placeholder = root?.querySelector<HTMLElement>("[data-placeholder]");
    const finish = () => {
      dragRef.current = null;
      setDrag(null);
      const card = cardsRef.current.find((c) => c.task.id === d.id);
      if (card) setAnnouncement(`Dropped “${card.task.title}” in ${columnTitle(card.column)}`);
      report(d.id, cardsRef.current);
    };
    if (!root || !placeholder || reduce) return finish();
    const rootRect = root.getBoundingClientRect();
    const rect = placeholder.getBoundingClientRect();
    dragRef.current = { ...d, dropping: true };
    setDrag(dragRef.current);
    Promise.all([animate(ox, rect.left - rootRect.left, glide), animate(oy, rect.top - rootRect.top, glide)]).then(finish);
  };

  const dragged = drag ? cards.find((c) => c.task.id === drag.id) : null;

  return (
    <LayoutGroup id={groupId}>
      <div
        className={cn("relative isolate flex h-full min-h-0 w-full flex-col", drag && "cursor-grabbing select-none")}
        onPointerCancel={endDrag}
        onPointerMove={onRootPointerMove}
        onPointerUp={endDrag}
        ref={rootRef}
      >
        <motion.div
          className="flex min-h-0 flex-1 snap-x snap-mandatory scroll-px-3 gap-2 overflow-x-auto px-3 pb-3 sm:px-4 lg:snap-none"
          layoutScroll
          ref={scrollerRef}
        >
          {columns.map((col) => {
            const colCards = cards.filter((c) => c.column === col.id);
            const isOver = drag?.over === col.id;
            return (
              <section
                aria-label={col.title}
                className={cn(
                  "flex h-full w-[min(280px,82vw)] shrink-0 snap-start flex-col rounded-xl border bg-muted/60 transition-colors duration-150 lg:w-auto lg:min-w-52 lg:max-w-sm lg:flex-1",
                  isOver && "border-foreground/16 bg-accent",
                )}
                key={col.id}
                ref={(el) => {
                  columnRefs.current[col.id] = el;
                }}
              >
                <header className="flex items-center gap-2 px-3 pt-2.5 pb-2">
                  <h3 className="min-w-0 truncate font-medium text-sm">{col.title}</h3>
                  <span className="rounded-full bg-background px-1.5 font-medium text-muted-foreground text-xs tabular-nums">{colCards.length}</span>
                </header>
                <motion.div
                  className="relative min-h-0 flex-1 overflow-y-auto px-1.5 pb-1.5"
                  layoutScroll
                  ref={(el) => {
                    listRefs.current[col.id] = el;
                  }}
                >
                  <div className="flex flex-col gap-2">
                    {colCards.map((card) =>
                      card.task.id === drag?.id ? (
                        <motion.div
                          className="rounded-md border-2 border-foreground/16 border-dashed bg-background/50"
                          data-placeholder=""
                          data-task-id={card.task.id}
                          key={card.task.id}
                          layout="position"
                          layoutId={String(card.task.id)}
                          style={{ height: drag.height }}
                          transition={reduce ? { duration: 0 } : spring}
                        />
                      ) : (
                        <motion.div
                          className="group relative"
                          data-task-id={card.task.id}
                          key={card.task.id}
                          layout="position"
                          layoutId={String(card.task.id)}
                          transition={reduce ? { duration: 0 } : spring}
                        >
                          <button
                            aria-describedby={canEdit ? `${groupId}-dnd-help` : undefined}
                            className={cn(
                              "block w-full cursor-pointer rounded-md border bg-card p-3 ps-3.5 text-start shadow-xs/5 outline-none transition-[border-color,box-shadow] duration-150 ease-out hover:border-foreground/16 focus-visible:ring-2 focus-visible:ring-ring",
                              selectedId === card.task.id && "border-foreground/24 ring-2 ring-ring/24",
                            )}
                            data-card=""
                            onClick={() => {
                              if (!justDragged.current) onOpen(card.task);
                            }}
                            onKeyDown={(e) => onCardKeyDown(e, card)}
                            onPointerDown={(e) => onCardPointerDown(e, card.task.id)}
                            type="button"
                          >
                            <CardBody task={card.task} />
                          </button>
                          {canEdit && (
                            <span
                              aria-hidden
                              className="absolute top-1/2 -left-1 flex h-7 w-4 -translate-y-1/2 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 pointer-coarse:opacity-70"
                              data-drag-handle=""
                              onPointerDown={(e) => onCardPointerDown(e, card.task.id)}
                            >
                              <GripVerticalIcon className="size-3.5" />
                            </span>
                          )}
                        </motion.div>
                      ),
                    )}
                  </div>
                  {colCards.length === 0 && (
                    <div className="flex h-24 items-center justify-center rounded-md border border-dashed text-muted-foreground text-xs">
                      {drag ? "Drop here" : "Nothing here yet"}
                    </div>
                  )}
                </motion.div>
              </section>
            );
          })}
        </motion.div>

        {drag && dragged && (
          <motion.div
            animate={drag.dropping ? { rotate: 0, scale: 1 } : { rotate: 2.5, scale: 1.03 }}
            className="pointer-events-none absolute top-0 left-0 z-40"
            initial={{ rotate: 0, scale: 1 }}
            style={{ x: ox, y: oy, width: drag.width }}
            transition={reduce ? { duration: 0 } : spring}
          >
            <div className="rounded-md border border-foreground/16 bg-card p-3 ps-3.5 shadow-lg/8 ring-4 ring-foreground/4">
              <CardBody task={dragged.task} />
            </div>
          </motion.div>
        )}

        <p className="sr-only" id={`${groupId}-dnd-help`}>
          Press Enter to open. Shift plus arrow keys moves the task between columns or up and down.
        </p>
        <p aria-live="polite" className="sr-only">
          {announcement}
        </p>
      </div>
    </LayoutGroup>
  );
}
