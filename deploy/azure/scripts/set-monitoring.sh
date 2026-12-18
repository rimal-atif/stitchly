#!/usr/bin/env bash
# Failure alerts and automation health (Admin -> Automation -> Needs attention). Run ON THE VM as root; safe to run again.
#   set-monitoring.sh on    problems are detected, shown as system alerts, and e-mailed to ALERT_EMAIL
#   set-monitoring.sh off   nothing new is detected; existing alerts can still be read and closed, health.sh e-mails as before
# It writes one line to .env and recreates only the api container (a few seconds). Details: server/docs/MONITORING.md
set -euo pipefail
cd /opt/stitchly
umask 077
case "${1:-}" in on) ON=true ;; off) ON=false ;; *) echo "Usage: set-monitoring.sh on|off"; exit 1 ;; esac
NAME=MONITORING_ENABLED
if grep -qxF "$NAME=$ON" .env; then echo "$NAME is already $ON"; else
  if grep -q "^$NAME=" .env; then sed -i "s/^$NAME=.*/$NAME=$ON/" .env; else printf '\n%s=%s\n' "$NAME" "$ON" >> .env; fi
  echo "$NAME=$ON written to .env"
fi
docker compose up -d --no-deps api
for _ in $(seq 1 60); do [ "$(docker inspect -f '{{.State.Health.Status}}' stitchly-api-1)" = healthy ] && { echo "api healthy"; exit 0; }; sleep 2; done
echo "api is not healthy"; exit 1
