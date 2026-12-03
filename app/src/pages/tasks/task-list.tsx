import { FlagIcon, TextIcon } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { dueLabel, PRIORITIES, type Task } from "./api";

/** Due day, priority and project on one quiet line. Used by list rows and board cards. */
export function TaskMeta({ task, showProject }: { task: Task; showProject?: boolean }) {
  const parts = [
    task.due && (
      <span className={cn(task.overdue && "font-medium text-destructive-foreground")} key="due">
        {task.overdue ? `Overdue · ${dueLabel(task.due)}` : dueLabel(task.due)}
      </span>
    ),
    task.priority > 0 && (
      <span
        className={cn(
          "inline-flex items-center gap-1",
          task.priority === 3 && "text-warning-foreground",
          task.priority >= 4 && "text-destructive-foreground",
        )}
        key="priority"
      >
        <FlagIcon aria-hidden className="size-3" />
        {PRIORITIES[task.priority]}
      </span>
    ),
    showProject && task.projectTitle && (
      <span className="truncate" key="project">
        {task.projectTitle}
      </span>
    ),
    task.hasNotes && (
      <span className="inline-flex items-center" key="notes" title="Has notes">
        <TextIcon aria-label="Has notes" className="size-3" />
      </span>
    ),
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-muted-foreground text-xs">{parts}</span>;
}

export function TaskRow({
  task,
  selected,
  showProject,
  onToggle,
  onOpen,
}: {
  task: Task;
  selected: boolean;
  showProject?: boolean;
  onToggle: (task: Task) => void;
  onOpen: (task: Task) => void;
}) {
  return (
    <li className={cn("flex items-start gap-3 px-3 transition-colors hover:bg-accent/40 sm:px-4", selected && "bg-accent/60")}>
      <Checkbox
        aria-label={task.done ? `Mark “${task.title}” not done` : `Mark “${task.title}” done`}
        checked={task.done}
        className="mt-3"
        disabled={!task.canEdit}
        onCheckedChange={() => onToggle(task)}
      />
      <button
        aria-current={selected || undefined}
        className="min-w-0 flex-1 cursor-pointer rounded-md py-2.5 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => onOpen(task)}
        type="button"
      >
        <span className={cn("block break-words text-sm", task.done && "text-muted-foreground line-through")}>{task.title}</span>
        <TaskMeta showProject={showProject} task={task} />
      </button>
    </li>
  );
}

export function TaskRows({
  tasks,
  selectedId,
  showProject,
  onToggle,
  onOpen,
}: {
  tasks: Task[];
  selectedId: number | null;
  showProject?: boolean;
  onToggle: (task: Task) => void;
  onOpen: (task: Task) => void;
}) {
  return (
    <ul className="divide-y rounded-xl border bg-card">
      {tasks.map((task) => (
        <TaskRow key={task.id} onOpen={onOpen} onToggle={onToggle} selected={task.id === selectedId} showProject={showProject} task={task} />
      ))}
    </ul>
  );
}
