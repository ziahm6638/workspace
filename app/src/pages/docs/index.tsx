// The Docs section: a list of documents at /docs and one open document at /docs/<id>.

import { lazy, Suspense, useEffect, useState } from "react";
import { Spinner } from "@/components/ui/spinner";
import type { PageProps } from "@/pages/page";
import { DocList } from "./list";

// The editor and the merging engine are large, so they load when a document is opened.
const DocEditor = lazy(() => import("./editor").then((m) => ({ default: m.DocEditor })));

const idFromPath = () => {
  const [, section, id] = location.pathname.split("/");
  return section === "docs" && id && /^[\w-]{10,40}$/.test(id) ? id : null;
};

export default function Docs({ user }: PageProps) {
  const [open, setOpen] = useState(idFromPath);

  useEffect(() => {
    const look = () => setOpen(idFromPath());
    // The app's own menu changes the address without telling anyone, so look again after any click.
    const later = () => setTimeout(look, 0);
    addEventListener("popstate", look);
    document.addEventListener("click", later);
    return () => {
      removeEventListener("popstate", look);
      document.removeEventListener("click", later);
    };
  }, []);

  const go = (id: string | null) => {
    history.pushState(null, "", id ? `/docs/${id}` : "/docs");
    setOpen(id);
  };

  if (!open) return <DocList onOpen={go} user={user} />;
  return (
    <Suspense
      fallback={
        <div className="flex h-full min-h-40 items-center justify-center text-muted-foreground">
          <Spinner />
        </div>
      }
    >
      <DocEditor id={open} key={open} onBack={() => go(null)} onOpen={go} user={user} />
    </Suspense>
  );
}
