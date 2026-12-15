/*
 * AI customer support + Chatwoot human handover — settings.
 * Secrets (CHATWOOT_BOT_TOKEN, CHATWOOT_WEBHOOK_SECRET, CHATWOOT_HMAC_TOKEN) are read only on the server and never sent to the
 * browser or logged. CHATWOOT_WEBSITE_TOKEN identifies the website inbox and is public by design.
 */

const int = (value, fallback) => {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
const str = (value) => String(value || '').trim();

export const SUPPORT_STATES = ['ai_active', 'handover_requested', 'human_active', 'resolved'];
export const MESSAGE_ROLES = ['customer', 'ai', 'agent', 'system'];
// none → collecting (choices / delivery details) → confirming (summary shown) → placing → placed; or cancelled
export const CHECKOUT_STATUSES = ['none', 'collecting', 'confirming', 'placing', 'placed', 'cancelled'];
export const CHECKOUT_ACTIONS = ['order_product', 'size', 'color', 'quantity', 'use_saved', 'confirm', 'cancel', 'change', 'continue'];
// AI cart management (Milestone 2): buttons on the chat's cart, outfit and question cards. A value only names a
// choice ("M", "2", a card version, a product id): never a price, a cart line id, a customer or a total.
export const CART_ACTIONS = [
  'cart_add_product', 'cart_size', 'cart_color', 'cart_qty', 'cart_pick', 'cart_confirm', 'cart_cancel', 'cart_continue',
  'cart_remove', 'cart_inc', 'cart_dec', 'cart_view',
];
// Order tracking / cancellation / changes (Milestone 3). Values: a card version, an index into what the server
// showed, a change type, or a typed value (size, colour, quantity, phone, city) — never an order id or a customer.
// Reorder (Milestone 4). Values: a card version, list:order(:line) indexes the server showed, or size/color/qty:value.
export const REORDER_ACTIONS = ['reorder_order', 'reorder_item', 'reorder_pick', 'reorder_confirm', 'reorder_cancel', 'reorder_set', 'reorder_use_available', 'reorder_alternatives'];
export const ORDER_ACTIONS = ['order_view', 'order_pick', 'order_confirm', 'order_cancel_action', 'order_change', 'order_value', 'order_pick_item'];

export const SUPPORT_LIMITS = {
  text: 1000, // characters in one customer message
  name: 80,
  pageSize: 60, // messages returned at once
  transcript: 20, // recent messages copied into the Chatwoot note at handover
  retentionDays: 90, // sessions and messages are deleted after this many days without activity
};

// Read when needed, so tests and a restarted server always see the current environment
export const supportSettings = () => {
  const baseUrl = str(process.env.CHATWOOT_BASE_URL).replace(/\/+$/, '');
  return {
    chatwoot: {
      baseUrl,
      accountId: int(process.env.CHATWOOT_ACCOUNT_ID, 1),
      inboxId: int(process.env.CHATWOOT_INBOX_ID, 1),
      websiteToken: str(process.env.CHATWOOT_WEBSITE_TOKEN),
      botToken: str(process.env.CHATWOOT_BOT_TOKEN),
      webhookSecret: str(process.env.CHATWOOT_WEBHOOK_SECRET),
      hmacToken: str(process.env.CHATWOOT_HMAC_TOKEN), // the website inbox's identity-validation key
      teamId: int(process.env.CHATWOOT_TEAM_ID, 0) || null,
      assigneeId: int(process.env.CHATWOOT_ASSIGNEE_ID, 0) || null,
      timeoutMs: int(process.env.CHATWOOT_TIMEOUT_MS, 10000),
      webhookMaxAgeSeconds: 300,
    },
    // Customer messages through /api/support/messages, per visitor (IP) per window (AI calls are limited separately)
    messageRateLimit: int(process.env.SUPPORT_MESSAGE_RATE_LIMIT, 60),
    messageRateWindowMs: int(process.env.SUPPORT_MESSAGE_RATE_WINDOW_MINUTES, 10) * 60 * 1000,
    handoverRateLimit: int(process.env.SUPPORT_HANDOVER_RATE_LIMIT, 5),
    handoverRateWindowMs: int(process.env.SUPPORT_HANDOVER_RATE_WINDOW_MINUTES, 60) * 60 * 1000,
    contactRateLimit: int(process.env.SUPPORT_CONTACT_RATE_LIMIT, 5), // Contact Us form, per visitor per hour
    inboxRateLimit: int(process.env.SUPPORT_INBOX_RATE_LIMIT, 200), // "any new replies?" checks, per visitor per 10 minutes
    retryIntervalMs: int(process.env.SUPPORT_RETRY_INTERVAL_SECONDS, 60) * 1000,
    // Orders placed through the chat, per customer per window (the website checkout is not limited by this)
    orderRateLimit: int(process.env.SUPPORT_ORDER_RATE_LIMIT, 5),
    orderRateWindowMs: int(process.env.SUPPORT_ORDER_RATE_WINDOW_MINUTES, 60) * 60 * 1000,
    quoteValidityMs: int(process.env.SUPPORT_QUOTE_VALID_MINUTES, 30) * 60 * 1000, // a summary older than this is re-checked
  };
};

// Handover works only when every Chatwoot value is configured
export const isHandoverConfigured = () => {
  const c = supportSettings().chatwoot;
  return Boolean(c.baseUrl && c.websiteToken && c.botToken && c.webhookSecret);
};
