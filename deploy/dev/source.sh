#!/bin/sh
# Starts a slot's four backends and runs the app from the source in ../../app
# on this machine, restarting it when a file changes. Stop it with Ctrl-C; the
# backends keep running. Accounts and keys are the same ones ./up.sh uses, so
# you can switch between the two.
set -eu
. "$(dirname "$0")/stack.sh"
APP_FROM_SOURCE=1
load_secrets

# The app in a container would hold the same port.
compose rm -sf app > /dev/null 2>&1 || true
app=../../app
[ -d "$app/node_modules" ] || (cd "$app" && bun install)
(
  cd "$app"
  export PUBLIC_URL="$APP_URL" PORT="$APP_PORT" DEV_UI_URL="$UI_URL" DATA_DIR="$APP_DATA"
  export SMTP_HOST=127.0.0.1 SMTP_FROM="Workspace <workspace@$MAIL_DOMAIN>" SMTP_STARTTLS=false
  exec bun run dev
) &
trap 'trap - INT TERM EXIT; kill 0' INT TERM EXIT
wait_for "$APP_URL/api/health"

# The backends read the app's sign-in details when they start, so they come second.
compose up -d mail files chat tasks meet sink
setup_mail
wait_for_backends

echo
echo "Slot $SLOT: the app runs from source."
echo "  Interface, reloading as you edit: $UI_URL"
echo "  Server, for curl and ./smoke.sh:  $APP_URL"
echo "  Email the app sends:              $SINK_URL"
wait
