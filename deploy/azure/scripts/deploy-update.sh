#!/usr/bin/env bash
# Run on your PC (Git Bash) from the repo root to ship code changes to the VM:
#   bash deploy/azure/scripts/deploy-update.sh            # API + config
# Uploads the server code, rebuilds the API image and restarts changed services. The storefront is NOT deployed here:
# it is hosted on Vercel only (deploy/vercel/README.md); this host redirects page requests there.
# Note: "docker compose up -d" recreates any service whose compose definition changed since it was started.
set -euo pipefail
HOST=azureuser@stitchly.southindia.cloudapp.azure.com; KEY="$HOME/.ssh/stitchly_azure"; SITE=https://stitchly.southindia.cloudapp.azure.com
tar -czf - --exclude=node_modules --exclude=uploads --exclude=catalogue-import --exclude=tests --exclude=docs --exclude='.env' -C server . | ssh -i "$KEY" "$HOST" 'rm -rf /opt/stitchly/server.new && mkdir -p /opt/stitchly/server.new && tar -xzf - -C /opt/stitchly/server.new && rm -rf /opt/stitchly/server && mv /opt/stitchly/server.new /opt/stitchly/server'
# caddy-chat (Chatwoot on :8443) runs with its admin API off, so it is restarted (~1 s) instead of reloaded.
# Caddyfile is bind-mounted into Caddy: update it IN PLACE (cat), never replace the file, otherwise the
# running Caddy keeps reading the old copy (bind mounts follow the original inode).
tar -czf - -C deploy/azure compose.yaml mongo-init postgres-init scripts env.example | ssh -i "$KEY" "$HOST" 'tar -xzf - -C /opt/stitchly'
ssh -i "$KEY" "$HOST" 'cat > /opt/stitchly/Caddyfile' < deploy/azure/Caddyfile
ssh -i "$KEY" "$HOST" 'cat > /opt/stitchly/Caddyfile.chat' < deploy/azure/Caddyfile.chat
ssh -i "$KEY" "$HOST" 'cd /opt/stitchly && docker compose build api && docker compose up -d && docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile && docker compose restart caddy-chat && docker compose ps'
curl -fsS "$SITE/api/health"; echo
