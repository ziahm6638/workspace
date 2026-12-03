#!/bin/sh
# Stops one slot of the dev stack and deletes its data and secrets. The next ./up.sh starts from nothing.
set -eu
. "$(dirname "$0")/stack.sh"
# The compose file needs every secret to have some value before it will parse.
for name in BETTER_AUTH_SECRET CHAT_JWT_SECRET TASKS_OIDC_CLIENT_SECRET TASKS_JWT_SECRET MAIL_ADMIN_PASSWORD FILES_ADMIN_PASSWORD; do
  export "$name=unused"
done
docker compose -f compose.yaml down --volumes --remove-orphans
rm -rf "$SLOT_DIR"
echo "Slot $SLOT is gone."
