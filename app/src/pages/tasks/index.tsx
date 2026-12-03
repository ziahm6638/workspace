import { CheckSquareIcon, MoreHorizontalIcon, SearchIcon, UserPlusIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetPopup, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useDeepLink } from "@/lib/nav";
import type { PageProps } from "@/pages/page";
import { api, type Board as BoardData, errorText, type MyTasks, type Project, type ProjectTasks, type Task } from "./api";
import { Board } from "./board";
import { DuePicker } from "./due-picker";
import { DeleteProjectDialog, NameDialog } from "./project-dialogs";
import { ProjectMenu, ProjectRail, type View } from "./project-nav";
import { ShareDialog } from "./share-dialog";
import { TaskDetail } from "./task-detail";
import { TaskRows } from "./task-list";

type Mode = "list" | "board";
type Filter = "open" | "done";

/** What is on screen, tagged with the view it was loaded for. */
type Loaded = { key: string } & ({ kind: "my"; my: MyTasks } | { kind: "list"; list: ProjectTasks } | { kind: "board"; board: BoardData });

const viewFromUrl = (): View => {
  const id = Number(new URLSearchParams(location.search).get("p"));
  return Number.isSafeInteger(id) && id > 0 ? { kind: "project", id } : { kind: "my" };
};

function useMedia(query: string) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return matches;
}

function ListSkeleton() {
  return (
    <ul aria-busy className="divide-y rounded-xl border bg-card">
      {[0, 1, 2, 3].map((i) => (
        <li className="flex items-center gap-3 px-4 py-3" key={i}>
          <Skeleton className="size-4.5 rounded-sm" />
          <Skeleton className="h-4" style={{ width: `${40 + ((i * 17) % 35)}%` }} />
        </li>
      ))}
    </ul>
  );
}

function Notice({ title, children }: { title: string; children: string }) {
  return (
    <Empty className="py-12">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CheckSquareIcon />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{children}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

export default function Tasks(_: PageProps) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [view, setView] = useState<View>(viewFromUrl);
  const [mode, setMode] = useState<Mode>("list");
  const [filter, setFilter] = useState<Filter>("open");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  /** Ticks made but not yet confirmed by a reload: task id to its new done state. */
  const [ticked, setTicked] = useState<Record<number, boolean>>({});

  const [draft, setDraft] = useState("");
  const [draftDue, setDraftDue] = useState<string | null>(null);
  const [draftProject, setDraftProject] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);

  const [naming, setNaming] = useState<"new" | "rename" | null>(null);
  const [sharing, setSharing] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState<Project | null>(null);

  // /tasks?task=<id> opens one task. /tasks?new=1 puts the cursor in the box that adds one.
  const addBox = useRef<HTMLInputElement>(null);
  const [wantNew, setWantNew] = useState(false);
  useDeepLink("tasks", ["task", "new"], (query) => {
    const id = Number(query.get("task"));
    if (Number.isSafeInteger(id) && id > 0) setSelectedId(id);
    else if (query.has("new")) setWantNew(true);
  });
  const ready = projects !== null;
  useEffect(() => {
    if (!wantNew || !ready) return;
    setWantNew(false);
    setSelectedId(null);
    requestAnimationFrame(() => addBox.current?.focus());
  }, [wantNew, ready]);

  const wide = useMedia("(min-width: 1280px)");
  const request = useRef(0);
  const lastLoad = useRef(0);
  const ticking = useRef(0);

  const project = view.kind === "project" ? (projects?.find((p) => p.id === view.id) ?? null) : null;
  const isBoard = view.kind === "project" && mode === "board";
  const baseKey = view.kind === "my" ? "my" : `${view.id}:${isBoard ? "board" : filter}`;

  const loadProjects = useCallback(async () => {
    try {
      setProjects(await api.projects());
    } catch (e) {
      setProjects((current) => current ?? []);
      setLoadError(errorText(e));
    }
  }, []);

  const load = useCallback(async () => {
    const mine = ++request.current;
    lastLoad.current = Date.now();
    try {
      const next: Loaded =
        view.kind === "my"
          ? { key: baseKey, kind: "my", my: await api.myTasks(q) }
          : isBoard
            ? { key: baseKey, kind: "board", board: await api.board(view.id) }
            : { key: baseKey, kind: "list", list: await api.projectTasks(view.id, filter, q) };
      if (mine !== request.current) return;
      setLoaded(next);
      setLoadError(null);
      // Keep ticks whose save is still on its way, so they do not flick back.
      if (ticking.current === 0) setTicked({});
      setVersion((v) => v + 1);
    } catch (e) {
      if (mine === request.current) setLoadError(errorText(e));
    }
  }, [view, isBoard, filter, q, baseKey]);

  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  useEffect(() => {
    setLoadError(null);
    load();
  }, [load]);

  // Searching waits until typing pauses.
  useEffect(() => {
    const timer = setTimeout(() => setQ(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  // Coming back to the tab picks up what changed elsewhere.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== "visible" || Date.now() - lastLoad.current < 3000) return;
      load();
      loadProjects();
    };
    addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load, loadProjects]);

  const select = (next: View) => {
    setView(next);
    setMode("list");
    setFilter("open");
    setSearch("");
    setQ("");
    setSelectedId(null);
    setActionError(null);
    history.replaceState(null, "", next.kind === "project" ? `/tasks?p=${next.id}` : "/tasks");
  };

  const data = loaded?.key === baseKey ? loaded : null;
  const viewProject = data?.kind === "list" ? data.list.project : data?.kind === "board" ? data.board.project : project;
  const canEdit = view.kind === "my" || (viewProject ? viewProject.permission !== "read" && !viewProject.archived : false);
  const canManage = viewProject?.permission === "admin";

  // ---- Changes ----

  // The tick shows at once. The reload that follows moves the task to where it now belongs.
  const toggle = async (task: Task) => {
    const done = !(ticked[task.id] ?? task.done);
    setTicked((current) => ({ ...current, [task.id]: done }));
    setActionError(null);
    ticking.current++;
    try {
      await api.updateTask(task.id, { done });
    } catch (e) {
      setActionError(errorText(e));
    }
    ticking.current--;
    await load();
  };

  const writable = projects?.filter((p) => !p.archived && p.permission !== "read") ?? [];
  const addTo =
    view.kind === "project"
      ? view.id
      : (writable.find((p) => p.id === draftProject)?.id ?? writable.find((p) => p.inbox)?.id ?? writable[0]?.id ?? null);

  const add = async (event: FormEvent) => {
    event.preventDefault();
    const title = draft.trim();
    if (!title || addTo === null) return;
    setAdding(true);
    setActionError(null);
    try {
      await api.createTask(addTo, title, draftDue);
      setDraft("");
      setDraftDue(null);
      await load();
    } catch (e) {
      setActionError(errorText(e));
    }
    setAdding(false);
  };

  const move = async (taskId: number, columnId: number, index: number) => {
    if (view.kind !== "project") return;
    setActionError(null);
    try {
      await api.moveOnBoard(view.id, taskId, columnId, index);
    } catch (e) {
      setActionError(errorText(e));
    }
    await load();
  };

  const saveName = async (title: string) => {
    if (naming === "new") {
      const created = await api.createProject(title);
      await loadProjects();
      select({ kind: "project", id: created.id });
    } else if (viewProject) {
      await api.updateProject(viewProject.id, { title });
      await Promise.all([loadProjects(), load()]);
    }
  };

  const setArchived = async (target: Project, archived: boolean) => {
    setActionError(null);
    try {
      await api.updateProject(target.id, { archived });
      await Promise.all([loadProjects(), load()]);
    } catch (e) {
      setActionError(errorText(e));
    }
  };

  const removeProject = async (target: Project) => {
    await api.deleteProject(target.id);
    select({ kind: "my" });
    await loadProjects();
  };

  // ---- Pieces ----

  const withTicks = (tasks: Task[]) => tasks.map((t) => (t.id in ticked ? { ...t, done: ticked[t.id]!, overdue: false } : t));
  const open = (task: Task) => setSelectedId(task.id);
  const title = view.kind === "my" ? "My tasks" : (viewProject?.title ?? "Project");
  const missing = view.kind === "project" && projects !== null && !project && !data;

  const header = (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-2 px-3 pt-3 sm:px-4">
      <ProjectMenu
        className="-ms-2 md:hidden"
        onNewProject={() => setNaming("new")}
        onSelect={select}
        projects={projects}
        title={title}
        view={view}
      />
      <h1 className="hidden min-w-0 truncate font-semibold text-lg tracking-tight md:block">{title}</h1>
      {viewProject && !viewProject.mine && viewProject.owner && <Badge variant="outline">Shared by {viewProject.owner.name}</Badge>}
      {viewProject && viewProject.permission === "read" && <Badge variant="outline">Read only</Badge>}
      {viewProject?.archived && <Badge variant="outline">Archived</Badge>}
      <div className="ms-auto flex items-center gap-1.5">
        {viewProject && canManage && !viewProject.archived && (
          <Button onClick={() => setSharing(viewProject)} size="sm" variant="outline">
            <UserPlusIcon />
            Share
          </Button>
        )}
        {viewProject && viewProject.permission !== "read" && (
          <Menu>
            <MenuTrigger render={<Button aria-label="Project actions" size="icon-sm" variant="ghost" />}>
              <MoreHorizontalIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              {!viewProject.archived && <MenuItem onClick={() => setNaming("rename")}>Rename</MenuItem>}
              {canManage && !viewProject.inbox && (
                <>
                  <MenuItem onClick={() => setArchived(viewProject, !viewProject.archived)}>
                    {viewProject.archived ? "Restore from archive" : "Archive"}
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem onClick={() => setDeleting(viewProject)} variant="destructive">
                    Delete project
                  </MenuItem>
                </>
              )}
            </MenuPopup>
          </Menu>
        )}
      </div>
    </div>
  );

  const toolbar = !missing && (
    <div className="flex flex-wrap items-center gap-2 px-3 pt-2 sm:px-4">
      {view.kind === "project" && viewProject?.hasBoard && (
        <ToggleGroup
          aria-label="Layout"
          onValueChange={(value) => {
            const next = value[0] as Mode | undefined;
            if (next) setMode(next);
          }}
          size="sm"
          value={[mode]}
          variant="outline"
        >
          <ToggleGroupItem value="list">List</ToggleGroupItem>
          <ToggleGroupItem value="board">Board</ToggleGroupItem>
        </ToggleGroup>
      )}
      {view.kind === "project" && !isBoard && (
        <ToggleGroup
          aria-label="Show"
          onValueChange={(value) => {
            const next = value[0] as Filter | undefined;
            if (next) setFilter(next);
          }}
          size="sm"
          value={[filter]}
          variant="outline"
        >
          <ToggleGroupItem value="open">Open</ToggleGroupItem>
          <ToggleGroupItem value="done">Done</ToggleGroupItem>
        </ToggleGroup>
      )}
      {!isBoard && (
        <InputGroup className="ms-auto w-full min-w-0 sm:w-56">
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            aria-label={view.kind === "my" ? "Search my tasks" : "Search this project"}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search"
            type="search"
            value={search}
          />
        </InputGroup>
      )}
    </div>
  );

  const quickAdd = canEdit && !missing && !(view.kind === "project" && filter === "done" && !isBoard) && (
    <form className="flex flex-wrap items-center gap-2 px-3 pt-3 sm:px-4" onSubmit={add}>
      <Input
        aria-label="New task"
        className="min-w-40 flex-1"
        disabled={addTo === null}
        onChange={(e) => setDraft(e.target.value)}
        placeholder={addTo === null && projects ? "Create a project to add tasks" : "Add a task"}
        ref={addBox}
        value={draft}
      />
      <DuePicker emptyLabel="Due" onChange={setDraftDue} size="default" value={draftDue} />
      {view.kind === "my" && writable.length > 1 && addTo !== null && (
        <Select
          items={writable.map((p) => ({ label: p.title, value: String(p.id) }))}
          onValueChange={(value) => setDraftProject(Number(value))}
          value={String(addTo)}
        >
          <SelectTrigger aria-label="Project for the new task" className="w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {writable.map((p) => (
              <SelectItem key={p.id} value={String(p.id)}>
                {p.title}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      )}
      <Button disabled={!draft.trim() || addTo === null} loading={adding} type="submit">
        Add
      </Button>
    </form>
  );

  const errors = (loadError || actionError) && (
    <div className="px-3 pt-3 sm:px-4" role="alert">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-destructive/24 bg-destructive/4 px-3 py-2 text-destructive-foreground text-sm">
        {actionError ?? loadError}
        {loadError && !actionError && (
          <Button
            onClick={() => {
              load();
              loadProjects();
            }}
            size="xs"
            variant="outline"
          >
            Try again
          </Button>
        )}
      </p>
    </div>
  );

  let body: ReactNode = null;
  if (missing) {
    body = <Notice title="This project is not here">It was deleted, or it is no longer shared with you.</Notice>;
  } else if (!data) {
    body = loadError ? null : <ListSkeleton />;
  } else if (data.kind === "my") {
    const groups = data.my.groups.filter((g) => g.tasks.length > 0);
    body =
      groups.length === 0 ? (
        q ? (
          <Notice title="No matches">{`No open task matches “${q}”.`}</Notice>
        ) : (
          <Notice title="Nothing to do">You have no open tasks. Add one above, and it will show here.</Notice>
        )
      ) : (
        <div className="space-y-5">
          {groups.map((group) => (
            <section aria-labelledby={`group-${group.id}`} key={group.id}>
              <h2 className="mb-1.5 flex items-baseline gap-2 px-1 font-medium text-sm" id={`group-${group.id}`}>
                {group.label}
                <span className="font-normal text-muted-foreground text-xs tabular-nums">{group.tasks.length}</span>
              </h2>
              <TaskRows onOpen={open} onToggle={toggle} selectedId={selectedId} showProject tasks={withTicks(group.tasks)} />
            </section>
          ))}
          {data.my.truncated && <p className="px-1 text-muted-foreground text-sm">Only the first 300 open tasks are shown. Search to find the rest.</p>}
        </div>
      );
  } else if (data.kind === "list") {
    body =
      data.list.tasks.length === 0 ? (
        q ? (
          <Notice title="No matches">{`No ${filter === "done" ? "done" : "open"} task here matches “${q}”.`}</Notice>
        ) : filter === "done" ? (
          <Notice title="Nothing done yet">Tasks you tick off in this project are kept here.</Notice>
        ) : (
          <Notice title="No open tasks">{canEdit ? "Add the first one above." : "Nothing is waiting in this project."}</Notice>
        )
      ) : (
        <div className="space-y-3">
          <TaskRows onOpen={open} onToggle={toggle} selectedId={selectedId} tasks={withTicks(data.list.tasks)} />
          {data.list.truncated && <p className="px-1 text-muted-foreground text-sm">Only the first 300 tasks are shown. Search to find the rest.</p>}
        </div>
      );
  }

  const detail = selectedId !== null && (
    <TaskDetail
      onChanged={load}
      onClose={() => setSelectedId(null)}
      onDeleted={() => {
        setSelectedId(null);
        load();
      }}
      taskId={selectedId}
      version={version}
    />
  );

  return (
    <div className="flex h-full min-h-0">
      <ProjectRail className="hidden md:flex" onNewProject={() => setNaming("new")} onSelect={select} projects={projects} view={view} />

      <div className="flex min-w-0 flex-1 flex-col">
        {header}
        {toolbar}
        {quickAdd}
        {errors}
        {data?.kind === "board" ? (
          <div className="min-h-0 flex-1 pt-3">
            <Board canEdit={canEdit} columns={data.board.columns} onMove={move} onOpen={open} selectedId={selectedId} />
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-3 pb-6 sm:px-4">{body}</div>
        )}
      </div>

      {wide && detail && <aside className="w-96 shrink-0 border-s">{detail}</aside>}
      {!wide && (
        <Sheet onOpenChange={(next) => !next && setSelectedId(null)} open={selectedId !== null}>
          <SheetPopup className="w-full max-w-md" showCloseButton={false} side="right">
            <SheetTitle className="sr-only">Task</SheetTitle>
            {detail}
          </SheetPopup>
        </Sheet>
      )}

      <NameDialog
        action={naming === "rename" ? "Rename" : "Create project"}
        heading={naming === "rename" ? "Rename project" : "New project"}
        initial={naming === "rename" ? (viewProject?.title ?? "") : ""}
        onClose={() => setNaming(null)}
        onSubmit={saveName}
        open={naming !== null}
      />
      <ShareDialog onClose={() => setSharing(null)} project={sharing} />
      <DeleteProjectDialog onClose={() => setDeleting(null)} onConfirm={removeProject} project={deleting} />
    </div>
  );
}
