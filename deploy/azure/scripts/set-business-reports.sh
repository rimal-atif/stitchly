#!/usr/bin/env bash
# Daily and weekly business reports (Admin -> Automation -> Business reports). Run ON THE VM as root; safe to run again.
#   set-business-reports.sh on    reports are made at 08:00 Pakistan time (weekly: Monday) and e-mailed to ALERT_EMAIL, from the next due time on
#   set-business-reports.sh off   nothing is made or e-mailed; stored reports can still be read
# It writes one line to .env and recreates only the api container (a few seconds). Details: server/docs/BUSINESS-REPORTS.md
set -euo pipefail
cd /opt/stitchly
umask 077
case "${1:-}" in on) ON=true ;; off) ON=false ;; *) echo "Usage: set-business-reports.sh on|off"; exit 1 ;; esac
NAME=BUSINESS_REPORTS_ENABLED
if grep -qxF "$NAME=$ON" .env; then echo "$NAME is already $ON"; else
  if grep -q "^$NAME=" .env; then sed -i "s/^$NAME=.*/$NAME=$ON/" .env; else printf '\n%s=%s\n' "$NAME" "$ON" >> .env; fi
  echo "$NAME=$ON written to .env"
fi
docker compose up -d --no-deps api
for _ in $(seq 1 60); do [ "$(docker inspect -f '{{.State.Health.Status}}' stitchly-api-1)" = healthy ] && { echo "api healthy"; exit 0; }; sleep 2; done
echo "api is not healthy"; exit 1
