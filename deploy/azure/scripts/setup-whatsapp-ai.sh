#!/usr/bin/env bash
# The AI assistant on WhatsApp. Run ON THE VM as root; safe to run again; prints no secret.
#   setup-whatsapp-ai.sh on    switches it on
#   setup-whatsapp-ai.sh off   switches it off (WhatsApp and Chatwoot keep working, agents answer by themselves)
#   then, each time: docker compose up -d --no-deps api   (or deploy-update.sh api)
# "on" reads the id and identifier of the inbox "Stitchly WhatsApp" into .env, so the API can look at a conversation
# before it answers. It also turns off automatic assignment for that inbox: every chat the AI can handle by itself would
# otherwise be assigned (and e-mailed) to an agent. A handover still assigns and e-mails one.
# WAHA, its session, the inbox's callback and Gmail are not touched. No message is sent.
set -euo pipefail
cd /opt/stitchly
umask 077
case "${1:-}" in on) ON=true ;; off) ON=false ;; *) echo "Usage: setup-whatsapp-ai.sh on|off"; exit 1 ;; esac
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
cp -p .env "$TMP/env"
setenv() { if grep -qxF "$1=$2" .env; then echo "$1 is up to date"; else sed -i "/^$1=/d" .env; echo "$1=$2" >> .env; echo "$1 written to .env"; fi; }

if [ $ON = true ]; then
  docker compose exec -T chatwoot-web sh -c 'f=$(mktemp); cat > "$f"; bundle exec rails runner "$f"; rc=$?; rm -f "$f"; exit $rc' 2>/dev/null <<'RB' | grep '^OUT ' | cut -d' ' -f2- > "$TMP/out" || { echo "Chatwoot could not be read"; exit 1; }
inbox = Account.find(1).inboxes.find_by!(name: "Stitchly WhatsApp", channel_type: "Channel::Api")
inbox.update!(enable_auto_assignment: false) if inbox.enable_auto_assignment
puts "OUT id #{inbox.id}"
puts "OUT identifier #{inbox.channel.identifier}"
RB
  ID=$(sed -n 's/^id //p' "$TMP/out"); KEY=$(sed -n 's/^identifier //p' "$TMP/out")
  [[ "$ID" =~ ^[0-9]+$ && ${#KEY} -ge 16 ]] || { echo "Inbox \"Stitchly WhatsApp\" not found"; exit 1; }
  setenv CHATWOOT_WHATSAPP_INBOX_ID "$ID"
  setenv CHATWOOT_WHATSAPP_INBOX_IDENTIFIER "$KEY"
fi
setenv WHATSAPP_AI_ENABLED $ON
chown --reference="$TMP/env" .env; chmod 600 .env
echo "WhatsApp assistant: $ON (active after the api container is recreated)"
