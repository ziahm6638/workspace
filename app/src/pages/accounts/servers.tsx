// The servers behind the app, for the owner and admins: whether each one answers,
// and the account each one knows the person looking as.

import { RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, Problem, SectionHeader } from "./parts";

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

export function Servers() {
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

  // One real call to each backend, answering with the account it has for this person.
  const identify = useCallback(async () => {
    try {
      const res = await fetch("/api/me/backends");
      if (res.ok) setIdentities((await res.json()).backends);
    } catch {}
  }, []);

  useEffect(() => {
    load();
    identify();
    const timer = setInterval(() => document.visibilityState === "visible" && load(), 30_000);
    return () => clearInterval(timer);
  }, [load, identify]);

  const servers = services?.filter((s) => s.id !== "email") ?? [];
  const down = servers.filter((s) => s.configured && !s.up).length;
  const unset = servers.filter((s) => !s.configured).length;
  const summary = !services
    ? "Checking the servers."
    : down > 0
      ? `${down} of ${servers.length} servers did not answer.`
      : unset > 0
        ? `Every server that is set up answers. ${unset} ${unset === 1 ? "has" : "have"} no address set.`
        : "Every server answers.";

  return (
    <section aria-labelledby="servers-heading">
      <SectionHeader
        action={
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
        }
        description={<span aria-live="polite">{summary}</span>}
        title="Servers"
      />
      <span className="sr-only" id="servers-heading">
        Servers
      </span>
      {failed && <Problem className="mt-3">The app server did not answer. {services ? "This list may be out of date." : ""}</Problem>}
      <Card>
        <ul className="divide-y">
          {services
            ? services.map((s) => {
                const who = s.up ? identities?.find((i) => i.id === s.id) : undefined;
                return (
                  <li className="flex items-center gap-3 px-4 py-3" key={s.id}>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium text-sm">{s.name}</div>
                      <div className="truncate text-muted-foreground text-xs">
                        {s.job}
                        {s.version && ` · ${s.version}`}
                      </div>
                      {who && (
                        <div className="mt-0.5 truncate text-xs">
                          {who.identity ? (
                            <>
                              <span className="text-muted-foreground">You are signed in as </span>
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
                    ) : s.id === "email" ? (
                      <Badge variant="success">Set up</Badge>
                    ) : s.up ? (
                      <Badge variant="success">Up</Badge>
                    ) : (
                      <Badge variant="error">Down · {s.detail}</Badge>
                    )}
                  </li>
                );
              })
            : !failed &&
              [0, 1, 2, 3, 4].map((i) => (
                <li className="flex items-center gap-3 px-4 py-3" key={i}>
                  <div className="flex-1 space-y-1.5">
                    <Skeleton className="h-4 w-24" />
                    <Skeleton className="h-3 w-40" />
                  </div>
                  <Skeleton className="h-5 w-10" />
                </li>
              ))}
        </ul>
      </Card>
      <p className="mt-3 text-muted-foreground text-xs">Addresses and secrets for these are set on the app server, in its environment.</p>
    </section>
  );
}
