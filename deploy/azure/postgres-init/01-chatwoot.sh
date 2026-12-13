#!/bin/sh
# Runs once on an empty PostgreSQL volume: a dedicated database and a restricted owner for Chatwoot.
# Extensions that need superuser rights are created here, so the chatwoot user never needs them.
set -eu
psql -v ON_ERROR_STOP=1 --username postgres --dbname postgres <<SQL
CREATE ROLE chatwoot LOGIN PASSWORD '${CHATWOOT_DB_PASSWORD}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
CREATE DATABASE chatwoot OWNER chatwoot;
REVOKE ALL ON DATABASE chatwoot FROM PUBLIC;
REVOKE ALL ON DATABASE postgres FROM PUBLIC;
SQL
psql -v ON_ERROR_STOP=1 --username postgres --dbname chatwoot <<'SQL'
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO chatwoot;
SQL
