# Workspace

One app for mail, calendar, files, chat, tasks, docs and meetings, on servers you run yourself.

This is an early project. The backend servers below run today. The app that joins them into one interface has a first slice: sign-in, the frame its sections live in, and a page that shows whether each backend answers. It does not read your mail, files, chat or tasks yet.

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
| One login across all servers | Not started. The app has its own accounts for now |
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

## Run the app

The app is in `app/`. It is one small server that handles sign-in, serves the interface and checks whether each backend answers. The Files and Calendar pages show sample data, and the other sections are placeholders.

You need [Bun](https://bun.sh) 1.3 or newer.

```sh
cd app
cp .env.example .env    # then fill it in
bun install
bun run build
bun run start
```

Open `http://localhost:3000`. The first account created becomes the owner. After that, sign-up is closed unless you set `SIGNUP_OPEN=true`.

`bun run start` runs in production mode and stops if `BETTER_AUTH_SECRET` is empty. While working on the code, use `bun run dev` and open `http://localhost:5173`. In that mode the app makes its own secret and keeps it in the data folder.

| Setting | Default | What it is |
| --- | --- | --- |
| `PUBLIC_URL` | `http://localhost:3000` | The address people type to reach the app |
| `BETTER_AUTH_SECRET` | None | Signs session cookies. Required in production, at least 32 characters |
| `DATA_DIR` | `./data` | Folder for the SQLite file that holds accounts and sessions |
| `PORT` | `3000` | Port the server listens on |
| `SIGNUP_OPEN` | `false` | Set to `true` to let more people create accounts |
| `MAIL_URL`, `FILES_URL`, `CHAT_URL`, `TASKS_URL` | Empty | Address of each backend. An empty one shows as not configured |

To run it in Docker, build from the `app/` folder. The image runs as a non-root user and keeps its data in `/data`.

```sh
docker build -t workspace-app app
docker run -d -p 3000:3000 -v workspace-data:/data --env-file app/.env workspace-app
```

## Where this is going

1. **Phase one:** one app over the existing servers, with one login.
2. **Later:** replace servers with built-in modules one at a time, starting with tasks, until the whole thing is a single program.

## Licence

AGPL-3.0. See `LICENSE`.
