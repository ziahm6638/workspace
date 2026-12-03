# Workspace

One app for mail, calendar, files, chat, tasks, docs and meetings, on servers you run yourself.

This is an early project. The backend servers below run today. The app that joins them into one interface has a first slice: sign-in, the frame its sections live in, and a page that shows whether each backend answers and who it knows you as. One account in the app signs you in to all four servers. The app does not read your mail, files, chat or tasks yet.

## The idea

Good open-source servers already exist for each job. What is missing is one interface over all of them, and one install that sets them up together. Phase one leaves each server whole and builds a single app that talks to every one of them through its API.

| Job | Server | Written in | How the app reaches it |
| --- | --- | --- | --- |
| Mail, calendar, contacts | [Stalwart](https://stalw.art) | Rust | JMAP |
| Files | [OpenCloud](https://opencloud.eu) | Go | Its file API and WebDAV |
| Chat | [Tuwunel](https://github.com/matrix-construct/tuwunel) | Rust | The Matrix client API |
| Tasks | [Vikunja](https://vikunja.io) | Go | REST |
| Meetings | [LiveKit](https://livekit.io) | Go | LiveKit's client SDK |

Docs, search across everything, and links between items need a small server of our own, called the hub. It will relay live document edits, keep one search index, hand out meeting tokens, and serve the app.

## Status

| Part | State |
| --- | --- |
| Backend servers (`deploy/compose.yaml`) | Running |
| The app (`app/`) | Sign-in and the frame only. No backend data yet |
| One login across all servers | Working. The app signs each user in to all four servers and creates the account there on first use |
| Signing in to a server's own web or desktop client with the app account | Vikunja only |
| A dev stack on one machine (`deploy/dev/`) | Working |
| The hub | Not started |
| Meetings | Not wired in |

## Run the backends

You need Docker, and a reverse proxy that gives each service its own HTTPS hostname.

```sh
cd deploy
cp .env.example .env    # then fill it in
docker compose up -d
```

Each service listens on localhost only. Point your reverse proxy at these ports:

| Service | Port |
| --- | --- |
| Mail | 8080 |
| Files | 9200 |
| Chat | 8008 |
| Tasks | 3456 |

Stalwart opens a setup wizard the first time it starts. Follow [its Docker guide](https://stalw.art/docs/install/platform/docker) to finish it. Receiving real mail also needs a public IP address with port 25 open.

### One login

The servers take their accounts from the app, so the app has to be running at `https://APP_HOST` before OpenCloud and Vikunja start. Each person has a handle, chosen when the account is created. It is the same name everywhere:

| Server | The account it creates |
| --- | --- |
| Stalwart | The mailbox `handle@` your mail domain |
| OpenCloud | The user `handle` |
| Tuwunel | `@handle:` followed by the app's hostname |
| Vikunja | The user `handle` |

OpenCloud, Tuwunel and Vikunja are set up by `compose.yaml` and the two shared secrets in `.env`. Stalwart needs two calls after its wizard is done. Replace the three example values with your own:

```sh
curl -u "admin:$MAIL_ADMIN_PASSWORD" https://mail.example.com/jmap \
  -H 'content-type: application/json' -d '{
  "using": ["urn:ietf:params:jmap:core", "urn:stalwart:jmap"],
  "methodCalls": [
    ["x:Directory/set", {"create": {"app": {
      "@type": "Oidc", "description": "Workspace app",
      "issuerUrl": "https://workspace.example.com/api/auth",
      "claimUsername": "preferred_username", "claimName": "name",
      "usernameDomain": "example.com",
      "acceptedAudiences": {"https://mail.example.com": true}}}}, "c1"],
    ["x:Authentication/set", {"update": {"singleton": {"directoryId": "#app"}}}, "c2"]
  ]}'
```

Then restart Stalwart with `docker compose restart mail`. Stalwart reads the app's sign-in details once, when it starts. If the app is not answering at that moment, Stalwart refuses every sign-in until you restart it again with the app up. From then on it only accepts accounts that come from the app, and the admin account its wizard gave you stops working. The recovery admin, `admin` with `MAIL_ADMIN_PASSWORD`, keeps working, so leave `STALWART_RECOVERY_ADMIN` set. To go back, send the second call again with `"directoryId": null` and restart once more.

Three limits to know about:

- OpenCloud's own web and desktop clients cannot sign in yet. The app can reach your files, but it does not register those clients.
- Nobody is an OpenCloud admin. Every account gets the plain user role.
- Tuwunel's server name cannot be changed. If yours was started under another name, its data folder has to be emptied before it can use this one.

## Run the app

The app is in `app/`. It is one small server that handles sign-in, serves the interface, checks whether each backend answers and signs you in to each one. The Files and Calendar pages show sample data, and the other sections are placeholders.

You need [Bun](https://bun.sh) 1.3 or newer.

```sh
cd app
cp .env.example .env    # then fill it in
bun install
bun run build
bun run start
```

Open `http://localhost:3000`. The first account created becomes the owner. After that, sign-up is closed unless you set `SIGNUP_OPEN=true`. Every account picks a handle, and the handle cannot be changed. An account made before handles existed is asked for one the next time it signs in.

`bun run start` runs in production mode and stops if `BETTER_AUTH_SECRET` is empty. While working on the code, use `bun run dev` and open `http://localhost:5173`. In that mode the app makes its own secret and keeps it in the data folder.

| Setting | Default | What it is |
| --- | --- | --- |
| `PUBLIC_URL` | `http://localhost:3000` | The address people type to reach the app |
| `BETTER_AUTH_SECRET` | None | Signs session cookies. Required in production, at least 32 characters |
| `DATA_DIR` | `./data` | Folder for the SQLite file that holds accounts and sessions |
| `PORT` | `3000` | Port the server listens on |
| `SIGNUP_OPEN` | `false` | Set to `true` to let more people create accounts |
| `MAIL_URL`, `FILES_URL`, `CHAT_URL`, `TASKS_URL` | Empty | Address of each backend. An empty one shows as not configured |
| `MAIL_DOMAIN` | Hostname in `PUBLIC_URL` | The domain of the mailboxes. Must match the mail domain in Stalwart |
| `CHAT_SERVER_NAME` | Hostname in `PUBLIC_URL` | The part after the colon in Matrix names. Must match Tuwunel's server name |
| `CHAT_JWT_SECRET` | None | Shared with Tuwunel. Required in production when `CHAT_URL` is set, at least 32 characters |
| `TASKS_OIDC_CLIENT_SECRET` | None | Shared with Vikunja. Required in production when `TASKS_URL` is set, at least 32 characters |

The app keeps the credentials it holds for each backend in the same SQLite file, encrypted with a key made from `BETTER_AUTH_SECRET`. Keep that secret the same. The key that signs tokens for the backends is stored encrypted with it too, so a new secret stops sign-in to the backends until you empty the `jwks` table in that file and restart the app.

To run it in Docker, build from the `app/` folder. The image runs as a non-root user and keeps its data in `/data`.

```sh
docker build -t workspace-app app
docker run -d -p 3000:3000 -v workspace-data:/data --env-file app/.env workspace-app
```

## Try it all on one machine

`deploy/dev/` runs the app and the four backends together, already set up for one login. You need Docker, `curl`, `openssl` and `jq`.

```sh
cd deploy/dev
./up.sh       # build, start and set up everything
./smoke.sh    # create two accounts and check all four backends know each one
./reset.sh    # stop it and delete all its data
```

`up.sh` prints the app's address, `http://app.localhost:3000`. The stack starts empty, so the first account you create is the owner. Each service uses its usual port on this machine: 3000 for the app, then the four in the table above.

### Work on the app

`./source.sh` starts the same backends and runs the app from the code in `app/`, with no container for it. The server restarts and the page reloads when you save a file. It needs [Bun](https://bun.sh).

```sh
cd deploy/dev
./source.sh   # prints two addresses; stop the app with Ctrl-C
```

Open the first address it prints, `http://app.localhost:5173`, for the interface. Use the second, `http://app.localhost:3000`, for `curl` and `./smoke.sh`. Accounts are the same ones `./up.sh` uses, so you can go back and forth between the two.

### Several copies at once

Set `WS_DEV_SLOT` to a number from 1 to 9 to get a separate copy: its own containers, data, secrets, hostnames and ports. Every script takes it.

```sh
WS_DEV_SLOT=1 ./source.sh
WS_DEV_SLOT=1 ./smoke.sh
WS_DEV_SLOT=1 ./reset.sh
```

Slot 1 answers at `http://app.s1.localhost:3010`, with the interface on port 5183. Each slot adds 10 to every port. OpenCloud is the exception: its other slots start at 9510.

### Add a feature

A feature has one folder on each side, and one line in each of two lists.

| Part | File | Registered in |
| --- | --- | --- |
| Server routes, served under `/api/<name>` | `app/server/routes/<name>.ts`, which exports a Hono app | The `features` list in `app/server/index.ts` |
| Page, shown at `/<name>` | `app/src/pages/<name>/index.tsx`, which exports the page | The `sections` list in `app/src/App.tsx` |

Mail, calendar, files, chat and tasks already have both. A route reaches its backend as the signed-in person through `app/server/backends.ts`:

```ts
routes.get("/projects", async (c) => {
  const tasks = await tasksFor(c);
  const res = await tasks("/api/v1/projects");
  return c.json(await res.json(), res.status as 200);
});
```

## Where this is going

1. **Phase one:** one app over the existing servers, with one login.
2. **Later:** replace servers with built-in modules one at a time, starting with tasks, until the whole thing is a single program.

## Licence

AGPL-3.0. See `LICENSE`.
