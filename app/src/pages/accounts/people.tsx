// The people on this server and the invitations that are out. Adapted from the devl
// "Members & Roles" screen (https://devl.dev/screens/team-roles, MIT): the permission
// matrix and the demo data are removed, and the rows come from /api/accounts.

import { EllipsisIcon, MailIcon, UserPlusIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useCallback, useEffect, useId, useState } from "react";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "@/components/ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ago, call, type Invite, type Me, onDay, type Person, type Role } from "./api";
import { Card, CopyLine, Problem, SectionHeader } from "./parts";

const roleLabel: Record<Role, string> = { owner: "Owner", admin: "Admin", member: "Member" };
const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

/** Something that needs a yes first. */
interface Ask {
  title: string;
  text: ReactNode;
  action: string;
  danger?: boolean;
  run: () => Promise<unknown>;
}

function Confirm({ ask, onClose, onDone }: { ask: Ask; onClose: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await ask.run();
      onDone();
      onClose();
    } catch (problem) {
      setError((problem as Error).message);
      setBusy(false);
    }
  };
  return (
    <AlertDialog onOpenChange={(open) => !open && onClose()} open>
      <AlertDialogPopup className="sm:max-w-sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{ask.title}</AlertDialogTitle>
          <AlertDialogDescription>{ask.text}</AlertDialogDescription>
          <Problem>{error}</Problem>
        </AlertDialogHeader>
        <AlertDialogFooter variant="bare">
          <AlertDialogClose render={<Button variant="ghost" />}>Cancel</AlertDialogClose>
          <Button loading={busy} onClick={confirm} variant={ask.danger ? "destructive" : "default"}>
            {ask.action}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

/** A link that is shown once: an invitation or a password reset. */
interface Handover {
  title: string;
  text: string;
  link: string;
}

function HandoverDialog({ handover, onClose }: { handover: Handover; onClose: () => void }) {
  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{handover.title}</DialogTitle>
          <DialogDescription>{handover.text}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <CopyLine label="Copy the link" value={handover.link} />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function PersonRow({
  person,
  onRole,
  onAsk,
  onResetLink,
}: {
  person: Person;
  onRole: (role: Role) => void;
  onAsk: (ask: Ask) => void;
  onResetLink: () => void;
}) {
  const post = (path: string, body?: unknown) => call("POST", `/users/${person.id}${path}`, body ?? {});
  return (
    <li className="flex items-center gap-3 border-t px-4 py-3 first:border-t-0 md:grid md:grid-cols-[minmax(0,1fr)_7rem_6.5rem_7rem_2rem] md:gap-4">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <Avatar className="size-8 shrink-0">
          <AvatarFallback className="bg-teal-500/16 text-teal-800 text-xs dark:text-teal-400">{initials(person.name)}</AvatarFallback>
        </Avatar>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-2">
            <span className={person.disabled ? "truncate font-medium text-muted-foreground text-sm" : "truncate font-medium text-sm"}>{person.name}</span>
            {person.you && (
              <Badge className="shrink-0" variant="outline">
                You
              </Badge>
            )}
            {person.disabled && (
              <Badge className="shrink-0" variant="warning">
                Disabled
              </Badge>
            )}
          </span>
          <span className="truncate text-muted-foreground text-xs">
            {person.handle ? `@${person.handle}` : "No handle yet"} · {person.email}
          </span>
          <span className="text-pretty text-muted-foreground text-xs md:hidden">
            {roleLabel[person.role]} · Joined {onDay(person.createdAt)} · Seen {ago(person.lastSeenAt).toLowerCase()}
          </span>
        </div>
      </div>
      <div className="hidden md:block">
        {person.canChangeRole ? (
          <Select
            items={[
              { value: "member", label: "Member" },
              { value: "admin", label: "Admin" },
            ]}
            onValueChange={(value) => value && value !== person.role && onRole(value as Role)}
            value={person.role}
          >
            <SelectTrigger aria-label={`Role of ${person.name}`} className="w-full min-w-0" size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="member">Member</SelectItem>
              <SelectItem value="admin">Admin</SelectItem>
            </SelectPopup>
          </Select>
        ) : (
          <span className="text-sm">{roleLabel[person.role]}</span>
        )}
      </div>
      <span className="hidden text-muted-foreground text-sm md:block">{onDay(person.createdAt)}</span>
      <span className="hidden text-muted-foreground text-sm md:block">{ago(person.lastSeenAt)}</span>
      <div className="flex shrink-0 justify-end">
        {person.canManage && (
          <Menu>
            <MenuTrigger render={<Button aria-label={`Actions for ${person.name}`} size="icon-sm" variant="ghost" />}>
              <EllipsisIcon />
            </MenuTrigger>
            <MenuPopup align="end" className="w-56">
              {person.canChangeRole && (
                <>
                  <MenuItem className="md:hidden" onClick={() => onRole(person.role === "admin" ? "member" : "admin")}>
                    {person.role === "admin" ? "Make member" : "Make admin"}
                  </MenuItem>
                  <MenuItem
                    disabled={person.disabled}
                    onClick={() =>
                      onAsk({
                        title: `Make ${person.name} the owner?`,
                        text: "A server has one owner. You become an admin, and only they can give it back.",
                        action: "Make owner",
                        run: () => post("/role", { role: "owner" }),
                      })
                    }
                  >
                    Make owner
                  </MenuItem>
                  <MenuSeparator />
                </>
              )}
              <MenuItem onClick={onResetLink}>Make a password reset link</MenuItem>
              {person.twoFactor && (
                <MenuItem
                  onClick={() =>
                    onAsk({
                      title: `Turn off two-factor for ${person.name}?`,
                      text: "For someone who lost their authenticator and their recovery codes. They sign in with their password alone until they turn it on again.",
                      action: "Turn off",
                      run: () => post("/two-factor/reset"),
                    })
                  }
                >
                  Turn off two-factor
                </MenuItem>
              )}
              <MenuSeparator />
              {person.disabled ? (
                <MenuItem onClick={() => onAsk({ title: `Enable ${person.name}?`, text: "They can sign in again.", action: "Enable", run: () => post("/disabled", { disabled: false }) })}>
                  Enable account
                </MenuItem>
              ) : (
                <MenuItem
                  onClick={() =>
                    onAsk({
                      title: `Disable ${person.name}?`,
                      text: "They are signed out everywhere now and cannot sign in. Their mail, files, chats and tasks stay as they are, and you can enable the account again.",
                      action: "Disable",
                      danger: true,
                      run: () => post("/disabled", { disabled: true }),
                    })
                  }
                >
                  Disable account
                </MenuItem>
              )}
              <MenuItem
                onClick={() =>
                  onAsk({
                    title: `Delete ${person.name}?`,
                    text: `The account is removed from this app and cannot be brought back. ${person.handle ? `The handle @${person.handle} is never given out again. ` : ""}Their mailbox, files, chats and tasks stay on the backend servers until you remove them there.`,
                    action: "Delete account",
                    danger: true,
                    run: () => call("DELETE", `/users/${person.id}`),
                  })
                }
                variant="destructive"
              >
                Delete account
              </MenuItem>
            </MenuPopup>
          </Menu>
        )}
      </div>
    </li>
  );
}

function InviteForm({ emailConfigured, days, onMade }: { emailConfigured: boolean; days: number; onMade: (handover: Handover | null) => void }) {
  const id = useId();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState<"send" | "link" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);

  const make = async (send: boolean) => {
    if (busy) return;
    setBusy(send ? "send" : "link");
    setError(null);
    setSent(null);
    try {
      const made = await call<{ link: string | null }>("POST", "/invites", { email: email.trim() || undefined, send });
      if (made.link) {
        onMade({
          title: "Invitation link",
          text: `Pass this link on yourself. It lets one person create an account${email.trim() ? ` with ${email.trim()}` : ""}, works once, and stops working after ${days} days. It is not shown again.`,
          link: made.link,
        });
      } else {
        setSent(email.trim());
        onMade(null);
      }
      setEmail("");
    } catch (problem) {
      setError((problem as Error).message);
    }
    setBusy(null);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    make(emailConfigured);
  };

  return (
    <form className="flex flex-col gap-3" noValidate onSubmit={submit}>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-email`}>Their email address</Label>
        <div className="flex flex-wrap gap-2">
          <Input
            autoComplete="off"
            className="min-w-0 flex-1 basis-56"
            id={`${id}-email`}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@example.com"
            type="email"
            value={email}
          />
          {emailConfigured && (
            <Button disabled={!email.trim()} loading={busy === "send"} type="submit">
              <MailIcon /> Send invitation
            </Button>
          )}
          <Button loading={busy === "link"} onClick={() => make(false)} type="button" variant={emailConfigured ? "outline" : "default"}>
            Make a link
          </Button>
        </div>
      </div>
      <p className="text-pretty text-muted-foreground text-xs">
        {emailConfigured
          ? `The invitation lets that person create one account with that address. It works once, for ${days} days. Leave the address empty to make a link anyone can use once.`
          : `This server is not set up to send email, so an invitation is a link you pass on yourself. It works once, for ${days} days. With an address, only that address can use it.`}
      </p>
      {sent && (
        <p className="text-sm" role="status">
          Invitation sent to {sent}.
        </p>
      )}
      <Problem>{error}</Problem>
    </form>
  );
}

export function People({ me }: { me: Me }) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [invites, setInvites] = useState<{ invites: Invite[]; emailConfigured: boolean; days: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [handover, setHandover] = useState<Handover | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [users, pending] = await Promise.all([
        call<{ users: Person[] }>("GET", "/users"),
        me.canInvite ? call<{ invites: Invite[]; emailConfigured: boolean; days: number }>("GET", "/invites") : null,
      ]);
      setPeople(users.users);
      setInvites(pending);
      setError(null);
    } catch (problem) {
      setError((problem as Error).message);
    }
  }, [me.canInvite]);
  useEffect(() => {
    load();
  }, [load]);

  // One call with the row marked busy; a failure is shown above the list.
  const act = async (key: string, work: () => Promise<void>) => {
    setBusy(key);
    setNotice(null);
    try {
      await work();
      await load();
    } catch (problem) {
      setNotice((problem as Error).message);
    }
    setBusy(null);
  };
  const resetLink = (person: Person) =>
    act(person.id, async () => {
      const made = await call<{ link: string; minutes: number }>("POST", `/users/${person.id}/reset-link`, {});
      setHandover({
        title: `Password reset link for ${person.name}`,
        text: `Pass this link on yourself. It lets them choose a new password, works once, and stops working after ${made.minutes} minutes. It is not shown again.`,
        link: made.link,
      });
    });
  const renew = (invite: Invite, send: boolean) =>
    act(invite.id, async () => {
      const made = await call<{ link: string | null }>("POST", `/invites/${invite.id}/renew`, { send });
      if (made.link) {
        setHandover({
          title: "New invitation link",
          text: `The old link has stopped working. This one works once, for ${invites?.days ?? 7} days, and is not shown again.`,
          link: made.link,
        });
      } else setNotice(`Invitation sent again to ${invite.email}.`);
    });

  return (
    <div className="flex flex-col gap-10">
      <section>
        <SectionHeader
          action={
            me.canInvite && (
              <Button aria-expanded={inviting} onClick={() => setInviting(!inviting)} size="sm" variant="outline">
                <UserPlusIcon /> {inviting ? "Close" : "Invite someone"}
              </Button>
            )
          }
          description={
            me.canInvite
              ? "Everyone with an account on this server. New people come in by invitation."
              : "Everyone with an account on this server. The owner invites new people and manages admins."
          }
          title="People"
        />
        {me.canInvite && inviting && (
          <Card>
            <div className="px-4 py-3.5">
              <InviteForm
                days={invites?.days ?? 7}
                emailConfigured={invites?.emailConfigured ?? me.emailConfigured}
                onMade={(made) => {
                  if (made) setHandover(made);
                  load();
                }}
              />
            </div>
          </Card>
        )}
        {notice && (
          <p className="mt-3 text-pretty text-sm" role="status">
            {notice}
          </p>
        )}
        <Card>
          {!people && !error && (
            <div className="flex flex-col gap-3 p-4">
              <Skeleton className="h-10" />
              <Skeleton className="h-10" />
              <Skeleton className="h-10" />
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
          {people && (
            <>
              <div className="hidden grid-cols-[minmax(0,1fr)_7rem_6.5rem_7rem_2rem] gap-4 border-b px-4 py-2.5 font-medium text-muted-foreground text-xs md:grid">
                <span>Name</span>
                <span>Role</span>
                <span>Joined</span>
                <span>Last seen</span>
                <span className="sr-only">Actions</span>
              </div>
              <ul aria-label="People">
                {people.map((person) => (
                  <PersonRow
                    key={person.id}
                    onAsk={setAsk}
                    onResetLink={() => resetLink(person)}
                    onRole={(role) => act(person.id, async () => void (await call("POST", `/users/${person.id}/role`, { role })))}
                    person={person}
                  />
                ))}
              </ul>
            </>
          )}
        </Card>
      </section>

      {me.canInvite && invites && (
        <section>
          <SectionHeader description="Invitations nobody has used yet." title="Pending invitations" />
          <Card>
            {invites.invites.length === 0 ? (
              <p className="px-4 py-6 text-center text-muted-foreground text-sm">No invitations are out.</p>
            ) : (
              <ul aria-label="Pending invitations">
                {invites.invites.map((invite) => (
                  <li className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t px-4 py-3 first:border-t-0" key={invite.id}>
                    <div className="flex min-w-0 flex-1 basis-48 flex-col">
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-medium text-sm">{invite.email ?? "Anyone with the link"}</span>
                        {invite.expired && (
                          <Badge className="shrink-0" variant="warning">
                            Run out
                          </Badge>
                        )}
                      </span>
                      <span className="truncate text-muted-foreground text-xs">
                        {invite.emailed ? "Sent by email" : "Link only"} · {invite.expired ? "Stopped working" : "Works until"} {onDay(invite.expiresAt)}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {invite.email && invites.emailConfigured && (
                        <Button disabled={busy === invite.id} onClick={() => renew(invite, true)} size="sm" variant="ghost">
                          Send again
                        </Button>
                      )}
                      <Button disabled={busy === invite.id} onClick={() => renew(invite, false)} size="sm" variant="ghost">
                        New link
                      </Button>
                      <Button
                        disabled={busy === invite.id}
                        onClick={() =>
                          setAsk({
                            title: "Revoke this invitation?",
                            text: "Its link stops working straight away.",
                            action: "Revoke",
                            danger: true,
                            run: () => call("DELETE", `/invites/${invite.id}`),
                          })
                        }
                        size="sm"
                        variant="ghost"
                      >
                        Revoke
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </section>
      )}

      {ask && <Confirm ask={ask} onClose={() => setAsk(null)} onDone={load} />}
      {handover && <HandoverDialog handover={handover} onClose={() => setHandover(null)} />}
    </div>
  );
}
