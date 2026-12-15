#!/usr/bin/env bash
# One-time (and safe to re-run) setup of the website AI support -> Chatwoot handover. Run ON THE VM as root:
#   sudo bash /opt/stitchly/scripts/setup-support-handover.sh
# In Chatwoot (account 1, website inbox 1) it creates or reuses:
#   - the agent bot "Stitchly AI" (NOT connected to any inbox: it never answers in Chatwoot; the Stitchly API uses its
#     token only to add the private transcript note, assign the team/agent and add the ai-handover label), and
#   - an account webhook -> https://$SITE_ADDRESS/api/support/chatwoot/webhook for message_created and
#     conversation_status_changed, signed by Chatwoot with its own generated secret (HMAC-SHA256). Chatwoot v4 only
#     delivers account-type webhooks; the API ignores every conversation it did not start (and other inboxes).
# The bot token, webhook secret and public website token are written straight into /opt/stitchly/.env (mode 600);
# nothing secret is printed. Then only the api container is rebuilt/recreated by the caller.
set -euo pipefail
cd /opt/stitchly
umask 077
set -a; . ./.env; set +a
: "${SITE_ADDRESS:?}" "${STOREFRONT_URL:?}"

RUBY=$(mktemp)
trap 'rm -f "$RUBY"' EXIT
cat > "$RUBY" <<'RB'
inbox = Inbox.find(1)
raise "inbox 1 is not the website inbox of account 1" unless inbox.account_id == 1 && inbox.channel_type == "Channel::WebWidget"
bot = AgentBot.find_or_create_by!(account_id: inbox.account_id, name: "Stitchly AI") do |b|
  b.description = "Stitchly website AI assistant. Hands conversations over to the team; never replies in Chatwoot."
end
url = "https://#{ENV.fetch("SITE")}/api/support/chatwoot/webhook"
# Found by name, so a new API host name updates the same webhook (same id and signing secret), never a second one
wh = Webhook.find_or_initialize_by(account_id: inbox.account_id, name: "Stitchly website support (AI handover)")
wh.assign_attributes(inbox_id: nil, url: url, webhook_type: :account_type,
                     subscriptions: %w[message_created conversation_status_changed])
wh.save!
inbox.channel.update!(website_url: ENV.fetch("STOREFRONT")) if inbox.channel.website_url != ENV.fetch("STOREFRONT")
team = inbox.account.teams.find_by(id: 1)
label = inbox.account.labels.find_by(title: "ai-handover")
puts "SETUP bot=#{bot.id} webhook=#{wh.id} type=#{wh.webhook_type} events=#{wh.subscriptions.join(",")} team=#{team&.name.inspect} label=#{label.present?} bot_inboxes=#{bot.inboxes.count} webhooks_enabled=#{inbox.account.api_and_webhooks_enabled?}"
puts "CHATWOOT_BOT_TOKEN=#{bot.access_token.token}"
puts "CHATWOOT_WEBHOOK_SECRET=#{wh.secret}"
puts "CHATWOOT_WEBSITE_TOKEN=#{inbox.channel.website_token}"
RB

OUT=$(docker compose exec -T -e SITE="$SITE_ADDRESS" -e STOREFRONT="$STOREFRONT_URL" chatwoot-web sh -c 'f=$(mktemp); cat > "$f"; bundle exec rails runner "$f"; rc=$?; rm -f "$f"; exit $rc' < "$RUBY" 2>/dev/null | grep -E '^(SETUP|CHATWOOT_[A-Z_]+=)')
echo "$OUT" | grep '^SETUP' || { echo "Chatwoot setup failed"; exit 1; }
for k in CHATWOOT_BOT_TOKEN CHATWOOT_WEBHOOK_SECRET CHATWOOT_WEBSITE_TOKEN; do
  v=$(echo "$OUT" | sed -n "s/^$k=//p")
  [ ${#v} -ge 16 ] || { echo "$k missing"; exit 1; }
done

[ -f .env.pre-phase4 ] || cp -a .env .env.pre-phase4
sed -i '/^CHATWOOT_\(BOT_TOKEN\|WEBHOOK_SECRET\|WEBSITE_TOKEN\|TEAM_ID\|ASSIGNEE_ID\)=/d' .env
echo "$OUT" | grep -E '^CHATWOOT_(BOT_TOKEN|WEBHOOK_SECRET|WEBSITE_TOKEN)=' >> .env
printf 'CHATWOOT_TEAM_ID=1\nCHATWOOT_ASSIGNEE_ID=1\n' >> .env
chmod 600 .env
unset OUT v
echo ".env updated: $(grep -c '^CHATWOOT_\(BOT_TOKEN\|WEBHOOK_SECRET\|WEBSITE_TOKEN\|TEAM_ID\|ASSIGNEE_ID\)=' .env) support settings (values not shown)"
