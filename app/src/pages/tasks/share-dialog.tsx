import { type FormEvent, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorText, type Members, type Project } from "./api";

type Level = "read" | "write";
const levels = [
  { label: "Can read", value: "read" },
  { label: "Can edit", value: "write" },
];

function LevelSelect({ value, onChange, label, disabled }: { value: Level; onChange: (level: Level) => void; label: string; disabled?: boolean }) {
  return (
    <Select disabled={disabled} items={levels} onValueChange={(next) => onChange(next as Level)} value={value}>
      <SelectTrigger aria-label={label} className="w-28 shrink-0" size="sm">
        <SelectValue />
      </SelectTrigger>
      <SelectPopup>
        {levels.map((level) => (
          <SelectItem key={level.value} value={level.value}>
            {level.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** Who a project is shared with, and a field to share it with someone else by handle. */
export function ShareDialog({ project, onClose }: { project: Project | null; onClose: () => void }) {
  const [members, setMembers] = useState<Members | null>(null);
  const [handle, setHandle] = useState("");
  const [level, setLevel] = useState<Level>("write");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = project?.id;

  const load = useCallback(async () => {
    if (!id) return;
    try {
      setMembers(await api.members(id));
    } catch (e) {
      setError(errorText(e));
    }
  }, [id]);

  useEffect(() => {
    setMembers(null);
    setHandle("");
    setError(null);
    load();
  }, [load]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await load();
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };

  const add = (event: FormEvent) => {
    event.preventDefault();
    const who = handle.trim().replace(/^@/, "").toLowerCase();
    if (!who || !id) return;
    run(async () => {
      await api.share(id, who, level);
      setHandle("");
    });
  };

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open={project !== null}>
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Share “{project?.title}”</DialogTitle>
          <DialogDescription>People you add see this project in their own list.</DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-4">
          {members?.canShare !== false && (
            <form className="flex flex-wrap items-center gap-2" onSubmit={add}>
              <Input
                aria-label="Handle of the person to share with"
                autoCapitalize="none"
                autoComplete="off"
                className="min-w-40 flex-1"
                onChange={(e) => setHandle(e.target.value)}
                placeholder="Their handle"
                spellCheck={false}
                value={handle}
              />
              <LevelSelect label="What they can do" onChange={setLevel} value={level} />
              <Button disabled={!handle.trim()} loading={busy} type="submit">
                Share
              </Button>
            </form>
          )}
          {error && (
            <p className="text-destructive-foreground text-sm" role="alert">
              {error}
            </p>
          )}

          {!members && !error && (
            <div aria-busy className="space-y-2">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          )}
          {members && (
            <ul className="divide-y rounded-lg border">
              {members.owner && (
                <li className="flex items-center gap-3 px-3 py-2">
                  <span className="min-w-0 flex-1 truncate text-sm">
                    {members.owner.name} <span className="text-muted-foreground">@{members.owner.handle}</span>
                  </span>
                  <span className="text-muted-foreground text-sm">Owner</span>
                </li>
              )}
              {members.members.map((member) => (
                <li className="flex flex-wrap items-center gap-2 px-3 py-2" key={member.handle}>
                  <span className="min-w-0 flex-1 truncate text-sm">
                    {member.name} <span className="text-muted-foreground">@{member.handle}</span>
                  </span>
                  {members.canShare && id ? (
                    <>
                      <LevelSelect
                        disabled={busy}
                        label={`What ${member.handle} can do`}
                        onChange={(next) => run(() => api.share(id, member.handle, next))}
                        value={member.permission === "read" ? "read" : "write"}
                      />
                      <Button disabled={busy} onClick={() => run(() => api.unshare(id, member.handle))} size="sm" variant="ghost">
                        Remove
                      </Button>
                    </>
                  ) : (
                    <span className="text-muted-foreground text-sm">{member.permission === "read" ? "Can read" : "Can edit"}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {members && members.members.length === 0 && (
            <p className="text-muted-foreground text-sm">Not shared with anyone yet. Enter someone’s handle to share it.</p>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
