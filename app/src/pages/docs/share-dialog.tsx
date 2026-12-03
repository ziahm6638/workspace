// Who a document is shared with. Only its owner sees this.

import { type FormEvent, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { api, message, type Share } from "./api";

type Access = "view" | "edit";
const labels: Record<Access, string> = { view: "Can view", edit: "Can edit" };
const choices = (["view", "edit"] as const).map((value) => ({ value, label: labels[value] }));

function AccessSelect(props: { value: Access; onChange: (value: Access) => void; label: string; className?: string; disabled?: boolean }) {
  return (
    <Select disabled={props.disabled} items={choices} onValueChange={(v) => props.onChange(v as Access)} value={props.value}>
      <SelectTrigger aria-label={props.label} className={props.className}>
        <SelectValue />
      </SelectTrigger>
      <SelectPopup>
        {choices.map((c) => (
          <SelectItem key={c.value} value={c.value}>
            {c.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

export function ShareDialog(props: { id: string; title: string; onClose: () => void; onChanged?: () => void }) {
  const { id, onChanged } = props;
  const [shares, setShares] = useState<Share[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [handle, setHandle] = useState("");
  const [access, setAccess] = useState<Access>("edit");
  const [found, setFound] = useState<{ handle: string; name: string }[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .get(id)
      .then((doc) => setShares(doc.shares))
      .catch((e) => setFailed(message(e)));
  }, [id]);

  // Suggest people as the handle is typed.
  const typed = handle.trim().toLowerCase();
  useEffect(() => {
    if (!typed) return setFound([]);
    const stop = new AbortController();
    const timer = setTimeout(() => {
      api
        .people(typed, stop.signal)
        .then((res) => setFound(res.people))
        .catch(() => {});
    }, 150);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [typed]);

  const change = async (key: string, work: () => Promise<{ shares: Share[] }>) => {
    setBusy(key);
    setError(null);
    try {
      setShares((await work()).shares);
      onChanged?.();
      return true;
    } catch (e) {
      setError(message(e));
      return false;
    } finally {
      setBusy(null);
    }
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (typed && (await change("add", () => api.share(id, typed, access)))) setHandle("");
  };
  const suggestions = found.filter((p) => p.handle !== typed && !shares?.some((s) => s.handle === p.handle));

  return (
    <Dialog onOpenChange={(open) => !open && props.onClose()} open>
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Share “{props.title}”</DialogTitle>
          <DialogDescription>Enter the handle of someone on this server. They find it under Shared with me.</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-5">
          <div className="flex flex-col gap-2">
            <form className="flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={submit}>
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <Label htmlFor="docs-share-handle">Handle</Label>
                <Input
                  aria-invalid={error ? true : undefined}
                  autoCapitalize="none"
                  autoComplete="off"
                  autoFocus
                  id="docs-share-handle"
                  onChange={(e) => setHandle(e.target.value)}
                  placeholder="handle"
                  spellCheck={false}
                  value={handle}
                />
              </div>
              <AccessSelect className="sm:w-32" label="Rights" onChange={setAccess} value={access} />
              <Button disabled={!typed} loading={busy === "add"} type="submit">
                Share
              </Button>
            </form>
            {suggestions.length > 0 && (
              <ul aria-label="People found" className="flex flex-wrap gap-1.5">
                {suggestions.map((p) => (
                  <li key={p.handle}>
                    <Button onClick={() => setHandle(p.handle)} size="xs" variant="outline">
                      {p.name} <span className="text-muted-foreground">{p.handle}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {error && (
              <p className="text-destructive-foreground text-sm" role="alert">
                {error}
              </p>
            )}
          </div>

          <div>
            <h3 className="mb-1 font-medium text-sm">People with access</h3>
            {failed ? (
              <p className="text-destructive-foreground text-sm" role="alert">
                {failed}
              </p>
            ) : !shares ? (
              <Skeleton className="h-9" />
            ) : shares.length === 0 ? (
              <p className="text-muted-foreground text-sm">Only you.</p>
            ) : (
              <ul className="divide-y">
                {shares.map((s) => (
                  <li className="flex items-center gap-2 py-1.5" key={s.handle}>
                    <span className="min-w-0 flex-1 truncate">
                      {s.name} <span className="text-muted-foreground text-xs">{s.handle}</span>
                    </span>
                    <AccessSelect
                      className="w-28 shrink-0"
                      disabled={busy === s.handle}
                      label={`Rights of ${s.name}`}
                      onChange={(role) => change(s.handle, () => api.share(id, s.handle, role))}
                      value={s.role}
                    />
                    <Button
                      aria-label={`Remove ${s.name}`}
                      loading={busy === `remove ${s.handle}`}
                      onClick={() => change(`remove ${s.handle}`, () => api.unshare(id, s.handle))}
                      size="xs"
                      variant="destructive-outline"
                    >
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
