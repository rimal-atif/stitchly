#!/bin/sh
# Publishes the Stitchly workflows that other workflows call. Runs inside the n8n container:
#   docker compose -f compose.n8n.yaml exec n8n sh /stitchly/scripts/publish-workflows.sh
#   docker compose -f compose.n8n.yaml restart n8n
# The event poller is NOT published: publish it yourself, last, when the settings are right (see ../README.md).
# Setup, connection test and the WhatsApp test suite are started by hand and never published.
set -eu
DIR=$(cd "$(dirname "$0")/../workflows" && pwd)
for name in error-alert signed-api-request send-email-brevo \
  email-customer-welcome email-order-confirmation email-order-status-update email-order-cancellation email-shipping-update \
  admin-alert-low-stock admin-alert-out-of-stock admin-alert-recovery-review process-event-router \
  whatsapp-mock-waha whatsapp-send-message whatsapp-inbound-events; do
  id=$(sed -n 's/^  "id": "\([^"]*\)",$/\1/p' "$DIR/$name.json" | head -n 1)
  n8n publish:workflow --id="$id" >/dev/null 2>&1 && echo "published  $name" || { echo "FAILED     $name ($id)"; exit 1; }
done
echo "Done. Restart n8n once so the changes take effect."
