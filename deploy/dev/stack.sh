# Shared by up.sh, source.sh, smoke.sh and reset.sh. Not run on its own.
#
# WS_DEV_SLOT (0 to 9, default 0) picks one of ten independent copies of the
# stack. A slot has its own hostnames, ports, containers, volumes and secrets,
# so several can run on one machine at once. Slot 0 uses each service's usual
# port; slot N adds 10 times N.

cd "$(dirname "$0")"

SLOT=${WS_DEV_SLOT:-0}
case "$SLOT" in
  [0-9]) ;;
  *) echo "WS_DEV_SLOT must be a number from 0 to 9." >&2; exit 1 ;;
esac

# Browsers keep cookies per hostname, whatever the port, so each slot gets its own names.
if [ "$SLOT" = 0 ]; then domain=localhost; else domain="s$SLOT.localhost"; fi

set -a
COMPOSE_PROJECT_NAME=workspace-dev-$SLOT
APP_HOST=app.$domain
APP_PORT=$((3000 + SLOT * 10))
UI_PORT=$((5173 + SLOT * 10))
MAIL_PORT=$((8080 + SLOT * 10))
# OpenCloud uses many ports near 9200 inside its own container, so its other slots start at 9500.
if [ "$SLOT" = 0 ]; then FILES_PORT=9200; else FILES_PORT=$((9500 + SLOT * 10)); fi
CHAT_PORT=$((8008 + SLOT * 10))
TASKS_PORT=$((3456 + SLOT * 10))
# LiveKit, for Meet: its HTTP port, then one TCP and one UDP port that carry the calls.
MEET_PORT=$((7880 + SLOT * 10))
MEET_RTC_TCP_PORT=$((MEET_PORT + 1))
MEET_RTC_UDP_PORT=$((MEET_PORT + 2))
APP_URL=http://$APP_HOST:$APP_PORT
UI_URL=http://$APP_HOST:$UI_PORT
MAIL_URL=http://mail.$domain:$MAIL_PORT
FILES_URL=http://files.$domain:$FILES_PORT
CHAT_URL=http://chat.$domain:$CHAT_PORT
TASKS_URL=http://tasks.$domain:$TASKS_PORT
MAIL_HOST=mail.$domain
FILES_HOST=files.$domain
CHAT_HOST=chat.$domain
TASKS_HOST=tasks.$domain
MEET_HOST=meet.$domain
# What the app reads. The key and secret are the fixed pair LiveKit's development mode uses.
LIVEKIT_URL=ws://$MEET_HOST:$MEET_PORT
LIVEKIT_API_KEY=devkey
LIVEKIT_API_SECRET=secret
MAIL_DOMAIN=workspace.$domain
# The slot's secrets and the app's database live here, outside git.
SLOT_DIR=$PWD/.slots/$SLOT
APP_DATA=$SLOT_DIR/app
set +a

# Every secret is made on a slot's first start and kept in its folder.
load_secrets() {
  mkdir -p "$APP_DATA"
  if [ ! -f "$SLOT_DIR/.env" ]; then
    (
      umask 077
      for name in BETTER_AUTH_SECRET CHAT_JWT_SECRET TASKS_OIDC_CLIENT_SECRET TASKS_JWT_SECRET MAIL_ADMIN_PASSWORD FILES_ADMIN_PASSWORD; do
        echo "$name=$(openssl rand -hex 32)"
      done > "$SLOT_DIR/.env"
    )
  fi
  set -a
  . "$SLOT_DIR/.env"
  set +a
}

# compose.source.yaml is added when the app runs from source on this machine (source.sh).
compose() {
  if [ "${APP_FROM_SOURCE:-}" = 1 ]; then
    docker compose -f compose.yaml -f compose.source.yaml "$@"
  else
    docker compose -f compose.yaml "$@"
  fi
}

wait_for() {
  i=0
  until curl -fsS -o /dev/null "$1" 2>/dev/null; do
    i=$((i + 1))
    [ "$i" -lt 90 ] || { echo "Gave up waiting for $1" >&2; exit 1; }
    sleep 1
  done
}

# Stalwart's management API, called from inside its container, where port 8080
# always answers. The recovery admin from compose.yaml signs in with a password.
stalwart() {
  compose exec -T mail curl -fsS -u "admin:$MAIL_ADMIN_PASSWORD" http://localhost:8080/jmap \
    -H 'content-type: application/json' \
    -d "{\"using\":[\"urn:ietf:params:jmap:core\",\"urn:stalwart:jmap\"],\"methodCalls\":[$1]}"
}
mail_alive() { compose exec -T mail curl -fsS -o /dev/null http://localhost:8080/healthz/live 2>/dev/null; }
restart_mail() {
  compose restart mail
  until mail_alive; do sleep 1; done
}

# Finishes Stalwart's first-run setup and points it at the app for sign-in. The app
# must be answering. Does nothing the second time.
setup_mail() {
  until mail_alive; do sleep 1; done
  # A new Stalwart refuses everything except its setup call.
  if stalwart '["x:Directory/query",{},"c1"]' | grep -q 'bootstrap mode'; then
    echo "Setting up Stalwart"
    stalwart '["x:Bootstrap/set",{"update":{"singleton":{
      "defaultHostname":"'"$MAIL_HOST"'","defaultDomain":"'"$MAIL_DOMAIN"'",
      "requestTlsCertificate":false,"generateDkimKeys":false,
      "dataStore":{"@type":"RocksDb","path":"/var/lib/stalwart/data"},
      "tracer":{"@type":"Stdout","enable":true,"level":"info","ansi":false,"multiline":false}}}},"c1"]' > /dev/null
    restart_mail
    until ! stalwart '["x:Directory/query",{},"c1"]' | grep -q 'bootstrap mode'; do sleep 1; done
  fi
  changed=0
  # Stalwart listens on 8080. In other slots it must also answer on the slot's
  # port, because the addresses it hands out in JMAP replies use that port.
  if [ "$MAIL_PORT" != 8080 ]; then
    listener=$(stalwart '["x:NetworkListener/get",{"properties":["name","bind"]},"c1"]' |
      jq -r --arg bind "[::]:$MAIL_PORT" '.methodResponses[0][1].list[] | select(.name == "http" and (.bind[$bind] | not)) | .id')
    if [ -n "$listener" ]; then
      stalwart '["x:NetworkListener/set",{"update":{"'"$listener"'":{"bind":{"[::]:8080":true,"[::]:'"$MAIL_PORT"'":true}}}},"c1"]' > /dev/null
      changed=1
    fi
  fi
  # Accounts come from the app: Stalwart checks the app's tokens and creates the mailbox on first use.
  if ! stalwart '["x:Directory/query",{},"c1"]' | grep -q '"ids":\["'; then
    echo "Pointing Stalwart at the app for sign-in"
    stalwart '["x:Directory/set",{"create":{"app":{"@type":"Oidc","description":"Workspace app",
      "issuerUrl":"'"$APP_URL"'/api/auth","claimUsername":"preferred_username",
      "usernameDomain":"'"$MAIL_DOMAIN"'","claimName":"name",
      "acceptedAudiences":{"'"$MAIL_URL"'":true}}}},"c1"],
      ["x:Authentication/set",{"update":{"singleton":{"directoryId":"#app"}}},"c2"]' > /dev/null
    changed=1
  fi
  [ "$changed" = 0 ] || restart_mail
  wait_for "$MAIL_URL/healthz/live"
  # Stalwart reads the app's sign-in details once, when it starts. If the app was
  # not answering then, it refuses every token with a 500 until it is restarted.
  # A made-up token gets a 401 when all is well.
  if [ "$(mail_token_status)" != 401 ]; then
    restart_mail
    wait_for "$MAIL_URL/healthz/live"
    [ "$(mail_token_status)" = 401 ] || { echo "Stalwart cannot read the app's sign-in details at $APP_URL/api/auth" >&2; exit 1; }
  fi
}
mail_token_status() { curl -s -o /dev/null -w '%{http_code}' -H 'authorization: Bearer x.y.z' "$MAIL_URL/jmap/session"; }

wait_for_backends() {
  wait_for "$FILES_URL/.well-known/openid-configuration"
  wait_for "$CHAT_URL/_matrix/client/versions"
  wait_for "$TASKS_URL/api/v1/info"
  wait_for "http://$MEET_HOST:$MEET_PORT"
}
