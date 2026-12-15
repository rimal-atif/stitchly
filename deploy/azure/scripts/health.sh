#!/usr/bin/env bash
# Every 5 minutes: containers, restarts, API + DB, PostgreSQL, Redis (incl. no anonymous access), WAHA, Chatwoot
# (public :8443 incl. its database + queue status), per-container memory vs limit, HTTPS
# certificate, disk, memory. Logs every run; on a new problem
# emails the admin alert address through Brevo (at most once per problem per 6 hours).
# Controlled tests: HEALTH_TEST=1 adds a clearly labelled fake problem (to test the alert email);
# HEALTH_DRY=1 logs problems without sending email or touching the alert state.
set -uo pipefail
cd /opt/stitchly
set -a; . ./.env; set +a
LOG=/var/log/stitchly/health.log; STATE=/var/lib/stitchly-health; mkdir -p "$STATE" /var/log/stitchly
P=()
for s in caddy mongo api n8n task-runners postgres redis redis-waha waha waha-callback chatwoot-web chatwoot-sidekiq caddy-chat; do
  st=$(docker compose ps --format '{{.State}} {{.Health}}' "$s" 2>/dev/null)
  case "$st" in running*unhealthy*|"") P+=("container $s: ${st:-missing}");; running*) ;; *) P+=("container $s: $st");; esac
  id=$(docker compose ps -q "$s"); rc=$(docker inspect -f '{{.RestartCount}}' "$id" 2>/dev/null || echo 0)
  prev=$(cat "$STATE/rc-$s" 2>/dev/null || echo "$rc"); echo "$rc" > "$STATE/rc-$s"
  [ "$rc" -gt "$prev" ] && P+=("container $s restarted ($rc restarts)")
done
docker compose exec -T postgres pg_isready -U postgres -q 2>/dev/null || P+=("PostgreSQL not accepting connections")
docker compose exec -T redis sh -c 'REDISCLI_AUTH="$REDIS_ADMIN_PASSWORD" redis-cli --no-auth-warning --user admin ping' 2>/dev/null | grep -q PONG || P+=("Redis not answering")
docker compose exec -T redis redis-cli ping 2>&1 | grep -q NOAUTH || P+=("Redis accepts unauthenticated connections")
docker compose exec -T redis-waha sh -c 'REDISCLI_AUTH="$REDIS_WAHA_ADMIN_PASSWORD" redis-cli --no-auth-warning --user admin ping' 2>/dev/null | grep -q PONG || P+=("WAHA Redis not answering")
docker compose exec -T redis-waha redis-cli ping 2>&1 | grep -q NOAUTH || P+=("WAHA Redis accepts unauthenticated connections")
# WAHA: liveness is the container health check; a linked WhatsApp session that is not WORKING is a problem
ws=$(docker compose exec -T waha sh -c 'curl -s -m 5 -H "X-Api-Key: $WAHA_API_KEY_PLAIN" "http://127.0.0.1:3000/api/sessions?all=true"' 2>/dev/null)
echo "$ws" | grep -q '^\[' || P+=("WAHA API not answering")
echo "$ws" | grep -qE '"status":"(FAILED|SCAN_QR_CODE)"' && P+=("WAHA session needs attention: $(echo "$ws" | grep -oE '"name":"[^"]*","status":"(FAILED|SCAN_QR_CODE)"' | head -3 | tr '\n' ' ')")
scripts/waha-firewall.sh check || P+=("WAHA's outbound limits are missing (run scripts/waha-firewall.sh install)")
# Any container above 90 % of its memory limit (it would be OOM-killed and restarted at 100 %)
while read -r name pct; do pct=${pct%.*}; pct=${pct%\%}; [ "${pct:-0}" -ge 90 ] && P+=("container $name at ${pct}% of its memory limit"); done \
  < <(docker stats --no-stream --format '{{.Name}} {{.MemPerc}}' 2>/dev/null)
cw=$(curl -s --max-time 15 "https://$SITE_ADDRESS:8443/api" || true)
echo "$cw" | grep -q '"data_services":"ok"' && echo "$cw" | grep -q '"queue_services":"ok"' || P+=("Chatwoot (:8443) check failed: ${cw:0:120}")
h=$(curl -s --max-time 15 "https://$SITE_ADDRESS/api/health" || true)
echo "$h" | grep -q '"database":"connected"' || P+=("public API/DB check failed: ${h:0:120}")
end=$(echo | openssl s_client -servername "$SITE_ADDRESS" -connect "$SITE_ADDRESS:443" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
if [ -n "$end" ]; then days=$(( ($(date -d "$end" +%s) - $(date +%s)) / 86400 )); [ "$days" -lt 14 ] && P+=("TLS certificate expires in $days days"); else P+=("TLS certificate unreadable"); days=?; fi
disk=$(df --output=pcent / | tail -1 | tr -dc 0-9); [ "$disk" -ge 85 ] && P+=("disk ${disk}% full")
mem=$(free -m | awk '/Mem:/ {print $7}'); [ "$mem" -lt 400 ] && P+=("low memory: ${mem} MB available")
load=$(cut -d' ' -f1 /proc/loadavg)
[ -n "${HEALTH_TEST:-}" ] && P+=("CONTROLLED TEST of the Stitchly alert email - no action needed")
if [ ${#P[@]} -eq 0 ]; then
  used=$(free -m | awk '/Mem:/ {print $3}'); swap=$(free -m | awk '/Swap:/ {print $3}')
  echo "$(date -u +%FT%TZ) OK disk=${disk}% memfree=${mem}MB memused=${used}MB swap=${swap}MB load=$load cert_days=$days" >> "$LOG"; rm -f "$STATE/alerted"; exit 0
fi
msg=$(printf '%s; ' "${P[@]}"); echo "$(date -u +%FT%TZ) PROBLEM $msg" >> "$LOG"
[ -n "${HEALTH_DRY:-}" ] && { echo "dry run: $msg"; exit 1; }
last=$(stat -c %Y "$STATE/alerted" 2>/dev/null || echo 0)
if [ $(( $(date +%s) - last )) -gt 21600 ] && [ -n "${BREVO_API_KEY:-}" ] && [ -n "${ALERT_EMAIL:-}" ]; then
  body=$(jq -n --arg to "$ALERT_EMAIL" --arg from "${ALERT_SENDER:-$ALERT_EMAIL}" --arg m "$msg" --arg h "$SITE_ADDRESS" \
    '{sender:{name:"Stitchly monitor",email:$from},to:[{email:$to}],subject:("Stitchly server problem: "+$h),textContent:("Health check found: "+$m+"\nLog: /var/log/stitchly/health.log on the VM.")}')
  curl -s --max-time 15 -o "$STATE/last-send-body" -w '%{http_code}' -H "api-key: $BREVO_API_KEY" -H 'content-type: application/json' -d "$body" https://api.brevo.com/v3/smtp/email > "$STATE/last-send"; grep -q '^20' "$STATE/last-send" && touch "$STATE/alerted"
  [ -n "${HEALTH_TEST:-}" ] && echo "alert send HTTP status: $(cat "$STATE/last-send")"
fi
exit 1
