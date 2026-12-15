#!/usr/bin/env bash
# Ships the committed BACKEND to the Azure VM. Run on your PC (Git Bash) from the repo root:
#   bash deploy/azure/scripts/deploy-update.sh            # API: server code -> rebuild and restart ONLY the api container
#   bash deploy/azure/scripts/deploy-update.sh caddy      # Caddyfile + Caddyfile.chat -> validate and reload
#   bash deploy/azure/scripts/deploy-update.sh config     # compose.yaml, scripts, env.example -> copied, nothing restarted
# The storefront is deployed separately, on Vercel only (deploy/vercel/README.md).
# After "config", recreate just the service you changed: sudo docker compose up -d --no-deps <service>
# Never run a plain "docker compose up -d" for a routine update: it can also recreate the databases, Redis and n8n.
set -euo pipefail
API_HOST=stitchly-api.southindia.cloudapp.azure.com
BRANCH=deploy/production
vm() { ssh -i "$HOME/.ssh/stitchly_azure" -o BatchMode=yes "azureuser@$API_HOST" "$@"; }
# Only the exact pushed commit is shipped, never uncommitted files; autocrlf off keeps LF line endings
pack() { git -c core.autocrlf=false archive --format=tar.gz "$@"; }

[ "$(git rev-parse --abbrev-ref HEAD)" = "$BRANCH" ] || { echo "Switch to $BRANCH first"; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "Commit your changes first"; exit 1; }
[ "$(git rev-parse HEAD)" = "$(git ls-remote origin "refs/heads/$BRANCH" | cut -f1)" ] || { echo "Push $BRANCH first"; exit 1; }

case "${1:-api}" in
api)
  pack HEAD:server | vm 'set -e; cd /opt/stitchly; sudo rm -rf server.new; sudo mkdir server.new; sudo tar -xzf - -C server.new
    sudo rm -rf server.new/tests server.new/docs server.new/catalogue-import
    sudo rm -rf server.prev; sudo mv server server.prev; sudo mv server.new server'
  vm 'cd /opt/stitchly
    healthy() { for i in $(seq 1 60); do [ "$(sudo docker inspect -f "{{.State.Health.Status}}" stitchly-api-1)" = healthy ] && return 0; sleep 2; done; return 1; }
    sudo docker tag stitchly-api:latest stitchly-api:previous
    if sudo docker compose build api >/tmp/stitchly-build.log 2>&1 && sudo docker compose up -d --no-deps api && healthy; then echo "api healthy"; exit 0; fi
    echo "Deploy failed: going back to the previous version"; tail -20 /tmp/stitchly-build.log
    sudo docker tag stitchly-api:previous stitchly-api:latest; sudo rm -rf server; sudo mv server.prev server
    sudo docker compose up -d --no-deps api; healthy && echo "previous version is running"; exit 1'
  ;;
caddy)
  # Written in place (tee), never replaced: the containers keep reading the original file (bind mount)
  for f in Caddyfile Caddyfile.chat; do
    git show "HEAD:deploy/azure/$f" | vm "cat > /tmp/$f.new && sudo docker exec -i stitchly-caddy-1 caddy validate --adapter caddyfile --config - < /tmp/$f.new >/dev/null 2>&1 || { echo '$f is not valid, nothing changed'; exit 1; }"
  done
  vm 'set -e; cd /opt/stitchly; for f in Caddyfile Caddyfile.chat; do sudo tee $f < /tmp/$f.new >/dev/null; rm /tmp/$f.new; done
    sudo docker exec stitchly-caddy-1 caddy reload --config /etc/caddy/Caddyfile 2>/dev/null
    sudo docker compose restart caddy-chat' # its admin API is off, so it restarts (about 1 s)
  ;;
config)
  pack HEAD:deploy/azure compose.yaml env.example scripts mongo-init postgres-init waha-callback | vm 'sudo sh -c "umask 022; tar -xzf - -C /opt/stitchly --no-same-owner --no-same-permissions" && sudo chmod 755 /opt/stitchly/scripts/*.sh && cd /opt/stitchly && sudo docker compose config --quiet && echo "compose.yaml is valid; nothing was restarted"'
  ;;
*) echo "Usage: deploy-update.sh [api|caddy|config]"; exit 1 ;;
esac
curl -fsS --retry 5 --retry-all-errors --retry-delay 3 "https://$API_HOST/api/health"; echo
