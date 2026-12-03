// The dialogs of the Files page: name something, confirm, pick a folder, share, and look at a file.

import { ChevronRightIcon, CornerLeftUpIcon, DownloadIcon, FolderIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from "react";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { api, contentUrl, formatSize, type Preview, type Role, type Share } from "./api";

const message = (error: unknown) => (error instanceof Error ? error.message : "That did not work.");

/** Runs one action at a time and keeps what went wrong. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(message(e));
    }
    setBusy(false);
  };
  return { busy, error, run, setError };
}

const Problem = ({ children }: { children: ReactNode }) =>
  children ? (
    <p className="text-destructive-foreground text-sm" role="alert">
      {children}
    </p>
  ) : null;

/** Asks for one name: a new folder's, or a new one for a file. `onSubmit` throws to show an error. */
export function NameDialog(props: { title: string; label: string; initial?: string; action: string; onSubmit: (name: string) => Promise<unknown>; onClose: () => void }) {
  const [name, setName] = useState(props.initial ?? "");
  const { busy, error, run } = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) run(() => props.onSubmit(name.trim()));
  };
  return (
    <Dialog onOpenChange={(open) => !open && props.onClose()} open>
      <DialogPopup className="sm:max-w-sm">
        <form className="contents" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{props.title}</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-2 px-6 pb-2">
            <Label htmlFor="files-name">{props.label}</Label>
            <Input
              aria-invalid={error ? true : undefined}
              autoComplete="off"
              autoFocus
              id="files-name"
              maxLength={255}
              onChange={(e) => setName(e.target.value)}
              onFocus={(e) => {
                // Select the name without its extension, as file managers do.
                const dot = e.target.value.lastIndexOf(".");
                e.target.setSelectionRange(0, dot > 0 ? dot : e.target.value.length);
              }}
              value={name}
            />
            <Problem>{error}</Problem>
          </div>
          <DialogFooter variant="bare">
            <DialogClose render={<Button variant="ghost" />}>Cancel</DialogClose>
            <Button disabled={!name.trim()} loading={busy} type="submit">
              {props.action}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export function ConfirmDialog(props: { title: string; text: string; action: string; onConfirm: () => Promise<unknown>; onClose: () => void }) {
  const { busy, error, run } = useAction();
  return (
    <AlertDialog onOpenChange={(open) => !open && props.onClose()} open>
      <AlertDialogPopup className="sm:max-w-sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{props.title}</AlertDialogTitle>
          <AlertDialogDescription>{props.text}</AlertDialogDescription>
          <Problem>{error}</Problem>
        </AlertDialogHeader>
        <AlertDialogFooter variant="bare">
          <AlertDialogClose render={<Button variant="ghost" />}>Cancel</AlertDialogClose>
          <Button loading={busy} onClick={() => run(props.onConfirm)} variant="destructive">
            {props.action}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

/** Picks a folder inside one root to move an item into. */
export function MoveDialog(props: { root: string; rootLabel: string; path: string; name: string; isFolder: boolean; onMove: (to: string) => Promise<unknown>; onClose: () => void }) {
  const from = props.path.includes("/") ? props.path.slice(0, props.path.lastIndexOf("/")) : "";
  const [at, setAt] = useState(from);
  const [folders, setFolders] = useState<{ name: string; path: string }[] | null>(null);
  const [parent, setParent] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  useEffect(() => {
    let current = true;
    setFolders(null);
    setFailed(null);
    api
      .folders(props.root, at)
      .then((res) => {
        if (!current) return;
        setFolders(res.folders);
        setParent(res.parent);
      })
      .catch((e) => current && setFailed(message(e)));
    return () => {
      current = false;
    };
  }, [props.root, at]);

  // A folder cannot go into itself or anything below it.
  const inside = props.isFolder && (at === props.path || at.startsWith(`${props.path}/`));
  const here = at ? at.split("/").pop() : props.rootLabel;
  return (
    <Dialog onOpenChange={(open) => !open && props.onClose()} open>
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Move “{props.name}”</DialogTitle>
          <DialogDescription>
            To: <span className="break-all text-foreground">{[props.rootLabel, ...at.split("/").filter(Boolean)].join(" / ")}</span>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="min-h-48">
          {failed ? (
            <Problem>{failed}</Problem>
          ) : !folders ? (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-8" />
              <Skeleton className="h-8" />
              <Skeleton className="h-8" />
            </div>
          ) : (
            <ul className="flex flex-col gap-px">
              {parent !== null && (
                <li>
                  <button
                    className="flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2 text-left text-muted-foreground outline-none hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => setAt(parent)}
                    type="button"
                  >
                    <CornerLeftUpIcon className="size-4 shrink-0" />
                    Up one level
                  </button>
                </li>
              )}
              {folders.map((f) => {
                const self = props.isFolder && f.path === props.path;
                return (
                  <li key={f.path}>
                    <button
                      className="flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2 text-left outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent"
                      disabled={self}
                      onClick={() => setAt(f.path)}
                      type="button"
                    >
                      <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">{f.name}</span>
                      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
                    </button>
                  </li>
                );
              })}
              {folders.length === 0 && <li className="px-2 py-3 text-muted-foreground">No folders in here.</li>}
            </ul>
          )}
          <Problem>{error}</Problem>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" />}>Cancel</DialogClose>
          <Button disabled={at === from || inside || !folders} loading={busy} onClick={() => run(() => props.onMove(at))}>
            <span className="max-w-48 truncate">{at === from ? "Already here" : `Move to ${here}`}</span>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

const roleLabels = { view: "Can view", edit: "Can edit", other: "Other rights" } as const;

/** Shares one item with a person by handle, and lists and removes the shares it has. */
export function ShareDialog(props: { id: string; name: string; onChanged: () => void; onClose: () => void }) {
  const [shares, setShares] = useState<Share[] | null>(null);
  const [roles, setRoles] = useState<Role[]>([]);
  const [failed, setFailed] = useState<string | null>(null);
  const [handle, setHandle] = useState("");
  const [role, setRole] = useState<Role>("view");
  const [removing, setRemoving] = useState<string | null>(null);
  const { busy, error, run, setError } = useAction();
  const { id, onChanged } = props;

  const load = useCallback(
    () =>
      api.shares(id).then((res) => {
        setShares(res.shares);
        setRoles(res.roles);
      }),
    [id],
  );
  useEffect(() => {
    load().catch((e) => setFailed(message(e)));
  }, [load]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!handle.trim()) return;
    run(async () => {
      await api.share(id, handle, role);
      setHandle("");
      await load();
      onChanged();
    });
  };
  const remove = async (share: Share) => {
    setRemoving(share.id);
    setError(null);
    try {
      await api.unshare(id, share.id);
      await load();
      onChanged();
    } catch (e) {
      setError(message(e));
    }
    setRemoving(null);
  };

  return (
    <Dialog onOpenChange={(open) => !open && props.onClose()} open>
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Share “{props.name}”</DialogTitle>
          <DialogDescription>Enter the handle of someone on this server. They find it under Shared with me.</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-5">
          {roles.length > 0 && (
            <form className="flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={submit}>
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <Label htmlFor="files-share-handle">Handle</Label>
                <Input
                  aria-invalid={error ? true : undefined}
                  autoCapitalize="none"
                  autoComplete="off"
                  autoFocus
                  id="files-share-handle"
                  onChange={(e) => setHandle(e.target.value)}
                  placeholder="handle"
                  spellCheck={false}
                  value={handle}
                />
              </div>
              <Select items={roles.map((r) => ({ value: r, label: roleLabels[r] }))} onValueChange={(v) => setRole(v as Role)} value={role}>
                <SelectTrigger aria-label="Rights" className="sm:w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {roles.map((r) => (
                    <SelectItem key={r} value={r}>
                      {roleLabels[r]}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Button disabled={!handle.trim()} loading={busy} type="submit">
                Share
              </Button>
            </form>
          )}
          <Problem>{error}</Problem>

          <div>
            <h3 className="mb-1 font-medium text-sm">People with access</h3>
            {failed ? (
              <Problem>{failed}</Problem>
            ) : !shares ? (
              <Skeleton className="h-9" />
            ) : shares.length === 0 ? (
              <p className="text-muted-foreground text-sm">Only you.</p>
            ) : (
              <ul className="divide-y">
                {shares.map((s) => (
                  <li className="flex items-center gap-3 py-1.5" key={s.id}>
                    <span className="min-w-0 flex-1 truncate">{s.name}</span>
                    <span className="shrink-0 text-muted-foreground text-xs">{roleLabels[s.role]}</span>
                    <Button aria-label={`Remove ${s.name}`} loading={removing === s.id} onClick={() => remove(s)} size="xs" variant="destructive-outline">
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Done</DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

const TEXT_SHOWN = 512 * 1024;

function TextPreview({ url }: { url: string }) {
  const [text, setText] = useState<string | null>(null);
  const [cut, setCut] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    const stop = new AbortController();
    fetch(url, { headers: { range: `bytes=0-${TEXT_SHOWN - 1}` }, signal: stop.signal })
      .then(async (res) => {
        // An empty file cannot satisfy a range, and is simply empty.
        if (res.status === 416) return setText("");
        if (!res.ok) throw new Error(`The file could not be read (HTTP ${res.status}).`);
        const total = Number(res.headers.get("content-range")?.split("/")[1]);
        setCut(total > TEXT_SHOWN);
        setText(await res.text());
      })
      .catch((e) => stop.signal.aborted || setFailed(message(e)));
    return () => stop.abort();
  }, [url]);
  if (failed) return <Problem>{failed}</Problem>;
  if (text === null) return <Spinner className="mx-auto my-10" />;
  if (!text) return <p className="py-6 text-center text-muted-foreground">This file is empty.</p>;
  return (
    <>
      <pre className="whitespace-pre-wrap break-words rounded-lg border bg-muted/40 p-3 font-mono text-xs leading-relaxed">{text}</pre>
      {cut && <p className="mt-2 text-muted-foreground text-xs">Showing the first 512 KB. Download the file to see the rest.</p>}
    </>
  );
}

/** Shows an image or text file, and offers the download for anything. PDF files open in a tab of their own instead. */
export function PreviewDialog(props: { root: string; path: string; name: string; size: number; when: string; preview: Preview; onClose: () => void }) {
  const inline = contentUrl(props.root, props.path, "inline");
  const [broken, setBroken] = useState(false);
  return (
    <Dialog onOpenChange={(open) => !open && props.onClose()} open>
      <DialogPopup className={props.preview === "image" || props.preview === "text" ? "sm:max-w-3xl" : "sm:max-w-md"}>
        <DialogHeader>
          <DialogTitle className="break-words pe-8 leading-snug">{props.name}</DialogTitle>
          <DialogDescription>{[formatSize(props.size), props.when].filter(Boolean).join(" · ")}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {props.preview === "image" && !broken ? (
            <img alt={props.name} className="mx-auto max-h-[65vh] max-w-full rounded-lg object-contain" onError={() => setBroken(true)} src={inline} />
          ) : props.preview === "text" ? (
            <TextPreview url={inline} />
          ) : (
            <p className="text-muted-foreground">{broken ? "This picture could not be shown. Download it to open it." : "There is no preview for this kind of file. Download it to open it."}</p>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button render={<a download={props.name} href={contentUrl(props.root, props.path)} />}>
            <DownloadIcon />
            Download
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
