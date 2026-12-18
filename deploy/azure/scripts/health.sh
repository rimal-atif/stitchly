#!/usr/bin/env bash
# Every 5 minutes: containers, restarts, API + DB, PostgreSQL, Redis (incl. no anonymous access), WAHA, Chatwoot
# (public :8443 incl. its database + queue status), per-container memory vs limit, HTTPS
# certificate, disk, memory. Logs every run; on a new problem
# emails the admin alert address through Brevo (at most once per problem per 6 hours).
# Controlled tests: HEALTH_TEST=1 adds a clearly labelled fake problem (to test the alert email);
# HEALTH_DRY=1 logs problems without sending email or touching the alert state.
# While MONITORING_ENABLED=true (scripts/set-monitoring.sh), the same findings plus backups and n8n workflows go to the API
# inside its container: the alerts appear in Admin -> Automation and the API e-mails the admin. This script then e-mails only
# when the API or its database cannot take the report. Details: server/docs/MONITORING.md
set -uo pipefail
cd /opt/stitchly
set -a; . ./.env; set +a
LOG=/var/log/stitchly/health.log; STATE=/var/lib/stitchly-health; mkdir -p "$STATE" /var/log/stitchly
P=(); C=() # C: the same problems as fixed codes ("code subject") for the API
p() { C+=("$1 ${2:-}"); P+=("$3"); }
SERVICES="caddy mongo api n8n task-runners postgres redis redis-waha waha waha-callback chatwoot-web chatwoot-sidekiq caddy-chat"
for s in $SERVICES; do
  st=$(docker compose ps --format '{{.State}} {{.Health}}' "$s" 2>/dev/null)
  case "$st" in running*unhealthy*|"") p container_down "$s" "container $s: ${st:-missing}";; running*) ;; *) p container_down "$s" "container $s: $st";; esac
  id=$(docker compose ps -q "$s"); rc=$(docker inspect -f '{{.RestartCount}}' "$id" 2>/dev/null || echo 0)
  prev=$(cat "$STATE/rc-$s" 2>/dev/null || echo "$rc"); echo "$rc" > "$STATE/rc-$s"
  [ "$rc" -gt "$prev" ] && p container_restarted "$s" "container $s restarted ($rc restarts)"
done
docker compose exec -T postgres pg_isready -U postgres -q 2>/dev/null || p postgres_down "" "PostgreSQL not accepting connections"
docker compose exec -T redis sh -c 'REDISCLI_AUTH="$REDIS_ADMIN_PASSWORD" redis-cli --no-auth-warning --user admin ping' 2>/dev/null | grep -q PONG || p redis_down "" "Redis not answering"
docker compose exec -T redis redis-cli ping 2>&1 | grep -q NOAUTH || p redis_open "" "Redis accepts unauthenticated connections"
docker compose exec -T redis-waha sh -c 'REDISCLI_AUTH="$REDIS_WAHA_ADMIN_PASSWORD" redis-cli --no-auth-warning --user admin ping' 2>/dev/null | grep -q PONG || p waha_redis_down "" "WAHA Redis not answering"
docker compose exec -T redis-waha redis-cli ping 2>&1 | grep -q NOAUTH || p waha_redis_open "" "WAHA Redis accepts unauthenticated connections"
# WAHA: liveness is the container health check; a linked WhatsApp session that is not WORKING is a problem
ws=$(docker compose exec -T waha sh -c 'curl -s -m 5 -H "X-Api-Key: $WAHA_API_KEY_PLAIN" "http://127.0.0.1:3000/api/sessions?all=true"' 2>/dev/null)
echo "$ws" | grep -q '^\[' || p waha_api_down "" "WAHA API not answering"
echo "$ws" | grep -qE '"status":"(FAILED|SCAN_QR_CODE)"' && p waha_session "" "WAHA session needs attention: $(echo "$ws" | grep -oE '"name":"[^"]*","status":"(FAILED|SCAN_QR_CODE)"' | head -3 | tr '\n' ' ')"
scripts/waha-firewall.sh check || p waha_firewall "" "WAHA's outbound limits are missing (run scripts/waha-firewall.sh install)"
# Any container above 90 % of its memory limit (it would be OOM-killed and restarted at 100 %)
while read -r name pct; do pct=${pct%.*}; pct=${pct%\%}; [ "${pct:-0}" -ge 90 ] || continue; s=${name#stitchly-}; s=${s%-1}; m="container $name at ${pct}% of its memory limit"
  case " $SERVICES " in *" $s "*) p container_memory "$s" "$m";; *) P+=("$m");; esac; done \
  < <(docker stats --no-stream --format '{{.Name}} {{.MemPerc}}' 2>/dev/null)
cw=$(curl -s --max-time 15 "https://$SITE_ADDRESS:8443/api" || true)
echo "$cw" | grep -q '"data_services":"ok"' && echo "$cw" | grep -q '"queue_services":"ok"' || p chatwoot_down "" "Chatwoot (:8443) check failed: ${cw:0:120}"
h=$(curl -s --max-time 15 "https://$SITE_ADDRESS/api/health" || true)
echo "$h" | grep -q '"database":"connected"' || p api_public_down "" "public API/DB check failed: ${h:0:120}"
end=$(echo | openssl s_client -servername "$SITE_ADDRESS" -connect "$SITE_ADDRESS:443" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
if [ -n "$end" ]; then days=$(( ($(date -d "$end" +%s) - $(date +%s)) / 86400 )); [ "$days" -lt 14 ] && P+=("TLS certificate expires in $days days"); else P+=("TLS certificate unreadable"); days=?; fi
disk=$(df --output=pcent / | tail -1 | tr -dc 0-9); [ "$disk" -ge 85 ] && P+=("disk ${disk}% full")
mem=$(free -m | awk '/Mem:/ {print $7}'); [ "$mem" -lt 400 ] && p memory_low "" "low memory: ${mem} MB available"
load=$(cut -d' ' -f1 /proc/loadavg)
[ -n "${HEALTH_TEST:-}" ] && P+=("CONTROLLED TEST of the Stitchly alert email - no action needed")

# ---- The report for the API (only while the monitoring is switched on; never in a test or dry run)
BACKUPS=/var/backups/stitchly
stamp() { echo "${1:0:4}-${1:4:2}-${1:6:2}T${1:9:2}:${1:11:2}:${1:13:2}Z"; }
# One backup: ok | incomplete | files_missing | checksum_failed | not_copied. Good checksums are read only once.
backup_state() {
  local d=$BACKUPS/$1 f
  [ -s "$d/SHA256SUMS" ] || { echo incomplete; return; }
  for f in mongo-boutique_db.archive.gz n8n-database.sqlite.gz postgres-all.sql.gz; do [ -s "$d/$f" ] || { echo files_missing; return; }; done
  if [ "$(cat "$STATE/backup-checked" 2>/dev/null)" != "$1" ]; then
    (cd "$d" && sha256sum -c --quiet SHA256SUMS) >/dev/null 2>&1 || { echo checksum_failed; return; }
  fi
  grep -q " backup ok $1 " /var/log/stitchly/backup.log || { echo not_copied; return; }
  echo "$1" > "$STATE/backup-checked"; echo ok
}
backups_json() {
  local b st newest="" good=null tested=null
  [ -d "$BACKUPS" ] || { echo null; return; }
  while read -r b; do
    # (a backup that is being made right now is not judged)
    if [ ! -s "$BACKUPS/$b/SHA256SUMS" ] || ! grep -q " backup ok $b " /var/log/stitchly/backup.log; then
      [ $(( $(date +%s) - $(date -d "$(stamp "$b")" +%s) )) -lt 2700 ] && continue
    fi
    st=$(backup_state "$b"); [ -n "$newest" ] || newest=$st
    case $st in ok|not_copied) good="\"$(stamp "$b")\""; break;; esac
  done < <(ls -1 "$BACKUPS" | grep -E '^[0-9]{8}T[0-9]{6}Z$' | sort -r)
  [ -s "$STATE/restore-tested" ] && tested="\"$(head -c 20 "$STATE/restore-tested")\""
  # (no backup at all is reported by its missing date)
  echo "{\"newest\":\"${newest:-ok}\",\"lastGoodAt\":$good,\"restoreTestedAt\":$tested}"
}
# Required n8n workflows: active, and how many of the newest automatic runs failed in a row. Read-only; empty = could not be read.
workflows_json() {
  sqlite3 -readonly -cmd '.timeout 3000' /var/lib/docker/volumes/stitchly_n8n_data/_data/database.sqlite "
    with w(k,id) as (values ('poller','YynXp3SAiHqwsAIw'),('router','BJXglQNqH4jACc0k'),('send_email','7uin4mw82sqi2Uo6'),('signed_request','Chbq42dPGVKeaL1L'),
      ('error_alert','P6xYdcPwrUf5leoI'),('welcome','ncfIlyPVD22Tg3nn'),('order_confirmation','OAcYvYVUVEn4FrwO'),('order_status','Hi6U4tf8zwi6gFOQ'),
      ('order_cancellation','FgnqYDX9rkZblWlN'),('shipping','2ga5cFcy5jQn1SJt'),('low_stock','cWF76GUaUEXkfJlF'),('out_of_stock','kPM2XrLAbyTCdwID'),('recovery_review','YMvbBSF0GkFV2nzy'))
    select json_group_object(k, json_object('active', json(case when exists(select 1 from workflow_entity x where x.id=w.id and x.active=1) then 'true' else 'false' end),
      'failures', (select min(count(*),1000) from execution_entity e where e.workflowId=w.id and e.mode<>'manual' and e.status in ('error','crashed')
        and e.id > coalesce((select max(s.id) from execution_entity s where s.workflowId=w.id and s.status='success'),0)))) from w" 2>/dev/null
}
REPORTED=off
if [ "${MONITORING_ENABLED:-}" = true ] && [ -z "${HEALTH_TEST:-}${HEALTH_DRY:-}" ]; then
  wf=$(workflows_json); cert=$days; [ "$cert" = "?" ] && cert=null
  report=$(printf '%s\n' "${C[@]+"${C[@]}"}" | jq -R -s --argjson disk "${disk:-null}" --argjson cert "$cert" --argjson wf "${wf:-null}" --argjson bk "$(backups_json)" --arg since "$(cat "$STATE/outage-since" 2>/dev/null)" \
    '{problems:[split("\n")[]|select(length>0)|split(" ")|{code:.[0],subject:(.[1]//"")}],disk:$disk,certDays:$cert,workflows:$wf,backup:$bk,outageSince:(if $since=="" then null else $since end)}')
  REPORTED=$(printf '%s' "$report" | timeout 60 docker compose exec -T api node scripts/sendHostReport.js 2>/dev/null | tail -1)
  case "$REPORTED" in
    handled) rm -f "$STATE/outage-since" "$STATE/alerted" ;;
    disabled) ;;
    *) REPORTED=failed; echo "$(date -u +%FT%TZ) REPORT the API did not take the monitoring report" >> "$LOG"
       case " ${C[*]-} " in *" api_public_down "*) [ -s "$STATE/outage-since" ] || date -u +%FT%TZ > "$STATE/outage-since" ;; esac ;;
  esac
fi

if [ ${#P[@]} -eq 0 ]; then
  used=$(free -m | awk '/Mem:/ {print $3}'); swap=$(free -m | awk '/Swap:/ {print $3}')
  echo "$(date -u +%FT%TZ) OK disk=${disk}% memfree=${mem}MB memused=${used}MB swap=${swap}MB load=$load cert_days=$days" >> "$LOG"; rm -f "$STATE/alerted"; exit 0
fi
msg=$(printf '%s; ' "${P[@]}"); echo "$(date -u +%FT%TZ) PROBLEM $msg" >> "$LOG"
[ -n "${HEALTH_DRY:-}" ] && { echo "dry run: $msg"; exit 1; }
[ "$REPORTED" = handled ] && exit 1 # the API e-mails the admin
last=$(stat -c %Y "$STATE/alerted" 2>/dev/null || echo 0)
if [ $(( $(date +%s) - last )) -gt 21600 ] && [ -n "${BREVO_API_KEY:-}" ] && [ -n "${ALERT_EMAIL:-}" ]; then
  body=$(jq -n --arg to "$ALERT_EMAIL" --arg from "${ALERT_SENDER:-$ALERT_EMAIL}" --arg m "$msg" --arg h "$SITE_ADDRESS" \
    '{sender:{name:"Stitchly monitor",email:$from},to:[{email:$to}],subject:("Stitchly server problem: "+$h),textContent:("Health check found: "+$m+"\nLog: /var/log/stitchly/health.log on the VM.")}')
  curl -s --max-time 15 -o "$STATE/last-send-body" -w '%{http_code}' -H "api-key: $BREVO_API_KEY" -H 'content-type: application/json' -d "$body" https://api.brevo.com/v3/smtp/email > "$STATE/last-send"; grep -q '^20' "$STATE/last-send" && touch "$STATE/alerted"
  [ -n "${HEALTH_TEST:-}" ] && echo "alert send HTTP status: $(cat "$STATE/last-send")"
fi
exit 1
