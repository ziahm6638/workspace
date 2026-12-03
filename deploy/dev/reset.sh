#!/bin/sh
# Stops the dev stack and deletes its data and secrets. The next ./up.sh starts from nothing.
set -eu
cd "$(dirname "$0")"
[ -f .env ] || : > .env
docker compose down --volumes --remove-orphans
rm -f .env
