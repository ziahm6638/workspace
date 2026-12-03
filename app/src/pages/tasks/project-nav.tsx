import { ChevronDownIcon, PlusIcon, UsersIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { Project } from "./api";

export type View = { kind: "my" } | { kind: "project"; id: number };

interface NavProps {
  projects: Project[] | null;
  view: View;
  onSelect: (view: View) => void;
  onNewProject: () => void;
}

const isCurrent = (view: View, project: Project) => view.kind === "project" && view.id === project.id;

function RailItem({ current, onClick, children, shared }: { current: boolean; onClick: () => void; children: string; shared?: boolean }) {
  return (
    <li>
      <button
        aria-current={current ? "page" : undefined}
        className={cn(
          "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-start text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
          current ? "bg-accent font-medium" : "text-muted-foreground hover:text-foreground",
        )}
        onClick={onClick}
        type="button"
      >
        <span className="min-w-0 flex-1 truncate">{children}</span>
        {shared && <UsersIcon aria-label="Shared with you" className="size-3.5 shrink-0 opacity-70" />}
      </button>
    </li>
  );
}

/** The list of projects beside the tasks, on screens wide enough for it. */
export function ProjectRail({ projects, view, onSelect, onNewProject, className }: NavProps & { className?: string }) {
  const [showArchived, setShowArchived] = useState(false);
  const active = projects?.filter((p) => !p.archived) ?? [];
  const archived = projects?.filter((p) => p.archived) ?? [];
  const archivedOpen = showArchived || archived.some((p) => isCurrent(view, p));
  return (
    <nav aria-label="Projects" className={cn("flex min-h-0 w-56 shrink-0 flex-col border-e", className)}>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        <ul className="space-y-0.5">
          <RailItem current={view.kind === "my"} onClick={() => onSelect({ kind: "my" })}>
            My tasks
          </RailItem>
        </ul>
        <div className="mt-4 mb-1 flex items-center justify-between ps-2.5">
          <h2 className="font-medium text-muted-foreground text-xs">Projects</h2>
          <Button aria-label="New project" onClick={onNewProject} size="icon-xs" variant="ghost">
            <PlusIcon />
          </Button>
        </div>
        {projects ? (
          <ul className="space-y-0.5">
            {active.map((p) => (
              <RailItem current={isCurrent(view, p)} key={p.id} onClick={() => onSelect({ kind: "project", id: p.id })} shared={!p.mine}>
                {p.title}
              </RailItem>
            ))}
          </ul>
        ) : (
          <div aria-busy className="space-y-2 px-2.5 py-1.5">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-4 w-32" />
          </div>
        )}
        {projects && active.length === 0 && <p className="px-2.5 py-1 text-muted-foreground text-sm">No projects yet.</p>}
        {archived.length > 0 && (
          <>
            <button
              aria-expanded={archivedOpen}
              className="mt-4 flex w-full cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 font-medium text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => setShowArchived(!archivedOpen)}
              type="button"
            >
              Archived ({archived.length})
              <ChevronDownIcon className={cn("size-3.5 transition-transform", !archivedOpen && "-rotate-90")} />
            </button>
            {archivedOpen && (
              <ul className="mt-1 space-y-0.5">
                {archived.map((p) => (
                  <RailItem current={isCurrent(view, p)} key={p.id} onClick={() => onSelect({ kind: "project", id: p.id })} shared={!p.mine}>
                    {p.title}
                  </RailItem>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </nav>
  );
}

/** The same list as a menu, for narrow screens. The button names where you are. */
export function ProjectMenu({ projects, view, onSelect, onNewProject, title, className }: NavProps & { title: string; className?: string }) {
  const active = projects?.filter((p) => !p.archived) ?? [];
  const archived = projects?.filter((p) => p.archived) ?? [];
  return (
    <Menu>
      <MenuTrigger render={<Button className={cn("min-w-0 max-w-full justify-start px-2 font-semibold text-base", className)} variant="ghost" />}>
        <span className="truncate">{title}</span>
        <ChevronDownIcon className="shrink-0" />
      </MenuTrigger>
      <MenuPopup align="start" className="max-w-[calc(100vw-2rem)]">
        <MenuItem onClick={() => onSelect({ kind: "my" })}>My tasks</MenuItem>
        {active.length > 0 && (
          <>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>Projects</MenuGroupLabel>
              {active.map((p) => (
                <MenuItem key={p.id} onClick={() => onSelect({ kind: "project", id: p.id })}>
                  <span className="truncate">{p.title}</span>
                  {!p.mine && <UsersIcon aria-label="Shared with you" className="ms-auto" />}
                </MenuItem>
              ))}
            </MenuGroup>
          </>
        )}
        {archived.length > 0 && (
          <>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>Archived</MenuGroupLabel>
              {archived.map((p) => (
                <MenuItem key={p.id} onClick={() => onSelect({ kind: "project", id: p.id })}>
                  <span className="truncate">{p.title}</span>
                </MenuItem>
              ))}
            </MenuGroup>
          </>
        )}
        <MenuSeparator />
        <MenuItem onClick={onNewProject}>
          <PlusIcon />
          New project
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
