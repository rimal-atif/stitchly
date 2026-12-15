#!/usr/bin/env bash
# Chatwoot settings behind the Contact Us page. Run ON THE VM as root (safe to run again, nothing secret is printed):
#   sudo /opt/stitchly/scripts/setup-contact-support.sh
# 1. Reply e-mails: an agent's reply is e-mailed to the customer 2 minutes later, unless they read it in the chat.
#    Three settings in Chatwoot's database (no restart needed):
#    - account domain: only used to build Message-IDs. Without it every reply e-mail fails with
#      "Channel email domain not present".
#    - "inbound_emails" feature off: with a domain set, Chatwoot would otherwise use reply+<id>@<domain> as the reply
#      address, and nothing receives mail there.
#    - website inbox address = the verified Brevo sender (MAILER_SENDER_EMAIL), used as From and Reply-To. Without it
#      Reply-To would be the agent's private login address.
# 2. Customer identity: copies the inbox's existing identity-validation key to CHATWOOT_HMAC_TOKEN in .env. The API
#    signs the logged-in customer's id with it. Afterwards: docker compose up -d --no-deps api
set -euo pipefail
cd /opt/stitchly
umask 077
RUBY=$(mktemp)
trap 'rm -f "$RUBY"' EXIT
cat > "$RUBY" <<'RB'
account = Account.find(1)
inbox = account.inboxes.find(1)
raise "inbox 1 is not the website inbox" unless inbox.channel_type == "Channel::WebWidget"
raise "SMTP is not configured" if ENV["SMTP_ADDRESS"].blank? || ENV["SMTP_PASSWORD"].blank?
sender = Mail::Address.new(ENV.fetch("MAILER_SENDER_EMAIL")).address
account.update!(domain: URI(ENV.fetch("FRONTEND_URL")).host)
account.disable_features!("inbound_emails")
inbox.update!(email_address: sender)
inbox.channel.update!(continuity_via_email: true)
account.reload
ok = account.inbound_email_domain.present? && !account.feature_enabled?("inbound_emails") && inbox.reload.email_address == sender
raise "settings were not saved" unless ok
puts "SETUP reply e-mails enabled"
puts "CHATWOOT_HMAC_TOKEN=#{inbox.channel.hmac_token}"
RB
OUT=$(docker compose exec -T chatwoot-web sh -c 'f=$(mktemp); cat > "$f"; bundle exec rails runner "$f"; rc=$?; rm -f "$f"; exit $rc' < "$RUBY" 2>/dev/null | grep -E '^(SETUP|CHATWOOT_HMAC_TOKEN=)') || true
echo "$OUT" | grep '^SETUP' || { echo "Chatwoot setup failed"; exit 1; }
LINE=$(echo "$OUT" | grep '^CHATWOOT_HMAC_TOKEN=')
[ ${#LINE} -ge 36 ] || { echo "CHATWOOT_HMAC_TOKEN missing"; exit 1; }
if grep -qxF "$LINE" .env; then
  echo ".env already up to date"
else
  sed -i '/^CHATWOOT_HMAC_TOKEN=/d' .env
  echo "$LINE" >> .env
  echo ".env updated: CHATWOOT_HMAC_TOKEN (value not shown)"
fi
chmod 600 .env
