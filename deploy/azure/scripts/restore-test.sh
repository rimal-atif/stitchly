#!/usr/bin/env bash
# Proves that the newest daily backup can be restored. Run ON THE VM as root, about once a month.
# MongoDB and PostgreSQL are restored into two temporary containers without a network, counted, and removed again; the live
# databases are never touched. A successful test is recorded for the monitoring (server/docs/MONITORING.md).
set -euo pipefail
cd /opt/stitchly
B=/var/backups/stitchly/$(ls /var/backups/stitchly | grep -E '^[0-9]{8}T[0-9]{6}Z$' | sort | tail -1)
(cd "$B" && sha256sum -c --quiet SHA256SUMS); echo "backup $B: checksums ok"
PG=stitchly-restore-test-pg; MG=stitchly-restore-test-mongo
trap 'docker stop "$PG" "$MG" >/dev/null 2>&1 || true' EXIT
docker run -d --rm --name "$PG" --network none --memory 600m -e POSTGRES_HOST_AUTH_METHOD=trust "$(docker inspect -f '{{.Config.Image}}' stitchly-postgres-1)" >/dev/null
docker run -d --rm --name "$MG" --network none --memory 600m "$(docker inspect -f '{{.Config.Image}}' stitchly-mongo-1)" >/dev/null
for _ in $(seq 60); do docker exec "$PG" pg_isready -U postgres -h 127.0.0.1 -q && break; sleep 1; done
for _ in $(seq 60); do docker exec "$MG" mongosh --quiet --eval 'db.runCommand({ping:1}).ok' >/dev/null 2>&1 && break; sleep 1; done
# (the dump also recreates the role "postgres" itself, which reports an error; the counts below decide)
gunzip -c "$B/postgres-all.sql.gz" | docker exec -i "$PG" psql -U postgres -q >/dev/null 2>&1 || true
docker exec -i "$MG" mongorestore --archive --gzip --quiet < "$B/mongo-boutique_db.archive.gz"
pg=$(docker exec "$PG" psql -U postgres -d chatwoot -At -c "select (select count(*) from accounts)||' '||(select count(*) from inboxes)||' '||(select count(*) from conversations)||' '||(select count(*) from messages)")
mg=$(docker exec "$MG" mongosh --quiet boutique_db --eval 'print(["products","categories","users","orders"].map(n=>db[n].countDocuments()).join(" "))')
echo "PostgreSQL: accounts inboxes conversations messages = $pg"; echo "MongoDB: products categories users orders = $mg"
[[ "$pg" =~ ^[1-9][0-9]*\ [1-9] ]] && [[ "$mg" =~ ^[1-9][0-9]*\ [1-9][0-9]*\ [1-9] ]] || { echo "restore test FAILED"; exit 1; }
mkdir -p /var/lib/stitchly-health; date -u +%FT%TZ > /var/lib/stitchly-health/restore-tested
echo "restore test ok"
