#!/usr/bin/env bash
# Cancelling an order through the Admin Assistant (Admin -> Assistant). Run ON THE VM as root; safe to run again.
#   set-assistant-cancellations.sh on    the assistant can prepare the cancellation of one order, which the admin then confirms
#   set-assistant-cancellations.sh off   it cannot; a preview that is still open is refused. Everything else keeps working
# It writes one line to .env and recreates only the api container (a few seconds).
set -euo pipefail
cd /opt/stitchly
umask 077
case "${1:-}" in on) ON=true ;; off) ON=false ;; *) echo "Usage: set-assistant-cancellations.sh on|off"; exit 1 ;; esac
NAME=ADMIN_ASSISTANT_CANCEL_ACTIONS_ENABLED
if grep -qxF "$NAME=$ON" .env; then echo "$NAME is already $ON"; else
  if grep -q "^$NAME=" .env; then sed -i "s/^$NAME=.*/$NAME=$ON/" .env; else printf '\n%s=%s\n' "$NAME" "$ON" >> .env; fi
  echo "$NAME=$ON written to .env"
fi
docker compose up -d --no-deps api
for _ in $(seq 1 60); do [ "$(docker inspect -f '{{.State.Health.Status}}' stitchly-api-1)" = healthy ] && { echo "api healthy"; exit 0; }; sleep 2; done
echo "api is not healthy"; exit 1
