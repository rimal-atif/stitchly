#!/usr/bin/env bash
# Connects the dedicated Stitchly support Gmail account to Chatwoot as the inbox "Stitchly Email".
# The OWNER runs this in their own terminal (from the PC: scripts/connect-support-email.ps1), because it asks for the
# account's Gmail "app password". Nothing typed is shown, logged or written to a file on the server; Chatwoot stores the
# app password encrypted. Safe to run again, for example after creating a new app password.
#
# Incoming mail is read from Gmail (IMAP) every minute; replies leave through the same Gmail account (SMTP), so the
# customer sees the support address and the thread stays together. Brevo, which sends Chatwoot's own notifications, is
# not changed. Only mail of the last day is fetched the first time.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with sudo"; exit 1; }
[ -t 0 ] || { echo "Run this in an interactive terminal"; exit 1; }
cd /opt/stitchly

read -rp "Support Gmail address (the new, dedicated account): " EMAIL
EMAIL=$(printf %s "$EMAIL" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')
[[ "$EMAIL" =~ ^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$ ]] || { echo "That is not an e-mail address."; exit 1; }
read -rsp "Its 16-letter app password (not the normal password; it stays invisible): " PASS; echo
PASS=$(printf %s "$PASS" | tr -d '[:space:]')
[[ "$PASS" =~ ^[a-zA-Z]{16}$ ]] || { echo "An app password has exactly 16 letters. Nothing was changed."; exit 1; }
echo "Checking the account with Gmail..."

# The values travel through a pipe inside the script, never as command arguments
{ printf 'EMAIL = "%s"\nPASS = "%s"\n' "$EMAIL" "$PASS"; cat <<'RB'; } | docker compose exec -T chatwoot-web sh -c 'umask 077; f=$(mktemp); cat > "$f"; bundle exec rails runner "$f"; rc=$?; rm -f "$f"; exit $rc' 2>/dev/null | sed -n 's/^OUT //p' | { grep . || echo "Chatwoot did not answer. Nothing was changed."; }
Rails.logger.level = :fatal
def stop(text)
  puts "OUT #{text}"
  exit
end
account = Account.find(1)
sender = ENV["MAILER_SENDER_EMAIL"].to_s[/[^<>\s]+@[^<>\s]+/].to_s.downcase
if account.users.exists?(email: EMAIL) || EMAIL == sender
  stop "Refused: this address already signs in to Chatwoot or sends its notifications. Use a separate account only for customers. Nothing was changed."
end
settings = {
  imap_enabled: true, imap_address: "imap.gmail.com", imap_port: 993, imap_enable_ssl: true, imap_authentication: "plain", imap_login: EMAIL, imap_password: PASS,
  smtp_enabled: true, smtp_address: "smtp.gmail.com", smtp_port: 587, smtp_domain: "gmail.com", smtp_login: EMAIL, smtp_password: PASS,
  smtp_enable_starttls_auto: true, smtp_enable_ssl_tls: false, smtp_openssl_verify_mode: "peer", smtp_authentication: "plain"
}
begin # Chatwoot's own connection checks, the same as in its settings page
  checker = Object.new.extend(Api::V1::InboxesHelper)
  checker.send(:validate_imap, settings.with_indifferent_access)
  checker.send(:validate_smtp, settings.with_indifferent_access)
rescue StandardError => e
  stop "Gmail refused the connection: #{e.message.to_s.gsub(PASS, "***")[0, 200]} Nothing was changed. Check that 2-Step Verification is on and the app password belongs to this account."
end
inbox = account.inboxes.find_by(channel_type: "Channel::Email")
ActiveRecord::Base.transaction do
  if inbox
    stop "Refused: \"#{inbox.name}\" is already connected to another address. Nothing was changed." unless inbox.channel.email == EMAIL
    inbox.channel.update!(settings)
    inbox.channel.reauthorized!
  else
    inbox = account.inboxes.create!(name: "Stitchly Email", channel: Channel::Email.create!(settings.merge(account: account, email: EMAIL)),
                                    greeting_enabled: false, sender_name_type: :professional, business_name: "Stitchly")
    account.inboxes.find(1).inbox_members.each { |m| inbox.inbox_members.create!(user_id: m.user_id) }
  end
end
puts "OUT Connected: \"Stitchly Email\" (inbox #{inbox.id}). New e-mails appear in Chatwoot within about two minutes."
puts "OUT Test it: send an e-mail to the support address from another account, then answer it in Chatwoot."
RB
unset PASS
