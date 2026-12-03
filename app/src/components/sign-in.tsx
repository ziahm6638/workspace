// Adapted from the devl "Sign In" screen (https://devl.dev/screens/sign-in, MIT).
// Passkey and SSO are removed until the server supports them, and the same form
// creates an account, with its handle, when sign-up is allowed.

import { CheckIcon, EyeIcon, EyeOffIcon } from "lucide-react";
import { motion, useAnimationControls, useReducedMotion } from "motion/react";
import { type FormEvent, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

export type SignInResult = { ok: true } | { ok: false; error: string };
export type SignInMode = "sign-in" | "sign-up";

export interface SignInProps {
  product: string;
  mode: SignInMode;
  /** Shown under the heading. */
  note: string;
  /** New accounts get the mailbox handle@mailDomain. */
  mailDomain?: string;
  onSubmit: (values: { name: string; handle: string; email: string; password: string }) => Promise<SignInResult>;
  /** Called by the link under the form. Leave it out to hide the link. */
  onSwitchMode?: () => void;
  /** Called by "Forgot password?" beside the password field. Leave it out to hide the link. */
  onForgot?: () => void;
  className?: string;
}

/** The handle input, shared with the page that asks older accounts for one. */
export function HandleField(props: { id: string; value: string; onChange: (value: string) => void; mailDomain?: string; disabled?: boolean }) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={props.id}>Handle</Label>
      <Input
        aria-describedby={`${props.id}-hint`}
        autoCapitalize="none"
        autoComplete="username"
        disabled={props.disabled}
        id={props.id}
        maxLength={30}
        onChange={(event) => props.onChange(event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
        spellCheck={false}
        type="text"
        value={props.value}
      />
      <p className="text-muted-foreground text-xs" id={`${props.id}-hint`}>
        Your name in mail, chat, files and tasks
        {props.mailDomain && `, and your address: ${props.value || "handle"}@${props.mailDomain}`}. It cannot be changed
        later.
      </p>
    </div>
  );
}

export function SignIn({ product, mode, note, mailDomain, onSubmit, onSwitchMode, onForgot, className }: SignInProps) {
  const id = useId();
  const reduce = useReducedMotion();
  const shake = useAnimationControls();
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const creating = mode === "sign-up";

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || done) return;
    setError(null);
    setBusy(true);
    const result = await onSubmit({ name: name.trim(), handle, email: email.trim(), password });
    setBusy(false);
    if (result.ok) {
      setDone(true);
      return;
    }
    setError(result.error);
    if (!reduce) await shake.start({ x: [0, -6, 6, -4, 4, 0], transition: { duration: 0.36 } });
  };

  return (
    <div className={cn("flex h-dvh w-full flex-col overflow-y-auto bg-background px-6 py-10 text-foreground", className)}>
      <div className="m-auto flex w-full max-w-[340px] flex-col items-center">
        <span className="flex size-10 items-center justify-center rounded-xl bg-primary font-semibold text-lg text-primary-foreground shadow-xs/5">
          {product.slice(0, 1)}
        </span>
        <h1 className="mt-6 text-balance text-center font-semibold text-xl tracking-tight">
          {creating ? `Create your ${product} account` : `Sign in to ${product}`}
        </h1>
        <p className="mt-1.5 text-balance text-center text-muted-foreground text-sm">{note}</p>

        <form className="mt-8 flex w-full flex-col gap-4" noValidate onSubmit={submit}>
          {creating && (
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${id}-name`}>Name</Label>
              <Input
                autoComplete="name"
                disabled={done}
                id={`${id}-name`}
                onChange={(event) => setName(event.target.value)}
                type="text"
                value={name}
              />
            </div>
          )}
          {creating && (
            <HandleField disabled={done} id={`${id}-handle`} mailDomain={mailDomain} onChange={setHandle} value={handle} />
          )}
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${id}-email`}>Email</Label>
            <Input
              autoComplete="email"
              disabled={done}
              id={`${id}-email`}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
              type="email"
              value={email}
            />
          </div>
          <motion.div animate={shake} className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor={`${id}-password`}>Password</Label>
              {onForgot && !creating && (
                <button
                  className="cursor-pointer rounded-sm text-muted-foreground text-xs underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={onForgot}
                  type="button"
                >
                  Forgot password?
                </button>
              )}
            </div>
            <InputGroup>
              <InputGroupInput
                aria-describedby={error ? `${id}-error` : creating ? `${id}-hint` : undefined}
                aria-invalid={error ? true : undefined}
                autoComplete={creating ? "new-password" : "current-password"}
                disabled={done}
                id={`${id}-password`}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setError(null);
                }}
                type={reveal ? "text" : "password"}
                value={password}
              />
              <InputGroupAddon align="inline-end">
                <button
                  aria-label={reveal ? "Hide password" : "Show password"}
                  className="flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => setReveal((value) => !value)}
                  type="button"
                >
                  {reveal ? <EyeOffIcon className="size-4" /> : <EyeIcon className="size-4" />}
                </button>
              </InputGroupAddon>
            </InputGroup>
            {creating && !error && (
              <p className="text-muted-foreground text-xs" id={`${id}-hint`}>
                At least 10 characters.
              </p>
            )}
            {error && (
              <p className="text-destructive-foreground text-xs" id={`${id}-error`} role="alert">
                {error}
              </p>
            )}
          </motion.div>
          <Button className={cn("mt-2 w-full", done && "pointer-events-none")} loading={busy} type="submit">
            {done ? (
              <motion.span animate={{ opacity: 1, scale: 1 }} className="flex items-center gap-2" initial={reduce ? false : { opacity: 0, scale: 0.9 }}>
                <CheckIcon />
                Signed in
              </motion.span>
            ) : creating ? (
              "Create account"
            ) : (
              "Sign in"
            )}
          </Button>
        </form>

        {onSwitchMode && (
          <p className="mt-8 text-center text-muted-foreground text-sm">
            {creating ? "Already have an account?" : "Don’t have an account?"}{" "}
            <button
              className="cursor-pointer rounded-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              onClick={onSwitchMode}
              type="button"
            >
              {creating ? "Sign in" : "Sign up"}
            </button>
          </p>
        )}
      </div>
    </div>
  );
}
