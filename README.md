# Workspace

One web app in front of servers you run yourself, with one account for all of it. Its sections: Mail, Calendar (with contacts), Files, Chat, Tasks, Docs, Meet.

## What it is

Good open-source servers already exist for most of these jobs. Workspace leaves each one whole and puts a single interface and a single login in front of them. The app is one small server, in `app/`. It signs people in, serves the pages, and calls each backend as the person who is signed in. The browser never talks to a backend directly, except for the sound and video of a meeting.

| Job | Server | How the app reaches it |
| --- | --- | --- |
| Mail, calendar, contacts | [Stalwart](https://stalw.art) | JMAP |
| Files | [OpenCloud](https://opencloud.eu) | Its Graph API and WebDAV |
| Chat | [Tuwunel](https://github.com/matrix-construct/tuwunel) | The Matrix client API |
| Tasks | [Vikunja](https://vikunja.io) | REST |
| Meetings | [LiveKit](https://livekit.io) | LiveKit's server API; browsers connect to LiveKit for the call |
| Documents | The app itself | Stored in the app's own SQLite file, edited live over a WebSocket |

Each person has a handle, chosen when the account is made, and it is their name everywhere: the mailbox `handle@` your mail domain, the chat name `@handle:` followed by the app's hostname, and the user `handle` in OpenCloud and Vikunja. The app creates all four accounts when the person signs up.

## Status

This is an early project. Every row below was exercised on one machine with the dev stack. The production compose file was also brought up over plain HTTP and checked for sign-in, the four backend accounts, invitations, calendar sharing, search, a live document and a meeting with a guest. The project has not yet been run behind a real TLS proxy, and has not delivered mail to or from the internet.

| Part | State |
| --- | --- |
| Accounts | Working: the first account is the owner, others join by invitation or open sign-up, with roles, password reset and two-factor codes |
| Home | Working: today's and tomorrow's events, unread mail and chats, tasks due, recent documents and files |
| Search | Working: one box (Cmd or Ctrl+K) over every section. See the limits below |
| Mail | Working between people on one server: write, read, attach, archive, search. Delivery to and from the internet is untested |
| Calendar and contacts | Working: events, repeats, invitations between people here, shared calendars, an address book |
| Files | Working: folders, uploads, previews, trash, sharing with people here |
| Chat | Working: channels and direct messages, replies, reactions, files, unread counts |
| Tasks | Working: projects, lists and boards, due dates, sharing a project |
| Docs | Working: live editing by several people, sharing, version history, export |
| Meet | Working: rooms with a lasting link, guests without an account, a waiting room. The owner can end a meeting for everyone |
| One install for everything (`deploy/`) | Working over plain HTTP on one machine. Untested behind a TLS proxy |

## Quick start

### Try it on one machine

This runs the production compose file with plain HTTP, made-up secrets and no reverse proxy. It is for looking around. You need Docker with Compose, `curl`, `jq` and `openssl`, and ports 4300 to 4392 free.

```sh
cd deploy
./try-local.sh          # builds and starts everything, then prints the address
./try-local.sh check    # optional: checks sign-in, invitations, calendar sharing, a meeting link and search
./try-local.sh down     # stops it and deletes its data
```

Open `http://app.localhost:4300` and create the first account. It becomes the owner. The `check` step needs a stack with no accounts yet, so run it before you create one.

### Run it for real

You need a machine with Docker and Compose, `curl` and `jq`, six hostnames that point at it, and a reverse proxy that serves each hostname over HTTPS. Set the proxy up first, because the servers reach each other through those public hostnames.

| Hostname in `.env` | Proxy it to | What it is |
| --- | --- | --- |
| `APP_HOST` | `127.0.0.1:3000` | The app. This is the address people open |
| `MAIL_HOST` | `127.0.0.1:8080` | Stalwart |
| `FILES_HOST` | `127.0.0.1:9200` | OpenCloud |
| `CHAT_HOST` | `127.0.0.1:8008` | Tuwunel |
| `TASKS_HOST` | `127.0.0.1:3456` | Vikunja |
| `MEET_HOST` | `127.0.0.1:7880` | LiveKit's signalling, which is a WebSocket |

LiveKit also needs two ports that browsers reach directly, without the proxy: TCP 7881 and UDP 7882. Open both in the firewall.

```sh
cd deploy
cp .env.example .env    # fill it in; the file says how to generate each secret
./setup.sh
```

`setup.sh` builds the app, starts everything and does Stalwart's one-off setup: it takes Stalwart out of its first-run mode, tells it to accept the app's accounts, and lets accounts look each other up so calendars can be shared. If a hostname does not answer, the script stops and names it. It is safe to run again. When it finishes, open `https://APP_HOST` and create the first account.

After the owner exists, sign-up is closed. The owner invites people from Settings, by email if outgoing email is set up, or with a link to pass on.

Two choices are permanent. `APP_HOST` becomes the server name inside every chat address, and Tuwunel cannot change it later. `BETTER_AUTH_SECRET` encrypts what the app stores, so it has to stay the same for the life of the install.

To receive mail from the internet, Stalwart also needs ports 25, 465 and 993 published (they are commented out in `compose.yaml`), DNS records for the mail domain, and its own TLS and DKIM setup. `setup.sh` does none of that and this project has not tested it.

## Settings

`deploy/.env.example` lists every setting of the whole install. The table below is what the app itself reads. With `deploy/compose.yaml` you set these through `deploy/.env`; when you run the app on its own, `app/.env.example` is the starting point.

| Setting | Default | What it is |
| --- | --- | --- |
| `PUBLIC_URL` | `http://localhost:3000` | The address people open. Requests that change something must come from this origin |
| `BETTER_AUTH_SECRET` | None | Signs session cookies and encrypts stored credentials. Required in production, at least 32 characters |
| `PORT` | `3000` | Port the server listens on |
| `DATA_DIR` | `./data` (`/data` in the image) | Folder for the app's SQLite files |
| `SIGNUP_OPEN` | `false` | `true` lets anyone create an account. The first account can always be created |
| `MAIL_URL`, `FILES_URL`, `CHAT_URL`, `TASKS_URL` | Empty | Address of each backend. Without one, that section answers that its backend is not configured |
| `MAIL_DOMAIN` | Hostname in `PUBLIC_URL` | Domain of the mailboxes. Must match the mail domain in Stalwart |
| `CHAT_SERVER_NAME` | Hostname in `PUBLIC_URL` | The part after the colon in chat names. Must match Tuwunel's server name |
| `CHAT_JWT_SECRET` | None | Shared with Tuwunel. Required in production when `CHAT_URL` is set |
| `TASKS_OIDC_CLIENT_SECRET` | None | Shared with Vikunja. Required in production when `TASKS_URL` is set |
| `LIVEKIT_URL` | Empty | Where browsers reach LiveKit, `wss://` behind TLS. Meet needs this and the two settings below |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | Empty | The key pair LiveKit was started with. They sign meeting tokens and stay on the server |
| `SMTP_HOST`, `SMTP_FROM` | Empty | Outgoing email for invitations and password resets. Both are needed. Without them the owner makes links by hand in Settings |
| `SMTP_PORT` | `587` | Port 465 is TLS from the first byte |
| `SMTP_USER`, `SMTP_PASS` | Empty | Sign-in for the SMTP server, if it wants one |
| `SMTP_STARTTLS` | `true` | `false` sends without upgrading to TLS on ports other than 465 |
| `SMTP_TLS_REJECT_UNAUTHORIZED` | `true` | `false` accepts a certificate that cannot be checked |
| `CLIENT_IP_HEADER` | Empty | The header your proxy puts the visitor's address in, such as `cf-connecting-ip`. Set it only when every request comes through that proxy |
| `DOCS_IMAGE_MAX_MB` | `5` | Largest picture that can be put in a document, from 1 to 50 |
| `RATE_LIMIT` | On in production | `true` turns the sign-in limits on outside production |

The visitor's address is used for sign-in limits and the list of sessions. Without `CLIENT_IP_HEADER`, a connection from a private address is taken to be your proxy, and the app reads the last entry of `X-Forwarded-For`.

## What the reverse proxy must allow

These come from how the sections work. The app reaches the backends through their public hostnames, so the body sizes apply to those hostnames too.

| Where | Requirement |
| --- | --- |
| `APP_HOST`, paths under `/api/docs/` | WebSocket upgrades. Open documents are edited over a socket, and one message can be up to 8 MB |
| `APP_HOST`, `/api/chat/stream` | No response buffering and no cap on how long a response may last. It is one long event stream per open chat page and sends something at least every 8 seconds |
| `CHAT_HOST` | Requests that wait up to 25 seconds for an answer |
| `MEET_HOST` | WebSocket upgrades |
| `APP_HOST`, `MAIL_HOST` and `CHAT_HOST` | Request bodies of 20 MB, the largest single mail attachment or chat file |
| `APP_HOST` and `FILES_HOST` | Request bodies of 8 MB. Larger files are uploaded in pieces of that size |
| `APP_HOST` | Request bodies of `DOCS_IMAGE_MAX_MB` if you raise it above 20 |

nginx allows request bodies of 1 MB unless told otherwise, which would break uploads.

## Backups

Everything lives in Docker volumes. With the project name from `compose.yaml` they are prefixed `workspace_`.

| Volume | What is in it |
| --- | --- |
| `app-data` | `auth.sqlite` (accounts, sessions and the credentials the app holds for each backend, encrypted), `docs.sqlite` (documents, their history and pictures), `meet.sqlite` (meeting rooms) |
| `mail-data`, `mail-etc` | Stalwart's data and its configuration |
| `files-data`, `files-etc` | OpenCloud's files and its configuration |
| `chat-data` | Tuwunel's database |
| `tasks-db`, `tasks-files` | Vikunja's SQLite file and its attachments |

LiveKit keeps nothing on disk. The SQLite files are in WAL mode, so copy the whole volume with the stack stopped, or use SQLite's own backup command. Keep `deploy/.env` with the backup: without `BETTER_AUTH_SECRET` the stored credentials cannot be read. A restore has not been rehearsed.

## Known limits

- **Search.** Mail, events and chat messages match whole words, so `inv` does not find `invoice`. Files are found by name only, because OpenCloud reads inside files only when run with a text extractor, which this setup does not include. Files shared with you are matched by name. A document's text becomes searchable about two seconds after an edit.
- **Invitations.** Stalwart does not send invitations for an event that is already in the past.
- **Other clients.** The project is used through its own web app. Signing in to the backends with other programs, such as an IMAP mail client, a Matrix app or OpenCloud's desktop sync, is not set up or tested.
- **Chat.** Federation with other Matrix servers is switched off.
- **Tasks.** Notes are edited as plain text. Formatting made in another Vikunja client is kept until the notes are edited here.
- **Docs.** Edits made while offline are kept in the browser they were made in and sent when that browser opens the document again.
- **Meetings.** One LiveKit server carries every call, and it must be reachable on its two media ports.
- **Deleting an account** removes it from the app. Its mailbox, files, chats and tasks stay on the backends, and its handle cannot be taken again.
- **OpenCloud** runs with `OC_INSECURE=true`, as in the dev stack.

## Development

The app needs [Bun](https://bun.sh) 1.3 or newer. `deploy/dev/` runs the backends in Docker, already wired for one login, and needs `curl`, `openssl` and `jq` as well.

```sh
cd deploy/dev
./source.sh   # backends in Docker, the app from the code in app/, reloading as you edit
./up.sh       # or: everything in Docker, the app built into an image
./smoke.sh    # creates two accounts and checks all four backends know each one
./reset.sh    # stops it and deletes all its data
```

`source.sh` prints three addresses: the interface at `http://app.localhost:5173`, the server at `http://app.localhost:3000` for `curl` and `smoke.sh`, and a page at `http://localhost:8025` that catches the email the app sends. Sign-up is open in the dev stack. `WS_DEV_SIGNUP=closed ./source.sh` closes it after the first account, as a real install does.

Set `WS_DEV_SLOT` to a number from 1 to 9 for a separate copy with its own containers, data, hostnames and ports. Every script takes it. Slot 1 answers at `http://app.s1.localhost:3010`, with the interface on port 5183. Each slot adds 10 to every port. OpenCloud is the exception: its other slots start at 9510.

```sh
WS_DEV_SLOT=1 ./source.sh
WS_DEV_SLOT=1 ./reset.sh
```

To build and run the app without the dev scripts:

```sh
cd app
cp .env.example .env    # then fill it in
bun install
bun run build           # type-checks, builds the pages, bundles the server
bun run start
```

### Where things are

A section has one file or folder on each side, and one line in each of two lists.

| Part | File | Registered in |
| --- | --- | --- |
| Server routes, served under `/api/<name>` | `app/server/routes/<name>.ts`, which exports a Hono app | The `features` list in `app/server/index.ts` |
| Page, shown at `/<name>` | `app/src/pages/<name>/index.tsx`, which exports the page | The `sections` list in `app/src/App.tsx` |

A route reaches its backend as the signed-in person through `app/server/backends.ts`:

```ts
routes.get("/projects", async (c) => {
  const tasks = await tasksFor(c);
  const res = await tasks("/api/v1/projects");
  return c.json(await res.json(), res.status as 200);
});
```

Search (`app/server/routes/search.ts`) calls the other sections' routes inside the server with the cookie of the person asking, so a result is always something that person could have opened. A new source is one entry in its `sources` list. A page opens one exact item from its address, such as `/tasks?task=12`, with `useDeepLink` from `app/src/lib/nav.ts`.

## Licence

AGPL-3.0. See `LICENSE`.
