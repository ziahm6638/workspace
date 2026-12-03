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
  SunIcon,
  VideoIcon,
} from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { InsetShell } from "@/components/inset-shell";
import { SignIn, type SignInMode, type SignInResult } from "@/components/sign-in";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { authClient } from "@/lib/auth-client";
import { ChooseHandle } from "@/pages/choose-handle";
import { Home } from "@/pages/home";
import { NotConnected } from "@/pages/not-connected";
import { SampleNote } from "@/pages/sample-note";

const Drive = lazy(() => import("@/components/drive").then((m) => ({ default: m.Drive })));
const CalendarWeek = lazy(() => import("@/components/calendar-week").then((m) => ({ default: m.CalendarWeek })));

const PRODUCT = "Workspace";

interface Section {
  id: string;
  label: string;
  icon: LucideIcon;
  /** What an unconnected section will show once it is wired up. */
  pending?: string;
}

const sections: Section[] = [
  { id: "home", label: "Home", icon: HouseIcon },
  { id: "mail", label: "Mail", icon: MailIcon, pending: "Your mailbox on the Stalwart server will appear here." },
  { id: "calendar", label: "Calendar", icon: CalendarIcon },
  { id: "files", label: "Files", icon: FolderIcon },
  { id: "chat", label: "Chat", icon: MessageSquareIcon, pending: "Your Matrix rooms on the Tuwunel server will appear here." },
  { id: "tasks", label: "Tasks", icon: CheckSquareIcon, pending: "Your projects and tasks from Vikunja will appear here." },
  { id: "docs", label: "Docs", icon: FileTextIcon, pending: "Shared documents need the hub server, which is not written yet." },
  { id: "meet", label: "Meet", icon: VideoIcon, pending: "Meetings need a LiveKit server, which is not wired in yet." },
];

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

function SignInPage() {
  const [setup, setSetup] = useState<{ signupAllowed: boolean; firstRun: boolean; mailDomain?: string } | null>(null);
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
    const { error } =
      mode === "sign-up"
        ? await authClient.signUp.email(values)
        : await authClient.signIn.email({ email: values.email, password: values.password });
    if (!error) return { ok: true };
    return { ok: false, error: error.message || "That did not work. Try again." };
  };

  if (!setup) return <div className="h-dvh bg-background" />;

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
        onSubmit={submit}
        onSwitchMode={setup.signupAllowed ? () => setMode(mode === "sign-in" ? "sign-up" : "sign-in") : undefined}
        product={PRODUCT}
      />
    </div>
  );
}

const fill = "h-auto min-h-0 flex-1";

export function App() {
  const session = authClient.useSession();
  const [active, go] = useSection();

  if (session.isPending) return <div className="h-dvh bg-background" />;
  if (!session.data) return <SignInPage />;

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
        {active === "home" ? (
          <Home name={name} />
        ) : active === "files" ? (
          <div className="flex h-full flex-col">
            <SampleNote>These are sample files. Your OpenCloud files will replace them once this page is connected.</SampleNote>
            <Drive className={fill} workspace="Sample files" />
          </div>
        ) : active === "calendar" ? (
          <div className="flex h-full flex-col">
            <SampleNote>These are sample events. Your Stalwart calendars will replace them once this page is connected.</SampleNote>
            <CalendarWeek className={fill} />
          </div>
        ) : (
          <NotConnected icon={section.icon} label={section.label} pending={section.pending ?? ""} />
        )}
      </Suspense>
    </InsetShell>
  );
}
