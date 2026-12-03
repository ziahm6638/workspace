import { type FormEvent, useEffect, useState } from "react";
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
import { Dialog, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { errorText, type Project } from "./api";

/** Asks for a project name, to create a project or rename one. */
export function NameDialog({
  open,
  heading,
  action,
  initial,
  onSubmit,
  onClose,
}: {
  open: boolean;
  heading: string;
  action: string;
  initial: string;
  /** Rejects with the reason when the name cannot be saved. */
  onSubmit: (title: string) => Promise<void>;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTitle(initial);
      setError(null);
    }
  }, [open, initial]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const name = title.trim();
    if (!name) return setError("Give the project a name.");
    setBusy(true);
    try {
      await onSubmit(name);
      onClose();
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };

  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open={open}>
      <DialogPopup className="sm:max-w-sm">
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{heading}</DialogTitle>
          </DialogHeader>
          <DialogPanel className="space-y-2">
            <Input
              aria-invalid={error ? true : undefined}
              aria-label="Project name"
              autoFocus
              maxLength={250}
              onChange={(e) => {
                setTitle(e.target.value);
                setError(null);
              }}
              placeholder="Project name"
              value={title}
            />
            {error && (
              <p className="text-destructive-foreground text-sm" role="alert">
                {error}
              </p>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button onClick={onClose} type="button" variant="ghost">
              Cancel
            </Button>
            <Button loading={busy} type="submit">
              {action}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export function DeleteProjectDialog({
  project,
  onConfirm,
  onClose,
}: {
  project: Project | null;
  onConfirm: (project: Project) => Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setError(null), [project]);

  const confirm = async () => {
    if (!project) return;
    setBusy(true);
    try {
      await onConfirm(project);
      onClose();
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };

  return (
    <AlertDialog onOpenChange={(next) => !next && onClose()} open={project !== null}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete “{project?.title}”?</AlertDialogTitle>
          <AlertDialogDescription>
            The project and its tasks go away for everyone it is shared with. The tasks server keeps them in its trash for 30 days, then
            removes them for good.
          </AlertDialogDescription>
          {error && (
            <p className="text-destructive-foreground text-sm" role="alert">
              {error}
            </p>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="ghost" />}>Keep it</AlertDialogClose>
          <Button loading={busy} onClick={confirm} variant="destructive">
            Delete project
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
