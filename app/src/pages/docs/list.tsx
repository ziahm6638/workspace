// The documents you own, the ones shared with you, and the trash.

import { CopyIcon, EllipsisIcon, FilePlusIcon, FileTextIcon, LinkIcon, PencilIcon, RotateCcwIcon, Trash2Icon, UsersIcon, XIcon } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { PageProps } from "@/pages/page";
import { api, type DocInfo, formatWhen, type Listing, message } from "./api";
import { ShareDialog } from "./share-dialog";

type Tab = "mine" | "shared" | "trash";
const tabs: { id: Tab; label: string }[] = [
  { id: "mine", label: "My documents" },
  { id: "shared", label: "Shared with me" },
  { id: "trash", label: "Trash" },
];

const empty: Record<Tab, [string, string]> = {
  mine: ["No documents yet", "Start one and share it with the people you work with."],
  shared: ["Nothing shared with you", "Documents other people share with your handle show up here."],
  trash: ["The trash is empty", "Documents you move here stay until you delete them for good."],
};

function RenameDialog(props: { doc: DocInfo; onDone: () => void; onClose: () => void }) {
  const [title, setTitle] = useState(props.doc.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.rename(props.doc.id, title);
      props.onDone();
      props.onClose();
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  };
  return (
    <Dialog onOpenChange={(open) => !open && props.onClose()} open>
      <DialogPopup className="sm:max-w-sm">
        <form className="contents" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>Rename</DialogTitle>
          </DialogHeader>
          <DialogPanel className="flex flex-col gap-2">
            <Input aria-invalid={error ? true : undefined} aria-label="Title" autoFocus maxLength={200} onChange={(e) => setTitle(e.target.value)} value={title} />
            {error && (
              <p className="text-destructive-foreground text-sm" role="alert">
                {error}
              </p>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button onClick={props.onClose} variant="outline">
              Cancel
            </Button>
            <Button disabled={!title.trim()} loading={busy} type="submit">
              Rename
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

/** Asks before deleting one trashed document for good, or with no `doc` everything in the trash. */
function DeleteDialog(props: { doc: DocInfo | null; count?: number; onDone: () => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true);
    try {
      if (props.doc) await api.remove(props.doc.id);
      else await api.emptyTrash();
      props.onDone();
      props.onClose();
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  };
  return (
    <Dialog onOpenChange={(open) => !open && props.onClose()} open>
      <DialogPopup className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{props.doc ? `Delete “${props.doc.title}” for good?` : "Empty the trash?"}</DialogTitle>
          <DialogDescription>
            {props.doc
              ? "The document, its history and its pictures are removed. This cannot be undone."
              : `${props.count === 1 ? "The document in the trash is" : `All ${props.count} documents in the trash are`} removed, with their history and pictures. This cannot be undone.`}
          </DialogDescription>
        </DialogHeader>
        {error && (
          <DialogPanel>
            <p className="text-destructive-foreground text-sm" role="alert">
              {error}
            </p>
          </DialogPanel>
        )}
        <DialogFooter>
          <Button onClick={props.onClose} variant="outline">
            Cancel
          </Button>
          <Button loading={busy} onClick={remove} variant="destructive">
            {props.doc ? "Delete for good" : "Empty trash"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function note(doc: DocInfo, tab: Tab): string {
  if (tab === "shared") return `${doc.owner.name} · ${doc.role === "edit" ? "you can edit" : "you can read"}`;
  if (doc.sharedWith === 0) return "Only you";
  return `Shared with ${doc.sharedWith} ${doc.sharedWith === 1 ? "person" : "people"}`;
}

export function DocList(props: { user: PageProps["user"]; onOpen: (id: string) => void }) {
  const { onOpen } = props;
  const [tab, setTab] = useState<Tab>("mine");
  const [listing, setListing] = useState<Listing | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [dialog, setDialog] = useState<{ kind: "rename" | "delete" | "share"; doc: DocInfo } | { kind: "empty" } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(
    () =>
      api
        .list()
        .then((res) => {
          setListing(res);
          setFailed(null);
        })
        .catch((e) => setFailed(message(e))),
    [],
  );
  useEffect(() => {
    load();
    // Other people share and rename while this page is open.
    const again = () => document.visibilityState === "visible" && load();
    addEventListener("focus", again);
    return () => removeEventListener("focus", again);
  }, [load]);

  const act = async (work: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await work();
      await load();
    } catch (e) {
      setProblem(message(e));
    }
  };
  const create = async () => {
    setCreating(true);
    setProblem(null);
    try {
      onOpen((await api.create()).id);
    } catch (e) {
      setProblem(message(e));
      setCreating(false);
    }
  };

  const docs = listing?.[tab];
  const [emptyTitle, emptyText] = empty[tab];

  return (
    <div className="mx-auto flex h-full w-full max-w-4xl flex-col px-4 py-5 sm:px-8 sm:py-8">
      <div className="flex items-center gap-3">
        <h1 className="flex-1 font-semibold text-xl tracking-tight">Docs</h1>
        <Button loading={creating} onClick={create}>
          <FilePlusIcon />
          New document
        </Button>
      </div>

      <div aria-label="Which documents" className="mt-4 flex gap-1 overflow-x-auto border-b [scrollbar-width:none]" role="tablist">
        {tabs.map((t) => (
          <button
            aria-selected={tab === t.id}
            className={cn(
              "-mb-px shrink-0 cursor-pointer border-b-2 px-2.5 py-2 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
              tab === t.id ? "border-foreground font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
            key={t.id}
            onClick={() => setTab(t.id)}
            role="tab"
            type="button"
          >
            {t.label}
            {listing && listing[t.id].length > 0 && <span className="ms-1.5 text-muted-foreground text-xs tabular-nums">{listing[t.id].length}</span>}
          </button>
        ))}
      </div>

      {problem && (
        <p className="mt-3 rounded-lg bg-destructive/8 px-3 py-2 text-destructive-foreground text-sm" role="alert">
          {problem}
        </p>
      )}

      {tab === "trash" && docs && docs.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-muted-foreground text-sm">
          <span className="min-w-0 flex-1 basis-48">Documents stay here until you delete them for good.</span>
          <Button onClick={() => setDialog({ kind: "empty" })} size="sm" variant="destructive-outline">
            <Trash2Icon />
            Empty trash
          </Button>
        </div>
      )}
      {copied && (
        <p className="mt-3 text-muted-foreground text-sm" role="status">
          {copied}
        </p>
      )}

      <div className="min-h-0 flex-1 pt-2" role="tabpanel">
        {failed && !listing ? (
          <Empty className="h-full">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <FileTextIcon />
              </EmptyMedia>
              <EmptyTitle>The documents could not be loaded</EmptyTitle>
              <EmptyDescription>{failed}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button onClick={load} variant="outline">
                Try again
              </Button>
            </EmptyContent>
          </Empty>
        ) : !docs ? (
          <div aria-busy="true" className="flex flex-col gap-2 pt-2">
            <Skeleton className="h-12" />
            <Skeleton className="h-12" />
            <Skeleton className="h-12" />
          </div>
        ) : docs.length === 0 ? (
          <Empty className="h-full">
            <EmptyHeader>
              <EmptyMedia variant="icon">{tab === "trash" ? <Trash2Icon /> : <FileTextIcon />}</EmptyMedia>
              <EmptyTitle>{emptyTitle}</EmptyTitle>
              <EmptyDescription>{emptyText}</EmptyDescription>
            </EmptyHeader>
            {tab === "mine" && (
              <EmptyContent>
                <Button loading={creating} onClick={create} variant="outline">
                  New document
                </Button>
              </EmptyContent>
            )}
          </Empty>
        ) : (
          <ul className="divide-y">
            {docs.map((doc) => (
              <li className="group relative flex items-center gap-3 rounded-lg px-2 py-2.5 hover:bg-accent/50" key={doc.id}>
                <FileTextIcon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  {tab === "trash" ? (
                    <p className="truncate font-medium">{doc.title}</p>
                  ) : (
                    // The whole row opens the document; the menu sits above this link.
                    <a
                      className="block truncate font-medium outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring"
                      href={`/docs/${doc.id}`}
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                        e.preventDefault();
                        onOpen(doc.id);
                      }}
                    >
                      {doc.title}
                    </a>
                  )}
                  <p className="truncate text-muted-foreground text-xs">
                    {note(doc, tab)}
                    <span className="sm:hidden"> · {formatWhen(tab === "trash" ? doc.trashedAt : doc.updatedAt)}</span>
                  </p>
                </div>
                <span className="hidden shrink-0 text-muted-foreground text-xs sm:block">
                  {tab === "trash" ? "Trashed " : "Edited "}
                  {formatWhen(tab === "trash" ? doc.trashedAt : doc.updatedAt).toLowerCase()}
                </span>
                <Menu>
                  <MenuTrigger render={<Button aria-label={`Actions for ${doc.title}`} className="relative z-10" size="icon-sm" variant="ghost" />}>
                    <EllipsisIcon />
                  </MenuTrigger>
                  <MenuPopup align="end">
                    {tab === "trash" ? (
                      <>
                        <MenuItem onClick={() => act(() => api.restore(doc.id))}>
                          <RotateCcwIcon />
                          Restore
                        </MenuItem>
                        <MenuItem onClick={() => setDialog({ kind: "delete", doc })} variant="destructive">
                          <Trash2Icon />
                          Delete for good
                        </MenuItem>
                      </>
                    ) : (
                      <>
                        {doc.role !== "view" && (
                          <MenuItem onClick={() => setDialog({ kind: "rename", doc })}>
                            <PencilIcon />
                            Rename
                          </MenuItem>
                        )}
                        <MenuItem
                          onClick={async () => {
                            const done = await navigator.clipboard.writeText(`${location.origin}/docs/${doc.id}`).then(
                              () => true,
                              () => false,
                            );
                            setCopied(done ? `Link to “${doc.title}” copied. It opens for the people the document is shared with.` : "The link could not be copied.");
                            setTimeout(() => setCopied(null), 5000);
                          }}
                        >
                          <LinkIcon />
                          Copy link
                        </MenuItem>
                        <MenuItem onClick={() => act(() => api.duplicate(doc.id).then(() => setTab("mine")))}>
                          <CopyIcon />
                          Make a copy
                        </MenuItem>
                        {doc.role === "owner" && (
                          <MenuItem onClick={() => setDialog({ kind: "share", doc })}>
                            <UsersIcon />
                            Share
                          </MenuItem>
                        )}
                        <MenuSeparator />
                        {doc.role === "owner" ? (
                          <MenuItem onClick={() => act(() => api.trash(doc.id))} variant="destructive">
                            <Trash2Icon />
                            Move to trash
                          </MenuItem>
                        ) : (
                          <MenuItem onClick={() => act(() => api.unshare(doc.id, props.user.handle))} variant="destructive">
                            <XIcon />
                            Remove from my documents
                          </MenuItem>
                        )}
                      </>
                    )}
                  </MenuPopup>
                </Menu>
              </li>
            ))}
          </ul>
        )}
      </div>

      {dialog?.kind === "rename" && <RenameDialog doc={dialog.doc} onClose={() => setDialog(null)} onDone={load} />}
      {dialog?.kind === "delete" && <DeleteDialog doc={dialog.doc} onClose={() => setDialog(null)} onDone={load} />}
      {dialog?.kind === "empty" && <DeleteDialog count={listing?.trash.length ?? 0} doc={null} onClose={() => setDialog(null)} onDone={load} />}
      {dialog?.kind === "share" && <ShareDialog id={dialog.doc.id} onChanged={load} onClose={() => setDialog(null)} title={dialog.doc.title} />}
    </div>
  );
}
