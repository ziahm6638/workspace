#!/bin/sh
# Starts the dev stack: the app and the four backends, wired for one login.
# Safe to run again. ./reset.sh throws everything away.
# WS_DEV_SLOT=1 ./up.sh starts a second, separate copy; see stack.sh.
set -eu
. "$(dirname "$0")/stack.sh"
load_secrets

compose up -d --build --wait app
compose up -d
setup_mail
wait_for_backends

echo
echo "Slot $SLOT: the app is at $APP_URL"
echo "Email the app sends is caught at $SINK_URL"
echo "Create an account there, then run ./smoke.sh to check all four backends."
