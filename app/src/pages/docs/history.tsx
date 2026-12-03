// A document's checkpoints: name the present state, look at an old one, bring it back.

import { getSchema } from "@tiptap/core";
import { EditorContent, type JSONContent, useEditor } from "@tiptap/react";
import { HistoryIcon } from "lucide-react";
import { LoroDoc } from "loro-crdt";
import { createNodeFromLoroObj, ROOT_DOC_KEY } from "loro-prosemirror";
import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Sheet, SheetDescription, SheetHeader, SheetPanel, SheetPopup, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { api, formatExact, message, type Version } from "./api";
import { content } from "./extensions";

const reading = content({ editing: false });
const schema = getSchema(reading);

/** Reads the content out of a document's Loro bytes. Null when it holds nothing yet. */
function contentOf(bytes: Uint8Array): JSONContent | null {
  const doc = new LoroDoc();
  try {
    doc.import(bytes);
    const root = doc.getMap(ROOT_DOC_KEY);
    return root.size === 0 ? null : (createNodeFromLoroObj(schema, root as never, new Map()).toJSON() as JSONContent);
  } finally {
    doc.free();
  }
}

function Page({ json }: { json: JSONContent }) {
  const editor = useEditor({ extensions: reading, content: json, editable: false, editorProps: { attributes: { class: "doc-content doc-preview" } } });
  return <EditorContent editor={editor} />;
}

const nameOf = (v: Version) => v.name ?? "Automatic checkpoint";

function Preview(props: { id: string; version: Version; canEdit: boolean; onClose: () => void; onChanged: () => void }) {
  const { id, version } = props;
  const [json, setJson] = useState<JSONContent | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"restore" | "delete" | null>(null);

  useEffect(() => {
    api
      .versionContent(id, version.id)
      .then((bytes) => setJson(contentOf(bytes)))
      .catch((e) => setError(message(e)));
  }, [id, version.id]);

  const run = async (kind: "restore" | "delete") => {
    setBusy(kind);
    setError(null);
    try {
      if (kind === "restore") await api.restoreVersion(id, version.id);
      else await api.removeVersion(id, version.id);
      props.onChanged();
      props.onClose();
    } catch (e) {
      setError(message(e));
      setBusy(null);
    }
  };

  return (
    <Dialog onOpenChange={(open) => !open && props.onClose()} open>
      <DialogPopup className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{nameOf(version)}</DialogTitle>
          <DialogDescription>
            {formatExact(version.createdAt)}
            {version.by ? `, by ${version.by}` : ""}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {error ? (
            <p className="text-destructive-foreground text-sm" role="alert">
              {error}
            </p>
          ) : json === undefined ? (
            <div className="flex flex-col gap-3">
              <Skeleton className="h-6 w-1/2" />
              <Skeleton className="h-4" />
              <Skeleton className="h-4 w-4/5" />
            </div>
          ) : json === null ? (
            <p className="text-muted-foreground text-sm">The document was empty at this point.</p>
          ) : (
            <Page json={json} />
          )}
        </DialogPanel>
        <DialogFooter>
          {props.canEdit && (
            <Button className="sm:me-auto" disabled={busy !== null} loading={busy === "delete"} onClick={() => run("delete")} variant="destructive-outline">
              Delete checkpoint
            </Button>
          )}
          <Button onClick={props.onClose} variant="outline">
            Close
          </Button>
          {props.canEdit && (
            <Button disabled={busy !== null || json === undefined} loading={busy === "restore"} onClick={() => run("restore")}>
              Restore this version
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function History(props: { id: string; canEdit: boolean; onClose: () => void }) {
  const { id } = props;
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Version | null>(null);

  const load = useCallback(
    () =>
      api
        .versions(id)
        .then((res) => {
          setVersions(res.versions);
          setFailed(null);
        })
        .catch((e) => setFailed(message(e))),
    [id],
  );
  useEffect(() => {
    load();
  }, [load]);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await api.addVersion(id, name);
      setName("");
      await load();
    } catch (err) {
      setError(message(err));
    }
    setSaving(false);
  };

  const list = useMemo(() => versions ?? [], [versions]);

  return (
    <>
      <Sheet onOpenChange={(next) => !next && !open && props.onClose()} open>
        <SheetPopup side="right">
          <SheetHeader>
            <SheetTitle>Version history</SheetTitle>
            <SheetDescription>
              A checkpoint is made by itself about every ten minutes while a document is edited, and when the last person leaves it. Restoring one keeps everything
              that came after it in the history.
            </SheetDescription>
          </SheetHeader>
          <SheetPanel className="flex flex-col gap-4">
            {props.canEdit && (
              <form className="flex flex-col gap-2" onSubmit={add}>
                <div className="flex gap-2">
                  <Input aria-label="Name for the present version" maxLength={200} onChange={(e) => setName(e.target.value)} placeholder="Name this version" value={name} />
                  <Button disabled={!name.trim()} loading={saving} type="submit">
                    Save
                  </Button>
                </div>
                {error && (
                  <p className="text-destructive-foreground text-sm" role="alert">
                    {error}
                  </p>
                )}
              </form>
            )}
            {failed ? (
              <div className="flex flex-col items-start gap-2">
                <p className="text-destructive-foreground text-sm" role="alert">
                  {failed}
                </p>
                <Button onClick={load} size="sm" variant="outline">
                  Try again
                </Button>
              </div>
            ) : !versions ? (
              <div className="flex flex-col gap-2">
                <Skeleton className="h-12" />
                <Skeleton className="h-12" />
              </div>
            ) : list.length === 0 ? (
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <HistoryIcon />
                  </EmptyMedia>
                  <EmptyTitle>No checkpoints yet</EmptyTitle>
                  <EmptyDescription>The first one appears after some editing.</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <ul className="divide-y">
                {list.map((v) => (
                  <li className="flex items-center gap-3 py-2" key={v.id}>
                    <div className="min-w-0 flex-1">
                      <p className={v.auto ? "truncate text-muted-foreground" : "truncate font-medium"}>{nameOf(v)}</p>
                      <p className="truncate text-muted-foreground text-xs">
                        {formatExact(v.createdAt)}
                        {v.by ? `, by ${v.by}` : ""}
                      </p>
                    </div>
                    <Button onClick={() => setOpen(v)} size="sm" variant="outline">
                      View
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </SheetPanel>
        </SheetPopup>
      </Sheet>
      {open && <Preview canEdit={props.canEdit} id={id} onChanged={load} onClose={() => setOpen(null)} version={open} />}
    </>
  );
}
