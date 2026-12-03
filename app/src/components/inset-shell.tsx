// Adapted from the devl "Inset Shell" screen (https://devl.dev/screens/inset-shell, MIT).
// The demo workspaces, projects and pages are removed, and navigation is driven by the app.
// Its movement is plain CSS, so the animation library is not part of the first page load.

import {
  ChevronRightIcon,
  ChevronsUpDownIcon,
  LogOutIcon,
  type LucideIcon,
  MenuIcon,
  PanelLeftIcon,
  SettingsIcon,
  XIcon,
} from "lucide-react";
import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Breadcrumb, BreadcrumbLink, BreadcrumbList, BreadcrumbPage } from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export interface ShellNavItem {
  id: string;
  label: string;
  icon: LucideIcon;
  /** A count shown beside the label, such as unread mail. Nothing is shown for 0. */
  badge?: number;
}

export interface ShellUser {
  name: string;
  email: string;
  initials: string;
}

export interface InsetShellProps {
  /** Product name shown at the top of the sidebar and as the first breadcrumb. */
  brand: string;
  nav: ShellNavItem[];
  /** The id of the current nav item. */
  active: string;
  onNavigate: (id: string) => void;
  user: ShellUser;
  onSignOut: () => void;
  /** Controls on the right of the header, such as a theme switch. */
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
}

function SidebarRow({
  collapsed,
  label,
  children,
}: {
  collapsed: boolean;
  label: string;
  children: (props: { "aria-label"?: string }) => ReactNode;
}) {
  return (
    <Tooltip disabled={!collapsed}>
      <TooltipTrigger render={children({ "aria-label": collapsed ? label : undefined }) as ReactElement} />
      <TooltipPopup side="right" sideOffset={10}>
        {label}
      </TooltipPopup>
    </Tooltip>
  );
}

function Label({ collapsed, children, className }: { collapsed: boolean; children: ReactNode; className?: string }) {
  return (
    <span
      aria-hidden={collapsed || undefined}
      className={cn(
        "min-w-0 truncate transition-[opacity,translate] duration-200",
        collapsed && "pointer-events-none -translate-x-1 opacity-0",
        className,
      )}
    >
      {children}
    </span>
  );
}

interface SidebarProps {
  collapsed: boolean;
  brand: string;
  nav: ShellNavItem[];
  active: string;
  onNavigate: (id: string) => void;
  user: ShellUser;
  onSignOut: () => void;
  onClose?: () => void;
}

function SidebarBody({ collapsed, brand, nav, active, onNavigate, user, onSignOut, onClose }: SidebarProps) {
  const row =
    "group/row relative flex h-8 w-full cursor-pointer items-center gap-2.5 overflow-hidden rounded-lg px-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring";

  return (
      <div className="flex h-full min-h-0 flex-col whitespace-nowrap">
        <div className="flex items-center gap-1 p-2">
          <div className="flex h-11 min-w-0 flex-1 items-center gap-2.5 overflow-hidden px-1.5">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary font-semibold text-[11px] text-primary-foreground">
              {brand.slice(0, 1)}
            </span>
            <Label className="font-medium" collapsed={collapsed}>
              {brand}
            </Label>
          </div>
          {onClose && (
            <Button aria-label="Close navigation" onClick={onClose} size="icon-sm" variant="ghost">
              <XIcon />
            </Button>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-2 [scrollbar-width:thin]">
          <nav aria-label="Primary" className="flex flex-col gap-0.5">
            {nav.map((n) => {
              const on = active === n.id;
              return (
                <SidebarRow collapsed={collapsed} key={n.id} label={n.label}>
                  {(a) => (
                    <button
                      {...a}
                      aria-current={on ? "page" : undefined}
                      className={cn(row, on ? "text-foreground" : "text-muted-foreground hover:text-foreground")}
                      onClick={() => onNavigate(n.id)}
                      type="button"
                    >
                      {on && <span className="absolute inset-0 rounded-lg bg-background shadow-xs/5 ring-1 ring-border dark:bg-accent dark:ring-0" />}
                      {!on && <span className="absolute inset-0 rounded-lg transition-colors group-hover/row:bg-accent" />}
                      <n.icon className="relative size-4 shrink-0" />
                      <Label className="relative flex-1 font-medium" collapsed={collapsed}>
                        {n.label}
                      </Label>
                      {!!n.badge && (
                        <span
                          aria-label={`${n.badge} unread`}
                          className={cn(
                            "relative shrink-0 rounded-full bg-primary font-medium text-primary-foreground tabular-nums transition-all duration-200",
                            collapsed ? "absolute top-1 right-1.5 size-2 text-[0px]" : "min-w-5 px-1.5 py-px text-center text-[11px]",
                          )}
                        >
                          {n.badge > 99 ? "99+" : n.badge}
                        </span>
                      )}
                    </button>
                  )}
                </SidebarRow>
              );
            })}
          </nav>
        </div>

        <div className="p-2">
          <Menu>
            <MenuTrigger
              aria-label={`Account: ${user.name}`}
              className="flex h-12 w-full cursor-pointer items-center gap-2.5 overflow-hidden rounded-xl px-1.5 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-accent"
            >
              <Avatar className="size-7 shrink-0">
                <AvatarFallback className="bg-teal-500/16 text-[11px] text-teal-800 dark:text-teal-400">{user.initials}</AvatarFallback>
              </Avatar>
              <span className={cn("flex min-w-0 flex-1 flex-col transition-opacity duration-200", collapsed && "opacity-0")}>
                <span className="truncate font-medium leading-tight">{user.name}</span>
                <span className="truncate text-muted-foreground text-xs leading-tight">{user.email}</span>
              </span>
              <ChevronsUpDownIcon className={cn("size-4 shrink-0 text-muted-foreground", collapsed && "opacity-0")} />
            </MenuTrigger>
            <MenuPopup align="start" className="w-56" side="top">
              <div className="min-w-0 px-2 py-1.5">
                <div className="truncate font-medium text-sm">{user.name}</div>
                <div className="truncate text-muted-foreground text-xs">{user.email}</div>
              </div>
              <MenuSeparator />
              {nav.some((n) => n.id === "settings") && (
                <MenuItem onClick={() => onNavigate("settings")}>
                  <SettingsIcon />
                  Settings
                </MenuItem>
              )}
              <MenuItem onClick={onSignOut}>
                <LogOutIcon />
                Sign out
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      </div>
  );
}

export function InsetShell({ brand, nav, active, onNavigate, user, onSignOut, actions, children, className }: InsetShellProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const current = nav.find((n) => n.id === active);

  useEffect(() => {
    if (drawer) drawerRef.current?.focus();
  }, [drawer]);

  const sidebarProps = {
    brand,
    nav,
    active,
    onNavigate: (id: string) => {
      setDrawer(false);
      onNavigate(id);
    },
    user,
    onSignOut,
  };

  return (
      <TooltipProvider delay={400}>
        <div
          className={cn("@container relative isolate flex h-dvh w-full overflow-hidden bg-sidebar text-foreground text-sm", className)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && drawer) setDrawer(false);
          }}
        >
          <aside
            aria-label="Sidebar"
            className="hidden shrink-0 overflow-hidden transition-[width] duration-200 ease-out motion-reduce:transition-none @3xl:block"
            style={{ width: collapsed ? 56 : 248 }}
          >
            <SidebarBody {...sidebarProps} collapsed={collapsed} />
          </aside>

          {/* The phone drawer stays in the page so it can slide; while closed it is out of reach of the keyboard and of screen readers. */}
          <div
            aria-hidden
            className={cn(
              "absolute inset-0 z-40 bg-black/32 backdrop-blur-[1px] transition-opacity duration-200 motion-reduce:transition-none @3xl:hidden",
              drawer ? "opacity-100" : "pointer-events-none opacity-0",
            )}
            onClick={() => setDrawer(false)}
          />
          <div
            aria-label="Navigation"
            aria-modal="true"
            className={cn(
              "absolute inset-y-2 left-2 z-50 w-[272px] max-w-[calc(100%-3rem)] overflow-hidden rounded-2xl border bg-sidebar shadow-lg/10 outline-none transition-[translate,visibility] duration-200 ease-out motion-reduce:transition-none @3xl:hidden",
              drawer ? "visible translate-x-0" : "invisible -translate-x-[110%]",
            )}
            inert={!drawer}
            ref={drawerRef}
            role="dialog"
            tabIndex={-1}
          >
            <SidebarBody {...sidebarProps} collapsed={false} onClose={() => setDrawer(false)} />
          </div>

          <div className="flex min-w-0 flex-1 flex-col @3xl:py-2 @3xl:pe-2">
            <main className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background @3xl:rounded-2xl @3xl:border @3xl:shadow-xs/5">
              <header className="flex h-13 shrink-0 items-center gap-2 border-b px-3 @3xl:px-4">
                <Button
                  aria-label="Open navigation"
                  className="@3xl:hidden"
                  onClick={() => setDrawer(true)}
                  size="icon-sm"
                  variant="ghost"
                >
                  <MenuIcon />
                </Button>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        aria-expanded={!collapsed}
                        aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                        className="hidden @3xl:inline-flex"
                        onClick={() => setCollapsed((c) => !c)}
                        size="icon-sm"
                        variant="ghost"
                      />
                    }
                  >
                    <PanelLeftIcon />
                  </TooltipTrigger>
                  <TooltipPopup>{collapsed ? "Expand sidebar" : "Collapse sidebar"}</TooltipPopup>
                </Tooltip>
                <span className="h-4 w-px bg-border" />
                <Breadcrumb className="min-w-0 flex-1">
                  <BreadcrumbList className="flex-nowrap gap-1.5 sm:gap-1.5">
                    <li className="hidden min-w-0 items-center gap-1.5 @md:flex">
                      <BreadcrumbLink
                        className="truncate"
                        href="/"
                        onClick={(e) => {
                          e.preventDefault();
                          onNavigate(nav[0]?.id ?? "");
                        }}
                      >
                        {brand}
                      </BreadcrumbLink>
                      <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/60" />
                    </li>
                    <li className="flex min-w-0 items-center">
                      <BreadcrumbPage className="truncate font-medium">{current?.label}</BreadcrumbPage>
                    </li>
                  </BreadcrumbList>
                </Breadcrumb>
                {actions && <div className="flex items-center gap-1.5">{actions}</div>}
              </header>
              <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
            </main>
          </div>
        </div>
      </TooltipProvider>
  );
}
