# Workspace

One app for mail, calendar, files, chat, tasks, docs and meetings, on servers you run yourself.

This is an early project. The backend servers below run today. The app that joins them into one interface is not written yet.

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
| One login across all servers | Not started |
| The app | Not started |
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

## Where this is going

1. **Phase one:** one app over the existing servers, with one login.
2. **Later:** replace servers with built-in modules one at a time, starting with tasks, until the whole thing is a single program.

## Licence

AGPL-3.0. See `LICENSE`.
