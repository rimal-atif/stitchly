#!/usr/bin/env bash
# Enable Chatwoot email through the Brevo SMTP relay. Run from the repository root on the admin PC (Git Bash):
#   bash deploy/azure/scripts/enable-chatwoot-smtp.sh
# Reads the Brevo SMTP key (only the key, one line) from the private file below, never prints it, stores it in
# /opt/stitchly/.env (mode 600), looks up the SMTP login with the existing Brevo API key ON the server, recreates
# only the two Chatwoot containers and sends one test email to ALERT_EMAIL (the admin's own address).
set -euo pipefail
KEY_FILE="${KEY_FILE:-$HOME/stitchly-automation/azure-prod/brevo-smtp-key.txt}"
SSH="ssh -i $HOME/.ssh/stitchly_azure -o BatchMode=yes azureuser@stitchly-api.southindia.cloudapp.azure.com"
[ -s "$KEY_FILE" ] || { echo "Missing $KEY_FILE"; exit 1; }
tr -d '\r\n ' < "$KEY_FILE" | $SSH 'sudo bash -c '"'"'
set -euo pipefail; cd /opt/stitchly; umask 077
K=$(cat); [ ${#K} -ge 20 ] || { echo "key looks too short"; exit 1; }
case "$K" in xkeysib-*) echo "That is a Brevo API key, not an SMTP key"; exit 1;; esac
set -a; . ./.env; set +a
U=$(curl -s -H "api-key: $BREVO_API_KEY" https://api.brevo.com/v3/account | python3 -c "import sys,json; print(((json.load(sys.stdin).get(\"relay\") or {}).get(\"data\") or {}).get(\"userName\",\"\"))")
[ -n "$U" ] || { echo "could not read the SMTP login"; exit 1; }
cp -a .env .env.pre-smtp
sed -i "/^CHATWOOT_SMTP_\(ADDRESS\|USERNAME\|PASSWORD\)=/d" .env
printf "CHATWOOT_SMTP_ADDRESS=smtp-relay.brevo.com\nCHATWOOT_SMTP_USERNAME=%s\nCHATWOOT_SMTP_PASSWORD=%s\n" "$U" "$K" >> .env
chmod 600 .env; unset K
docker compose up -d --no-deps chatwoot-web chatwoot-sidekiq 2>&1 | tail -2
for i in $(seq 1 60); do [ "$(docker inspect -f "{{.State.Health.Status}}" stitchly-chatwoot-web-1)" = healthy ] && break; sleep 5; done
echo "chatwoot-web: $(docker inspect -f "{{.State.Health.Status}}" stitchly-chatwoot-web-1)"
docker compose exec -T -e TO="$ALERT_EMAIL" chatwoot-web bundle exec rails runner "
  m = ActionMailer::Base.mail(from: ENV[\"MAILER_SENDER_EMAIL\"], to: ENV[\"TO\"], subject: \"Stitchly Support (Chatwoot) email test\",
        body: \"This is a one-time test from Stitchly Support (Chatwoot). Chatwoot can now send email through Brevo. No action needed.\")
  begin
    r = m.deliver_now
    puts \"SMTP test: delivered to relay, message-id=#{m.message_id}\"
  rescue => e
    puts \"SMTP test FAILED: #{e.class}: #{e.message.to_s.gsub(/x(smtp|key)sib-[A-Za-z0-9-]+/, \"[redacted]\")[0,200]}\"
  end" 2>&1 | grep -E "^SMTP test" | head -3
'"'"''
