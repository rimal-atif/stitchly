#!/usr/bin/env bash
# Connects WAHA with Chatwoot WITHOUT starting a WhatsApp session. Run ON THE VM as root; safe to run again; prints no secret.
#   setup-whatsapp-inbox.sh inbox     the Chatwoot inbox "Stitchly WhatsApp" (API type, one conversation per contact) and two
#                                     values in .env: WAHA_CALLBACK_SECRET (the inbox's signing secret), SERVER_PUBLIC_IP
#   then start the services that need them:
#     scripts/waha-firewall.sh install && docker compose up -d --no-deps waha waha-callback caddy-chat
#   setup-whatsapp-inbox.sh connect   WAHA session "default" (created, NOT started), WAHA's Chatwoot app, the inbox's callback
# Linking the phone (QR code) is done by the owner in WAHA's private dashboard, see README.md.
set -euo pipefail
cd /opt/stitchly
umask 077
set -a; . ./.env; set +a
SESSION=default
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
rails() { docker compose exec -T chatwoot-web sh -c 'f=$(mktemp); cat > "$f"; bundle exec rails runner "$f"; rc=$?; rm -f "$f"; exit $rc' 2>"$TMP/rails.err" | grep '^OUT ' | cut -d' ' -f2- ; }
waha() { docker compose exec -T waha sh -c 'curl -sS -m 60 -o /tmp/r -w "%{http_code}\n" -X "$0" -H "X-Api-Key: $WAHA_API_KEY_PLAIN" -H "Content-Type: application/json" ${2:+-d @-} "http://127.0.0.1:3000$1"; cat /tmp/r; rm -f /tmp/r' "$@"; }
setenv() { if grep -qxF "$1=$2" .env; then echo "$1 is up to date"; else sed -i "/^$1=/d" .env; echo "$1=$2" >> .env; echo "$1 written to .env (value not shown)"; fi; }
FIND='inbox = Account.find(1).inboxes.find_by(name: "Stitchly WhatsApp", channel_type: "Channel::Api")'

case "${1:-}" in
inbox)
  rails > "$TMP/out" <<RB
$FIND
unless inbox
  account = Account.find(1)
  raise "another API inbox exists" if account.inboxes.exists?(channel_type: "Channel::Api")
  ActiveRecord::Base.transaction do
    inbox = account.inboxes.create!(name: "Stitchly WhatsApp", channel: Channel::Api.create!(account: account), lock_to_single_conversation: true)
    account.inboxes.find(1).inbox_members.each { |m| inbox.inbox_members.create!(user_id: m.user_id) }
  end
  puts "OUT created"
end
puts "OUT id #{inbox.id}"
puts "OUT secret #{inbox.channel.secret}"
RB
  SECRET=$(sed -n 's/^secret //p' "$TMP/out"); [ ${#SECRET} -ge 20 ] || { echo "Chatwoot setup failed"; exit 1; }
  grep -v '^secret' "$TMP/out" | sed 's/^/WhatsApp inbox: /'
  cp -p .env "$TMP/env"
  setenv WAHA_CALLBACK_SECRET "$SECRET"
  IP=$(getent ahostsv4 "$SITE_ADDRESS" | awk 'NR==1{print $1}'); [[ "$IP" =~ ^[0-9.]{7,15}$ ]] || { echo "public address not found"; exit 1; }
  setenv SERVER_PUBLIC_IP "$IP"
  chown --reference="$TMP/env" .env; chmod 600 .env
  ;;
connect)
  scripts/waha-firewall.sh check || { echo "Run waha-firewall.sh install first"; exit 1; }
  waha GET "/api/sessions?all=true" > "$TMP/s"
  if tail -n +2 "$TMP/s" | jq -e --arg s $SESSION 'any(.[]; .name==$s)' >/dev/null; then echo "session $SESSION exists, left as it is"; else
    # Own copies of chats and messages are not needed (Chatwoot has the conversations), so the phone's history is not stored here
    jq -n --arg s $SESSION '{name:$s, start:false, config:{ignore:{status:true,groups:true,channels:true,broadcast:true}, gows:{storage:{messages:false,chats:false}}}}' \
      | waha POST /api/sessions body > "$TMP/r"; head -1 "$TMP/r" | grep -q '^201' || { echo "session was not created"; exit 1; }; echo "session $SESSION created, not started"
  fi
  waha GET "/api/apps?session=$SESSION" > "$TMP/a"
  APP=$(tail -n +2 "$TMP/a" | jq -r '[.[]|select(.app=="chatwoot")][0].id // empty'); NEW=; [ -n "$APP" ] || { APP=app_$(openssl rand -hex 16); NEW=1; }
  rails > "$TMP/out" <<RB
$FIND or raise "no inbox"
inbox.channel.update!(webhook_url: "https://$SITE_ADDRESS:8443/waha-callback/$SESSION/$APP")
puts "OUT #{{ inboxId: inbox.id, inboxIdentifier: inbox.channel.identifier, accountToken: Account.find(1).administrators.order(:id).first.access_token.token }.to_json}"
RB
  if [ -n "$NEW" ]; then
    jq --arg id "$APP" --arg s $SESSION --arg url "https://$SITE_ADDRESS:8443" '{id:$id, session:$s, app:"chatwoot", enabled:true, config:(. + {url:$url, accountId:1, locale:"en-US", linkPreview:"OFF", templates:{}, commands:{server:false,queue:false},
      conversations:{sort:"created_newest", status:null, markAsRead:true, markAsReadOnPhoneReply:true, syncMessageStatus:true, outgoing:"private-note"}})}' "$TMP/out" | waha POST /api/apps body > "$TMP/r"
    head -1 "$TMP/r" | grep -q '^201' || { echo "WAHA refused the Chatwoot app: HTTP $(head -1 "$TMP/r") $(tail -n +2 "$TMP/r" | jq -r '.message // .error // empty' 2>/dev/null | head -c 200)"; exit 1; }
    echo "WAHA's Chatwoot app created"
  else echo "WAHA's Chatwoot app exists, left as it is"; fi
  waha GET "/api/sessions?all=true" | tail -n +2 | jq -r '.[]|"session \(.name): \(.status), linked account: \(.me != null)"'
  ;;
*) echo "Usage: setup-whatsapp-inbox.sh inbox|connect"; exit 1 ;;
esac
