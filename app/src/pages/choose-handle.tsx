import { type FormEvent, useEffect, useId, useState } from "react";
import { HandleField } from "@/components/sign-in";
import { Button } from "@/components/ui/button";

/** Shown once to an account that was created before handles existed. */
export function ChooseHandle({ product, onDone, onSignOut }: { product: string; onDone: () => void; onSignOut: () => void }) {
  const id = useId();
  const [handle, setHandle] = useState("");
  const [mailDomain, setMailDomain] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/setup")
      .then((res) => res.json())
      .then((body) => setMailDomain(body.mailDomain))
      .catch(() => {});
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/me/handle", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ handle }),
      });
      if (res.ok) return onDone();
      setError((await res.json().catch(() => null))?.error ?? "That did not work. Try again.");
    } catch {
      setError("The app server did not answer. Try again.");
    }
    setBusy(false);
  };

  return (
    <div className="flex h-dvh w-full flex-col overflow-y-auto bg-background px-6 py-10 text-foreground">
      <div className="m-auto flex w-full max-w-[340px] flex-col items-center">
        <span className="flex size-10 items-center justify-center rounded-xl bg-primary font-semibold text-lg text-primary-foreground shadow-xs/5">
          {product.slice(0, 1)}
        </span>
        <h1 className="mt-6 text-balance text-center font-semibold text-xl tracking-tight">Choose your handle</h1>
        <p className="mt-1.5 text-balance text-center text-muted-foreground text-sm">
          {product} now signs you in to mail, chat, files and tasks under one name. Pick yours to continue.
        </p>
        <form className="mt-8 flex w-full flex-col gap-4" noValidate onSubmit={submit}>
          <HandleField id={`${id}-handle`} mailDomain={mailDomain} onChange={setHandle} value={handle} />
          {error && (
            <p className="text-destructive-foreground text-xs" role="alert">
              {error}
            </p>
          )}
          <Button className="mt-2 w-full" disabled={!handle} loading={busy} type="submit">
            Save handle
          </Button>
        </form>
        <button
          className="mt-8 cursor-pointer rounded-sm text-muted-foreground text-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onSignOut}
          type="button"
        >
          Sign out
        </button>
      </div>
    </div>
  );
}
