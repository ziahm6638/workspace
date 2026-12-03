// Password, two-factor codes and sessions. Adapted from the devl "Security Settings"
// and "Two-step Setup" pieces (https://devl.dev/screens/security-settings,
// https://devl.dev/blocks/two-step-setup, MIT): passkeys and the demo data are
// removed, the QR code is a real one, and every action calls the server.

import { DownloadIcon, LogOutIcon, MonitorIcon, SmartphoneIcon } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useId, useMemo, useState } from "react";
import { encode } from "uqr";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { authClient } from "@/lib/auth-client";
import { ago, authError, call, type Me, type Session } from "./api";
import { Card, Collapse, CopyLine, Problem, Row, SectionHeader, useCopy } from "./parts";

function PasswordCard({ onChanged }: { onChanged: () => void }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (next.length < 10) return setError("Use at least 10 characters.");
    setBusy(true);
    setError(null);
    const res = await authClient.changePassword({ currentPassword: current, newPassword: next, revokeOtherSessions: true });
    setBusy(false);
    if (res.error) return setError(res.error.status === 429 ? "Too many tries. Wait a minute and try again." : authError(res.error));
    setCurrent("");
    setNext("");
    setOpen(false);
    setDone(true);
    onChanged();
  };

  return (
    <Card>
      <Row detail={done ? "Changed just now. Your other devices were signed out." : "Changing it signs out your other devices."} title="Password">
        <Button
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
            setError(null);
          }}
          size="sm"
          variant="outline"
        >
          {open ? "Cancel" : "Change"}
        </Button>
      </Row>
      <Collapse open={open}>
        <form className="flex max-w-sm flex-col gap-3" noValidate onSubmit={submit}>
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-current`}>Current password</Label>
            <Input autoComplete="current-password" id={`${id}-current`} onChange={(e) => setCurrent(e.target.value)} type="password" value={current} />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-new`}>New password</Label>
            <Input autoComplete="new-password" id={`${id}-new`} onChange={(e) => setNext(e.target.value)} type="password" value={next} />
            <p className="text-muted-foreground text-xs">At least 10 characters.</p>
          </div>
          <Problem>{error}</Problem>
          <div>
            <Button disabled={!current || !next} loading={busy} type="submit">
              Change password
            </Button>
          </div>
        </form>
      </Collapse>
    </Card>
  );
}

/** A QR code as one SVG path. The dark squares follow the text colour, on a white tile so phones can read it in dark mode. */
function QrCode({ text, label }: { text: string; label: string }) {
  const { size, path } = useMemo(() => {
    const { size, data } = encode(text, { ecc: "M", border: 2 });
    let d = "";
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (data[y]?.[x]) d += `M${x} ${y}h1v1h-1z`;
    return { size, path: d };
  }, [text]);
  return (
    <svg aria-label={label} className="size-44 shrink-0 rounded-lg border bg-white" role="img" shapeRendering="crispEdges" viewBox={`0 0 ${size} ${size}`}>
      <path d={path} fill="#000" />
    </svg>
  );
}

function RecoveryCodes({ codes }: { codes: string[] }) {
  const [copied, copy] = useCopy();
  const download = () => {
    const url = URL.createObjectURL(new Blob([`Workspace recovery codes\n\n${codes.join("\n")}\n`], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "workspace-recovery-codes.txt";
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="flex flex-col gap-3">
      <p className="text-pretty text-sm">
        Save these recovery codes. Each one signs you in once when you do not have your authenticator. They are not shown again.
      </p>
      <ol className="grid max-w-xs grid-cols-2 gap-x-6 gap-y-1.5 font-mono text-sm">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ol>
      <div className="flex gap-2">
        <Button onClick={() => copy(codes.join("\n"))} size="sm" variant="outline">
          {copied ? "Copied" : "Copy"}
        </Button>
        <Button onClick={download} size="sm" variant="ghost">
          <DownloadIcon /> Download
        </Button>
      </div>
    </div>
  );
}

type TwoFactorStep =
  | { at: "closed" }
  | { at: "password"; goal: "on" | "off" | "codes" }
  | { at: "scan"; uri: string; codes: string[] }
  | { at: "codes"; codes: string[] };

function TwoFactorCard({ on, onChanged }: { on: boolean; onChanged: () => void }) {
  const id = useId();
  const [step, setStep] = useState<TwoFactorStep>({ at: "closed" });
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = (next: TwoFactorStep) => {
    setStep(next);
    setPassword("");
    setCode("");
    setError(null);
  };
  const run = async <T,>(work: () => Promise<{ data: T | null; error: { message?: string; status?: number } | null }>) => {
    if (busy) return null;
    setBusy(true);
    setError(null);
    const res = await work();
    setBusy(false);
    if (res.error) {
      setError(res.error.status === 429 ? "Too many tries. Wait a minute and try again." : authError(res.error));
      return null;
    }
    return res.data;
  };

  const confirmPassword = async (event: FormEvent) => {
    event.preventDefault();
    if (step.at !== "password") return;
    if (step.goal === "on") {
      const data = await run(() => authClient.twoFactor.enable({ password }));
      const made = data as { totpURI?: string; backupCodes?: string[] } | null;
      if (made?.totpURI) go({ at: "scan", uri: made.totpURI, codes: made.backupCodes ?? [] });
    } else if (step.goal === "off") {
      if (await run(() => authClient.twoFactor.disable({ password }))) {
        go({ at: "closed" });
        onChanged();
      }
    } else {
      const data = await run(() => authClient.twoFactor.generateBackupCodes({ password }));
      if (data?.backupCodes) go({ at: "codes", codes: data.backupCodes });
    }
  };

  const confirmCode = async (event: FormEvent) => {
    event.preventDefault();
    if (step.at !== "scan") return;
    if (await run(() => authClient.twoFactor.verifyTotp({ code: code.replace(/\s/g, "") }))) {
      go({ at: "codes", codes: step.codes });
      onChanged();
    }
  };

  const key = step.at === "scan" ? (new URL(step.uri).searchParams.get("secret") ?? "") : "";
  const goalText = { on: "Continue", off: "Turn off", codes: "Make new codes" };

  return (
    <Card>
      <Row
        detail={on ? "On. Signing in asks for a code from your authenticator app." : "Off. Turn it on to be asked for a code from an authenticator app at sign-in."}
        title={
          <span className="flex items-center gap-2">
            Authenticator app {on && <Badge variant="success">On</Badge>}
          </span>
        }
      >
        {step.at !== "closed" ? (
          <Button onClick={() => go({ at: "closed" })} size="sm" variant="outline">
            {step.at === "codes" ? "Done" : "Cancel"}
          </Button>
        ) : on ? (
          <>
            <Button onClick={() => go({ at: "password", goal: "codes" })} size="sm" variant="ghost">
              New recovery codes
            </Button>
            <Button onClick={() => go({ at: "password", goal: "off" })} size="sm" variant="outline">
              Turn off
            </Button>
          </>
        ) : (
          <Button onClick={() => go({ at: "password", goal: "on" })} size="sm" variant="outline">
            Turn on
          </Button>
        )}
      </Row>
      <Collapse open={step.at !== "closed"}>
        {step.at === "password" && (
          <form className="flex max-w-sm flex-col gap-3" noValidate onSubmit={confirmPassword}>
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${id}-password`}>Your password</Label>
              <Input autoComplete="current-password" autoFocus id={`${id}-password`} onChange={(e) => setPassword(e.target.value)} type="password" value={password} />
              {step.goal === "codes" && <p className="text-muted-foreground text-xs">Your current recovery codes stop working.</p>}
            </div>
            <Problem>{error}</Problem>
            <div>
              <Button disabled={!password} loading={busy} type="submit" variant={step.goal === "off" ? "destructive" : "default"}>
                {goalText[step.goal]}
              </Button>
            </div>
          </form>
        )}
        {step.at === "scan" && (
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
            <QrCode label="QR code for your authenticator app" text={step.uri} />
            <form className="flex min-w-0 flex-1 flex-col gap-3" noValidate onSubmit={confirmCode}>
              <p className="text-pretty text-sm">Scan the code with your authenticator app, or type this key into it:</p>
              <CopyLine label="Copy the setup key" value={key} />
              <div className="flex max-w-56 flex-col gap-2">
                <Label htmlFor={`${id}-code`}>The 6-digit code it shows</Label>
                <Input
                  autoComplete="one-time-code"
                  autoFocus
                  className="font-mono"
                  id={`${id}-code`}
                  inputMode="numeric"
                  maxLength={7}
                  onChange={(e) => setCode(e.target.value)}
                  value={code}
                />
              </div>
              <Problem>{error}</Problem>
              <div>
                <Button disabled={code.replace(/\s/g, "").length < 6} loading={busy} type="submit">
                  Turn on
                </Button>
              </div>
            </form>
          </div>
        )}
        {step.at === "codes" && <RecoveryCodes codes={step.codes} />}
      </Collapse>
    </Card>
  );
}

function SessionsCard({ refresh }: { refresh: number }) {
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setSessions((await call<{ sessions: Session[] }>("GET", "/sessions")).sessions);
      setError(null);
    } catch (problem) {
      setError((problem as Error).message);
    }
  }, []);
  // `refresh` is bumped by the parent to ask for a reload.
  useEffect(() => {
    load();
  }, [load, refresh]);

  const act = async (key: string, work: () => Promise<unknown>, leave = false) => {
    setBusy(key);
    try {
      await work();
      if (leave) return location.assign("/");
      await load();
    } catch (problem) {
      setError((problem as Error).message);
    }
    setBusy(null);
  };
  const others = sessions?.filter((s) => !s.current).length ?? 0;

  return (
    <>
      <SectionHeader
        action={
          <Button disabled={!others} loading={busy === "others"} onClick={() => act("others", () => call("POST", "/sessions/sign-out-others"))} size="sm" variant="outline">
            Sign out other devices
          </Button>
        }
        description="Where your account is signed in."
        title="Sessions"
      />
      <Card>
        {!sessions && !error && (
          <div className="flex flex-col gap-3 p-4">
            <Skeleton className="h-9" />
            <Skeleton className="h-9" />
          </div>
        )}
        {error && (
          <div className="flex flex-wrap items-center gap-3 p-4">
            <Problem className="flex-1">{error}</Problem>
            <Button onClick={load} size="sm" variant="outline">
              Try again
            </Button>
          </div>
        )}
        {sessions && (
          <ul aria-label="Sessions">
            {sessions.map((s) => {
              const Icon = /iPhone|Android|iPad/.test(s.device) ? SmartphoneIcon : MonitorIcon;
              return (
                <li className="flex items-center gap-3 border-t px-4 py-3 first:border-t-0" key={s.id}>
                  <Icon className="size-4 shrink-0 text-muted-foreground" />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-medium text-sm">{s.device}</span>
                      {s.current && (
                        <Badge className="shrink-0" variant="success">
                          This device
                        </Badge>
                      )}
                    </span>
                    <span className="truncate text-muted-foreground text-xs">
                      {s.current ? "Active now" : `Last used ${ago(s.lastUsedAt).toLowerCase()}`}
                      {s.address && ` · ${s.address}`}
                    </span>
                  </div>
                  {!s.current && (
                    <Button aria-label={`Sign out ${s.device}`} loading={busy === s.id} onClick={() => act(s.id, () => call("DELETE", `/sessions/${s.id}`))} size="sm" variant="ghost">
                      <LogOutIcon className="sm:hidden" />
                      <span className="hidden sm:inline">Sign out</span>
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      <Card>
        <Row detail="Signs out every device, this one included. You sign in again with your password." title="Sign out everywhere">
          <Button loading={busy === "all"} onClick={() => act("all", () => call("POST", "/sessions/sign-out-all"), true)} size="sm" variant="destructive-outline">
            Sign out everywhere
          </Button>
        </Row>
      </Card>
    </>
  );
}

export function Security({ me, reload }: { me: Me; reload: () => void }) {
  const [refresh, setRefresh] = useState(0);
  const changed = () => {
    setRefresh((n) => n + 1);
    reload();
  };
  return (
    <div className="flex flex-col gap-10">
      <section>
        <SectionHeader description="How you prove it is you." title="Sign-in" />
        <PasswordCard onChanged={changed} />
        <TwoFactorCard on={me.user.twoFactor} onChanged={changed} />
      </section>
      <section>
        <SessionsCard refresh={refresh} />
      </section>
    </div>
  );
}
