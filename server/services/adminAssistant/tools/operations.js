import { ALERT_PRIORITIES } from '../../../models/OrderAlert.js';
import { listAlerts } from '../../orderRiskService.js';
import { getAutomationSettings } from '../../automationSettingsService.js';
import { getAutomationHealth, getSupportOverview } from '../../automationHealthService.js';
import { verificationQueueCounts } from '../../orderVerificationService.js';
import { showDateTime } from '../../../utils/pakistanTime.js';
import { oneOf, whole } from '../args.js';
import { figures, formatRs, list, note, pick, plural } from '../format.js';

const openAlerts = {
  name: 'open_alerts',
  about: 'Unresolved order alerts (possible duplicate, waiting too long, unusual order) with the reason and the recommended action.',
  args: { priority: oneOf(ALERT_PRIORITIES), limit: whole(1, 20) },
  run: async ({ priority = '', limit = 10 }, { lang }) => {
    // Reads the saved alerts only. Scanning the orders for new ones writes to the database, so that stays on the Automation page.
    const { alerts, pagination } = await listAlerts({ status: 'open', priority, limit });
    const { total } = pagination;
    const saved = note(pick(lang, 'These are the saved alerts. Opening Automation → Needs attention checks the orders again.', 'Ye save shuda alerts hain. Automation → Needs attention kholne par orders dobara check hote hain.'));
    const kind = priority ? `${priority}-priority ` : '';
    if (!total) return { text: pick(lang, `There are no open ${kind}alerts.`, `Koi open ${kind}alert nahi hai.`), blocks: [saved] };
    const shown = alerts.length < total ? pick(lang, ` Showing ${alerts.length}.`, ` ${alerts.length} dikha raha hoon.`) : '';
    return {
      text: pick(lang, `${plural(total, `open ${kind}alert`)}.${shown}`, `${total} open ${kind}alerts hain.${shown}`),
      blocks: [
        list('Open alerts', alerts.map((a) => ({
          title: `${a.orderNumber} · ${a.title}`,
          detail: [a.reason, a.recommendedAction].filter(Boolean).join(' '),
          value: a.orderAmount === null ? '' : formatRs(a.orderAmount),
          badge: a.priorityLabel,
          tone: a.priority === 'high' ? 'bad' : 'wait',
          link: { to: `/admin/orders/${a.orderId}` },
          ref: { type: 'order', id: a.orderId },
          alertRef: { type: 'alert', id: a.id },
        })), { more: { to: '/admin/automation', search: { tab: 'attention' } } }),
        saved,
      ],
    };
  },
};

const onOff = (v) => (v ? 'On' : 'Off');

const automationStatus = {
  name: 'automation_status',
  about: 'Current automation settings (automatic order confirmation, alert and stock rules) and the health of the e-mail automation events, with recent failures.',
  args: {},
  run: async (_args, { lang, now }) => {
    const [s, h, queue] = await Promise.all([getAutomationSettings(), getAutomationHealth({ now }), verificationQueueCounts()]);
    const { failed, sent } = h.events;
    const health = !h.eventStoreReady
      ? pick(lang, 'The event store is not ready.', 'Event store tayyar nahi hai.')
      : failed ? pick(lang, `${plural(failed, 'automation event')} failed.`, `${failed} automation events fail hue.`) : pick(lang, 'No automation event has failed.', 'Koi automation event fail nahi hua.');
    return {
      text: pick(lang,
        `Automatic order confirmation is ${s.autoConfirm.enabled ? 'on' : 'off'}. ${health} ${plural(h.waiting, 'event')} waiting for n8n, ${plural(queue.needs_review, 'order')} to review.`,
        `Automatic order confirmation ${s.autoConfirm.enabled ? 'on' : 'off'} hai. ${health} ${h.waiting} events n8n ke intezar mein, ${queue.needs_review} orders review ke liye.`),
      blocks: [
        figures('Settings', [
          ['Automatic confirmation', onOff(s.autoConfirm.enabled)],
          ['Duplicate order window', `${s.risk.duplicateWindowMinutes} min`],
          ['Pending order alert after', `${s.risk.pendingAlertHours} h`],
          ['Cancellations before alert', s.risk.cancellationThreshold, 'in 30 days'],
          ['Large first order', formatRs(s.risk.largeOrderAmount)],
          ['Sales history used for stock', `${s.inventory.periodDays} days`],
        ]),
        figures('E-mail automation events', [
          ['Completed', sent],
          ['Waiting for n8n', h.waiting, h.oldestWaitingAt ? `oldest ${showDateTime(h.oldestWaitingAt)}` : ''],
          ['Failed', failed],
          ['E-mails not delivered', h.emailFailures30Days, 'last 30 days'],
          ['Event store', h.eventStoreReady ? 'Ready' : 'Not ready'],
          ['Direct push to n8n', onOff(h.pushConfigured), h.pushConfigured ? '' : 'n8n collects the events itself'],
        ]),
        ...(h.failed.length ? [list('Recent failed events', h.failed.map((e) => ({ title: [e.label, e.orderNumber].filter(Boolean).join(' · '), detail: [showDateTime(e.at), plural(e.attempts, 'attempt'), e.error].filter(Boolean).join(' · '), badge: 'Failed', tone: 'bad' })))] : []),
        note(pick(lang, "From Stitchly's own records; n8n itself was not contacted.", 'Ye Stitchly ke apne records hain; n8n se rabta nahi kiya gaya.')),
      ],
    };
  },
};

const supportStatus = {
  name: 'support_status',
  about: 'How many customer support chats (Chatwoot) are unresolved: waiting for the team or being answered.',
  args: {},
  run: async (_args, { lang }) => {
    const s = await getSupportOverview();
    return {
      text: pick(lang,
        `${plural(s.unresolved, 'support conversation')} ${s.unresolved === 1 ? 'is' : 'are'} unresolved: ${s.waiting} waiting for a first reply, ${s.active} being answered.${s.oldestWaitingAt ? ` The oldest has waited since ${showDateTime(s.oldestWaitingAt)}.` : ''}`,
        `${s.unresolved} support conversations resolve nahi hui: ${s.waiting} pehle jawab ke intezar mein, ${s.active} mein team jawab de rahi hai.${s.oldestWaitingAt ? ` Sab se purani ${showDateTime(s.oldestWaitingAt)} se intezar mein hai.` : ''}`),
      blocks: [
        figures('Support chats', [['Waiting for the team', s.waiting], ['Being answered', s.active], ...(s.notDelivered ? [['Not in Chatwoot yet', s.notDelivered, 'sent again automatically']] : []), ['Chat with the team', onOff(s.configured)]]),
        note(pick(lang, 'Chats started on the website. Conversations that began directly in Chatwoot, for example in another inbox, are not included.', 'Sirf website se shuru hone wali chats. Jo baatein seedhi Chatwoot mein shuru hui wo shamil nahi.')),
      ],
    };
  },
};

export default [openAlerts, automationStatus, supportStatus];
