#!/bin/sh
# Proves one login reaches all four backends. Needs the stack from ./up.sh, plus curl and jq.
# It creates two throwaway accounts on every run; ./reset.sh clears them.
set -eu
cd "$(dirname "$0")"

APP=http://app.localhost:3000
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
# check <letter> <handle> <cached>: every backend must name this user, with the expected cache state.
check() {
  want="mail $2@workspace.localhost cached=$3
files $2 cached=$3
chat @$2:app.localhost cached=$3
tasks $2 cached=$3"
  got=$(identities "$1")
  [ "$got" = "$want" ] || fail "user $2 expected:
$want
got:
$got"
  echo "$got" | sed "s/^/    /"
}

a=$(sign_up a)
b=$(sign_up b)
[ "$a" != "$b" ] || fail "both accounts got the same handle"

for user in "a $a" "b $b"; do
  set -- $user
  echo "ok  $2, first call signs in to each backend:"
  check "$1" "$2" false
  echo "ok  $2, second call reuses the stored credentials:"
  check "$1" "$2" true
done

docker compose restart app > /dev/null 2>&1
until curl -fsS -o /dev/null "$APP/api/health" 2>/dev/null; do sleep 1; done
echo "ok  $a, after restarting the app:"
check a "$a" true
echo "ok  $b, after restarting the app:"
check b "$b" true

echo "All checks passed."
