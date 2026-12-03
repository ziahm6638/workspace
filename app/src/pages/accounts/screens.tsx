// The pages around sign-in that nobody is signed in for: asking for a reset link,
// choosing a new password, accepting an invitation and entering a two-factor code.
// The frame and the forgot-password flow are adapted from the devl "Forgot Password"
// screen (https://devl.dev/screens/forgot-password, MIT), wired to the server.

import { ArrowLeftIcon, KeyRoundIcon, MailCheckIcon, ShieldCheckIcon, UserPlusIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useState } from "react";
import { HandleField } from "@/components/sign-in";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { authClient } from "@/lib/auth-client";
import { call } from "./api";

const linkClass =
  "cursor-pointer rounded-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring";
const TOO_MANY = "Too many tries. Wait a minute and try again.";
const home = () => location.assign("/");

function Frame({ icon, title, note, children, footer }: { icon: ReactNode; title: string; note: ReactNode; children?: ReactNode; footer?: ReactNode }) {
  return (
    <div className="flex h-dvh w-full flex-col overflow-y-auto bg-background px-6 py-10 text-foreground">
      <div className="m-auto flex w-full max-w-[340px] flex-col items-center">
        <span className="flex size-10 items-center justify-center rounded-xl border bg-card shadow-xs/5 [&>svg]:size-5">{icon}</span>
        <h1 className="mt-6 text-balance text-center font-semibold text-xl tracking-tight">{title}</h1>
        <p className="mt-1.5 text-balance text-center text-muted-foreground text-sm">{note}</p>
        {children && <div className="mt-8 flex w-full flex-col gap-4">{children}</div>}
        {footer && <p className="mt-8 text-center text-muted-foreground text-sm">{footer}</p>}
      </div>
    </div>
  );
}

function Problem({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <p className="text-pretty text-destructive-foreground text-xs" role="alert">
      {children}
    </p>
  );
}

const BackToSignIn = ({ onBack }: { onBack: () => void }) => (
  <Button className="w-full" onClick={onBack} type="button" variant="outline">
    <ArrowLeftIcon />
    Back to sign in
  </Button>
);

/** Asks for a reset link. The answer is the same whether or not the address has an account. */
export function ForgotPassword({ emailConfigured, onBack }: { emailConfigured: boolean; onBack: () => void }) {
  const id = useId();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  if (!emailConfigured) {
    return (
      <Frame
        icon={<KeyRoundIcon />}
        note="This server is not set up to send email, so it cannot send you a reset link. Ask its owner or an admin: they can make a reset link for you in Settings, under People."
        title="Forgot your password?"
      >
        <BackToSignIn onBack={onBack} />
      </Frame>
    );
  }
  if (sent) {
    return (
      <Frame
        icon={<MailCheckIcon />}
        note={
          <>
            If <span className="font-medium text-foreground">{email.trim()}</span> has an account here, a reset link is on its way. It works once, for 30 minutes.
          </>
        }
        title="Check your email"
      >
        <BackToSignIn onBack={onBack} />
        <p className="text-center text-muted-foreground text-sm">
          Nothing arrived?{" "}
          <button className={linkClass} onClick={() => setSent(false)} type="button">
            Try again
          </button>
        </p>
      </Frame>
    );
  }

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setError("Enter the email address of your account.");
    setBusy(true);
    setError(null);
    const res = await authClient.requestPasswordReset({ email: email.trim() });
    setBusy(false);
    if (res.error) return setError(res.error.status === 429 ? "Too many tries. Wait a few minutes and try again." : "That did not work. Try again.");
    setSent(true);
  };

  return (
    <Frame
      footer={
        <>
          Remembered it?{" "}
          <button className={linkClass} onClick={onBack} type="button">
            Sign in
          </button>
        </>
      }
      icon={<KeyRoundIcon />}
      note="Enter the email address of your account and we send a link to choose a new password."
      title="Forgot your password?"
    >
      <form className="flex w-full flex-col gap-4" noValidate onSubmit={send}>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-email`}>Email</Label>
          <Input autoComplete="email" autoFocus id={`${id}-email`} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" type="email" value={email} />
          <Problem>{error}</Problem>
        </div>
        <Button className="mt-2 w-full" loading={busy} type="submit">
          Send reset link
        </Button>
      </form>
    </Frame>
  );
}

// The secret of a reset or invitation link is the part after "#".
const linkToken = () => location.hash.slice(1);

/** /reset-password#token, from a reset email or from a link an admin made. */
export function ResetPassword() {
  const id = useId();
  const [token] = useState(linkToken);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<"form" | "done" | "gone">(token ? "form" : "gone");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (password.length < 10) return setError("Use at least 10 characters.");
    setBusy(true);
    setError(null);
    const res = await authClient.resetPassword({ newPassword: password, token });
    setBusy(false);
    if (!res.error) return setState("done");
    if (res.error.code === "INVALID_TOKEN") return setState("gone");
    setError(res.error.status === 429 ? TOO_MANY : res.error.message || "That did not work. Try again.");
  };

  if (state === "gone") {
    return (
      <Frame icon={<KeyRoundIcon />} note="It was used already, or it has run out. Ask for a new one from the sign-in page." title="This reset link does not work">
        <Button className="w-full" onClick={home} type="button" variant="outline">
          <ArrowLeftIcon />
          Go to sign in
        </Button>
      </Frame>
    );
  }
  if (state === "done") {
    return (
      <Frame icon={<ShieldCheckIcon />} note="Every device that was signed in to your account has been signed out. Sign in with the new password." title="Password changed">
        <Button className="w-full" onClick={home} type="button">
          Sign in
        </Button>
      </Frame>
    );
  }
  return (
    <Frame icon={<KeyRoundIcon />} note="It replaces the old one, and signs out every device that is signed in to your account." title="Choose a new password">
      <form className="flex w-full flex-col gap-4" noValidate onSubmit={submit}>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-password`}>New password</Label>
          <Input autoComplete="new-password" autoFocus id={`${id}-password`} onChange={(e) => setPassword(e.target.value)} type="password" value={password} />
          {error ? <Problem>{error}</Problem> : <p className="text-muted-foreground text-xs">At least 10 characters.</p>}
        </div>
        <Button className="mt-2 w-full" loading={busy} type="submit">
          Change password
        </Button>
      </form>
    </Frame>
  );
}

interface InviteInfo {
  email: string | null;
  invitedBy: string | null;
  expiresAt: number;
  mailDomain: string;
}

/** /invite#token. Creates the invited person's account and signs them in. */
export function AcceptInvite({ product, signedInAs }: { product: string; signedInAs?: string }) {
  const id = useId();
  const [token] = useState(linkToken);
  const [invite, setInvite] = useState<InviteInfo | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (signedInAs) return;
    call<InviteInfo>("POST", "/invite/lookup", { token })
      .then(setInvite)
      .catch((problem: Error) => setGone(problem.message));
  }, [token, signedInAs]);

  if (signedInAs) {
    return (
      <Frame icon={<UserPlusIcon />} note={`You are signed in as ${signedInAs}. An invitation makes a new account, so sign out first if it is for you.`} title="You already have an account">
        <Button className="w-full" onClick={() => authClient.signOut()} type="button">
          Sign out and continue
        </Button>
        <Button className="w-full" onClick={home} type="button" variant="outline">
          Go to {product}
        </Button>
      </Frame>
    );
  }
  if (gone) {
    return (
      <Frame icon={<UserPlusIcon />} note={gone} title="This invitation does not work">
        <Button className="w-full" onClick={home} type="button" variant="outline">
          <ArrowLeftIcon />
          Go to sign in
        </Button>
      </Frame>
    );
  }
  if (!invite) {
    return (
      <div className="flex h-dvh items-center justify-center bg-background text-muted-foreground">
        <Spinner />
      </div>
    );
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!name.trim() || !handle || !password || !(invite.email || email.trim())) return setError("Fill in every field.");
    if (password.length < 10) return setError("Use at least 10 characters for the password.");
    setBusy(true);
    setError(null);
    try {
      await call("POST", "/invite/accept", { token, name: name.trim(), handle, password, email: invite.email ? undefined : email.trim() });
      home();
    } catch (problem) {
      setError((problem as Error).message);
      setBusy(false);
    }
  };

  return (
    <Frame
      icon={<UserPlusIcon />}
      note={invite.invitedBy ? `${invite.invitedBy} invited you. Choose your name and a password to create your account.` : "You were invited. Choose your name and a password to create your account."}
      title={`Join ${product}`}
    >
      <form className="flex w-full flex-col gap-4" noValidate onSubmit={submit}>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-name`}>Name</Label>
          <Input autoComplete="name" autoFocus id={`${id}-name`} onChange={(e) => setName(e.target.value)} value={name} />
        </div>
        <HandleField id={`${id}-handle`} mailDomain={invite.mailDomain} onChange={setHandle} value={handle} />
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-email`}>Email</Label>
          {invite.email ? (
            <Input disabled id={`${id}-email`} readOnly type="email" value={invite.email} />
          ) : (
            <Input autoComplete="email" id={`${id}-email`} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" type="email" value={email} />
          )}
          <p className="text-muted-foreground text-xs">You sign in with it{invite.email ? ". It is the address that was invited." : "."}</p>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-password`}>Password</Label>
          <Input autoComplete="new-password" id={`${id}-password`} onChange={(e) => setPassword(e.target.value)} type="password" value={password} />
          <p className="text-muted-foreground text-xs">At least 10 characters.</p>
        </div>
        <Problem>{error}</Problem>
        <Button className="mt-2 w-full" loading={busy} type="submit">
          Create account
        </Button>
      </form>
    </Frame>
  );
}

/** The second step of sign-in for an account with two-factor on. */
export function TwoFactorCode({ onBack }: { onBack: () => void }) {
  const id = useId();
  const [recovery, setRecovery] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const value = code.trim();
    if (busy || !value) return;
    setBusy(true);
    setError(null);
    const res = recovery
      ? await authClient.twoFactor.verifyBackupCode({ code: value })
      : await authClient.twoFactor.verifyTotp({ code: value.replace(/\s/g, "") });
    if (!res.error) return; // signed in: the app shows itself
    setBusy(false);
    const { code: reason, status, message } = res.error;
    if (status === 429 || reason === "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE" || reason === "ACCOUNT_TEMPORARILY_LOCKED") setError(TOO_MANY);
    else if (reason === "INVALID_TWO_FACTOR_COOKIE") setError("That took too long. Go back and sign in again.");
    else if (reason === "INVALID_CODE" || reason === "INVALID_BACKUP_CODE") setError(recovery ? "That recovery code is not right, or it was used before." : "That code is not right. Use the one your app shows now.");
    else setError(message || "That did not work. Try again.");
  };

  return (
    <Frame
      footer={
        <button className={linkClass} onClick={onBack} type="button">
          Back to sign in
        </button>
      }
      icon={<ShieldCheckIcon />}
      note={recovery ? "Enter one of the recovery codes you saved. Each works once." : "Enter the 6-digit code from your authenticator app."}
      title="Two-factor code"
    >
      <form className="flex w-full flex-col gap-4" noValidate onSubmit={submit}>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-code`}>{recovery ? "Recovery code" : "Code"}</Label>
          <Input
            autoComplete="one-time-code"
            autoFocus
            className="font-mono"
            id={`${id}-code`}
            inputMode={recovery ? "text" : "numeric"}
            key={recovery ? "recovery" : "code"}
            onChange={(e) => {
              setCode(e.target.value);
              setError(null);
            }}
            value={code}
          />
          <Problem>{error}</Problem>
        </div>
        <Button className="mt-2 w-full" disabled={!code.trim()} loading={busy} type="submit">
          Sign in
        </Button>
        <p className="text-center text-muted-foreground text-sm">
          <button
            className={linkClass}
            onClick={() => {
              setRecovery(!recovery);
              setCode("");
              setError(null);
            }}
            type="button"
          >
            {recovery ? "Use a code from your app" : "Use a recovery code"}
          </button>
        </p>
      </form>
    </Frame>
  );
}
