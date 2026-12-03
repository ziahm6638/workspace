// The window a message is written in. Its frame is adapted from the composer of the devl
// "Mail" screen (https://devl.dev/screens/mail, MIT). Edited: Cc and Bcc, address checks,
// real uploads, drafts kept on the mail server, and reply and forward starting points.

import { FileIcon, PaperclipIcon, SendIcon, Trash2Icon, XIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { PeopleSuggest } from "@/components/people-suggest";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import {
  type Account,
  ApiError,
  type Attachment,
  api,
  fileSize,
  formatAddresses,
  longDate,
  type Message,
  type Outgoing,
  type Person,
  parseAddresses,
  upload,
} from "./api";

export interface Draft {
  title: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  text: string;
  attachments: Attachment[];
  draftId?: string;
  replyToId?: string;
  forwardOfId?: string;
  /** Where typing starts. */
  focus: "to" | "body";
}

export const newDraft = (): Draft => ({ title: "New message", to: "", cc: "", bcc: "", subject: "", text: "", attachments: [], focus: "to" });

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const prefixed = (prefix: string, subject: string) => (new RegExp(`^${prefix}:`, "i").test(subject.trim()) ? subject : `${prefix}: ${subject}`.trim());
const nameAndAddress = (p: Person | undefined) => (p ? (p.name ? `${p.name} <${p.email}>` : p.email) : "an unknown sender");

export function replyDraft(message: Message, me: string, all: boolean): Draft {
  const mine = message.from.some((p) => same(p.email, me));
  // Answering your own message means writing to the same people again.
  const to = mine ? message.to : message.replyTo.length ? message.replyTo : message.from;
  const others = all ? [...(mine ? [] : message.to), ...message.cc].filter((p) => !same(p.email, me) && !to.some((t) => same(t.email, p.email))) : [];
  const quoted = message.text
    .split("\n")
    .map((line) => (line.startsWith(">") ? `>${line}` : `> ${line}`))
    .join("\n");
  return {
    title: all ? "Reply to all" : "Reply",
    to: formatAddresses(to),
    cc: formatAddresses(others),
    bcc: "",
    subject: prefixed("Re", message.subject),
    text: `\n\nOn ${longDate(message.date)}, ${nameAndAddress(message.from[0])} wrote:\n${quoted}`,
    attachments: [],
    replyToId: message.id,
    focus: "body",
  };
}

export function forwardDraft(message: Message): Draft {
  const head = [
    "---------- Forwarded message ----------",
    `From: ${nameAndAddress(message.from[0])}`,
    `Date: ${longDate(message.date)}`,
    `Subject: ${message.subject}`,
    `To: ${formatAddresses(message.to)}`,
    ...(message.cc.length ? [`Cc: ${formatAddresses(message.cc)}`] : []),
  ].join("\n");
  return {
    title: "Forward",
    to: "",
    cc: "",
    bcc: "",
    subject: prefixed("Fwd", message.subject),
    text: `\n\n${head}\n\n${message.text}`,
    attachments: message.attachments.map(({ blobId, name, type, size }) => ({ blobId, name, type, size })),
    forwardOfId: message.id,
    focus: "to",
  };
}

/** A stored draft, opened again. */
export const storedDraft = (message: Message): Draft => ({
  title: "Draft",
  to: formatAddresses(message.to),
  cc: formatAddresses(message.cc),
  bcc: formatAddresses(message.bcc),
  subject: message.subject,
  text: message.text,
  attachments: message.attachments.map(({ blobId, name, type, size }) => ({ blobId, name, type, size })),
  draftId: message.id,
  focus: "body",
});

const field = "min-w-0 flex-1 bg-transparent py-2 text-base outline-none placeholder:text-muted-foreground/70 sm:text-sm";

function AddressRow({
  label,
  value,
  onChange,
  bad,
  inputRef,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  bad: string[];
  inputRef?: React.Ref<HTMLInputElement>;
  children?: React.ReactNode;
}) {
  const id = `mail-compose-${label.toLowerCase()}`;
  // The entry being typed: what follows the last comma or semicolon.
  const typed = value.slice(Math.max(value.lastIndexOf(","), value.lastIndexOf(";")) + 1);
  return (
    <div className="border-b px-4">
      <div className="flex items-center gap-2">
        <label className="w-8 shrink-0 text-muted-foreground text-xs" htmlFor={id}>
          {label}
        </label>
        <PeopleSuggest
          onPick={(person) => {
            const label = person.name && person.name !== person.email ? `${person.name.replace(/[<>,;"]/g, " ").trim()} <${person.email}>` : person.email;
            const before = value.slice(0, value.length - typed.length);
            onChange(`${before}${before && !before.endsWith(" ") ? " " : ""}${label}, `);
          }}
          query={typed}
        >
          {(bind) => (
            <input
              {...bind}
              aria-describedby={bad.length ? `${id}-error` : undefined}
              aria-invalid={bad.length > 0 || undefined}
              autoCapitalize="off"
              autoComplete="off"
              autoCorrect="off"
              className={cn(field, "w-full")}
              id={id}
              inputMode="email"
              onChange={(e) => onChange(e.target.value)}
              onKeyDown={(e) => {
                bind.onKeyDown(e);
              }}
              placeholder="name@example.com, another@example.com"
              ref={inputRef}
              spellCheck={false}
              value={value}
            />
          )}
        </PeopleSuggest>
        {children}
      </div>
      {bad.length > 0 && (
        <p className="pb-2 ps-10 text-destructive-foreground text-xs" id={`${id}-error`} role="alert">
          {bad.length === 1 ? "This does not look like an address: " : "These do not look like addresses: "}
          {bad.join(", ")}
        </p>
      )}
    </div>
  );
}

export function Composer({
  initial,
  limits,
  onClose,
  onSent,
}: {
  initial: Draft;
  limits: Account["limits"];
  /** Called when the window should go away. `note` says what happened to the text, for a toast. */
  onClose: (note?: string) => void;
  onSent: () => void;
}) {
  const [to, setTo] = useState(initial.to);
  const [cc, setCc] = useState(initial.cc);
  const [bcc, setBcc] = useState(initial.bcc);
  const [more, setMore] = useState(!!(initial.cc || initial.bcc));
  const [subject, setSubject] = useState(initial.subject);
  const [text, setText] = useState(initial.text);
  const [files, setFiles] = useState<Attachment[]>(initial.attachments);
  const [uploading, setUploading] = useState<string[]>([]);
  const [draftId, setDraftId] = useState(initial.draftId);
  const [busy, setBusy] = useState<"send" | "save" | "discard" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const toRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  // What the mail server holds for this draft, to tell whether anything changed since.
  const saved = useRef(JSON.stringify([initial.to, initial.cc, initial.bcc, initial.subject, initial.text, initial.attachments.map((a) => a.blobId)]));

  useEffect(() => {
    if (initial.focus === "to") toRef.current?.focus();
    else {
      bodyRef.current?.focus();
      bodyRef.current?.setSelectionRange(0, 0);
      if (bodyRef.current) bodyRef.current.scrollTop = 0;
    }
  }, [initial.focus]);

  const parsed = useMemo(() => ({ to: parseAddresses(to), cc: parseAddresses(cc), bcc: parseAddresses(bcc) }), [to, cc, bcc]);
  const snapshot = JSON.stringify([to, cc, bcc, subject, text, files.map((a) => a.blobId)]);
  const dirty = snapshot !== saved.current;
  const empty = !to.trim() && !cc.trim() && !bcc.trim() && !subject.trim() && !text.trim() && !files.length;
  const total = files.reduce((sum, a) => sum + a.size, 0);
  const working = busy !== null || uploading.length > 0;

  const payload = (): Outgoing => ({
    to: parsed.to.people,
    cc: parsed.cc.people,
    bcc: parsed.bcc.people,
    subject: subject.trim(),
    text,
    attachments: files,
    draftId,
    replyToId: initial.replyToId,
    forwardOfId: initial.forwardOfId,
  });
  const badAddresses = parsed.to.bad.length + parsed.cc.bad.length + parsed.bcc.bad.length > 0;

  const attach = async (picked: File[]) => {
    setError(null);
    let sum = total;
    for (const file of picked) {
      if (file.size > limits.fileBytes) {
        setError(`${file.name} is over ${fileSize(limits.fileBytes)}, the most one file can be.`);
        continue;
      }
      if (sum + file.size > limits.messageBytes) {
        setError(`${file.name} would take the attachments over ${fileSize(limits.messageBytes)} together.`);
        continue;
      }
      sum += file.size;
      setUploading((names) => [...names, file.name]);
      try {
        const stored = await upload(file);
        setFiles((list) => [...list, stored]);
      } catch (e) {
        setError(e instanceof ApiError ? `${file.name}: ${e.message}` : `${file.name} could not be uploaded.`);
      }
      setUploading((names) => {
        const at = names.indexOf(file.name);
        return names.filter((_name, i) => i !== at);
      });
    }
  };

  const save = async (): Promise<boolean> => {
    // Addresses that do not parse are left out of a draft's headers, so say so rather than lose them quietly.
    if (badAddresses) {
      setChecked(true);
      setError("Fix the addresses marked above before saving.");
      return false;
    }
    setBusy("save");
    setError(null);
    try {
      const res = await api<{ id: string }>("/drafts", { json: payload() });
      setDraftId(res.id);
      saved.current = snapshot;
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "The draft could not be saved.");
      return false;
    } finally {
      setBusy(null);
    }
  };

  const send = async () => {
    if (working) return;
    setChecked(true);
    if (badAddresses) return setError("Fix the addresses marked above.");
    if (parsed.to.people.length + parsed.cc.people.length + parsed.bcc.people.length === 0) {
      toRef.current?.focus();
      return setError("Add at least one address.");
    }
    setBusy("send");
    setError(null);
    try {
      await api("/send", { json: payload() });
      onSent();
    } catch (e) {
      if (e instanceof ApiError && e.draftId) {
        setDraftId(e.draftId);
        saved.current = snapshot;
      }
      setError(e instanceof ApiError ? e.message : "The message could not be sent.");
      setBusy(null);
    }
  };

  const close = async () => {
    if (working) return;
    if (!dirty || (empty && !draftId)) return onClose();
    if (await save()) onClose("Draft saved");
  };

  const discard = async () => {
    if (working) return;
    if (draftId) {
      setBusy("discard");
      try {
        await api("/actions", { json: { action: "delete", emailIds: [draftId] } });
      } catch (e) {
        setBusy(null);
        return setError(e instanceof ApiError ? e.message : "The draft could not be deleted.");
      }
    }
    onClose(draftId || !empty ? "Draft discarded" : undefined);
  };

  return (
    <div
      aria-label={initial.title}
      aria-modal="false"
      className="absolute inset-0 z-40 flex flex-col overflow-hidden bg-popover @3xl:inset-auto @3xl:right-3 @3xl:bottom-3 @3xl:h-[min(620px,calc(100%-1.5rem))] @3xl:w-[min(580px,calc(100%-1.5rem))] @3xl:rounded-2xl @3xl:border @3xl:shadow-lg/10"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          close();
        }
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          send();
        }
      }}
      role="dialog"
    >
      <div className="flex h-11 shrink-0 items-center justify-between border-b ps-4 pe-2">
        <span className="font-medium">{initial.title}</span>
        <Button aria-label="Save draft and close" disabled={working} onClick={close} size="icon-sm" variant="ghost">
          <XIcon />
        </Button>
      </div>
      <AddressRow bad={checked ? parsed.to.bad : []} inputRef={toRef} label="To" onChange={setTo} value={to}>
        {!more && (
          <Button onClick={() => setMore(true)} size="xs" variant="ghost">
            Cc Bcc
          </Button>
        )}
      </AddressRow>
      {more && <AddressRow bad={checked ? parsed.cc.bad : []} label="Cc" onChange={setCc} value={cc} />}
      {more && <AddressRow bad={checked ? parsed.bcc.bad : []} label="Bcc" onChange={setBcc} value={bcc} />}
      <div className="flex shrink-0 items-center border-b px-4">
        <input aria-label="Subject" className={field} maxLength={500} onChange={(e) => setSubject(e.target.value)} placeholder="Subject" value={subject} />
      </div>
      <textarea
        aria-label="Message"
        className="min-h-24 w-full flex-1 resize-none bg-transparent px-4 py-3 text-base leading-6 outline-none placeholder:text-muted-foreground/70 sm:text-sm"
        onChange={(e) => setText(e.target.value)}
        placeholder="Write your message"
        ref={bodyRef}
        value={text}
      />
      {(files.length > 0 || uploading.length > 0) && (
        <ul aria-label="Attachments" className="flex max-h-28 shrink-0 flex-wrap gap-1.5 overflow-y-auto px-3 pb-2">
          {files.map((file) => (
            <li className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-lg border bg-background ps-2 pe-0.5 text-xs dark:bg-input/32" key={file.blobId}>
              <FileIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 truncate font-medium">{file.name}</span>
              <span className="shrink-0 text-muted-foreground tabular-nums">{fileSize(file.size)}</span>
              <button
                aria-label={`Remove ${file.name}`}
                className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => setFiles((list) => list.filter((f) => f.blobId !== file.blobId))}
                type="button"
              >
                <XIcon className="size-3" />
              </button>
            </li>
          ))}
          {uploading.map((name, i) => (
            <li className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-lg border border-dashed px-2 text-muted-foreground text-xs" key={`${name}-${i}`}>
              <Spinner className="size-3.5" />
              <span className="min-w-0 truncate">Uploading {name}</span>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="shrink-0 px-4 pb-2 text-destructive-foreground text-xs" role="alert">
          {error}
        </p>
      )}
      <div className="flex shrink-0 items-center gap-2 border-t px-3 py-2">
        <Button disabled={working && busy !== "send"} loading={busy === "send"} onClick={send} size="sm">
          <SendIcon />
          Send
        </Button>
        <Button disabled={working || !dirty} loading={busy === "save"} onClick={save} size="sm" variant="outline">
          Save draft
        </Button>
        <input
          aria-hidden
          className="hidden"
          multiple
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (picked.length) attach(picked);
          }}
          ref={picker}
          tabIndex={-1}
          type="file"
        />
        <Button aria-label="Attach files" disabled={busy !== null} onClick={() => picker.current?.click()} size="icon-sm" variant="ghost">
          <PaperclipIcon />
        </Button>
        <span className={cn("min-w-0 truncate text-muted-foreground text-xs", !files.length && "hidden @md:inline")}>
          {files.length ? `${fileSize(total)} of ${fileSize(limits.messageBytes)}` : dirty ? "Not saved yet" : draftId ? "Saved in Drafts" : ""}
        </span>
        <Button aria-label="Discard draft" className="ms-auto" disabled={working} loading={busy === "discard"} onClick={discard} size="icon-sm" variant="ghost">
          <Trash2Icon />
        </Button>
      </div>
    </div>
  );
}
