#!/bin/sh
# Starts the dev stack: the app and the four backends, wired for one login.
# Safe to run again. ./reset.sh throws everything away.
set -eu
cd "$(dirname "$0")"

# Every secret is made here on first run and kept in .env, which git ignores.
if [ ! -f .env ]; then
  umask 077
  for name in BETTER_AUTH_SECRET CHAT_JWT_SECRET TASKS_OIDC_CLIENT_SECRET TASKS_JWT_SECRET MAIL_ADMIN_PASSWORD FILES_ADMIN_PASSWORD; do
    echo "$name=$(openssl rand -hex 32)"
  done > .env
fi
. ./.env

docker compose up -d --build --wait app
docker compose up -d

wait_for() {
  i=0
  until curl -fsS -o /dev/null "$1" 2>/dev/null; do
    i=$((i + 1))
    [ "$i" -lt 90 ] || { echo "Gave up waiting for $1" >&2; exit 1; }
    sleep 1
  done
}

# Stalwart's management API. The recovery admin from compose.yaml signs in with a password.
MAIL=http://mail.localhost:8080
stalwart() {
  curl -fsS -u "admin:$MAIL_ADMIN_PASSWORD" "$MAIL/jmap" -H 'content-type: application/json' \
    -d "{\"using\":[\"urn:ietf:params:jmap:core\",\"urn:stalwart:jmap\"],\"methodCalls\":[$1]}"
}

wait_for "$MAIL/healthz/live"
# A new Stalwart waits for first-run setup and refuses everything else until it is done.
if stalwart '["x:Directory/query",{},"c1"]' | grep -q 'bootstrap mode'; then
  echo "Setting up Stalwart"
  stalwart '["x:Bootstrap/set",{"update":{"singleton":{
    "defaultHostname":"mail.localhost","defaultDomain":"workspace.localhost",
    "requestTlsCertificate":false,"generateDkimKeys":false,
    "dataStore":{"@type":"RocksDb","path":"/var/lib/stalwart/data"},
    "tracer":{"@type":"Stdout","enable":true,"level":"info","ansi":false,"multiline":false}}}},"c1"]' > /dev/null
  docker compose restart mail
  wait_for "$MAIL/healthz/live"
  until ! stalwart '["x:Directory/query",{},"c1"]' | grep -q 'bootstrap mode'; do sleep 1; done
fi
# Accounts come from the app: Stalwart checks the app's tokens and creates the mailbox on first use.
if ! stalwart '["x:Directory/query",{},"c1"]' | grep -q '"ids":\["'; then
  echo "Pointing Stalwart at the app for sign-in"
  stalwart '["x:Directory/set",{"create":{"app":{"@type":"Oidc","description":"Workspace app",
    "issuerUrl":"http://app.localhost:3000/api/auth","claimUsername":"preferred_username",
    "usernameDomain":"workspace.localhost","claimName":"name",
    "acceptedAudiences":{"http://mail.localhost:8080":true}}}},"c1"],
    ["x:Authentication/set",{"update":{"singleton":{"directoryId":"#app"}}},"c2"]' > /dev/null
  # The change only takes hold reliably after a restart.
  docker compose restart mail
  wait_for "$MAIL/healthz/live"
fi

wait_for http://files.localhost:9200/.well-known/openid-configuration
wait_for http://chat.localhost:8008/_matrix/client/versions
wait_for http://tasks.localhost:3456/api/v1/info

echo
echo "The app is at http://app.localhost:3000"
echo "Create an account there, then run ./smoke.sh to check all four backends."
