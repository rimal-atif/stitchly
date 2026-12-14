#!/usr/bin/env bash
# Run on your PC (Git Bash) from the repo root to ship code changes to the VM:
#   bash deploy/azure/scripts/deploy-update.sh            # API + storefront + config
# Rebuilds the storefront with the public API URL, uploads, rebuilds the API image and restarts changed services.
# Note: "docker compose up -d" recreates any service whose compose definition changed since it was started.
set -euo pipefail
HOST=azureuser@stitchly.southindia.cloudapp.azure.com; KEY="$HOME/.ssh/stitchly_azure"; SITE=https://stitchly.southindia.cloudapp.azure.com
OUT=$(mktemp -d)
# Chatwoot website widget: public inbox token (not a secret)
CHATWOOT_WEBSITE_TOKEN=9UoCeA3M9CZWFAbwZhSx72Tb
(cd client && VITE_API_BASE_URL=$SITE/api VITE_API_TIMEOUT_MS=15000 VITE_CHATWOOT_BASE_URL=$SITE:8443 VITE_CHATWOOT_WEBSITE_TOKEN=$CHATWOOT_WEBSITE_TOKEN npx vite build --outDir "$OUT/web" --emptyOutDir)
tar -czf - --exclude=node_modules --exclude=uploads --exclude=catalogue-import --exclude=tests --exclude=docs --exclude='.env' -C server . | ssh -i "$KEY" "$HOST" 'rm -rf /opt/stitchly/server.new && mkdir -p /opt/stitchly/server.new && tar -xzf - -C /opt/stitchly/server.new && rm -rf /opt/stitchly/server && mv /opt/stitchly/server.new /opt/stitchly/server'
# caddy-chat (Chatwoot on :8443) runs with its admin API off, so it is restarted (~1 s) instead of reloaded.
# web/ and Caddyfile are bind-mounted into Caddy: update them IN PLACE (rsync / cat), never replace the directory or
# file, otherwise the running Caddy keeps serving the old copy (bind mounts follow the original inode).
tar -czf - -C "$OUT" web | ssh -i "$KEY" "$HOST" 'rm -rf /opt/stitchly/web.new && mkdir /opt/stitchly/web.new && tar -xzf - -C /opt/stitchly/web.new --strip-components=1 && rsync -a --delete /opt/stitchly/web.new/ /opt/stitchly/web/ && rm -rf /opt/stitchly/web.new'
tar -czf - -C deploy/azure compose.yaml mongo-init postgres-init scripts env.example | ssh -i "$KEY" "$HOST" 'tar -xzf - -C /opt/stitchly'
ssh -i "$KEY" "$HOST" 'cat > /opt/stitchly/Caddyfile' < deploy/azure/Caddyfile
ssh -i "$KEY" "$HOST" 'cat > /opt/stitchly/Caddyfile.chat' < deploy/azure/Caddyfile.chat
ssh -i "$KEY" "$HOST" 'cd /opt/stitchly && docker compose build api && docker compose up -d && docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile && docker compose restart caddy-chat && docker compose ps'
rm -rf "$OUT"
curl -fsS "$SITE/api/health"; echo
