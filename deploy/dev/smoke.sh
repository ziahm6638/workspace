#!/bin/sh
# Proves one login reaches all four backends. Needs the stack from ./up.sh or
# ./source.sh in the same WS_DEV_SLOT, plus curl and jq.
# It creates two throwaway accounts on every run; ./reset.sh clears them.
set -eu
. "$(dirname "$0")/stack.sh"
load_secrets

APP=$APP_URL
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fail() { echo "FAIL: $1" >&2; exit 1; }

code=$(curl -s -o /dev/null -w '%{http_code}' "$APP/api/me/backends")
[ "$code" = 401 ] || fail "a call without a session got HTTP $code, expected 401"
echo "ok  no session: HTTP 401"

# sign_up <letter>: makes an account with a random handle and keeps its session cookie.
sign_up() {
  handle="$1$(openssl rand -hex 3)"
  tries=0
  while :; do
    code=$(curl -sS -o /dev/null -w '%{http_code}' -c "$work/$1.jar" "$APP/api/auth/sign-up/email" \
      -H 'content-type: application/json' -H "origin: $APP" \
      -d "{\"name\":\"Test $1\",\"handle\":\"$handle\",\"email\":\"$handle@example.com\",\"password\":\"$(openssl rand -hex 12)\"}")
    [ "$code" = 200 ] && break
    # The app allows only a few sign-ups in a row. Wait out the limit when run twice quickly.
    tries=$((tries + 1))
    [ "$code" = 429 ] && [ "$tries" -lt 6 ] || fail "could not create account $handle (HTTP $code)"
    sleep 5
  done
  echo "$handle"
}
# identities <letter>: one line per backend, "id identity cached".
identities() {
  curl -fsS -b "$work/$1.jar" "$APP/api/me/backends" | jq -r '.backends[] | "\(.id) \(.identity // ("none: " + .detail)) cached=\(.cached)"'
}
# check <letter> <handle> [cached]: every backend must name this user. With "cached",
# the app must also have answered from the credentials it stored.
check() {
  want="mail $2@$MAIL_DOMAIN
files $2
chat @$2:$APP_HOST
tasks $2"
  got=$(identities "$1")
  [ "$(echo "$got" | sed 's/ cached=.*//')" = "$want" ] || fail "user $2 expected:
$want
got:
$got"
  if [ "${3:-}" = cached ] && echo "$got" | grep -qv 'cached=true$'; then
    fail "user $2: the app signed in again instead of reusing its stored credentials:
$got"
  fi
  echo "$got" | sed "s/^/    /"
}

a=$(sign_up a)
b=$(sign_up b)

down=$(curl -fsS -b "$work/a.jar" "$APP/api/services" | jq -r '[.services[] | select(.configured and (.up | not)) | .id] | join(" ")')
[ -z "$down" ] || fail "the app cannot reach: $down"
echo "ok  the app reaches all four backends"
[ "$a" != "$b" ] || fail "both accounts got the same handle"

for user in "a $a" "b $b"; do
  set -- $user
  # The accounts are made in the background at sign-up, so the first call may or may not be the one that signs in.
  echo "ok  $2, every backend knows the account:"
  check "$1" "$2"
  echo "ok  $2, the next call reuses the stored credentials:"
  check "$1" "$2" cached
done

# When the app is a container, restart it and check the stored credentials survived.
if [ -n "$(compose ps -q app 2>/dev/null)" ]; then
  compose restart app > /dev/null 2>&1
  until curl -fsS -o /dev/null "$APP/api/health" 2>/dev/null; do sleep 1; done
  echo "ok  $a, after restarting the app:"
  check a "$a" cached
  echo "ok  $b, after restarting the app:"
  check b "$b" cached
else
  echo "--  the app runs from source here, so the restart check is skipped"
fi

echo "All checks passed on slot $SLOT ($APP)."
