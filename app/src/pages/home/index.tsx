import { RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { PageProps } from "@/pages/page";

interface ServiceStatus {
  id: string;
  name: string;
  job: string;
  configured: boolean;
  up: boolean;
  version: string | null;
  detail: string;
}

interface BackendIdentity {
  id: string;
  identity: string | null;
  detail: string;
}

export default function Home({ user }: PageProps) {
  const [services, setServices] = useState<ServiceStatus[] | null>(null);
  const [identities, setIdentities] = useState<BackendIdentity[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(true);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/services");
      if (!res.ok) throw new Error(String(res.status));
      setServices((await res.json()).services);
      setFailed(false);
    } catch {
      setFailed(true);
    }
    setBusy(false);
  }, []);

  // Asks each backend who it thinks this user is. The first time, this also creates the account there.
  const identify = useCallback(async () => {
    try {
      const res = await fetch("/api/me/backends");
      if (res.ok) setIdentities((await res.json()).backends);
    } catch {}
  }, []);

  useEffect(() => {
    load();
    identify();
    const timer = setInterval(load, 30_000);
    return () => clearInterval(timer);
  }, [load, identify]);

  const down = services?.filter((s) => s.configured && !s.up).length ?? 0;
  const unset = services?.filter((s) => !s.configured).length ?? 0;
  const summary = !services
    ? "Checking the backend servers."
    : down > 0
      ? `${down} of ${services.length} backend servers did not answer.`
      : unset === services.length
        ? "No backend servers are configured. Set MAIL_URL, FILES_URL, CHAT_URL and TASKS_URL on the app server."
        : unset > 0
          ? `Every configured backend server is up. ${unset} have no address set.`
          : "Every backend server is up.";

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 py-8 sm:px-6 sm:py-12">
      <div>
        <h1 className="font-semibold text-xl tracking-tight">Hello, {user.name.split(/\s+/)[0]}</h1>
        <p aria-live="polite" className="mt-1 text-muted-foreground">
          {summary}
        </p>
      </div>

      <section aria-labelledby="servers-heading">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="font-medium" id="servers-heading">
            Backend servers
          </h2>
          <Button
            loading={busy && services !== null}
            onClick={() => {
              load();
              identify();
            }}
            size="sm"
            variant="outline"
          >
            <RefreshCwIcon />
            Check again
          </Button>
        </div>

        {failed && (
          <p className="mb-2 text-destructive-foreground text-sm" role="alert">
            The app server did not answer. {services ? "This list may be out of date." : ""}
          </p>
        )}

        <ul className="divide-y rounded-xl border bg-card">
          {services
            ? services.map((s) => {
                const who = s.up ? identities?.find((i) => i.id === s.id) : undefined;
                return (
                  <li className="flex items-center gap-3 px-4 py-3" key={s.id}>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{s.name}</div>
                      <div className="truncate text-muted-foreground text-xs">
                        {s.job}
                        {s.version && ` · ${s.version}`}
                      </div>
                      {who && (
                        <div className="mt-0.5 truncate text-xs">
                          {who.identity ? (
                            <>
                              <span className="text-muted-foreground">Signed in as </span>
                              {who.identity}
                            </>
                          ) : (
                            <span className="text-destructive-foreground">Not signed in · {who.detail}</span>
                          )}
                        </div>
                      )}
                    </div>
                    {!s.configured ? (
                      <Badge variant="outline">Not configured</Badge>
                    ) : s.up ? (
                      <Badge variant="success">Up</Badge>
                    ) : (
                      <Badge variant="error">Down · {s.detail}</Badge>
                    )}
                  </li>
                );
              })
            : !failed &&
              [0, 1, 2, 3].map((i) => (
                <li className="flex items-center gap-3 px-4 py-3" key={i}>
                  <div className="flex-1 space-y-1.5">
                    <Skeleton className="h-4 w-24" />
                    <Skeleton className="h-3 w-40" />
                  </div>
                  <Skeleton className="h-5 w-10" />
                </li>
              ))}
        </ul>
      </section>
    </div>
  );
}
