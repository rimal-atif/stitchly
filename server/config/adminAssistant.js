/*
 * Admin AI Assistant (Admin → Assistant). Questions only read data (services/adminAssistant/registry.js); a requested change
 * is prepared and then carried out only when the admin confirms it (services/adminAssistant/confirmations.js).
 * The limits below are read when needed, so a restarted server and the tests always see the current .env.
 */
const on = (value) => /^(?:1|true|on|yes)$/i.test(String(value || '').trim());
const int = (value, fallback, min = 1, max = 1e6) => {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};

export const ADMIN_CHAT_LIMITS = {
  message: 500, // characters in one question
  contextTurns: 4, // earlier questions given to the AI so it understands a follow-up
  toolCalls: 3, // lookups in one answer
  listItems: 20, // rows in one list
  sessions: 30, // conversations in the history list
  messages: 200, // newest messages loaded for one conversation
  title: 70,
};

export const adminAssistantSettings = () => ({
  rateLimit: int(process.env.ADMIN_ASSISTANT_RATE_LIMIT, 40), // questions per admin per window
  rateWindowMs: int(process.env.ADMIN_ASSISTANT_RATE_WINDOW_MINUTES, 10, 1, 1440) * 60 * 1000,
  actionRateLimit: int(process.env.ADMIN_ASSISTANT_ACTION_RATE_LIMIT, 60), // presses of Confirm, Cancel and New preview per admin per window
  confirmationMs: 5 * 60 * 1000, // how long a prepared change can be confirmed
  // Price changes (Phase 3D) exist only while this is on; everything else works the same either way
  priceActions: on(process.env.ADMIN_ASSISTANT_PRICE_ACTIONS_ENABLED),
  // Cancelling one order (Phase 3E): the same kind of switch
  cancelActions: on(process.env.ADMIN_ASSISTANT_CANCEL_ACTIONS_ENABLED),
  largePriceChangePercent: int(process.env.ADMIN_ASSISTANT_LARGE_PRICE_CHANGE_PERCENT, 30, 1, 1000), // the preview warns from this difference on
  retentionDays: int(process.env.ADMIN_ASSISTANT_RETENTION_DAYS, 90, 1, 365), // a conversation is removed this long after its last message
});

/*
 * Suggested questions. Clicking one needs no AI: the lookup is already known, so it works without a Gemini key and does not
 * use the free quota that the shop's own assistant shares.
 */
export const SUGGESTIONS = [
  { text: 'How many orders are pending?', tool: 'orders_overview', args: { status: 'Pending' } },
  { text: "Show today's orders", tool: 'list_orders', args: { period: 'today' } },
  { text: 'Which products have low stock?', tool: 'stock_list', args: { level: 'low' } },
  { text: "What are this month's sales?", tool: 'sales_report', args: { period: 'this_month' } },
  { text: 'What are our best-selling products?', tool: 'best_sellers', args: { period: 'last_30_days' } },
  { text: 'Summarize recent business activity', tool: 'business_summary', args: {} },
  { text: 'Which customers have placed the most orders?', tool: 'top_customers', args: { by: 'orders' } },
  { text: 'Which categories have the fewest products?', tool: 'categories_overview', args: { sort: 'fewest' } },
  { text: 'Show unresolved order alerts', tool: 'open_alerts', args: {} },
  { text: 'Aaj ki sales kitni hain?', tool: 'sales_report', args: { period: 'today' } },
];
