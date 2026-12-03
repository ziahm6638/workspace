#!/bin/sh
# Starts the whole stack from compose.yaml and finishes the one-off setup:
# Stalwart leaves its first-run mode, takes its accounts from the app and lets
# them look each other up. Safe to run again; it then only checks.
#
# Before the first run: copy .env.example to .env and fill it in, and have the
# reverse proxy serve every hostname in it. Needs docker, curl and jq.
set -eu
cd "$(dirname "$0")"

ENV_FILE=${ENV_FILE:-.env}
fail() { echo "$1" >&2; exit 1; }
[ -f "$ENV_FILE" ] || fail "There is no $ENV_FILE. Copy .env.example to .env and fill it in."
for tool in docker curl jq; do
  command -v "$tool" > /dev/null || fail "This script needs $tool."
done

# setting NAME [default]: one value from the env file, without surrounding quotes.
setting() {
  value=$(sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/")
  echo "${value:-${2:-}}"
}
for name in APP_HOST MAIL_HOST FILES_HOST CHAT_HOST TASKS_HOST MEET_HOST \
  BETTER_AUTH_SECRET CHAT_JWT_SECRET TASKS_OIDC_CLIENT_SECRET TASKS_JWT_SECRET \
  MAIL_ADMIN_PASSWORD FILES_ADMIN_PASSWORD LIVEKIT_API_KEY LIVEKIT_API_SECRET; do
  [ -n "$(setting "$name")" ] || fail "$name is empty in $ENV_FILE."
done
for name in BETTER_AUTH_SECRET CHAT_JWT_SECRET TASKS_OIDC_CLIENT_SECRET LIVEKIT_API_SECRET; do
  [ "$(setting "$name" | wc -c)" -gt 32 ] || fail "$name must be at least 32 characters. Generate one with: openssl rand -hex 32"
done

APP_HOST=$(setting APP_HOST)
MAIL_HOST=$(setting MAIL_HOST)
MAIL_DOMAIN=$(setting MAIL_DOMAIN "$APP_HOST")
MAIL_ADMIN_PASSWORD=$(setting MAIL_ADMIN_PASSWORD)
MAIL_PORT=$(setting MAIL_PORT 8080)
APP_URL=$(setting APP_URL "https://$APP_HOST")
MAIL_URL=$(setting MAIL_URL "https://$MAIL_HOST")
FILES_URL=$(setting FILES_URL "https://$(setting FILES_HOST)")
CHAT_URL=$(setting CHAT_URL "https://$(setting CHAT_HOST)")
TASKS_URL=$(setting TASKS_URL "https://$(setting TASKS_HOST)")
MEET_URL=$(setting MEET_URL "wss://$(setting MEET_HOST)" | sed 's/^ws/http/')

compose() { docker compose --env-file "$ENV_FILE" "$@"; }
. ./stalwart.sh

# The servers talk to each other through their public addresses. This asks for
# one from inside the app's container, which sees the network the way they do.
reaches() {
  compose exec -T app bun -e "fetch('$1', { signal: AbortSignal.timeout(5000) }).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))" 2> /dev/null
}
# await_public URL NAME PORT: waits for a public address to answer, or stops with what to check.
await_public() {
  i=0
  until reaches "$1"; do
    i=$((i + 1))
    [ "$i" -lt 60 ] || fail "$1 does not answer from inside the stack.
Check that the reverse proxy serves that hostname and passes it to 127.0.0.1:$3 ($2), then run this script again."
    sleep 2
  done
}

echo "Starting the app"
compose up -d --build --wait app
# The backends read the app's sign-in details when they start, so the app must be reachable first.
await_public "$APP_URL/api/health" "the app" "$(setting APP_PORT 3000)"

echo "Starting the backends"
compose up -d
setup_mail
await_public "$MAIL_URL/healthz/live" "Stalwart" "$MAIL_PORT"
await_public "$FILES_URL/.well-known/openid-configuration" "OpenCloud" "$(setting FILES_PORT 9200)"
await_public "$CHAT_URL/_matrix/client/versions" "Tuwunel" "$(setting CHAT_PORT 8008)"
await_public "$TASKS_URL/api/v1/info" "Vikunja" "$(setting TASKS_PORT 3456)"
await_public "$MEET_URL" "LiveKit" "$(setting MEET_PORT 7880)"

echo
echo "Everything is up. Open $APP_URL and create the first account."
echo "That account becomes the owner. After it, new people join by invitation."
