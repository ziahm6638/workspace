// Who you are on this server: the name people see, and the handle and address that do not change.

import { type FormEvent, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authClient } from "@/lib/auth-client";
import { authError, type Me } from "./api";
import { Card, Problem, Row, SectionHeader } from "./parts";

const roleText = {
  owner: "Owner. You invite people and manage every account.",
  admin: "Admin. You can see everyone and manage members.",
  member: "Member.",
};

export function Profile({ me, reload }: { me: Me; reload: () => void }) {
  const id = useId();
  const [name, setName] = useState(me.user.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const trimmed = name.trim();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !trimmed || trimmed === me.user.name) return;
    if (trimmed.length > 80) return setError("Use up to 80 characters.");
    setBusy(true);
    setError(null);
    const res = await authClient.updateUser({ name: trimmed });
    setBusy(false);
    if (res.error) return setError(authError(res.error));
    setSaved(true);
    reload();
  };

  return (
    <div className="flex flex-col gap-10">
      <section>
        <SectionHeader description="The name other people see next to what you write and share." title="Name" />
        <Card>
          <form className="flex flex-col gap-2 px-4 py-3.5" noValidate onSubmit={submit}>
            <Label htmlFor={`${id}-name`}>Display name</Label>
            <div className="flex flex-wrap gap-2">
              <Input
                autoComplete="name"
                className="min-w-0 max-w-sm flex-1 basis-48"
                id={`${id}-name`}
                maxLength={80}
                onChange={(e) => {
                  setName(e.target.value);
                  setSaved(false);
                }}
                value={name}
              />
              <Button disabled={!trimmed || trimmed === me.user.name} loading={busy} type="submit">
                Save
              </Button>
            </div>
            {saved && !error && (
              <p className="text-muted-foreground text-xs" role="status">
                Saved. The backend servers pick the new name up the next time the app signs you in to them.
              </p>
            )}
            <Problem>{error}</Problem>
          </form>
        </Card>
      </section>

      <section>
        <SectionHeader description="Set when the account was made." title="Account" />
        <Card>
          <Row detail="Your name in mail, chat, files and tasks. It cannot be changed." title="Handle">
            <span className="font-mono text-sm">{me.user.handle ?? "None yet"}</span>
          </Row>
          {me.user.handle && (
            <div className="border-t">
              <Row detail="Your mailbox on this server." title="Mail address">
                <span className="break-all font-mono text-sm">
                  {me.user.handle}@{me.mailDomain}
                </span>
              </Row>
            </div>
          )}
          <div className="border-t">
            <Row
              detail={
                me.emailConfigured
                  ? "You sign in with it, and password reset links go there. It cannot be changed here yet."
                  : "You sign in with it. It cannot be changed here yet."
              }
              title="Sign-in email"
            >
              <span className="break-all text-sm">{me.user.email}</span>
            </Row>
          </div>
          <div className="border-t">
            <Row detail={roleText[me.user.role]} title="Role">
              <span className="text-sm capitalize">{me.user.role}</span>
            </Row>
          </div>
        </Card>
      </section>
    </div>
  );
}
