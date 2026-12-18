#!/usr/bin/env bash
# "Continue with Google" for customers. Run ON THE VM as root; safe to run again.
#   set-google-login.sh 1234-abc.apps.googleusercontent.com   the button appears on the login and registration pages
#   set-google-login.sh off                                   the button disappears; accounts stay, connected customers with a password use that
# The client ID is public; there is no client secret. It writes one line to .env and recreates only the api container.
# Details: server/docs/GOOGLE-LOGIN.md
set -euo pipefail
cd /opt/stitchly
umask 077
VALUE="${1:-}"
[ "$VALUE" = off ] && VALUE= || [[ "$VALUE" =~ ^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$ ]] || { echo "Usage: set-google-login.sh <client ID ending in .apps.googleusercontent.com> | off"; exit 1; }
NAME=GOOGLE_CLIENT_ID
if grep -qxF "$NAME=$VALUE" .env; then echo "$NAME is already set"; else
  if grep -q "^$NAME=" .env; then sed -i "s/^$NAME=.*/$NAME=$VALUE/" .env; else printf '\n%s=%s\n' "$NAME" "$VALUE" >> .env; fi
  echo "$NAME written to .env"
fi
docker compose up -d --no-deps api
for _ in $(seq 1 60); do [ "$(docker inspect -f '{{.State.Health.Status}}' stitchly-api-1)" = healthy ] && { echo "api healthy"; exit 0; }; sleep 2; done
echo "api is not healthy"; exit 1
