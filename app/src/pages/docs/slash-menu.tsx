// Edited from the devl "Slash Menu" component (https://devl.dev/components/slash-menu).
// The original is a writing surface of its own, made of text boxes. Here the
// writing surface is the document editor, so only the menu is kept: the list
// that opens at the caret when you type "/", narrows as you type, and is driven
// with the arrow keys. The matching, the highlight and the look are the original's.

import {
  CodeIcon,
  Heading1Icon,
  Heading2Icon,
  Heading3Icon,
  ImageIcon,
  ListIcon,
  ListOrderedIcon,
  type LucideIcon,
  MinusIcon,
  QuoteIcon,
  SquareCheckIcon,
  TableIcon,
  TypeIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

export type BlockType = "text" | "h1" | "h2" | "h3" | "bullet" | "numbered" | "todo" | "quote" | "code" | "divider" | "table" | "image";

export interface SlashCommand {
  type: BlockType;
  label: string;
  hint: string;
  icon: LucideIcon;
  group: string;
  aliases?: string[];
}

export const commands: SlashCommand[] = [
  { type: "text", label: "Text", hint: "Plain paragraph", icon: TypeIcon, group: "Basic", aliases: ["paragraph", "p"] },
  { type: "h1", label: "Heading 1", hint: "Top-level title", icon: Heading1Icon, group: "Basic", aliases: ["h1", "title"] },
  { type: "h2", label: "Heading 2", hint: "Section title", icon: Heading2Icon, group: "Basic", aliases: ["h2"] },
  { type: "h3", label: "Heading 3", hint: "Smaller title", icon: Heading3Icon, group: "Basic", aliases: ["h3"] },
  { type: "bullet", label: "Bulleted list", hint: "Simple list", icon: ListIcon, group: "Lists", aliases: ["ul", "list"] },
  { type: "numbered", label: "Numbered list", hint: "Steps in order", icon: ListOrderedIcon, group: "Lists", aliases: ["ol", "ordered"] },
  { type: "todo", label: "Check list", hint: "Things to tick off", icon: SquareCheckIcon, group: "Lists", aliases: ["task", "todo", "checkbox"] },
  { type: "quote", label: "Quote", hint: "Pull out a line", icon: QuoteIcon, group: "Blocks", aliases: ["blockquote"] },
  { type: "code", label: "Code", hint: "Monospace snippet", icon: CodeIcon, group: "Blocks", aliases: ["snippet", "pre"] },
  { type: "divider", label: "Divider", hint: "Separate sections", icon: MinusIcon, group: "Blocks", aliases: ["hr", "line", "rule"] },
  { type: "table", label: "Table", hint: "Three by three", icon: TableIcon, group: "Blocks", aliases: ["grid"] },
  { type: "image", label: "Picture", hint: "Upload from this device", icon: ImageIcon, group: "Blocks", aliases: ["image", "photo", "img"] },
];

function rank(cmd: SlashCommand, q: string) {
  if (!q) return 1;
  const label = cmd.label.toLowerCase();
  if (label.startsWith(q)) return 3;
  if (cmd.aliases?.some((a) => a.startsWith(q))) return 2;
  if (label.includes(q)) return 1;
  return 0;
}

/** The commands that match what was typed after the slash, best first. */
export function matching(query: string): SlashCommand[] {
  const q = query.toLowerCase();
  return commands
    .map((cmd) => ({ cmd, score: rank(cmd, q) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((r) => r.cmd);
}

function Highlight({ text, query }: { text: string; query: string }) {
  const i = query ? text.toLowerCase().indexOf(query) : -1;
  if (i < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)}
      <span className="text-foreground underline decoration-foreground/30 underline-offset-2">{text.slice(i, i + query.length)}</span>
      {text.slice(i + query.length)}
    </>
  );
}

function Key({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="me-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded border bg-background px-1 font-sans text-[10px] text-muted-foreground dark:bg-input/32">
      {children}
    </kbd>
  );
}

export interface SlashMenuProps {
  query: string;
  results: SlashCommand[];
  active: number;
  /** Where the caret is, in the coordinates of the nearest positioned parent. */
  at: { left: number; top: number; bottom: number; above: boolean };
  onActive: (index: number) => void;
  onPick: (command: SlashCommand) => void;
}

export function SlashMenu({ query, results, active, at, onActive, onPick }: SlashMenuProps) {
  const groups = [...new Set(results.map((c) => c.group))].map((name) => ({ name, items: results.filter((c) => c.group === name) }));
  return (
    <div
      className="absolute z-20 w-60 max-w-[calc(100%-1rem)] overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-lg/5"
      onMouseDown={(e) => e.preventDefault()}
      style={{ left: at.left, top: at.above ? undefined : at.bottom + 6, bottom: at.above ? `calc(100% - ${at.top - 6}px)` : undefined }}
    >
      <div aria-label="Insert a block" className="max-h-[264px] overflow-y-auto p-1" role="listbox">
        {results.length === 0 ? (
          <div className="px-3 py-6 text-center">
            <p className="text-sm">No blocks for “{query}”</p>
            <p className="mt-0.5 text-muted-foreground text-xs">Keep typing, or press Esc</p>
          </div>
        ) : (
          groups.map((g) => (
            <div key={g.name} role="presentation">
              <div className="px-2 pt-1.5 pb-1 font-medium text-muted-foreground text-xs">{g.name}</div>
              {g.items.map((c) => {
                const idx = results.indexOf(c);
                const on = idx === active;
                const Icon = c.icon;
                return (
                  <div
                    aria-selected={on}
                    className={cn("relative flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5", on ? "bg-accent" : "")}
                    key={c.type}
                    onClick={() => onPick(c)}
                    onMouseMove={() => idx !== active && onActive(idx)}
                    ref={on ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
                    role="option"
                    tabIndex={-1}
                  >
                    <span
                      className={cn(
                        "flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background text-muted-foreground shadow-xs/5 transition-colors dark:bg-input/32",
                        on && "text-foreground",
                      )}
                    >
                      <Icon className="size-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-foreground/90 text-sm">
                        <Highlight query={query.toLowerCase()} text={c.label} />
                      </span>
                      <span className="block truncate text-muted-foreground text-xs">{c.hint}</span>
                    </span>
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>
      <div className="flex items-center gap-3 border-t px-3 py-1.5 text-muted-foreground text-xs">
        <span>
          <Key>↑</Key>
          <Key>↓</Key> move
        </span>
        <span>
          <Key>↵</Key> insert
        </span>
        <span className="ms-auto">
          <Key>esc</Key>
        </span>
      </div>
    </div>
  );
}
