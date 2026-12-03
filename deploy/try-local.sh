#!/bin/sh
# Tries compose.yaml on this machine with plain HTTP, no reverse proxy and
# made-up secrets. For looking, not for real use: nothing is encrypted.
#
#   ./try-local.sh         start it; prints the address to open
#   ./try-local.sh check   prove it works: accounts, one login, sharing, a meeting, search
#   ./try-local.sh down    stop it and delete its data
#
# It uses ports 4300 to 4392. Needs docker, curl, jq and openssl.
set -eu
cd "$(dirname "$0")"

export ENV_FILE=.env.local
export COMPOSE_FILE=compose.yaml:compose.local.yaml
export COMPOSE_PROJECT_NAME=workspace-local
APP=http://app.localhost:4300

write_env() {
  (
    umask 077
    cat > "$ENV_FILE" <<ENV
# Made by ./try-local.sh. Deleted by ./try-local.sh down.
APP_HOST=app.localhost
MAIL_HOST=mail.localhost
FILES_HOST=files.localhost
CHAT_HOST=chat.localhost
TASKS_HOST=tasks.localhost
MEET_HOST=meet.localhost
MAIL_DOMAIN=workspace.localhost
APP_PORT=4300
MAIL_PORT=4380
FILES_PORT=4392
CHAT_PORT=4308
TASKS_PORT=4356
MEET_PORT=4388
MEET_RTC_TCP_PORT=4389
MEET_RTC_UDP_PORT=4390
MEET_RTC_BIND=127.0.0.1
APP_URL=$APP
MAIL_URL=http://mail.localhost:4380
FILES_URL=http://files.localhost:4392
CHAT_URL=http://chat.localhost:4308
TASKS_URL=http://tasks.localhost:4356
MEET_URL=ws://meet.localhost:4388
SIGNUP_OPEN=false
LIVEKIT_API_KEY=API$(openssl rand -hex 6)
ENV
    for name in BETTER_AUTH_SECRET CHAT_JWT_SECRET TASKS_OIDC_CLIENT_SECRET TASKS_JWT_SECRET MAIL_ADMIN_PASSWORD FILES_ADMIN_PASSWORD LIVEKIT_API_SECRET; do
      echo "$name=$(openssl rand -hex 32)" >> "$ENV_FILE"
    done
  )
}

# Sends JSON to the app the way its own pages do.
post() { curl -sS -H 'content-type: application/json' -H "origin: $APP" "$@"; }
status() { post -o /dev/null -w '%{http_code}' "$@"; }
no() { echo "FAIL: $1" >&2; exit 1; }

check() {
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  a=$work/owner.jar
  b=$work/guest.jar
  password=$(openssl rand -hex 12)
  tag=$(openssl rand -hex 2)
  account() { jq -nc --arg n "$1" --arg h "$2" --arg p "$password" '{name: $n, handle: $h, email: ($h + "@example.com"), password: $p}'; }

  if [ "$(curl -sS "$APP/api/setup" | jq -r .firstRun)" != true ]; then
    no "this stack already has accounts. Run ./try-local.sh down, then start again."
  fi
  code=$(status -c "$a" "$APP/api/auth/sign-up/email" -d "$(account Owner "owner$tag")")
  [ "$code" = 200 ] || no "the first account could not be created (HTTP $code)"
  role=$(post -b "$a" "$APP/api/accounts/me" | jq -r .user.role)
  [ "$role" = owner ] || no "the first account is not the owner (role: $role)"
  echo "ok  the first account was created and is the owner"

  got=$(post -b "$a" "$APP/api/me/backends" | jq -r '.backends[] | "\(.id)=\(.identity // "none")"' | tr '\n' ' ')
  want="mail=owner$tag@workspace.localhost files=owner$tag chat=@owner$tag:app.localhost tasks=owner$tag "
  [ "$got" = "$want" ] || no "the backends do not all know the owner: $got"
  echo "ok  one login reaches all four backends: $got"

  code=$(status "$APP/api/auth/sign-up/email" -d "$(account Stranger "stranger$tag")")
  [ "$code" != 200 ] || no "a second account could sign up although sign-up is closed"
  echo "ok  sign-up is closed to a second account (HTTP $code)"

  link=$(post -b "$a" "$APP/api/accounts/invites" -d '{}' | jq -r .link)
  accept=$(account Guest "guest$tag" | jq -c --arg t "${link##*#}" '. + {token: $t}')
  code=$(status -c "$b" "$APP/api/accounts/invite/accept" -d "$accept")
  [ "$code" = 200 ] || [ "$code" = 201 ] || no "the invitation could not be accepted (HTTP $code)"
  echo "ok  an invited person created an account"

  calendar=$(post -b "$a" "$APP/api/calendar/calendars" | jq -r '.calendars[0].id')
  # The guest's mailbox is made in the background right after the account. Give it a moment.
  i=0
  until shared=$(post -b "$a" -X PUT "$APP/api/calendar/calendars/$calendar/shares" -d "{\"who\":\"guest$tag\",\"access\":\"read\"}") && [ "$(echo "$shared" | jq -r .ok)" = true ]; do
    i=$((i + 1))
    [ "$i" -lt 10 ] || no "the owner's calendar could not be shared: $shared"
    sleep 2
  done
  seen=$(post -b "$b" "$APP/api/calendar/calendars" | jq -r '[.calendars[] | select(.owner != null)] | length')
  [ "$seen" = 1 ] || no "the guest does not see the shared calendar"
  echo "ok  the owner shared a calendar and the guest sees it"

  meeting=$(post -b "$a" "$APP/api/meet" -d '{"title":"Trial"}')
  joined=$(post "$APP/api/meet/public/$(echo "$meeting" | jq -r .code)/join" -d '{"name":"Visitor"}')
  [ "$(echo "$joined" | jq -r '.token // empty' | wc -c)" -gt 100 ] || no "a visitor got no way in to the meeting: $joined"
  echo "ok  a visitor with the link got a token for $(echo "$joined" | jq -r .url)"

  found=$(post -b "$a" "$APP/api/search?q=Trial")
  failed=$(echo "$found" | jq -r '[.groups[] | select(.error != null) | .id] | join(" ")')
  [ -z "$failed" ] || no "search could not ask: $failed"
  [ "$(echo "$found" | jq -r '.groups[] | select(.id == "meet") | .items[0].title')" = Trial ] || no "search did not find the meeting: $found"
  echo "ok  search asked all $(echo "$found" | jq '.groups | length') sources and found the meeting"
  echo "All checks passed ($APP)."
}

case "${1:-up}" in
  up)
    [ -f "$ENV_FILE" ] || write_env
    ./setup.sh
    echo "This copy is for trying things out. Run ./try-local.sh down to remove it."
    ;;
  check) check ;;
  down)
    [ -f "$ENV_FILE" ] || write_env
    docker compose --env-file "$ENV_FILE" down --volumes --remove-orphans
    rm -f "$ENV_FILE"
    echo "The local copy is gone."
    ;;
  *) echo "Usage: ./try-local.sh [up|check|down]" >&2; exit 1 ;;
esac
