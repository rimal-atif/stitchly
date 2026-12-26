# Docker in Stitchly

| Where | What runs there | Docker? |
|---|---|---|
| **Your computer** (development, evaluation) | React app and Express API with `npm run dev` | Not needed. Optional: [MongoDB](compose.mongo.yaml) and [n8n](compose.n8n.yaml) |
| **Azure VM** (production backend) | Express API, MongoDB, n8n, Chatwoot, WAHA and their databases | Yes: [deploy/azure/compose.yaml](../deploy/azure/compose.yaml) |
| **Vercel** (production storefront) | The built React app | No. The frontend is never in a container |

To try the shop you need no container at all: see the [main README](../README.md).

## 1. Local services

**Prerequisites:** Docker Desktop (Windows, macOS) or Docker Engine with the Compose plugin (Linux), about 2 GB of free
memory for n8n, and free ports 5678 (n8n) and 27017 (MongoDB).

| Service | Image / build | Purpose | Ports | Required environment variables | Persistent data |
|---|---|---|---|---|---|
| `mongo` | `mongo:9.0.9` | Database for the API, if MongoDB is not installed | `127.0.0.1:27017` (`MONGO_PORT`) | none | volume `stitchly-local-mongo_mongo_data` |
| `n8n` | `n8nio/n8n:3.5.4` | Runs the [exported workflows](../automation/n8n/README.md) | `127.0.0.1:5678` (`N8N_PORT`) | `N8N_ENCRYPTION_KEY`, `N8N_RUNNERS_AUTH_TOKEN` | volume `stitchly-local-n8n_n8n_data` |
| `task-runners` | `n8nio/runners:3.5.4` | Runs n8n's JavaScript nodes in a separate container | none | `N8N_RUNNERS_AUTH_TOKEN` | none |

All ports are open to your computer only. The local MongoDB has no login: never use it for real data.

**MongoDB** needs no settings. From this folder (`docker/`):

```bash
docker compose -f compose.mongo.yaml up -d --wait
```

**n8n** needs a settings file. PowerShell: `Copy-Item .env.example .env`

```bash
cp .env.example .env
```

Fill in the two empty values; create each one with
`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Then:

```bash
docker compose -f compose.n8n.yaml up -d --wait
```

The first start takes two to three minutes while n8n prepares its database; `--wait` returns when it is ready. Then follow
[automation/n8n/README.md](../automation/n8n/README.md) to import the workflows.

**Commands** (from `docker/`; for MongoDB use `compose.mongo.yaml` and the service `mongo`):

| Task | Command |
|---|---|
| Check the configuration | `docker compose -f compose.n8n.yaml config --quiet` |
| Status and health | `docker compose -f compose.n8n.yaml ps` |
| Logs | `docker compose -f compose.n8n.yaml logs -f n8n` |
| Restart | `docker compose -f compose.n8n.yaml restart n8n` |
| Stop, keep the data | `docker compose -f compose.n8n.yaml down` |
| Stop and **delete the data** | `docker compose -f compose.n8n.yaml down -v` |

## 2. Production stack (for reference)

[deploy/azure/compose.yaml](../deploy/azure/compose.yaml) is **production-specific**: it expects the public host name,
HTTPS certificates, a firewall rule set and accounts at outside services. It is not meant to be started on a laptop.
Installation, security and daily operation are described in [deploy/azure/README.md](../deploy/azure/README.md).

*Role:* **hosting** = serves the shop, **automation** and **support** = infrastructure around it.

| Service | Image / build | Purpose | Ports | Required environment variables | Persistent data |
|---|---|---|---|---|---|
| `caddy` | `caddy:2.10-alpine` | Hosting: HTTPS and reverse proxy for the API and webhooks | 80, 443 (public) | `SITE_ADDRESS` | `caddy_data`, `caddy_config` |
| `api` | built from [server/Dockerfile](../server/Dockerfile) (Node 24) | Hosting: the Express API | none (through Caddy) | `JWT_SECRET`, `MONGO_APP_USER`, `MONGO_APP_PASSWORD`, `N8N_INBOUND_SECRET`, `SITE_ADDRESS` | none (images are in MongoDB) |
| `mongo` | `mongo:9.0.9` | Hosting: products, customers, orders, images | 27017, VM only | `MONGO_ROOT_USER`, `MONGO_ROOT_PASSWORD`, `MONGO_APP_USER`, `MONGO_APP_PASSWORD` | `stitchly_mongo_data` |
| `n8n` | `n8nio/n8n:3.5.4` | Automation: e-mails and admin alerts | 5678, VM only; `/webhook/*` through Caddy | `N8N_ENCRYPTION_KEY`, `N8N_RUNNERS_AUTH_TOKEN`, `SITE_ADDRESS` | `stitchly_n8n_data` |
| `task-runners` | `n8nio/runners:3.5.4` | Automation: runs n8n's JavaScript | none | `N8N_RUNNERS_AUTH_TOKEN` | none |
| `postgres` | `pgvector/pgvector:0.8.1-pg16` | Support: Chatwoot's database | none | `POSTGRES_SUPERUSER_PASSWORD`, `CHATWOOT_DB_PASSWORD` | `stitchly_postgres_data` |
| `redis` | `redis:7.4.6-alpine` | Support: Chatwoot's queues | none | `REDIS_ADMIN_PASSWORD`, `REDIS_CHATWOOT_PASSWORD` | `stitchly_redis_data` |
| `chatwoot-web` | `chatwoot/chatwoot:v4.20.3-ce` | Support: agent workspace and live chat | 3002, VM only | `CHATWOOT_SECRET_KEY_BASE`, `CHATWOOT_DB_PASSWORD`, `REDIS_CHATWOOT_PASSWORD`, the three `CHATWOOT_AR_…` keys, `ALERT_SENDER`, `SITE_ADDRESS` | `stitchly_chatwoot_storage` |
| `chatwoot-sidekiq` | same image | Support: Chatwoot's background jobs | none | same as `chatwoot-web` | shares `stitchly_chatwoot_storage` |
| `caddy-chat` | `caddy:2.10-alpine` | Support: HTTPS for Chatwoot | 8443 (public) | `SITE_ADDRESS`, `SERVER_PUBLIC_IP` | `caddy_chat_config`, shares `caddy_data` |
| `waha` | `devlikeapro/waha:gows-2026.11.1` | Support: connects the shop's WhatsApp number to Chatwoot | none | `WAHA_API_KEY`, `WAHA_API_KEY_PLAIN`, `WAHA_DASHBOARD_PASSWORD`, `WAHA_WEBHOOK_HMAC_KEY`, `REDIS_WAHA_PASSWORD` | `stitchly_waha_sessions` |
| `redis-waha` | `redis:7.4.6-alpine` | Support: WAHA's queues, separate from Chatwoot | none | `REDIS_WAHA_ADMIN_PASSWORD`, `REDIS_WAHA_PASSWORD` | `stitchly_redis_waha_data` |
| `waha-callback` | `node:24-alpine` with [waha-callback](../deploy/azure/waha-callback) | Support: checks the signature of Chatwoot's callbacks to WAHA | none | `WAHA_CALLBACK_SECRET` | none |

Every variable, its purpose and which script fills it in: [deploy/azure/env.example](../deploy/azure/env.example). Optional
ones have a default; a missing required one stops Compose with a message that names it.

**Check the file without starting anything** (needs no real value; from the project root):

```bash
npm run check:compose
```

**Operating the live stack** (only its administrator, on the VM in `/opt/stitchly`):

| Task | Command |
|---|---|
| Status and health | `sudo docker compose ps` |
| Logs of one service | `sudo docker compose logs --tail 100 api` |
| Apply a changed setting to one service | `sudo docker compose up -d --no-deps api` |
| Restart one service | `sudo docker compose restart api` |

- **Never** run `docker compose down -v` there: `-v` deletes the volumes, which hold the shop's data.
- Restart services one at a time. MongoDB, PostgreSQL and both Redis services keep their data in the volumes above.
- `api`, `mongo`, `n8n`, `chatwoot-web` and most others have health checks; a five-minute check e-mails the admin when one
  fails. Backups of the databases and settings run every night.

## 3. Secrets

- Compose files contain only names such as `${JWT_SECRET:?…}`. Real values are in `.env` files, which `.gitignore` excludes.
- Keep `N8N_ENCRYPTION_KEY` for as long as you keep the n8n volume: credentials saved with it cannot be read with another key.
- Never paste the output of `docker compose config` into a report or an issue: it prints the values it filled in.
