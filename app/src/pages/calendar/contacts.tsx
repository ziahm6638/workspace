import { ChevronLeftIcon, PlusIcon, SearchIcon, UsersIcon } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Sheet, SheetDescription, SheetFooter, SheetHeader, SheetPanel, SheetPopup, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { type Contact, api } from "./api";
import { Field } from "./fields";

const lines = (value: string) => value.split(/[\n,]/).map((v) => v.trim()).filter(Boolean);

/** The address book, in a panel at the side: search, add, change and delete contacts. */
export function ContactsSheet({ onClose, openId }: { onClose: () => void; /** A contact to show straight away, from a link. */ openId?: string }) {
  const [contacts, setContacts] = useState<Contact[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  /** A contact being changed, "new" for one being added, or null for the list. */
  const [editing, setEditing] = useState<Contact | "new" | null>(null);

  const load = useCallback(async (query: string) => {
    try {
      setContacts((await api<{ contacts: Contact[] }>(`/contacts?q=${encodeURIComponent(query)}`)).contacts);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => load(q), q ? 200 : 0);
    return () => clearTimeout(timer);
  }, [q, load]);

  // A link names one contact. It opens once, when the list that holds it has arrived.
  const [linked, setLinked] = useState(openId);
  useEffect(() => {
    const found = linked && contacts?.find((contact) => contact.id === linked);
    if (!linked || !contacts) return;
    setLinked(undefined);
    if (found) setEditing(found);
  }, [linked, contacts]);

  return (
    <Sheet onOpenChange={(open) => !open && onClose()} open>
      <SheetPopup>
        {editing ? (
          <ContactForm
            contact={editing === "new" ? null : editing}
            onBack={() => setEditing(null)}
            onDone={() => {
              setEditing(null);
              load(q);
            }}
          />
        ) : (
          <>
            <SheetHeader>
              <SheetTitle>Contacts</SheetTitle>
              <SheetDescription>Your address book on the mail server.</SheetDescription>
              <div className="mt-2 flex gap-2">
                <div className="relative min-w-0 flex-1">
                  <SearchIcon aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input aria-label="Search contacts" className="*:ps-8" onChange={(e) => setQ(e.target.value)} placeholder="Search" type="search" value={q} />
                </div>
                <Button onClick={() => setEditing("new")}>
                  <PlusIcon />
                  New
                </Button>
              </div>
            </SheetHeader>
            <SheetPanel className="pt-1">
              {error ? (
                <div className="flex flex-col items-start gap-2 text-sm" role="alert">
                  <p className="text-destructive-foreground">{error}</p>
                  <Button onClick={() => load(q)} size="sm" variant="outline">
                    Try again
                  </Button>
                </div>
              ) : !contacts ? (
                <ul className="flex flex-col gap-3">
                  {[0, 1, 2, 3].map((i) => (
                    <li className="space-y-1.5" key={i}>
                      <Skeleton className="h-4 w-32" />
                      <Skeleton className="h-3 w-48" />
                    </li>
                  ))}
                </ul>
              ) : contacts.length === 0 ? (
                <Empty className="py-10">
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <UsersIcon />
                    </EmptyMedia>
                    <EmptyTitle>{q ? "No contact matches" : "No contacts yet"}</EmptyTitle>
                    <EmptyDescription>{q ? "Try a name, an address or a phone number." : "Add the people you write to and meet."}</EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <ul className="-mx-2 flex flex-col">
                  {contacts.map((p) => (
                    <li key={p.id}>
                      <button
                        className="flex w-full cursor-pointer flex-col rounded-lg px-2 py-2 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={() => setEditing(p)}
                        type="button"
                      >
                        <span className="truncate font-medium text-sm">{p.name}</span>
                        <span className="truncate text-muted-foreground text-xs">{[p.emails[0], p.phones[0]].filter(Boolean).join(" · ") || "No address or number"}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </SheetPanel>
          </>
        )}
      </SheetPopup>
    </Sheet>
  );
}

function ContactForm({ contact, onBack, onDone }: { contact: Contact | null; onBack: () => void; onDone: () => void }) {
  const [name, setName] = useState(contact?.name ?? "");
  const [emails, setEmails] = useState(contact?.emails.join("\n") ?? "");
  const [phones, setPhones] = useState(contact?.phones.join("\n") ?? "");
  const [note, setNote] = useState(contact?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
      onDone();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    const body = { name, emails: lines(emails), phones: lines(phones), note };
    run(() => (contact ? api(`/contacts/${contact.id}`, "PATCH", body) : api("/contacts", "POST", body)));
  };

  return (
    <form className="contents" onSubmit={save}>
      <SheetHeader>
        <SheetTitle className="flex items-center gap-1">
          <Button aria-label="Back to contacts" className="-ms-2" onClick={onBack} size="icon-sm" type="button" variant="ghost">
            <ChevronLeftIcon />
          </Button>
          {contact ? "Edit contact" : "New contact"}
        </SheetTitle>
      </SheetHeader>
      <SheetPanel className="flex flex-col gap-4 pt-1">
        <Field htmlFor="ct-name" label="Name">
          <Input autoFocus id="ct-name" maxLength={200} onChange={(e) => setName(e.target.value)} value={name} />
        </Field>
        <Field hint="One on each line." htmlFor="ct-emails" label="Email">
          <Textarea autoCapitalize="none" id="ct-emails" onChange={(e) => setEmails(e.target.value)} rows={2} value={emails} />
        </Field>
        <Field hint="One on each line." htmlFor="ct-phones" label="Phone">
          <Textarea id="ct-phones" onChange={(e) => setPhones(e.target.value)} rows={2} value={phones} />
        </Field>
        <Field htmlFor="ct-note" label="Note">
          <Textarea id="ct-note" maxLength={5000} onChange={(e) => setNote(e.target.value)} rows={3} value={note} />
        </Field>
        {error && (
          <p className="text-destructive-foreground text-sm" role="alert">
            {error}
          </p>
        )}
      </SheetPanel>
      <SheetFooter>
        {contact &&
          (confirming ? (
            <Button className="sm:me-auto" disabled={busy} onClick={() => run(() => api(`/contacts/${contact.id}`, "DELETE"))} type="button" variant="destructive">
              Delete for good
            </Button>
          ) : (
            <Button className="sm:me-auto" disabled={busy} onClick={() => setConfirming(true)} type="button" variant="destructive-outline">
              Delete
            </Button>
          ))}
        <Button disabled={busy} onClick={onBack} type="button" variant="ghost">
          Cancel
        </Button>
        <Button loading={busy} type="submit">
          Save
        </Button>
      </SheetFooter>
    </form>
  );
}
