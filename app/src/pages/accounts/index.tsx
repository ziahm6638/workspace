// Settings: your profile, how you sign in, and for the owner and admins the people on this server.
// Shown at /settings, with the tab in the address: /settings/security, /settings/people, /settings/servers.

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { authClient } from "@/lib/auth-client";
import { cn } from "@/lib/utils";
import type { PageProps } from "@/pages/page";
import { call, type Me } from "./api";
import { People } from "./people";
import { Profile } from "./profile";
import { Security } from "./security";
import { Servers } from "./servers";

const tabs = [
  { id: "profile", label: "Profile" },
  { id: "security", label: "Security" },
  { id: "people", label: "People" },
  { id: "servers", label: "Servers" },
] as const;
type TabId = (typeof tabs)[number]["id"];

const tabFromPath = (): TabId => {
  const part = location.pathname.split("/")[2];
  return tabs.find((tab) => tab.id === part)?.id ?? "profile";
};

export default function Settings(_props: PageProps) {
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>(tabFromPath);

  const load = useCallback(async () => {
    try {
      setMe(await call<Me>("GET", "/me"));
      setError(null);
    } catch (problem) {
      setError((problem as Error).message);
    }
  }, []);
  useEffect(() => {
    load();
    const onPop = () => setTab(tabFromPath());
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, [load]);

  // The shell shows the name from the session, so a change here has to reach it too.
  const { refetch } = authClient.useSession();
  const reload = () => {
    load();
    refetch();
  };
  const open = (next: TabId) => {
    history.pushState(null, "", next === "profile" ? "/settings" : `/settings/${next}`);
    setTab(next);
  };

  // People and Servers are for the owner and admins.
  const shown = tabs.filter((t) => (t.id !== "people" && t.id !== "servers") || me?.canSeePeople);
  const current = shown.some((t) => t.id === tab) ? tab : "profile";

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col px-4 py-6 sm:px-6 sm:py-8">
      <h1 className="font-semibold text-xl tracking-tight">Settings</h1>
      <div aria-label="Settings sections" className="mt-4 flex gap-1 border-b" role="tablist">
        {shown.map((t) => (
          <button
            aria-selected={current === t.id}
            className={cn(
              "-mb-px cursor-pointer rounded-t-md border-b-2 px-3 py-2 font-medium text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
              current === t.id ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
            key={t.id}
            onClick={() => open(t.id)}
            role="tab"
            type="button"
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="mt-8" role="tabpanel">
        {error && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4">
            <p className="flex-1 text-destructive-foreground text-sm" role="alert">
              {error}
            </p>
            <Button onClick={load} size="sm" variant="outline">
              Try again
            </Button>
          </div>
        )}
        {!me && !error && (
          <div className="flex flex-col gap-3">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
          </div>
        )}
        {me && current === "profile" && <Profile me={me} reload={reload} />}
        {me && current === "security" && <Security me={me} reload={reload} />}
        {me && current === "people" && <People me={me} />}
        {me && current === "servers" && <Servers />}
      </div>
    </div>
  );
}
