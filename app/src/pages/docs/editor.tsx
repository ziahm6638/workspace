// One document, open for writing or reading, with everyone else who has it open.

import { type Editor, EditorContent, useEditor, useEditorState } from "@tiptap/react";
import {
  ArrowLeftIcon,
  BoldIcon,
  CheckIcon,
  ChevronDownIcon,
  CloudOffIcon,
  CodeIcon,
  CopyIcon,
  DownloadIcon,
  EllipsisIcon,
  EyeIcon,
  FileTextIcon,
  HistoryIcon,
  ImageIcon,
  ItalicIcon,
  LinkIcon,
  ListIcon,
  ListOrderedIcon,
  ListTodoIcon,
  type LucideIcon,
  MinusIcon,
  QuoteIcon,
  Redo2Icon,
  SquareCodeIcon,
  StrikethroughIcon,
  TableIcon,
  Trash2Icon,
  Undo2Icon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { redo, undo } from "loro-prosemirror";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type { PageProps } from "@/pages/page";
import { ApiError, api, type DocDetail, message } from "./api";
import "./editor.css";
import { fileName, save, toHtml, toMarkdown } from "./export";
import { content, live, placeholder } from "./extensions";
import { History } from "./history";
import { LiveDoc, type LiveState } from "./live";
import { PresenceBar } from "./presence-bar";
import { ShareDialog } from "./share-dialog";
import { type BlockType, matching, type SlashCommand, SlashMenu } from "./slash-menu";

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

// ---- The saved / syncing / offline sign ----

function SyncSign({ state }: { state: LiveState }) {
  const [Icon, label, detail] =
    state.sync === "saved"
      ? ([CheckIcon, "Saved", "Every edit is stored on the server."] as const)
      : state.sync === "syncing"
        ? ([Spinner, "Saving", "Sending your edits to the server."] as const)
        : ([CloudOffIcon, "Offline", "No connection. Your edits are kept in this tab and sent when it is back."] as const);
  return (
    <span
      aria-live="polite"
      className={cn(
        "flex shrink-0 items-center gap-1.5 rounded-full px-2 py-1 text-xs",
        state.sync === "offline" ? "bg-warning/16 text-warning-foreground" : "text-muted-foreground",
      )}
      data-sync={state.sync}
      role="status"
      title={detail}
    >
      <Icon className="size-3.5" />
      {label}
    </span>
  );
}

// ---- The toolbar ----

function Tool(props: { label: string; icon: LucideIcon; on?: boolean; disabled?: boolean; onClick: () => void }) {
  const { icon: Icon } = props;
  return (
    <Button
      aria-label={props.label}
      aria-pressed={props.on}
      className={cn("shrink-0", props.on && "bg-accent")}
      disabled={props.disabled}
      // Keep the caret where it is while a tool is pressed.
      onMouseDown={(e) => e.preventDefault()}
      onClick={props.onClick}
      size="icon-sm"
      title={props.label}
      variant="ghost"
    >
      <Icon />
    </Button>
  );
}

const Divider = () => <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-border" />;

const STYLES = [
  ["Text", 0],
  ["Heading 1", 1],
  ["Heading 2", 2],
  ["Heading 3", 3],
] as const;

function normalLink(text: string): string | null {
  const value = text.trim();
  if (!value) return null;
  const href = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
  return /^(https?:|mailto:)/i.test(href) ? href : null;
}

function LinkTool({ editor, on }: { editor: Editor; on: boolean }) {
  const [open, setOpen] = useState(false);
  const [href, setHref] = useState("");
  const [bad, setBad] = useState(false);
  // When the box closes, the caret goes back into the document.
  const page = useMemo(() => ({ current: editor.view.dom as HTMLElement }), [editor]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const link = normalLink(href);
    if (!link) return setBad(true);
    const chain = editor.chain().focus().extendMarkRange("link");
    // With nothing selected there is nothing to turn into a link, so the address itself is written.
    if (editor.state.selection.empty && !editor.isActive("link")) chain.insertContent({ type: "text", text: link, marks: [{ type: "link", attrs: { href: link } }] }).run();
    // Afterwards the caret sits after the link, ready for the next words.
    else chain.setLink({ href: link }).command(({ tr, commands }) => commands.setTextSelection(tr.selection.to)).run();
    setOpen(false);
  };
  return (
    <Popover
      onOpenChange={(next) => {
        if (next) {
          setHref((editor.getAttributes("link").href as string | undefined) ?? "");
          setBad(false);
        }
        setOpen(next);
      }}
      open={open}
    >
      <PopoverTrigger
        render={<Button aria-label="Link" aria-pressed={on} className={cn("shrink-0", on && "bg-accent")} size="icon-sm" title="Link" variant="ghost" />}
      >
        <LinkIcon />
      </PopoverTrigger>
      <PopoverPopup align="start" className="w-72 max-w-[calc(100vw-2rem)]" finalFocus={page}>
        <form className="flex flex-col gap-2" onSubmit={submit}>
          <Input
            aria-invalid={bad || undefined}
            aria-label="Link address"
            autoCapitalize="none"
            autoFocus
            onChange={(e) => setHref(e.target.value)}
            placeholder="https://example.com"
            spellCheck={false}
            value={href}
          />
          {bad && <p className="text-destructive-foreground text-xs">Enter a web or mailto address.</p>}
          <div className="flex justify-end gap-2">
            {on && (
              <Button
                onClick={() => {
                  editor.chain().focus().extendMarkRange("link").unsetLink().run();
                  setOpen(false);
                }}
                size="sm"
                variant="outline"
              >
                Remove link
              </Button>
            )}
            <Button size="sm" type="submit">
              Apply
            </Button>
          </div>
        </form>
      </PopoverPopup>
    </Popover>
  );
}

function Toolbar({ editor, onPicture }: { editor: Editor; onPicture: () => void }) {
  const at = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      level: e.isActive("heading") ? ((e.getAttributes("heading").level as number) ?? 0) : 0,
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      strike: e.isActive("strike"),
      code: e.isActive("code"),
      link: e.isActive("link"),
      bullet: e.isActive("bulletList"),
      ordered: e.isActive("orderedList"),
      task: e.isActive("taskList"),
      quote: e.isActive("blockquote"),
      codeBlock: e.isActive("codeBlock"),
      table: e.isActive("table"),
    }),
  });
  const run = () => editor.chain().focus();
  // When a menu closes, the caret goes back into the document, not to the menu's button.
  const page = useMemo(() => ({ current: editor.view.dom as HTMLElement }), [editor]);
  const style = STYLES.find(([, level]) => level === at.level) ?? STYLES[0];

  return (
    <div
      aria-label="Formatting"
      className="flex items-center gap-0.5 overflow-x-auto border-b px-2 py-1.5 [scrollbar-width:none] sm:px-4 [&::-webkit-scrollbar]:hidden"
      role="toolbar"
    >
      <Tool icon={Undo2Icon} label="Undo" onClick={() => undo(editor.state, editor.view.dispatch)} />
      <Tool icon={Redo2Icon} label="Redo" onClick={() => redo(editor.state, editor.view.dispatch)} />
      <Divider />
      <Menu>
        <MenuTrigger render={<Button aria-label="Text style" className="w-28 shrink-0 justify-between" size="sm" variant="ghost" />}>
          {style[0]}
          <ChevronDownIcon />
        </MenuTrigger>
        <MenuPopup align="start" finalFocus={page}>
          {STYLES.map(([label, level]) => (
            <MenuItem key={label} onClick={() => (level ? run().setHeading({ level }).run() : run().setParagraph().run())}>
              {label}
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
      <Divider />
      <Tool icon={BoldIcon} label="Bold" on={at.bold} onClick={() => run().toggleBold().run()} />
      <Tool icon={ItalicIcon} label="Italic" on={at.italic} onClick={() => run().toggleItalic().run()} />
      <Tool icon={StrikethroughIcon} label="Strikethrough" on={at.strike} onClick={() => run().toggleStrike().run()} />
      <Tool icon={CodeIcon} label="Code" on={at.code} onClick={() => run().toggleCode().run()} />
      <LinkTool editor={editor} on={at.link} />
      <Divider />
      <Tool icon={ListIcon} label="Bulleted list" on={at.bullet} onClick={() => run().toggleBulletList().run()} />
      <Tool icon={ListOrderedIcon} label="Numbered list" on={at.ordered} onClick={() => run().toggleOrderedList().run()} />
      <Tool icon={ListTodoIcon} label="Check list" on={at.task} onClick={() => run().toggleTaskList().run()} />
      <Divider />
      <Tool icon={QuoteIcon} label="Quote" on={at.quote} onClick={() => run().toggleBlockquote().run()} />
      <Tool icon={SquareCodeIcon} label="Code block" on={at.codeBlock} onClick={() => run().toggleCodeBlock().run()} />
      <Tool icon={MinusIcon} label="Divider" onClick={() => run().setHorizontalRule().run()} />
      <Tool icon={ImageIcon} label="Picture" onClick={onPicture} />
      {at.table ? (
        <Menu>
          <MenuTrigger render={<Button aria-label="Table" className="shrink-0 bg-accent" size="icon-sm" title="Table" variant="ghost" />}>
            <TableIcon />
          </MenuTrigger>
          <MenuPopup align="end" finalFocus={page}>
            <MenuItem onClick={() => run().addRowAfter().run()}>Add a row below</MenuItem>
            <MenuItem onClick={() => run().addColumnAfter().run()}>Add a column to the right</MenuItem>
            <MenuItem onClick={() => run().toggleHeaderRow().run()}>Switch the header row</MenuItem>
            <MenuSeparator />
            <MenuItem onClick={() => run().deleteRow().run()}>Delete this row</MenuItem>
            <MenuItem onClick={() => run().deleteColumn().run()}>Delete this column</MenuItem>
            <MenuItem onClick={() => run().deleteTable().run()} variant="destructive">
              Delete the table
            </MenuItem>
          </MenuPopup>
        </Menu>
      ) : (
        <Tool icon={TableIcon} label="Table" onClick={() => run().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} />
      )}
    </div>
  );
}

// ---- The writing surface ----

function insert(editor: Editor, type: BlockType, range: { from: number; to: number }, onPicture: () => void) {
  const chain = editor.chain().focus().deleteRange(range);
  switch (type) {
    case "text":
      return chain.setParagraph().run();
    case "h1":
    case "h2":
    case "h3":
      return chain.setHeading({ level: Number(type[1]) as 1 | 2 | 3 }).run();
    case "bullet":
      return chain.toggleBulletList().run();
    case "numbered":
      return chain.toggleOrderedList().run();
    case "todo":
      return chain.toggleTaskList().run();
    case "quote":
      return chain.setBlockquote().run();
    case "code":
      return chain.setCodeBlock().run();
    case "divider":
      return chain.setHorizontalRule().run();
    case "table":
      return chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
    case "image":
      chain.run();
      return onPicture();
  }
}

interface Slash {
  from: number;
  to: number;
  query: string;
  at: { left: number; top: number; bottom: number; above: boolean };
}

/** The "/word" being typed just before the caret, if there is one. */
function slashAt(editor: Editor, box: HTMLElement | null): Slash | null {
  const { $from, empty } = editor.state.selection;
  if (!box || !empty || !editor.isFocused || !$from.parent.isTextblock || $from.parent.type.spec.code) return null;
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "￼");
  const found = /(?:^|\s)\/(\w{0,20})$/.exec(before);
  if (!found) return null;
  const query = found[1] ?? "";
  const from = $from.pos - query.length - 1;
  const caret = editor.view.coordsAtPos(from);
  const frame = box.getBoundingClientRect();
  return {
    from,
    to: $from.pos,
    query,
    at: {
      left: Math.max(0, Math.min(caret.left - frame.left, frame.width - 248)),
      top: caret.top - frame.top,
      bottom: caret.bottom - frame.top,
      above: caret.bottom + 330 > innerHeight && caret.top > 330,
    },
  };
}

function Surface(props: { session: LiveDoc; user: PageProps["user"]; editable: boolean; onEditor: (editor: Editor | null) => void }) {
  const { session, editable, onEditor } = props;
  const box = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [slash, setSlash] = useState<Slash | null>(null);
  const [active, setActive] = useState(0);
  /** The position of a slash whose menu was closed with Esc. */
  const dismissed = useRef<number | null>(null);
  // The editor's key handler is made once, so it reads the menu through this.
  const menu = useRef<{ slash: Slash | null; results: SlashCommand[]; active: number }>({ slash: null, results: [], active: 0 });

  const results = useMemo(() => (slash ? matching(slash.query) : []), [slash]);
  menu.current = { slash, results, active: Math.min(active, Math.max(results.length - 1, 0)) };

  const upload = useCallback(
    async (files: File[], editor: Editor) => {
      setProblem(null);
      for (const file of files) {
        if (!IMAGE_TYPES.includes(file.type)) {
          setProblem("Only PNG, JPEG, GIF and WebP pictures can be added.");
          continue;
        }
        try {
          const { url } = await api.uploadImage(session.id, file);
          editor.chain().focus().setImage({ src: url, alt: file.name }).run();
        } catch (e) {
          setProblem(message(e));
        }
      }
    },
    [session.id],
  );

  // Someone who can only read gets an editor that never writes by itself, so it is made again when the right changes.
  const extensions = useMemo(() => [...content({ editing: editable }), live(session, props.user), placeholder], [session, props.user, editable]);

  const editor = useEditor(
    {
      extensions,
      editable,
      editorProps: {
        attributes: { class: "doc-content", "aria-label": "Document", spellcheck: "true" },
        handleKeyDown: (_view, event) => {
          const now = menu.current;
          if (!now.slash) return false;
          if (event.key === "Escape") {
            dismissed.current = now.slash.from;
            setSlash(null);
            return true;
          }
          if (now.results.length === 0) return false;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            const step = event.key === "ArrowDown" ? 1 : -1;
            setActive((now.active + step + now.results.length) % now.results.length);
            return true;
          }
          if (event.key === "Enter" || event.key === "Tab") {
            pick.current(now.results[now.active]!);
            return true;
          }
          return false;
        },
        handlePaste: (_view, event) => {
          const files = [...(event.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
          if (!files.length || !editorRef.current) return false;
          upload(files, editorRef.current);
          return true;
        },
        handleDrop: (_view, event) => {
          const files = [...(event.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith("image/"));
          if (!files.length || !editorRef.current) return false;
          event.preventDefault();
          upload(files, editorRef.current);
          return true;
        },
      },
    },
    [extensions],
  );
  const editorRef = useRef<Editor | null>(null);
  editorRef.current = editor;

  const pick = useRef((_command: SlashCommand) => {});
  pick.current = (command) => {
    const now = menu.current.slash;
    if (!editor || !now) return;
    setSlash(null);
    insert(editor, command.type, { from: now.from, to: now.to }, () => picker.current?.click());
  };

  useEffect(() => {
    if (editor && editor.isEditable !== editable) editor.setEditable(editable);
  }, [editor, editable]);

  useEffect(() => {
    onEditor(editor);
    return () => onEditor(null);
  }, [editor, onEditor]);

  // Open, move and close the slash menu as the text and the caret change.
  useEffect(() => {
    if (!editor) return;
    const look = () => {
      const next = editor.isEditable ? slashAt(editor, box.current) : null;
      if (!next) dismissed.current = null;
      const shown = next && dismissed.current !== next.from ? next : null;
      setSlash((before) => {
        if (shown?.query !== before?.query) setActive(0);
        return shown;
      });
    };
    editor.on("transaction", look);
    editor.on("blur", look);
    return () => {
      editor.off("transaction", look);
      editor.off("blur", look);
    };
  }, [editor]);

  if (!editor) return null;

  return (
    <>
      {editable && <Toolbar editor={editor} onPicture={() => picker.current?.click()} />}
      <input
        accept={IMAGE_TYPES.join(",")}
        aria-label="Choose a picture"
        className="hidden"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          upload(files, editor);
        }}
        ref={picker}
        type="file"
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {problem && (
          <div className="mx-auto flex w-full max-w-3xl items-center gap-2 px-4 pt-3 sm:px-8">
            <p className="flex-1 rounded-lg bg-destructive/8 px-3 py-2 text-destructive-foreground text-sm" role="alert">
              {problem}
            </p>
            <Button aria-label="Dismiss" onClick={() => setProblem(null)} size="icon-sm" variant="ghost">
              <XIcon />
            </Button>
          </div>
        )}
        <div className="relative mx-auto w-full max-w-3xl px-4 py-6 sm:px-8 sm:py-10" ref={box}>
          <EditorContent editor={editor} />
          {slash && (
            <SlashMenu
              active={menu.current.active}
              at={{ ...slash.at, left: slash.at.left + 16 }}
              onActive={setActive}
              onPick={(c) => pick.current(c)}
              query={slash.query}
              results={results}
            />
          )}
        </div>
      </div>
    </>
  );
}

// ---- The page ----

function Stopped(props: { title: string; text: string; onBack: () => void }) {
  return (
    <Empty className="h-full">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <FileTextIcon />
        </EmptyMedia>
        <EmptyTitle>{props.title}</EmptyTitle>
        <EmptyDescription>{props.text}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={props.onBack} variant="outline">
          Back to documents
        </Button>
      </EmptyContent>
    </Empty>
  );
}

function Title(props: { id: string; title: string; editable: boolean; onProblem: (text: string | null) => void }) {
  const [text, setText] = useState(props.title);
  const [focused, setFocused] = useState(false);
  // Someone else may rename the document while it is open.
  useEffect(() => {
    if (!focused) setText(props.title);
  }, [props.title, focused]);

  const commit = async () => {
    setFocused(false);
    const next = text.replace(/\s+/g, " ").trim();
    if (!next || next === props.title) return setText(props.title);
    try {
      await api.rename(props.id, next);
      props.onProblem(null);
    } catch (e) {
      setText(props.title);
      props.onProblem(message(e));
    }
  };

  if (!props.editable) return <h1 className="min-w-0 flex-1 truncate px-1 font-medium text-base">{props.title}</h1>;
  return (
    <input
      aria-label="Title"
      className="min-w-0 flex-1 truncate rounded-md bg-transparent px-1 py-0.5 font-medium text-base outline-none hover:bg-accent/60 focus:bg-accent/60"
      maxLength={200}
      onBlur={commit}
      onChange={(e) => setText(e.target.value)}
      onFocus={() => setFocused(true)}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          setText(props.title);
          requestAnimationFrame(() => (e.target as HTMLInputElement).blur());
        }
      }}
      value={text}
    />
  );
}

export function DocEditor(props: { id: string; user: PageProps["user"]; onBack: () => void; onOpen: (id: string) => void }) {
  const { id, onBack } = props;
  const [detail, setDetail] = useState<DocDetail | null>(null);
  const [failed, setFailed] = useState<ApiError | Error | null>(null);
  const [session, setSession] = useState<LiveDoc | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [panel, setPanel] = useState<"share" | "history" | null>(null);

  // Ask the server first, so a document that is missing or not shared says so plainly.
  useEffect(() => {
    let live: LiveDoc | null = null;
    let cancelled = false;
    setDetail(null);
    setFailed(null);
    api
      .get(id)
      .then((doc) => {
        if (cancelled) return;
        setDetail(doc);
        if (doc.trashedAt) return;
        live = new LiveDoc(id, props.user.handle);
        setSession(live);
      })
      .catch((e) => !cancelled && setFailed(e as Error));
    return () => {
      cancelled = true;
      live?.destroy();
      setSession(null);
    };
  }, [id]);

  const state = useSyncExternalStore(session?.subscribe ?? noSubscribe, session?.getState ?? noState);

  // Leaving with edits the server has not confirmed would lose them.
  useEffect(() => {
    if (!session) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (session.unsaved) e.preventDefault();
    };
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [session]);

  if (failed) {
    const missing = failed instanceof ApiError && failed.status === 404;
    return (
      <Stopped
        onBack={onBack}
        text={missing ? "It may have been deleted, or it is not shared with you." : failed.message}
        title={missing ? "This document is not here" : "The document could not be opened"}
      />
    );
  }
  if (detail?.trashedAt) return <Stopped onBack={onBack} text="Restore it from the trash to open it again." title="This document is in the trash" />;
  if (state?.ended === "gone") return <Stopped onBack={onBack} text="It was moved to the trash, or it is no longer shared with you." title="This document was closed" />;
  if (state?.ended === "signed-out") return <Stopped onBack={onBack} text="Sign in again to keep working." title="You were signed out" />;

  if (!detail || !session || !state?.loaded) {
    return (
      <div aria-busy="true" className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-10 sm:px-8">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-4" />
        <Skeleton className="h-4 w-5/6" />
        <Skeleton className="h-4 w-3/4" />
        {detail && session && state?.sync === "offline" && <p className="text-muted-foreground text-sm">The server is not answering. Trying again.</p>}
      </div>
    );
  }

  const role = state.role;
  const editable = role !== "view";
  // One face per person, however many tabs they have open, and not your own.
  const others = [...new Map(state.people.filter((p) => p.handle !== props.user.handle).map((p) => [p.handle, p])).values()];
  const title = state.title || detail.title;

  const act = async (work: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await work();
    } catch (e) {
      setProblem(message(e));
    }
  };
  const exportAs = (kind: "md" | "html") =>
    act(async () => {
      if (!editor) return;
      if (kind === "md") save(fileName(title, "md"), toMarkdown(title, editor.getJSON()), "text/markdown;charset=utf-8");
      else save(fileName(title, "html"), await toHtml(title, editor.getHTML()), "text/html;charset=utf-8");
    });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-1.5 border-b px-2 py-2 sm:px-4">
        <Button aria-label="Back to documents" onClick={onBack} size="icon-sm" variant="ghost">
          <ArrowLeftIcon />
        </Button>
        <Title editable={editable} id={id} onProblem={setProblem} title={title} />
        {!editable && (
          <span className="flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-1 text-muted-foreground text-xs">
            <EyeIcon className="size-3.5" />
            <span className="hidden sm:inline">Read only</span>
          </span>
        )}
        <SyncSign state={state} />
        <PresenceBar className="hidden min-[440px]:flex" people={others.map((p) => ({ id: p.handle, name: p.name, note: p.role === "view" ? "reading" : "editing", colour: p.colour }))} />
        {role === "owner" && (
          <Button className="shrink-0" onClick={() => setPanel("share")} size="sm" variant="outline">
            <UsersIcon />
            <span className="hidden sm:inline">Share</span>
          </Button>
        )}
        <Menu>
          <MenuTrigger render={<Button aria-label="More" size="icon-sm" variant="ghost" />}>
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            {others.length > 0 && (
              <MenuGroup className="min-[440px]:hidden">
                <MenuGroupLabel>Also here: {others.map((p) => p.name).join(", ")}</MenuGroupLabel>
                <MenuSeparator />
              </MenuGroup>
            )}
            <MenuItem onClick={() => setPanel("history")}>
              <HistoryIcon />
              Version history
            </MenuItem>
            <MenuItem onClick={() => act(() => navigator.clipboard.writeText(`${location.origin}/docs/${id}`))}>
              <LinkIcon />
              Copy link
            </MenuItem>
            <MenuItem onClick={() => act(async () => props.onOpen((await api.duplicate(id)).id))}>
              <CopyIcon />
              Make a copy
            </MenuItem>
            <MenuSeparator />
            <MenuItem onClick={() => exportAs("md")}>
              <DownloadIcon />
              Export as Markdown
            </MenuItem>
            <MenuItem onClick={() => exportAs("html")}>
              <DownloadIcon />
              Export as HTML
            </MenuItem>
            <MenuSeparator />
            {role === "owner" ? (
              <MenuItem onClick={() => act(() => api.trash(id).then(onBack))} variant="destructive">
                <Trash2Icon />
                Move to trash
              </MenuItem>
            ) : (
              <MenuItem onClick={() => act(() => api.unshare(id, props.user.handle).then(onBack))} variant="destructive">
                <XIcon />
                Remove from my documents
              </MenuItem>
            )}
          </MenuPopup>
        </Menu>
      </header>
      {problem && (
        <p className="border-b bg-destructive/8 px-4 py-2 text-destructive-foreground text-sm" role="alert">
          {problem}
        </p>
      )}
      <Surface editable={editable} key={session.id} onEditor={setEditor} session={session} user={props.user} />
      {panel === "share" && <ShareDialog id={id} onClose={() => setPanel(null)} title={title} />}
      {panel === "history" && <History canEdit={editable} id={id} onClose={() => setPanel(null)} />}
    </div>
  );
}

const noSubscribe = () => () => {};
const noState = () => null;
