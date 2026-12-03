// Adapted from the devl "Mail" screen (https://devl.dev/screens/mail, MIT). Edited: the sample
// data, labels, snooze, storage meter and motion are removed; mailboxes and conversations come
// from the mail server; rows can be ticked for bulk actions; custom mailboxes can be managed.

import {
  ArchiveIcon,
  EllipsisIcon,
  FileIcon,
  FolderIcon,
  InboxIcon,
  type LucideIcon,
  OctagonAlertIcon,
  PaperclipIcon,
  PenSquareIcon,
  PencilIcon,
  PlusIcon,
  SendIcon,
  StarIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Kbd } from "@/components/ui/kbd";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "@/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { type Mailbox, type Role, shortDate, type ThreadSummary } from "./api";

const tones = [
  "bg-blue-500/14 text-blue-700 dark:text-blue-300",
  "bg-orange-500/14 text-orange-700 dark:text-orange-300",
  "bg-teal-500/16 text-teal-800 dark:text-teal-300",
  "bg-violet-500/16 text-violet-700 dark:text-violet-300",
  "bg-rose-500/14 text-rose-700 dark:text-rose-300",
  "bg-amber-500/18 text-amber-800 dark:text-amber-300",
  "bg-emerald-500/16 text-emerald-700 dark:text-emerald-300",
  "bg-sky-500/16 text-sky-700 dark:text-sky-300",
];

const initials = (name: string) =>
  name
    .split(/[\s@.]+/)
    .filter(Boolean)
    .map((part) => part[0])
    .slice(0, 2)
    .join("")
    .toUpperCase() || "?";

/** A round badge with a person's initials. The colour follows the name, so one sender always looks the same. */
export function Face({ name, size = "size-8" }: { name: string; size?: string }) {
  let sum = 0;
  for (const ch of name) sum = (sum * 31 + ch.charCodeAt(0)) % 9973;
  return (
    <Avatar className={size}>
      <AvatarFallback className={cn("font-medium text-[11px]", tones[sum % tones.length])}>{initials(name)}</AvatarFallback>
    </Avatar>
  );
}

export function Tip({ label, keys, children }: { label: string; keys?: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children as ReactElement} />
      <TooltipPopup>
        <span className="flex items-center gap-2">
          {label}
          {keys && <Kbd className="h-4 min-w-4 text-[10px]">{keys}</Kbd>}
        </span>
      </TooltipPopup>
    </Tooltip>
  );
}

export const roleIcon: Record<Role, LucideIcon> = {
  inbox: InboxIcon,
  drafts: FileIcon,
  sent: SendIcon,
  archive: ArchiveIcon,
  junk: OctagonAlertIcon,
  trash: Trash2Icon,
};

export function FolderNav({
  address,
  mailboxes,
  current,
  onPick,
  onCompose,
  onClose,
  onNew,
  onRename,
  onDelete,
}: {
  address: string;
  mailboxes: Mailbox[];
  /** The mailbox on show, or null while search results are. */
  current: string | null;
  onPick: (id: string) => void;
  onCompose: () => void;
  onClose?: () => void;
  onNew: () => void;
  onRename: (box: Mailbox) => void;
  onDelete: (box: Mailbox) => void;
}) {
  const row =
    "group/row relative flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring";
  const item = (box: Mailbox) => {
    const on = current === box.id;
    const Icon = box.role ? roleIcon[box.role] : FolderIcon;
    return (
      <li className="group/box relative" key={box.id}>
        <button
          aria-current={on ? "page" : undefined}
          className={cn(row, on ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground", !box.role && "pe-9")}
          onClick={() => onPick(box.id)}
          type="button"
        >
          <Icon className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate font-medium">{box.name}</span>
          {box.count > 0 && (
            <span
              aria-label={box.role === "drafts" ? `${box.count} drafts` : `${box.count} unread`}
              className={cn(
                "text-xs tabular-nums",
                box.role === "inbox" ? "rounded-full bg-info/12 px-1.5 font-medium text-info-foreground" : "text-muted-foreground",
                !box.role && "group-focus-within/box:hidden group-hover/box:hidden",
              )}
            >
              {box.count}
            </span>
          )}
        </button>
        {!box.role && (
          <Menu>
            <MenuTrigger
              aria-label={`Options for ${box.name}`}
              className="absolute top-1 right-1 flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 outline-none hover:bg-background hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover/box:opacity-100 data-popup-open:opacity-100 pointer-coarse:opacity-100"
            >
              <EllipsisIcon className="size-4" />
            </MenuTrigger>
            <MenuPopup align="start" className="w-40">
              <MenuItem onClick={() => onRename(box)}>
                <PencilIcon />
                Rename
              </MenuItem>
              <MenuItem onClick={() => onDelete(box)} variant="destructive">
                <Trash2Icon />
                Delete
              </MenuItem>
            </MenuPopup>
          </Menu>
        )}
      </li>
    );
  };
  const custom = mailboxes.filter((box) => !box.role);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 px-3 pt-3 pb-2">
        <div className="min-w-0 flex-1 truncate ps-1 text-muted-foreground text-xs" title={address}>
          {address}
        </div>
        {onClose && (
          <Button aria-label="Close mailboxes" onClick={onClose} size="icon-sm" variant="ghost">
            <XIcon />
          </Button>
        )}
      </div>
      <div className="px-2 pb-3">
        <Button className="w-full justify-start" onClick={onCompose} variant="outline">
          <PenSquareIcon />
          Compose
          <Kbd className="ms-auto pointer-coarse:hidden">C</Kbd>
        </Button>
      </div>
      <nav aria-label="Mailboxes" className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 [scrollbar-width:thin]">
        <ul className="flex flex-col gap-0.5">{mailboxes.filter((box) => box.role).map(item)}</ul>
        <div className="mt-5 mb-1 flex items-center justify-between ps-2.5 pe-1">
          <span className="font-medium text-muted-foreground text-xs">Your mailboxes</span>
          <Button aria-label="New mailbox" onClick={onNew} size="icon-xs" variant="ghost">
            <PlusIcon />
          </Button>
        </div>
        {custom.length ? (
          <ul className="flex flex-col gap-0.5">{custom.map(item)}</ul>
        ) : (
          <p className="px-2.5 text-muted-foreground text-xs">None yet.</p>
        )}
      </nav>
    </div>
  );
}

export function ThreadRow({
  thread,
  selected,
  checked,
  picking,
  chip,
  onOpen,
  onCheck,
  onFlag,
  rowRef,
}: {
  thread: ThreadSummary;
  selected: boolean;
  checked: boolean;
  /** True while any row is ticked, which shows every row's tick box. */
  picking: boolean;
  /** A mailbox name to show beside the subject, used in search results. */
  chip?: string;
  onOpen: () => void;
  onCheck: () => void;
  onFlag: () => void;
  rowRef: (el: HTMLButtonElement | null) => void;
}) {
  const who = thread.who.length ? thread.who.join(", ") : thread.outgoing ? "No recipients" : "Unknown sender";
  return (
    <div
      className={cn(
        "group/thread relative flex items-start gap-3 rounded-lg py-2.5 ps-3.5 pe-3 transition-colors duration-100",
        checked ? "bg-info/8" : selected ? "bg-accent" : "hover:bg-accent/60",
      )}
    >
      {thread.unread && <span aria-label="Unread" className="absolute top-[22px] left-1 size-1.5 rounded-full bg-info" role="img" />}
      <span className="relative flex size-8 shrink-0 items-center justify-center">
        <span aria-hidden className={cn(picking ? "hidden" : "group-focus-within/thread:hidden group-hover/thread:hidden pointer-coarse:hidden")}>
          <Face name={thread.who.find((name) => name !== "me") ?? thread.who[0] ?? "?"} />
        </span>
        <span className={cn("absolute inset-0 items-center justify-center", picking ? "flex" : "hidden group-focus-within/thread:flex group-hover/thread:flex pointer-coarse:flex")}>
          <Checkbox aria-label={`Select: ${thread.subject || "no subject"}`} checked={checked} onCheckedChange={onCheck} />
        </span>
      </span>
      <button
        aria-current={selected ? "true" : undefined}
        className="flex min-w-0 flex-1 cursor-pointer flex-col rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={onOpen}
        ref={rowRef}
        type="button"
      >
        <span className="flex h-5 w-full items-center gap-1.5">
          <span className={cn("truncate", thread.unread ? "font-semibold text-foreground" : "font-medium text-foreground/80")}>
            {thread.outgoing && <span className="font-normal text-muted-foreground">To: </span>}
            {who}
          </span>
          {thread.count > 1 && <span className="text-muted-foreground text-xs tabular-nums">{thread.count}</span>}
          <span className="ms-auto flex shrink-0 items-center gap-1.5 ps-2 text-muted-foreground text-xs tabular-nums">
            {thread.attachment && <PaperclipIcon aria-label="Has attachments" className="size-3" />}
            <span className={cn("pe-6", thread.unread && "font-medium text-foreground")}>{shortDate(thread.date)}</span>
          </span>
        </span>
        <span className={cn("flex h-5 w-full min-w-0 items-center gap-1.5", thread.unread ? "font-medium text-foreground" : "text-foreground/80")}>
          {thread.draft && <span className="shrink-0 text-destructive-foreground">Draft</span>}
          <span className="truncate">{thread.subject || "(no subject)"}</span>
          {chip && (
            <span className="inline-flex h-[18px] shrink-0 items-center rounded-md bg-muted px-1.5 font-normal text-[11px] text-muted-foreground leading-none">
              {chip}
            </span>
          )}
        </span>
        <span className="w-full truncate text-muted-foreground leading-5">{thread.snippet || " "}</span>
      </button>
      <button
        aria-label={thread.flagged ? "Remove flag" : "Flag"}
        aria-pressed={thread.flagged}
        className={cn(
          "absolute top-1.5 right-1.5 flex size-7 cursor-pointer items-center justify-center rounded-md outline-none transition-[opacity,color] duration-150 hover:bg-background/80 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring",
          thread.flagged ? "text-amber-500" : "text-muted-foreground opacity-0 group-hover/thread:opacity-100 pointer-coarse:opacity-60",
        )}
        onClick={onFlag}
        type="button"
      >
        <StarIcon className={cn("size-3.5", thread.flagged && "fill-current")} />
      </button>
    </div>
  );
}

/** A centred note for a pane with nothing to list. */
export function Blank({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
  return (
    <div className="flex h-full min-h-48 flex-col items-center justify-center px-8 pb-10 text-center">
      <span className="flex size-10 items-center justify-center rounded-xl border bg-card text-muted-foreground shadow-xs/5">
        <Icon className="size-5" />
      </span>
      <p className="mt-3 font-medium">{title}</p>
      {children && <div className="mt-1 max-w-64 text-pretty text-muted-foreground text-xs">{children}</div>}
    </div>
  );
}
