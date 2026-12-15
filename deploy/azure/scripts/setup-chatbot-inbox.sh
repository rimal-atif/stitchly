#!/usr/bin/env bash
# The Chatwoot inbox for the website's AI chatbot. Run ON THE VM as root; safe to run again; prints no secret.
#   sudo bash /opt/stitchly/scripts/setup-chatbot-inbox.sh
# Creates or reuses "Stitchly AI Chatbot" (API type): every website chat is copied into it from its first message by the
# Stitchly API (server/services/supportSyncService.js). Also the label "ai-chat", the conversation detail "Customer" and
# e-mail continuity for API inboxes: an agent's reply the customer has not read on the website is e-mailed to them, as
# the website inbox already does. CHATWOOT_CHAT_INBOX_ID and CHATWOOT_CHAT_INBOX_IDENTIFIER go into .env.
# Then: docker compose up -d --no-deps api   (or deploy-update.sh api)
set -euo pipefail
cd /opt/stitchly
umask 077

OUT=$(docker compose exec -T chatwoot-web sh -c 'f=$(mktemp); cat > "$f"; bundle exec rails runner "$f"; rc=$?; rm -f "$f"; exit $rc' 2>/dev/null <<'RB' | grep '^OUT ' | cut -d' ' -f2-
account = Account.find(1)
inbox = account.inboxes.find_by(name: "Stitchly AI Chatbot", channel_type: "Channel::Api")
created = inbox.nil?
ActiveRecord::Base.transaction do
  if created
    # One conversation per contact, and every website chat is its own contact entry: a chat can never be opened twice.
    # Nobody is assigned automatically (that would e-mail the agent for every visitor the AI can help by itself).
    inbox = account.inboxes.create!(name: "Stitchly AI Chatbot", channel: Channel::Api.create!(account: account),
                                    lock_to_single_conversation: true, enable_auto_assignment: false)
    account.inboxes.find(1).inbox_members.each { |m| inbox.inbox_members.create!(user_id: m.user_id) }
  end
  account.labels.find_or_create_by!(title: "ai-chat") do |l|
    l.description = "Website chat answered by the AI assistant"
    l.color = "#8F6ACB"
    l.show_on_sidebar = true
  end
  account.custom_attribute_definitions.find_or_create_by!(attribute_key: "customer", attribute_model: "conversation_attribute") do |d|
    d.attribute_display_name = "Customer"
    d.attribute_display_type = "text"
    d.attribute_description = "Guest or logged-in customer of the Stitchly website"
  end
  account.enable_features!("email_continuity_on_api_channel") unless account.feature_enabled?("email_continuity_on_api_channel")
end
puts "OUT INFO #{created ? "created" : "exists"}: inbox #{inbox.id}, members #{inbox.inbox_members.count}, one conversation per contact: #{inbox.lock_to_single_conversation}, automatic assignment: #{inbox.enable_auto_assignment}"
puts "OUT CHATWOOT_CHAT_INBOX_ID=#{inbox.id}"
puts "OUT CHATWOOT_CHAT_INBOX_IDENTIFIER=#{inbox.channel.identifier}"
RB
) || { echo "Chatwoot setup failed"; exit 1; }

echo "$OUT" | sed -n 's/^INFO //p'
echo "$OUT" | grep -qE '^CHATWOOT_CHAT_INBOX_ID=[0-9]+$' && echo "$OUT" | grep -qE '^CHATWOOT_CHAT_INBOX_IDENTIFIER=.{16,}$' || { echo "Chatwoot setup failed"; exit 1; }
OWNER=$(stat -c %U:%G .env)
sed -i '/^CHATWOOT_CHAT_INBOX_\(ID\|IDENTIFIER\)=/d' .env
echo "$OUT" | grep -E '^CHATWOOT_CHAT_INBOX_(ID|IDENTIFIER)=' >> .env
chown "$OWNER" .env; chmod 600 .env
echo ".env updated (values not shown)"
