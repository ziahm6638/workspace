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
  PenSquareIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  SunIcon,
  UserIcon,
  VideoIcon,
} from "lucide-react";
import { type ComponentType, type LazyExoticComponent, lazy, type ReactNode, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PaletteCommand } from "@/components/command-palette";
import { InsetShell } from "@/components/inset-shell";
import { Kbd } from "@/components/ui/kbd";
import { navigate } from "@/lib/nav";
import type { SignInMode, SignInResult } from "@/components/sign-in";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { authClient } from "@/lib/auth-client";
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

// Only someone who is signed out sees the sign-in form, and it brings the animation library with it.
const SignIn = lazy(() => import("@/components/sign-in").then((m) => ({ default: m.SignIn })));
const ChooseHandle = lazy(() => import("@/pages/choose-handle").then((m) => ({ default: m.ChooseHandle })));

// The palette is only needed once someone opens it.
const CommandPalette = lazy(() => import("@/components/command-palette").then((m) => ({ default: m.CommandPalette })));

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

/**
 * The numbers beside Mail and Chat. Asked for when the app opens, when its tab comes back
 * into view, when the section changes and once a minute, but never more than once in ten
 * seconds. A page that knows a number sooner says so itself (setBadge in lib/nav.ts).
 */
function useBadges(enabled: boolean, section: string) {
  const [badges, setBadges] = useState<{ mail?: number; chat?: number }>({});
  const asked = useRef(0);
  const load = useCallback(async () => {
    if (document.visibilityState !== "visible" || Date.now() - asked.current < 10_000) return;
    asked.current = Date.now();
    try {
      const res = await fetch("/api/home/badges");
      if (!res.ok) return;
      const body = (await res.json()) as { mail: number | null; chat: number | null };
      setBadges((now) => ({ mail: body.mail ?? now.mail, chat: body.chat ?? now.chat }));
    } catch {}
  }, []);
  useEffect(() => {
    if (!enabled) return;
    const told = (event: Event) => setBadges((now) => ({ ...now, ...(event as CustomEvent<{ mail?: number; chat?: number }>).detail }));
    const timer = setInterval(load, 60_000);
    addEventListener("focus", load);
    document.addEventListener("visibilitychange", load);
    addEventListener("workspace:badge", told);
    return () => {
      clearInterval(timer);
      removeEventListener("focus", load);
      document.removeEventListener("visibilitychange", load);
      removeEventListener("workspace:badge", told);
    };
  }, [enabled, load]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change of section is a reason to look again.
  useEffect(() => {
    if (enabled) load();
  }, [enabled, load, section]);
  return badges;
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
      <Suspense fallback={<div className="h-dvh bg-background" />}>
        <SignIn
          mailDomain={setup.mailDomain}
          mode={mode}
          note={note}
          onForgot={() => setStep("forgot")}
          onSubmit={submit}
          onSwitchMode={setup.signupAllowed ? () => setMode(mode === "sign-in" ? "sign-up" : "sign-in") : undefined}
          product={PRODUCT}
        />
      </Suspense>
    </div>
  );
}

export function App() {
  const session = authClient.useSession();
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
        <Suspense fallback={<div className="h-dvh bg-background" />}>
          <ChooseHandle onDone={() => session.refetch()} onSignOut={() => authClient.signOut()} product={PRODUCT} />
        </Suspense>
      </div>
    );
  }
  return <Shell user={{ name, email, handle }} />;
}

function Shell({ user }: { user: PageProps["user"] }) {
  const [active, go] = useSection();
  const [palette, setPalette] = useState(false);
  const [paletteUsed, setPaletteUsed] = useState(false);
  const badges = useBadges(true, active);
  const section = sections.find((s) => s.id === active) ?? sections[0]!;

  useEffect(() => {
    document.title = section.id === "home" ? PRODUCT : `${section.label} · ${PRODUCT}`;
  }, [section]);

  const openPalette = useCallback(() => {
    setPaletteUsed(true);
    setPalette(true);
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteUsed(true);
        setPalette((open) => !open);
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  const commands = useMemo<PaletteCommand[]>(() => {
    const make = [
      { id: "compose", label: "Compose mail", icon: <PenSquareIcon />, keywords: ["write", "email", "new message", "send"], run: () => navigate("/mail?compose=1") },
      { id: "new-event", label: "New event", icon: <PlusIcon />, keywords: ["calendar", "appointment", "schedule"], run: () => navigate("/calendar?new=1") },
      { id: "new-task", label: "New task", icon: <PlusIcon />, keywords: ["todo", "to-do", "add"], run: () => navigate("/tasks?new=1") },
      {
        id: "new-doc",
        label: "New document",
        icon: <PlusIcon />,
        keywords: ["docs", "write", "page", "note"],
        run: async () => {
          // Made here so the editor opens straight away. If that fails, the list page says why.
          try {
            const res = await fetch("/api/docs", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
            if (!res.ok) throw new Error(String(res.status));
            navigate(`/docs/${((await res.json()) as { id: string }).id}`);
          } catch {
            navigate("/docs");
          }
        },
      },
      { id: "new-meeting", label: "New meeting", icon: <PlusIcon />, keywords: ["meet", "call", "video", "start"], run: () => navigate("/meet?new=1") },
      { id: "new-contact", label: "Contacts", icon: <UserIcon />, keywords: ["people", "address book"], run: () => navigate("/calendar?contacts=1") },
    ];
    const jump = sections.map((s) => ({
      id: `go-${s.id}`,
      label: `Go to ${s.label}`,
      icon: <s.icon />,
      keywords: [s.id],
      run: () => navigate(s.id === "home" ? "/" : `/${s.id}`),
    }));
    return [...make, ...jump];
  }, []);

  const icons = useMemo(
    () => ({
      mail: <MailIcon />,
      calendar: <CalendarIcon />,
      contacts: <UserIcon />,
      files: <FolderIcon />,
      tasks: <CheckSquareIcon />,
      chat: <MessageSquareIcon />,
      docs: <FileTextIcon />,
      meet: <VideoIcon />,
    }),
    [],
  );

  const initials = user.name
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  const nav = sections.map((s) => ({ ...s, badge: s.id === "mail" ? badges.mail : s.id === "chat" ? badges.chat : undefined }));

  return (
    <>
      <InsetShell
        actions={
          <>
            <Button aria-keyshortcuts={mac ? "Meta+K" : "Control+K"} className="text-muted-foreground max-sm:hidden" onClick={openPalette} size="sm" variant="outline">
              <SearchIcon />
              Search
              <Kbd className="ms-1">{mac ? "⌘K" : "Ctrl K"}</Kbd>
            </Button>
            <Button aria-label="Search" className="sm:hidden" onClick={openPalette} size="icon-sm" variant="ghost">
              <SearchIcon />
            </Button>
            <ThemeToggle />
          </>
        }
        active={active}
        brand={PRODUCT}
        nav={nav}
        onNavigate={go}
        onSignOut={() => authClient.signOut()}
        user={{ name: user.name, email: user.email, initials }}
      >
        <Suspense fallback={<Loading />}>
          <section.page user={user} />
        </Suspense>
      </InsetShell>
      {paletteUsed && (
        <Suspense fallback={null}>
          <CommandPalette commands={commands} icons={icons} onClose={() => setPalette(false)} onOpenResult={navigate} open={palette} />
        </Suspense>
      )}
    </>
  );
}
