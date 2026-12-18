import AutomationEvent, { AUTOMATION_STATUSES } from '../models/AutomationEvent.js';
import SupportSession from '../models/SupportSession.js';
import { getAutomationConfig } from '../config/automation.js';
import { isHandoverConfigured } from '../config/support.js';
import { isAutomationReady } from './automationReadiness.js';

/*
 * Read-only health information. Nothing here contacts n8n or Chatwoot or changes an event: the figures are Stitchly's own
 * records (the stored events, and the support chats Chatwoot keeps up to date through its webhook).
 * Event payloads (customer names and e-mail addresses) are never returned.
 */
export const EVENT_NAMES = {
  'order.created': 'New order',
  'order.status_changed': 'Order status change',
  'order.cancelled': 'Order cancelled',
  'order.shipping_updated': 'Tracking details',
  'inventory.low_stock': 'Low stock',
  'inventory.out_of_stock': 'Out of stock',
  'customer.registered': 'New customer',
};
const DAY = 86400e3;

export const getAutomationHealth = async ({ failedLimit = 5, now } = {}) => {
  const [rows, failed, emailFailures, oldest] = await Promise.all([
    AutomationEvent.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    AutomationEvent.find({ status: 'failed' }).sort({ updatedAt: -1 }).limit(failedLimit).select('type attempts lastAttemptAt lastError createdAt payload.orderNumber payload.order.orderNumber').lean(),
    AutomationEvent.countDocuments({ 'deliveries.email.status': 'failed', createdAt: { $gte: new Date((now || Date.now()) - 30 * DAY) } }),
    AutomationEvent.findOne({ status: { $in: ['pending', 'accepted', 'processing'] } }).sort({ createdAt: 1 }).select('createdAt').lean(),
  ]);
  const events = Object.fromEntries(AUTOMATION_STATUSES.map((s) => [s, 0]));
  rows.forEach((r) => { events[r._id] = r.n; });
  return {
    pushConfigured: getAutomationConfig().enabled, // false: events are stored and n8n collects them itself
    eventStoreReady: isAutomationReady(),
    events,
    waiting: events.pending + events.accepted + events.processing,
    oldestWaitingAt: oldest?.createdAt || null,
    emailFailures30Days: emailFailures,
    failed: failed.map((e) => ({
      id: String(e._id),
      type: e.type,
      label: EVENT_NAMES[e.type] || e.type,
      orderNumber: e.payload?.order?.orderNumber || e.payload?.orderNumber || '',
      attempts: e.attempts,
      at: e.lastAttemptAt || e.createdAt,
      error: String(e.lastError || '').slice(0, 160),
    })),
  };
};

/** Website chats handed to the team that Chatwoot has not marked resolved. Counts only: no names, no messages. */
export const getSupportOverview = async () => {
  const [rows, oldest, notDelivered] = await Promise.all([
    SupportSession.aggregate([{ $match: { state: { $in: ['handover_requested', 'human_active'] } } }, { $group: { _id: '$state', n: { $sum: 1 } } }]),
    SupportSession.findOne({ state: 'handover_requested' }).sort({ 'handover.requestedAt': 1 }).select('handover.requestedAt').lean(),
    SupportSession.countDocuments({ 'handover.pending': true }),
  ]);
  const byState = Object.fromEntries(rows.map((r) => [r._id, r.n]));
  const waiting = byState.handover_requested || 0;
  const active = byState.human_active || 0;
  return { configured: isHandoverConfigured(), waiting, active, unresolved: waiting + active, oldestWaitingAt: oldest?.handover?.requestedAt || null, notDelivered };
};
