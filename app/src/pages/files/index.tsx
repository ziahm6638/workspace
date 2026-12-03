import { CloudUploadIcon, HouseIcon, PlusIcon, Share2Icon, Trash2Icon, UsersRoundIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Drive, type DriveItem, type DrivePlace, type DriveSortKey } from "@/components/drive";
import { Button } from "@/components/ui/button";
import { MenuItem, MenuSeparator } from "@/components/ui/menu";
import { useDeepLink } from "@/lib/nav";
import { api, contentUrl, type FileItem, formatSize, formatWhen, type SharedItem, type Space, type TrashItem } from "./api";
import { ConfirmDialog, MoveDialog, NameDialog, PreviewDialog, ShareDialog } from "./dialogs";
import { UploadPanel, useUploads } from "./uploads";

type Place = "files" | "shared" | "sharing" | "trash";

/** What the page shows: a place, and for folders the root and the path inside it. */
interface Where {
  place: Place;
  /** Set inside something another person shared. My files uses the personal space. */
  root?: string;
  rootName?: string;
  path: string;
}

const places: (DrivePlace & { id: Place })[] = [
  { id: "files", label: "My files", icon: HouseIcon },
  { id: "shared", label: "Shared with me", icon: UsersRoundIcon },
  { id: "sharing", label: "Shared by me", icon: Share2Icon },
  { id: "trash", label: "Trash", icon: Trash2Icon },
];

// The place is kept in the address, so Back and reload land where the user was.
function readWhere(): Where {
  const q = new URLSearchParams(location.search);
  const place = places.find((p) => p.id === q.get("in"))?.id ?? "files";
  const root = place === "shared" ? (q.get("root") ?? undefined) : undefined;
  return { place, root, rootName: root ? (q.get("name") ?? "Shared") : undefined, path: place === "files" || root ? (q.get("p") ?? "") : "" };
}
function addressOf(where: Where): string {
  const q = new URLSearchParams();
  if (where.place !== "files") q.set("in", where.place);
  if (where.root) {
    q.set("root", where.root);
    q.set("name", where.rootName ?? "");
  }
  if (where.path) q.set("p", where.path);
  const text = q.toString();
  return `/files${text ? `?${text}` : ""}`;
}

type Entry =
  | { type: "file"; root: string; file: FileItem }
  | { type: "shared"; item: SharedItem }
  | { type: "sharing"; item: SharedItem }
  | { type: "trash"; item: TrashItem };

const idOf = (e: Entry) => (e.type === "file" ? e.file.id : e.type === "trash" ? e.item.key : e.item.id);
const nameOf = (e: Entry) => (e.type === "file" ? e.file.name : e.item.name);
const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const message = (error: unknown) => (error instanceof Error ? error.message : "That did not work.");

type Open =
  | { kind: "new" }
  | { kind: "rename" | "move" | "delete"; root: string; file: FileItem }
  | { kind: "share"; id: string; name: string }
  | { kind: "preview"; root: string; path: string; name: string; size: number; modified: string | null; preview: FileItem["preview"] }
  | { kind: "purge"; item: TrashItem }
  | { kind: "empty" };

function download(root: string, path: string, name: string) {
  const link = document.createElement("a");
  link.href = contentUrl(root, path);
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
}

export default function Files() {
  const [space, setSpace] = useState<Space | null>(null);
  const [where, setWhere] = useState(readWhere);
  const [sort, setSort] = useState<{ key: DriveSortKey; dir: "asc" | "desc" }>({ key: "name", dir: "asc" });
  const [entries, setEntries] = useState<Entry[] | null>(null);
  /** The address the entries were loaded for, so a link is not answered from the folder before it. */
  const [loadedKey, setLoadedKey] = useState("");
  const [canAdd, setCanAdd] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<FileItem[] | null>(null);
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState<Open | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const clearNotice = useCallback(() => setNotice(null), []);

  // A folder listing, as opposed to one of the flat lists.
  const browsing = where.place === "files" || (where.place === "shared" && Boolean(where.root));
  const root = where.place === "files" ? space?.root : where.root;

  const loadSpace = useCallback(
    () =>
      api.space().then(
        (s) => setSpace(s),
        (e) => setError(message(e)),
      ),
    [],
  );
  useEffect(() => {
    loadSpace();
  }, [loadSpace]);

  useEffect(() => {
    const onPop = () => {
      if (location.pathname.split("/")[1] !== "files") return;
      setWhere(readWhere());
      setError(null);
    };
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);

  const go = useCallback((next: Where) => {
    history.pushState(null, "", addressOf(next));
    setWhere(next);
    setQuery("");
    setError(null);
  }, []);
  const reload = useCallback(() => {
    setTick((t) => t + 1);
    loadSpace();
  }, [loadSpace]);

  // Load what the current place shows. A change of place clears the list first; a reload keeps it until the new one is in.
  const shown = useRef("");
  useEffect(() => {
    if (!space) return;
    const key = addressOf(where);
    if (shown.current !== key) setEntries(null);
    shown.current = key;
    const stop = new AbortController();
    let current = true;
    const load = async (): Promise<{ entries: Entry[]; canAdd: boolean }> => {
      if (where.place === "trash") return { entries: (await api.trash(space.root)).items.map((item) => ({ type: "trash", item })), canAdd: false };
      if (where.place === "sharing") return { entries: (await api.shared("others")).items.map((item) => ({ type: "sharing", item })), canAdd: false };
      if (where.place === "shared" && !where.root) return { entries: (await api.shared("me")).items.map((item) => ({ type: "shared", item })), canAdd: false };
      const from = where.root ?? space.root;
      const listing = await api.list(from, where.path, sort.key, sort.dir, stop.signal);
      return { entries: listing.items.map((file) => ({ type: "file", root: from, file })), canAdd: listing.canAdd };
    };
    load().then(
      (result) => {
        if (!current) return;
        setEntries(result.entries);
        setLoadedKey(key);
        setCanAdd(result.canAdd);
        setError(null);
      },
      (e) => current && setError(message(e)),
    );
    return () => {
      current = false;
      stop.abort();
    };
  }, [space, where, sort, tick]);

  // In My files, a search also looks through every other folder, a moment after typing stops.
  const words = query.trim();
  useEffect(() => {
    setFound(null);
    if (where.place !== "files" || !space || words.length < 2) return;
    const stop = new AbortController();
    const timer = setTimeout(() => {
      api.search(space.root, words, stop.signal).then(
        (res) => setFound(res.items),
        () => {},
      );
    }, 300);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [where.place, space, words]);

  const uploads = useUploads((toRoot, toPath) => {
    if (toRoot === root && toPath === where.path) reload();
    else loadSpace();
  });
  const upload = (files: File[]) => {
    if (root && files.length) uploads.add(files, root, where.path);
  };

  const visible = useMemo(() => {
    if (!entries || !words) return entries;
    const q = words.toLowerCase();
    const here = entries.filter((e) => nameOf(e).toLowerCase().includes(q));
    if (!found || !space || where.place !== "files") return here;
    const have = new Set(here.map(idOf));
    return [...here, ...found.filter((f) => !have.has(f.id)).map((file): Entry => ({ type: "file", root: space.root, file }))];
  }, [entries, found, words, space, where.place]);

  const byId = useMemo(() => new Map((visible ?? []).map((e) => [idOf(e), e])), [visible]);

  const items = useMemo<DriveItem[] | null>(() => {
    if (!visible) return null;
    return visible.map((e) => {
      if (e.type === "trash") {
        const { item } = e;
        return {
          id: item.key,
          name: item.name,
          kind: item.kind,
          size: item.kind === "file" ? formatSize(item.size) : "",
          when: formatWhen(item.deleted),
          note: `Was in ${parentOf(item.location) || "My files"}`,
          inert: true,
        };
      }
      if (e.type === "file") {
        const { file } = e;
        const elsewhere = file.folderPath !== undefined && file.folderPath !== where.path;
        return {
          id: file.id,
          name: file.name,
          kind: file.kind,
          size: file.kind === "file" || file.size > 0 ? formatSize(file.size) : "",
          when: formatWhen(file.modified),
          note: elsewhere ? `In ${file.folderPath || "My files"}` : file.shared ? "Shared" : undefined,
          shared: file.shared && !elsewhere,
          thumb: file.preview === "image" ? contentUrl(e.root, file.path, "thumb") : undefined,
        };
      }
      const { item } = e;
      return {
        id: item.id,
        name: item.name,
        kind: item.kind,
        size: item.kind === "file" || item.size > 0 ? formatSize(item.size) : "",
        when: formatWhen(item.modified),
        note: e.type === "shared" ? `${item.by ? `From ${item.by} · ` : ""}${item.role === "edit" ? "can edit" : "can view"}` : `With ${item.with.join(", ") || "nobody"}`,
        shared: true,
      };
    });
  }, [visible, where.path]);

  const openFile = (fileRoot: string, path: string, file: { name: string; size: number; modified: string | null; preview: FileItem["preview"] }) => {
    // The browser's own viewer shows a PDF, in a tab of its own.
    if (file.preview === "pdf") window.open(contentUrl(fileRoot, path, "inline"), "_blank", "noopener");
    else setOpen({ kind: "preview", root: fileRoot, path, name: file.name, size: file.size, modified: file.modified, preview: file.preview });
  };

  // /files?p=<folder>&file=<name> opens one file of that folder. The folder is read from the address like any other.
  const [wantFile, setWantFile] = useState<string | null>(null);
  useDeepLink("files", ["file"], (query) => setWantFile(query.get("file")));
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the folder's listing arrives.
  useEffect(() => {
    if (!wantFile || !entries || where.place !== "files" || loadedKey !== addressOf(where)) return;
    setWantFile(null);
    const hit = entries.find((e) => e.type === "file" && e.file.kind === "file" && e.file.name === wantFile);
    if (hit?.type === "file") openFile(hit.root, hit.file.path, hit.file);
    else setNotice(`“${wantFile}” is not in this folder any more.`);
  }, [wantFile, entries, where, loadedKey]);

  const openEntry = (e: Entry) => {
    if (e.type === "trash" || !space) return;
    if (e.type === "file") {
      if (e.file.kind === "folder") go({ ...where, path: e.file.path });
      else openFile(e.root, e.file.path, e.file);
    } else if (e.type === "shared") {
      // Something shared is a root of its own: a folder to walk into, or a single file.
      if (e.item.kind === "folder") go({ place: "shared", root: e.item.id, rootName: e.item.name, path: "" });
      else openFile(e.item.id, "", e.item);
    } else if (e.item.kind === "folder") go({ place: "files", path: e.item.path });
    else openFile(space.root, e.item.path, e.item);
  };

  const menu = (item: DriveItem) => {
    const e = byId.get(item.id);
    if (!e || !space) return null;
    if (e.type === "trash") {
      return (
        <>
          <MenuItem onClick={() => act(() => api.restore(space.root, e.item.key), `“${e.item.name}” restored`)}>Restore</MenuItem>
          <MenuItem onClick={() => setOpen({ kind: "purge", item: e.item })} variant="destructive">
            Delete forever
          </MenuItem>
        </>
      );
    }
    if (e.type === "file") {
      const { file } = e;
      const mine = e.root === space.root;
      return (
        <>
          <MenuItem onClick={() => openEntry(e)}>Open</MenuItem>
          {file.kind === "file" && <MenuItem onClick={() => download(e.root, file.path, file.name)}>Download</MenuItem>}
          {file.folderPath !== undefined && file.folderPath !== where.path && <MenuItem onClick={() => go({ place: "files", path: file.folderPath ?? "" })}>Show in folder</MenuItem>}
          {mine && <MenuItem onClick={() => setOpen({ kind: "share", id: file.id, name: file.name })}>Share</MenuItem>}
          {file.canChange && (
            <>
              <MenuItem onClick={() => setOpen({ kind: "rename", root: e.root, file })}>Rename</MenuItem>
              <MenuItem onClick={() => setOpen({ kind: "move", root: e.root, file })}>Move to</MenuItem>
              <MenuSeparator />
              <MenuItem onClick={() => setOpen({ kind: "delete", root: e.root, file })} variant="destructive">
                Delete
              </MenuItem>
            </>
          )}
        </>
      );
    }
    const { item: shared } = e;
    return (
      <>
        <MenuItem onClick={() => openEntry(e)}>Open</MenuItem>
        {shared.kind === "file" && <MenuItem onClick={() => download(e.type === "shared" ? shared.id : space.root, e.type === "shared" ? "" : shared.path, shared.name)}>Download</MenuItem>}
        {e.type === "sharing" && (
          <>
            <MenuItem onClick={() => setOpen({ kind: "share", id: shared.id, name: shared.name })}>Manage sharing</MenuItem>
            <MenuItem onClick={() => go({ place: "files", path: parentOf(shared.path) })}>Show in folder</MenuItem>
          </>
        )}
      </>
    );
  };

  /** Runs a change from a menu, then shows the result. Dialogs show their own errors instead. */
  const act = async (change: () => Promise<unknown>, done: string) => {
    try {
      await change();
      setNotice(done);
    } catch (e) {
      setNotice(message(e));
    }
    reload();
  };
  /** For dialogs: runs the change, and on success closes the dialog and reloads. A failure is thrown back to the dialog. */
  const finish = async (change: Promise<unknown>, done: string) => {
    await change;
    setOpen(null);
    setNotice(done);
    reload();
  };

  const segments = where.path.split("/").filter(Boolean);
  const crumbs = [
    where.place === "shared" && where.root
      ? [
          { label: "Shared with me", onClick: () => go({ place: "shared", path: "" }) },
          { label: where.rootName ?? "Shared", onClick: () => go({ ...where, path: "" }) },
        ]
      : [{ label: places.find((p) => p.id === where.place)!.label, onClick: () => go({ place: where.place, path: "" }) }],
    browsing ? segments.map((label, i) => ({ label, onClick: () => go({ ...where, path: segments.slice(0, i + 1).join("/") }) })) : [],
  ].flat();

  const empty = words
    ? { title: "Nothing matches", text: `Nothing called “${words}” ${where.place === "files" ? "in your files" : "here"}.` }
    : where.place === "trash"
      ? { title: "The trash is empty", text: "Deleted files and folders wait here until you remove them for good." }
      : where.place === "sharing"
        ? { title: "You have not shared anything", text: "Use Share on a file or folder in My files." }
        : where.place === "shared" && !where.root
          ? { title: "Nothing is shared with you", text: "Files and folders that other people share with you show up here." }
          : { title: segments.length ? "This folder is empty" : "No files yet", text: canAdd ? "Drop files here, or use Upload." : "You can look here, but not add anything." };

  const quota = space?.quota;
  const storage = quota
    ? quota.total
      ? { text: `${formatSize(quota.used)} of ${formatSize(quota.total)} used`, share: quota.used / quota.total }
      : { text: `${formatSize(quota.used)} used. No limit is set.`, share: null }
    : null;

  return (
    <div className="flex h-full flex-col">
      <input
        aria-label="Files to upload"
        className="hidden"
        multiple
        onChange={(e) => {
          upload([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
        ref={picker}
        type="file"
      />
      <Drive
        actions={
          where.place === "trash" ? (
            <Button disabled={!entries?.length} onClick={() => setOpen({ kind: "empty" })} variant="destructive-outline">
              <Trash2Icon />
              <span className="hidden @lg:inline">Empty trash</span>
            </Button>
          ) : browsing && canAdd ? (
            <>
              <Button aria-label="Upload" onClick={() => picker.current?.click()} variant="outline">
                <CloudUploadIcon />
                <span className="hidden @lg:inline">Upload</span>
              </Button>
              <Button aria-label="New folder" onClick={() => setOpen({ kind: "new" })}>
                <PlusIcon />
                <span className="hidden @lg:inline">New folder</span>
              </Button>
            </>
          ) : null
        }
        className="h-auto min-h-0 flex-1"
        crumbs={crumbs}
        dropLabel={`Drop files to upload to ${crumbs.at(-1)?.label ?? "this folder"}`}
        empty={empty}
        error={error}
        items={error ? null : items}
        listLabel={words ? "Results" : where.place === "trash" ? "Deleted items" : browsing ? "Files and folders" : "Shared items"}
        menu={menu}
        noteLabel={browsing && !words ? "Sharing" : "Details"}
        notice={notice}
        onDropFiles={browsing && canAdd ? upload : undefined}
        onNoticeDone={clearNotice}
        onOpen={(item) => {
          const e = byId.get(item.id);
          if (e) openEntry(e);
        }}
        onPlace={(id) => go({ place: id as Place, path: "" })}
        onQuery={setQuery}
        onRetry={() => {
          setError(null);
          if (space) setTick((t) => t + 1);
          else loadSpace();
        }}
        place={where.place}
        places={places}
        query={query}
        searchLabel={where.place === "files" ? "Search my files" : browsing ? "Search this folder" : "Search this list"}
        sort={browsing && !words ? { ...sort, onChange: (key, dir) => setSort({ key, dir }) } : undefined}
        storage={storage}
        whenLabel={where.place === "trash" ? "Deleted" : "Modified"}
      >
        <UploadPanel {...uploads} />
      </Drive>

      {open?.kind === "new" && root && (
        <NameDialog
          action="Create"
          label="Name"
          onClose={() => setOpen(null)}
          onSubmit={(name) => finish(api.newFolder(root, where.path, name), `Folder “${name}” created`)}
          title="New folder"
        />
      )}
      {open?.kind === "rename" && (
        <NameDialog
          action="Rename"
          initial={open.file.name}
          label="New name"
          onClose={() => setOpen(null)}
          onSubmit={(name) => finish(api.move(open.root, open.file.path, { name }), `Renamed to “${name}”`)}
          title={`Rename “${open.file.name}”`}
        />
      )}
      {open?.kind === "move" && (
        <MoveDialog
          isFolder={open.file.kind === "folder"}
          name={open.file.name}
          onClose={() => setOpen(null)}
          onMove={(to) => finish(api.move(open.root, open.file.path, { to }), `Moved to ${to.split("/").pop() || (where.root ? where.rootName : "My files")}`)}
          path={open.file.path}
          root={open.root}
          rootLabel={where.root ? (where.rootName ?? "Shared") : "My files"}
        />
      )}
      {open?.kind === "delete" && (
        <ConfirmDialog
          action="Delete"
          onClose={() => setOpen(null)}
          onConfirm={() => finish(api.remove(open.root, open.file.path), `“${open.file.name}” moved to the trash`)}
          text={
            open.file.kind === "folder"
              ? "The folder and everything in it move to the trash. Its owner can restore them from there."
              : "The file moves to the trash. Its owner can restore it from there."
          }
          title={`Delete “${open.file.name}”?`}
        />
      )}
      {open?.kind === "purge" && space && (
        <ConfirmDialog
          action="Delete forever"
          onClose={() => setOpen(null)}
          onConfirm={() => finish(api.purge(space.root, open.item.key), `“${open.item.name}” deleted`)}
          text="This cannot be undone."
          title={`Delete “${open.item.name}” forever?`}
        />
      )}
      {open?.kind === "empty" && space && (
        <ConfirmDialog
          action="Empty trash"
          onClose={() => setOpen(null)}
          onConfirm={() => finish(api.purge(space.root), "Trash emptied")}
          text="Everything in the trash is deleted for good. This cannot be undone."
          title="Empty the trash?"
        />
      )}
      {open?.kind === "share" && <ShareDialog id={open.id} name={open.name} onChanged={() => setTick((t) => t + 1)} onClose={() => setOpen(null)} />}
      {open?.kind === "preview" && (
        <PreviewDialog
          name={open.name}
          onClose={() => setOpen(null)}
          path={open.path}
          preview={open.preview}
          root={open.root}
          size={open.size}
          when={formatWhen(open.modified)}
        />
      )}
    </div>
  );
}
