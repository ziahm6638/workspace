import {
  CalendarIcon,
  CheckSquareIcon,
  FileTextIcon,
  FolderIcon,
  HouseIcon,
  type LucideIcon,
  MailIcon,
  MessageSquareIcon,
  MoonIcon,
  SettingsIcon,
  SunIcon,
  VideoIcon,
} from "lucide-react";
import { type ComponentType, type LazyExoticComponent, lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import { InsetShell } from "@/components/inset-shell";
import { SignIn, type SignInMode, type SignInResult } from "@/components/sign-in";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { authClient } from "@/lib/auth-client";
import { ChooseHandle } from "@/pages/choose-handle";
import type { PageProps } from "@/pages/page";

const PRODUCT = "Workspace";

interface Section {
  id: string;
  label: string;
  icon: LucideIcon;
  page: LazyExoticComponent<ComponentType<PageProps>>;
}

// The sections of the app. Each page is the default export of src/pages/<id>/index.tsx,
// shown at /<id>. A new feature adds its folder and one line here.
const sections: Section[] = [
  { id: "home", label: "Home", icon: HouseIcon, page: lazy(() => import("@/pages/home")) },
  { id: "mail", label: "Mail", icon: MailIcon, page: lazy(() => import("@/pages/mail")) },
  { id: "calendar", label: "Calendar", icon: CalendarIcon, page: lazy(() => import("@/pages/calendar")) },
  { id: "files", label: "Files", icon: FolderIcon, page: lazy(() => import("@/pages/files")) },
  { id: "chat", label: "Chat", icon: MessageSquareIcon, page: lazy(() => import("@/pages/chat")) },
  { id: "tasks", label: "Tasks", icon: CheckSquareIcon, page: lazy(() => import("@/pages/tasks")) },
  { id: "docs", label: "Docs", icon: FileTextIcon, page: lazy(() => import("@/pages/docs")) },
  { id: "meet", label: "Meet", icon: VideoIcon, page: lazy(() => import("@/pages/meet")) },
  { id: "settings", label: "Settings", icon: SettingsIcon, page: lazy(() => import("@/pages/accounts")) },
];

// Pages for people who are not signed in yet: /reset-password and /invite, and the steps around sign-in.
const ResetPassword = lazy(() => import("@/pages/accounts/screens").then((m) => ({ default: m.ResetPassword })));
const AcceptInvite = lazy(() => import("@/pages/accounts/screens").then((m) => ({ default: m.AcceptInvite })));
const ForgotPassword = lazy(() => import("@/pages/accounts/screens").then((m) => ({ default: m.ForgotPassword })));
const TwoFactorCode = lazy(() => import("@/pages/accounts/screens").then((m) => ({ default: m.TwoFactorCode })));

function Bare({ children }: { children: ReactNode }) {
  return (
    <div className="relative">
      <div className="absolute top-3 right-3">
        <ThemeToggle />
      </div>
      <Suspense fallback={<div className="h-dvh bg-background" />}>{children}</Suspense>
    </div>
  );
}

// A meeting link. It is the one page that also opens for someone who is not signed in.
const JoinMeeting = lazy(() => import("@/pages/meet/join"));

const sectionFromPath = () => {
  const id = location.pathname.split("/")[1] || "home";
  return sections.some((s) => s.id === id) ? id : "home";
};

function useSection() {
  const [id, setId] = useState(sectionFromPath);
  useEffect(() => {
    const onPop = () => setId(sectionFromPath());
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);
  const go = (next: string) => {
    history.pushState(null, "", next === "home" ? "/" : `/${next}`);
    setId(next);
  };
  return [id, go] as const;
}

function ThemeToggle() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  const toggle = () => {
    const next = !dark;
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.setItem("theme", next ? "dark" : "light");
    } catch {}
    setDark(next);
  };
  return (
    <Button aria-label={dark ? "Switch to light mode" : "Switch to dark mode"} onClick={toggle} size="icon-sm" variant="ghost">
      {dark ? <SunIcon /> : <MoonIcon />}
    </Button>
  );
}

function Loading() {
  return (
    <div className="flex h-full min-h-40 items-center justify-center text-muted-foreground">
      <Spinner />
    </div>
  );
}

type SignInStep = "form" | "forgot" | "code";

// `step` lives in App: this page is taken down and put back whenever the session is read again.
function SignInPage({ step, setStep }: { step: SignInStep; setStep: (step: SignInStep) => void }) {
  const [setup, setSetup] = useState<{ signupAllowed: boolean; firstRun: boolean; mailDomain?: string; email?: boolean } | null>(null);
  const [mode, setMode] = useState<SignInMode>("sign-in");

  useEffect(() => {
    fetch("/api/setup")
      .then((res) => res.json())
      .then((body) => {
        setSetup(body);
        if (body.firstRun) setMode("sign-up");
      })
      .catch(() => setSetup({ signupAllowed: false, firstRun: false }));
  }, []);

  const submit = async (values: { name: string; handle: string; email: string; password: string }): Promise<SignInResult> => {
    if (!values.email || !values.password || (mode === "sign-up" && !(values.name && values.handle))) {
      return { ok: false, error: "Fill in every field." };
    }
    const { data, error } =
      mode === "sign-up"
        ? await authClient.signUp.email(values)
        : await authClient.signIn.email({ email: values.email, password: values.password });
    // An account with two-factor on is asked for its code before it is signed in.
    if (data && "twoFactorRedirect" in data && data.twoFactorRedirect) setStep("code");
    if (!error) return { ok: true };
    if (error.status === 429) return { ok: false, error: "Too many tries. Wait a minute and try again." };
    return { ok: false, error: error.message || "That did not work. Try again." };
  };

  if (!setup) return <div className="h-dvh bg-background" />;
  if (step === "forgot") {
    return (
      <Bare>
        <ForgotPassword emailConfigured={setup.email === true} onBack={() => setStep("form")} />
      </Bare>
    );
  }
  if (step === "code") {
    return (
      <Bare>
        <TwoFactorCode onBack={() => setStep("form")} />
      </Bare>
    );
  }

  const note =
    mode === "sign-in"
      ? "Use the account you have on this server."
      : setup.firstRun
        ? "This server has no accounts yet. The first one becomes its owner."
        : "This server accepts new accounts.";

  return (
    <div className="relative">
      <div className="absolute top-3 right-3">
        <ThemeToggle />
      </div>
      <SignIn
        mailDomain={setup.mailDomain}
        mode={mode}
        note={note}
        onForgot={() => setStep("forgot")}
        onSubmit={submit}
        onSwitchMode={setup.signupAllowed ? () => setMode(mode === "sign-in" ? "sign-up" : "sign-in") : undefined}
        product={PRODUCT}
      />
    </div>
  );
}

export function App() {
  const session = authClient.useSession();
  const [active, go] = useSection();
  const [signInStep, setSignInStep] = useState<SignInStep>("form");

  if (session.isPending) return <div className="h-dvh bg-background" />;
  if (location.pathname === "/reset-password") {
    return (
      <Bare>
        <ResetPassword />
      </Bare>
    );
  }
  if (location.pathname === "/invite") {
    return (
      <Bare>
        <AcceptInvite product={PRODUCT} signedInAs={session.data?.user.name} />
      </Bare>
    );
  }
  if (location.pathname.startsWith("/join/")) {
    const account = session.data?.user;
    return (
      <Suspense fallback={<Loading />}>
        <JoinMeeting user={account?.handle ? { name: account.name } : null} />
      </Suspense>
    );
  }
  if (!session.data) return <SignInPage setStep={setSignInStep} step={signInStep} />;

  const { name, email, handle } = session.data.user;
  // Accounts made before handles existed choose one before anything else.
  if (!handle) {
    return (
      <div className="relative">
        <div className="absolute top-3 right-3">
          <ThemeToggle />
        </div>
        <ChooseHandle onDone={() => session.refetch()} onSignOut={() => authClient.signOut()} product={PRODUCT} />
      </div>
    );
  }
  const initials = name
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  const section = sections.find((s) => s.id === active) ?? sections[0]!;

  return (
    <InsetShell
      actions={<ThemeToggle />}
      active={active}
      brand={PRODUCT}
      nav={sections}
      onNavigate={go}
      onSignOut={() => authClient.signOut()}
      user={{ name, email, initials }}
    >
      <Suspense fallback={<Loading />}>
        <section.page user={{ name, email, handle }} />
      </Suspense>
    </InsetShell>
  );
}
