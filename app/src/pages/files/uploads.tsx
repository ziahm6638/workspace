// Sends files to the app server in pieces and shows how far each one is.
// A file of any size goes up as a row of small requests, so nothing large is
// held in memory on the way and one failed piece does not cost the whole file.

import { CheckIcon, RotateCwIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { ApiError, formatSize } from "./api";

export interface Upload {
  id: number;
  name: string;
  size: number;
  sent: number;
  state: "waiting" | "sending" | "done" | "failed";
  error?: string;
}

interface Job {
  id: number;
  file: File;
  root: string;
  path: string;
  request?: XMLHttpRequest;
  stopped?: boolean;
}

const AT_ONCE = 2;
let nextId = 1;

function request(method: string, url: string, headers: Record<string, string>, body: Blob | string, job: Job, onSent?: (bytes: number) => void) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    job.request = xhr;
    xhr.open(method, url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.responseType = "json";
    if (onSent) xhr.upload.onprogress = (e) => onSent(e.loaded);
    xhr.onload = () => {
      const answer = (xhr.response ?? {}) as Record<string, unknown>;
      if (xhr.status >= 200 && xhr.status < 300) resolve(answer);
      else reject(new ApiError(typeof answer.error === "string" ? answer.error : `That did not work (HTTP ${xhr.status}).`, xhr.status));
    };
    xhr.onerror = () => reject(new ApiError("The connection dropped.", 0));
    xhr.onabort = () => reject(new ApiError("Stopped.", 0));
    xhr.send(body);
  });
}

async function send(job: Job, change: (patch: Partial<Upload>) => void) {
  const { file } = job;
  const started = await request(
    "POST",
    "/api/files/upload",
    { "content-type": "application/json" },
    JSON.stringify({ root: job.root, path: job.path, name: file.name, size: file.size, modified: file.lastModified }),
    job,
  );
  // The server picks another name when this one is taken.
  if (typeof started.name === "string") change({ name: started.name });
  const piece = Number(started.chunkSize) || 8 * 1024 * 1024;
  let offset = 0;
  while (offset < file.size) {
    if (job.stopped) throw new ApiError("Stopped.", 0);
    const from = offset;
    const answer = await request(
      "PATCH",
      `/api/files/upload?offset=${from}`,
      { "content-type": "application/octet-stream", "x-upload-ticket": String(started.ticket) },
      file.slice(from, from + piece),
      job,
      (bytes) => change({ sent: Math.min(file.size, from + bytes) }),
    );
    offset = Number(answer.offset);
    if (!(offset > from)) throw new ApiError("The upload lost its place.", 0);
    change({ sent: offset });
  }
}

/** A queue of uploads. `onArrived` runs each time a file has landed in a folder. */
export function useUploads(onArrived: (root: string, path: string) => void) {
  const [uploads, setUploads] = useState<Upload[]>([]);
  const jobs = useRef(new Map<number, Job>());
  const waiting = useRef<number[]>([]);
  const running = useRef(0);
  const arrived = useRef(onArrived);
  arrived.current = onArrived;

  const change = useCallback((id: number, patch: Partial<Upload>) => setUploads((list) => list.map((u) => (u.id === id ? { ...u, ...patch } : u))), []);

  const pump = useCallback(() => {
    while (running.current < AT_ONCE) {
      const id = waiting.current.shift();
      if (id === undefined) return;
      const job = jobs.current.get(id);
      if (!job || job.stopped) continue;
      running.current++;
      change(id, { state: "sending", sent: 0, error: undefined });
      send(job, (patch) => change(id, patch))
        .then(() => {
          change(id, { state: "done", sent: job.file.size });
          arrived.current(job.root, job.path);
        })
        .catch((error: unknown) => {
          if (!job.stopped) change(id, { state: "failed", error: error instanceof Error ? error.message : "That did not work." });
        })
        .finally(() => {
          running.current--;
          pump();
        });
    }
  }, [change]);

  const add = useCallback(
    (files: File[], root: string, path: string) => {
      const added = files.map((file) => {
        const job: Job = { id: nextId++, file, root, path };
        jobs.current.set(job.id, job);
        waiting.current.push(job.id);
        return { id: job.id, name: file.name, size: file.size, sent: 0, state: "waiting" as const };
      });
      setUploads((list) => [...list, ...added]);
      pump();
    },
    [pump],
  );

  /** Stops one that is waiting or on its way, or takes a finished one off the list. */
  const remove = useCallback((id: number) => {
    const job = jobs.current.get(id);
    if (job) {
      job.stopped = true;
      job.request?.abort();
      jobs.current.delete(id);
    }
    setUploads((list) => list.filter((u) => u.id !== id));
  }, []);

  const retry = useCallback(
    (id: number) => {
      if (!jobs.current.has(id)) return;
      waiting.current.push(id);
      change(id, { state: "waiting", sent: 0, error: undefined });
      pump();
    },
    [change, pump],
  );

  const clearFinished = useCallback(() => {
    setUploads((list) =>
      list.filter((u) => {
        if (u.state === "done" || u.state === "failed") jobs.current.delete(u.id);
        return u.state === "waiting" || u.state === "sending";
      }),
    );
  }, []);

  const busy = uploads.some((u) => u.state === "waiting" || u.state === "sending");
  // Leaving the page would cut the uploads off, so the browser asks first.
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [busy]);
  // Going to another section of the app stops them.
  useEffect(() => {
    const all = jobs.current;
    return () => {
      for (const job of all.values()) {
        job.stopped = true;
        job.request?.abort();
      }
    };
  }, []);

  return { uploads, add, remove, retry, clearFinished, busy };
}

export function UploadPanel({ uploads, remove, retry, clearFinished, busy }: ReturnType<typeof useUploads>) {
  if (uploads.length === 0) return null;
  const done = uploads.filter((u) => u.state === "done").length;
  const failed = uploads.filter((u) => u.state === "failed").length;
  const title = busy ? `Uploading ${done + 1} of ${uploads.length}` : failed ? `${failed} of ${uploads.length} did not upload` : `${done} uploaded`;
  return (
    <section aria-label="Uploads" className="flex max-h-80 w-full max-w-sm flex-col overflow-hidden rounded-xl border bg-popover shadow-lg/10">
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b ps-3.5 pe-1.5">
        <h2 aria-live="polite" className="truncate font-medium">
          {title}
        </h2>
        {!busy && (
          <Button onClick={clearFinished} size="xs" variant="ghost">
            Close
          </Button>
        )}
      </div>
      <ul className="min-h-0 flex-1 divide-y overflow-y-auto">
        {uploads.map((u) => (
          <li className="flex items-center gap-2 py-2 ps-3.5 pe-1.5" key={u.id}>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-3">
                <span className="truncate" title={u.name}>
                  {u.name}
                </span>
                <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                  {u.state === "sending" && u.size > 0 ? `${Math.floor((u.sent / u.size) * 100)}%` : u.state === "waiting" ? "Waiting" : formatSize(u.size)}
                </span>
              </div>
              {u.state === "sending" && <Progress aria-label={`Progress of ${u.name}`} className="mt-1.5" value={u.size > 0 ? (u.sent / u.size) * 100 : 100} />}
              {u.state === "failed" && <p className="mt-0.5 truncate text-destructive-foreground text-xs">{u.error}</p>}
            </div>
            {u.state === "done" ? (
              <span className="flex size-7 shrink-0 items-center justify-center text-success-foreground">
                <CheckIcon aria-label="Uploaded" className="size-4" />
              </span>
            ) : (
              <>
                {u.state === "failed" && (
                  <Button aria-label={`Try ${u.name} again`} onClick={() => retry(u.id)} size="icon-sm" variant="ghost">
                    <RotateCwIcon />
                  </Button>
                )}
                <Button aria-label={u.state === "failed" ? `Remove ${u.name}` : `Stop ${u.name}`} onClick={() => remove(u.id)} size="icon-sm" variant="ghost">
                  <XIcon />
                </Button>
              </>
            )}
          </li>
        ))}
      </ul>
      <p className="shrink-0 border-t bg-muted/40 px-3.5 py-1.5 text-muted-foreground text-xs">No size limit here. Files go up in 8 MB pieces.</p>
    </section>
  );
}
