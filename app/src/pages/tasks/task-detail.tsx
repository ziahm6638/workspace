import { Trash2Icon, XIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { LinkedText } from "@/components/linked-text";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { api, errorText, PRIORITIES, type TaskChange, type TaskDetail as Detail } from "./api";
import { DuePicker } from "./due-picker";

const priorityItems = PRIORITIES.map((label, value) => ({ label, value: String(value) }));

const dateTime = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/**
 * One task, opened from a list or a board. Each field saves on its own: title and notes
 * when you leave them, the rest when picked.
 */
export function TaskDetail({
  taskId,
  version,
  onClose,
  onChanged,
  onDeleted,
}: {
  taskId: number;
  /** Changes when the lists reload, so the panel picks up edits made elsewhere. */
  version: number;
  onClose: () => void;
  onChanged: () => void;
  onDeleted: () => void;
}) {
  const [task, setTask] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const editing = useRef(false);
  const removing = useRef(false);
  const reading = useRef<AbortController | null>(null);
  const current = useRef(taskId);
  current.current = taskId;

  const show = useCallback((next: Detail, keepDrafts = false) => {
    setTask(next);
    if (!keepDrafts) {
      setTitle(next.title);
      setNotes(next.notes);
    }
  }, []);

  useEffect(() => {
    // A reload that lands while the task is being deleted has nothing to fetch.
    if (removing.current) return;
    const abort = new AbortController();
    reading.current = abort;
    api
      .task(taskId, abort.signal)
      .then((next) => {
        // Do not overwrite what is being typed.
        show(next, editing.current);
        setError(null);
      })
      .catch((e) => !abort.signal.aborted && setError(errorText(e)));
    return () => abort.abort();
  }, [taskId, version, show]);

  useEffect(() => {
    setTask(null);
    setError(null);
    editing.current = false;
    removing.current = false;
  }, [taskId]);

  const save = async (change: TaskChange) => {
    if (!task) return;
    const before = task;
    const id = task.id;
    // Show the change at once, and put the old value back if the server refuses it.
    setTask({ ...task, ...change, overdue: change.done ? false : task.overdue });
    setSaving(true);
    try {
      const saved = await api.updateTask(id, change);
      if (current.current === id) {
        show(saved, editing.current);
        setError(null);
      }
      onChanged();
    } catch (e) {
      if (current.current === id) {
        show(before);
        setError(errorText(e));
      }
    }
    setSaving(false);
  };

  const remove = async () => {
    if (!task) return;
    setDeleting(true);
    removing.current = true;
    reading.current?.abort();
    try {
      await api.deleteTask(task.id);
      onDeleted();
    } catch (e) {
      removing.current = false;
      setError(errorText(e));
      setDeleting(false);
    }
  };

  const close = (
    <Button aria-label="Close task" className="-me-1.5 shrink-0" onClick={onClose} size="icon-sm" variant="ghost">
      <XIcon />
    </Button>
  );

  if (!task) {
    return (
      <div className="flex h-full flex-col gap-4 p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium text-muted-foreground text-sm">Task</span>
          {close}
        </div>
        {error ? (
          <p className="text-destructive-foreground text-sm" role="alert">
            {error}
          </p>
        ) : (
          <div aria-busy className="space-y-3">
            <Skeleton className="h-6 w-3/4" />
            <Skeleton className="h-8 w-40" />
            <Skeleton className="h-24 w-full" />
          </div>
        )}
      </div>
    );
  }

  const locked = !task.canEdit || task.projectArchived;
  const links = [...new Set(notes.match(/https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g) ?? [])].slice(0, 5);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between gap-2 border-b px-4 py-2.5">
        <span className="min-w-0 truncate text-muted-foreground text-sm">{task.projectTitle || "Task"}</span>
        <div className="flex items-center gap-1">
          <span aria-live="polite" className="text-muted-foreground text-xs">
            {saving ? "Saving" : ""}
          </span>
          {close}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
        {error && (
          <p className="text-destructive-foreground text-sm" role="alert">
            {error}
          </p>
        )}
        {locked && (
          <p className="rounded-lg bg-muted px-3 py-2 text-muted-foreground text-sm">
            {task.projectArchived ? "This project is archived, so its tasks cannot be changed." : "This project is shared with you to read only."}
          </p>
        )}

        <div className="flex items-start gap-3">
          <Checkbox
            aria-label={task.done ? "Mark not done" : "Mark done"}
            checked={task.done}
            className="mt-2"
            disabled={locked}
            onCheckedChange={(done) => save({ done })}
          />
          <Textarea
            aria-label="Title"
            className="flex-1 font-medium *:min-h-0 *:resize-none max-sm:*:min-h-0"
            disabled={locked}
            onBlur={() => {
              editing.current = false;
              const next = title.trim();
              if (!next) setTitle(task.title);
              else if (next !== task.title) save({ title: next });
            }}
            onChange={(e) => {
              editing.current = true;
              setTitle(e.target.value.replace(/\n/g, " "));
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.currentTarget.blur();
              }
            }}
            rows={1}
            value={title}
          />
        </div>

        <div className="grid grid-cols-[5.5rem_1fr] items-center gap-x-3 gap-y-3">
          <span className="text-muted-foreground text-sm">Due</span>
          <div>
            <DuePicker disabled={locked} onChange={(due) => save({ due })} overdue={task.overdue} value={task.due} />
          </div>
          <span className="text-muted-foreground text-sm" id="task-priority-label">
            Priority
          </span>
          <div>
            <Select
              disabled={locked}
              items={priorityItems}
              onValueChange={(value) => save({ priority: Number(value) })}
              value={String(task.priority)}
            >
              <SelectTrigger aria-labelledby="task-priority-label" className="w-36" size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {priorityItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="task-notes">Notes</Label>
          <Textarea
            className="*:min-h-32 max-sm:*:min-h-32"
            disabled={locked}
            id="task-notes"
            onBlur={() => {
              editing.current = false;
              if (notes.trim() !== task.notes) save({ notes });
            }}
            onChange={(e) => {
              editing.current = true;
              setNotes(e.target.value);
            }}
            placeholder={locked ? "" : "Add details"}
            value={notes}
          />
          {task.notesFormatted && !locked && (
            <p className="text-muted-foreground text-xs">These notes were formatted in another app. Editing them here keeps the words and drops the formatting.</p>
          )}
          {links.length > 0 && (
            <ul aria-label="Links in the notes" className="flex flex-col gap-0.5 text-sm">
              {links.map((link) => (
                <li className="truncate" key={link}>
                  <LinkedText text={link} />
                </li>
              ))}
            </ul>
          )}
        </div>

        <p className="text-muted-foreground text-xs">
          Added {dateTime(task.created)}
          {task.createdBy && ` by ${task.createdBy.name}`}
          {task.doneAt && ` · Done ${dateTime(task.doneAt)}`}
        </p>
      </div>

      {!locked && (
        <div className="border-t px-4 py-2.5">
          <AlertDialog>
            <AlertDialogTrigger render={<Button size="sm" variant="destructive-outline" />}>
              <Trash2Icon />
              Delete task
            </AlertDialogTrigger>
            <AlertDialogPopup>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete this task?</AlertDialogTitle>
                <AlertDialogDescription>“{task.title}” will be removed for everyone. This cannot be undone.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogClose render={<Button variant="ghost" />}>Keep it</AlertDialogClose>
                <Button loading={deleting} onClick={remove} variant="destructive">
                  Delete task
                </Button>
              </AlertDialogFooter>
            </AlertDialogPopup>
          </AlertDialog>
        </div>
      )}
    </div>
  );
}
