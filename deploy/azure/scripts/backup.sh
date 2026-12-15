#!/usr/bin/env bash
# Daily Stitchly backup: MongoDB (incl. GridFS images), n8n (SQLite + files incl. encryption-key config), PostgreSQL
# (all databases + roles, incl. Chatwoot), Redis snapshots (Chatwoot's and WAHA's instances), WAHA session storage (SQLite copied consistently), Chatwoot
# uploads (ActiveStorage files), stack config.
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
# PostgreSQL: every database plus roles (pg_dumpall, local socket inside the container); verified to be complete
if docker compose ps --status running -q postgres | grep -q .; then
  docker compose exec -T postgres pg_dumpall -U postgres --clean --if-exists | gzip > "$W/postgres-all.sql.gz"
  gunzip -c "$W/postgres-all.sql.gz" | tail -n 5 | grep -q "PostgreSQL database cluster dump complete"
fi
# Redis: point-in-time RDB snapshot through the admin ACL user (password passed via the container's environment)
if docker compose ps --status running -q redis | grep -q .; then
  docker compose exec -T redis sh -c 'REDISCLI_AUTH="$REDIS_ADMIN_PASSWORD" redis-cli --no-auth-warning --user admin --rdb /tmp/backup.rdb >/dev/null && cat /tmp/backup.rdb && rm -f /tmp/backup.rdb' > "$W/redis.rdb"
  head -c 5 "$W/redis.rdb" | grep -q REDIS
fi
# WAHA's own Redis (queues of its Chatwoot app)
if docker compose ps --status running -q redis-waha | grep -q .; then
  docker compose exec -T redis-waha sh -c 'REDISCLI_AUTH="$REDIS_WAHA_ADMIN_PASSWORD" redis-cli --no-auth-warning --user admin --rdb /tmp/backup.rdb >/dev/null && cat /tmp/backup.rdb && rm -f /tmp/backup.rdb' > "$W/redis-waha.rdb"
  head -c 5 "$W/redis-waha.rdb" | grep -q REDIS
fi
# WAHA sessions (WhatsApp session state + WAHA's own SQLite database). SQLite files are copied with ".backup"
# (consistent while WAHA runs) and integrity-checked; -wal/-shm files are not needed after that.
WAHA=/var/lib/docker/volumes/stitchly_waha_sessions/_data
if [ -d "$WAHA" ]; then
  S=$(mktemp -d); chmod 700 "$S"
  tar -cf - -C "$WAHA" --exclude='*-wal' --exclude='*-shm' --exclude='*.sqlite3' --exclude='*.sqlite' --exclude='*.db' . | tar -xf - -C "$S"
  while IFS= read -r -d '' f; do
    mkdir -p "$S/$(dirname "$f")"
    sqlite3 "$WAHA/$f" ".backup '$S/$f'"
    sqlite3 "$S/$f" "pragma integrity_check;" | grep -qx ok
  done < <(cd "$WAHA" && find . -type f \( -name '*.sqlite3' -o -name '*.sqlite' -o -name '*.db' \) -print0)
  tar -czf "$W/waha-sessions.tgz" -C "$S" .
  rm -rf "$S"
fi
# Chatwoot uploads (attachments, avatars). Database rows are in postgres-all.sql.gz; together they restore Chatwoot.
CW=/var/lib/docker/volumes/stitchly_chatwoot_storage/_data
[ -d "$CW" ] && tar -czf "$W/chatwoot-storage.tgz" -C "$CW" .
tar -czf "$W/config.tgz" -C /opt/stitchly .env compose.yaml Caddyfile Caddyfile.chat mongo-init postgres-init scripts waha-callback
(cd "$W" && sha256sum * > SHA256SUMS)
chmod 600 "$W"/*
if [ -n "${BACKUP_STORAGE_ACCOUNT:-}" ]; then
  export AZCOPY_AUTO_LOGIN_TYPE=MSI AZCOPY_LOG_LOCATION=/var/log/stitchly/azcopy AZCOPY_JOB_PLAN_LOCATION=/var/log/stitchly/azcopy
  mkdir -p /var/log/stitchly/azcopy
  azcopy copy "$W" "https://${BACKUP_STORAGE_ACCOUNT}.blob.core.windows.net/${BACKUP_CONTAINER:-backups}/backups/" --recursive --log-level=ERROR --output-level=quiet
fi
find "$ROOT" -mindepth 1 -maxdepth 1 -type d -mtime +7 -exec rm -rf {} +
echo "$(date -u +%FT%TZ) backup ok $TS $(du -sh "$W" | cut -f1)" >> /var/log/stitchly/backup.log
