#!/usr/bin/env bash
# Daily Stitchly backup: MongoDB (incl. GridFS images), n8n (SQLite + files incl. encryption-key config), stack config.
# Copies to Azure Blob Storage with the VM's managed identity (no keys stored). Keeps 7 days locally; Blob keeps 35.
set -euo pipefail
cd /opt/stitchly
set -a; . ./.env; set +a
TS=$(date -u +%Y%m%dT%H%M%SZ); ROOT=/var/backups/stitchly; W=$ROOT/$TS
mkdir -p "$W"; chmod 700 "$ROOT" "$W"
docker compose exec -T mongo sh -c 'mongodump -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --db boutique_db --archive --gzip --quiet' > "$W/mongo-boutique_db.archive.gz"
N8N=/var/lib/docker/volumes/stitchly_n8n_data/_data
sqlite3 "$N8N/database.sqlite" ".backup '$W/n8n-database.sqlite'"
sqlite3 "$W/n8n-database.sqlite" "pragma integrity_check;" | grep -qx ok
gzip "$W/n8n-database.sqlite"
tar -czf "$W/n8n-files.tgz" -C "$N8N" --exclude='database.sqlite*' .
tar -czf "$W/config.tgz" -C /opt/stitchly .env compose.yaml Caddyfile mongo-init scripts
(cd "$W" && sha256sum * > SHA256SUMS)
chmod 600 "$W"/*
if [ -n "${BACKUP_STORAGE_ACCOUNT:-}" ]; then
  export AZCOPY_AUTO_LOGIN_TYPE=MSI AZCOPY_LOG_LOCATION=/var/log/stitchly/azcopy AZCOPY_JOB_PLAN_LOCATION=/var/log/stitchly/azcopy
  mkdir -p /var/log/stitchly/azcopy
  azcopy copy "$W" "https://${BACKUP_STORAGE_ACCOUNT}.blob.core.windows.net/${BACKUP_CONTAINER:-backups}/backups/" --recursive --log-level=ERROR --output-level=quiet
fi
find "$ROOT" -mindepth 1 -maxdepth 1 -type d -mtime +7 -exec rm -rf {} +
echo "$(date -u +%FT%TZ) backup ok $TS $(du -sh "$W" | cut -f1)" >> /var/log/stitchly/backup.log
