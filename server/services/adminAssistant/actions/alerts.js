import { closeAlert, findAlert, listAlerts, PRIORITY_LABEL } from '../../orderRiskService.js';
import { oneOf, words } from '../args.js';
import { pick } from '../format.js';
import { askWhich, pointedAt } from './target.js';

/*
 * Closing an order alert, in the two ways the Automation page has: resolve (dealt with) and dismiss (not a problem). The
 * alert stays in the database with who closed it and when; nothing is deleted.
 */
const STATE = { open: 'Open', resolved: 'Resolved', dismissed: 'Dismissed', auto_resolved: 'Closed automatically' };
const CLOSED_AS = { resolve: 'resolved', dismiss: 'dismissed' };

const row = (a) => ({
  title: `${a.orderNumber} · ${a.title}`,
  detail: a.reason,
  badge: a.priorityLabel,
  tone: a.priority === 'high' ? 'bad' : 'wait',
  ref: { type: 'alert', id: a.id },
});

const close = {
  name: 'close_alert',
  about: 'Close one open order alert. how=resolve: it has been dealt with (the default). how=dismiss: it was not a problem.',
  args: { alert: words(60, 'number of the order the alert belongs to, exactly as the admin wrote it, or item:N from the previous answer; leave out when not given'), how: oneOf(Object.keys(CLOSED_AS)) },
  target: 'alert',
  targetType: 'alert',
  find: async ({ alert }, ctx) => {
    const { lang } = ctx;
    const at = pointedAt('alert', alert, ctx);
    if (at.id) return { id: at.id };
    const open = (await listAlerts({ status: 'open', limit: 1000 })).alerts;
    const none = pick(lang, 'There is no open alert to close.', 'Band karne ke liye koi open alert nahi.');
    if (at.value) {
      const term = at.value.toLowerCase().replace(/^(?:order\s*)?#?/, '').trim();
      const mine = term.length < 3 ? [] : open.filter((a) => a.orderNumber.toLowerCase().includes(term));
      return mine.length === 1 ? { id: mine[0].id } : askWhich(lang, 'alert', mine.slice(0, 10).map(row), pick(lang, `I could not find an open alert matching "${at.value}".`, `"${at.value}" ka koi open alert nahi mila.`));
    }
    if (at.choose) return askWhich(lang, 'alert', open.filter((a) => at.choose.includes(a.id)).map(row), none);
    // "this order's alert", when one order was shown last
    const order = alert ? pointedAt('order', alert, ctx).id : '';
    const mine = open.filter((a) => a.orderId === order);
    return mine.length === 1 ? { id: mine[0].id } : askWhich(lang, 'alert', (mine.length ? mine : open).slice(0, 10).map(row), none);
  },
  load: findAlert,
  values: ({ how = 'resolve' }) => ({ values: { how } }),
  blocked: (a, _values, lang) => {
    if (a.status !== 'open') return pick(lang, `This alert is already closed (${STATE[a.status].toLowerCase()}). Nothing was changed.`, `Ye alert pehle se band hai (${STATE[a.status].toLowerCase()}). Kuch change nahi hua.`);
    // A closed alert is not raised again, so closing this one would hide stock that is still missing
    if (a.rule === 'restock_incomplete' && a.restockPending) {
      return pick(lang, `Some stock of ${a.orderNumber} has not been returned yet, so this alert cannot be closed here. Use "Retry restock" on the order page; the alert then closes by itself.`, `${a.orderNumber} ka kuch stock abhi wapas nahi hua, is liye ye alert yahan band nahi ho sakta. Order page par "Retry restock" karein; alert khud band ho jayega.`);
    }
    return '';
  },
  // Every scan refreshes an alert (hours waiting, last seen); only what matters for closing it is compared
  version: (a) => ({ status: a.status, rule: a.rule, priority: a.priority, orderStatus: a.orderStatus }),
  label: (a) => a.orderNumber,
  card: (a, { how }, lang) => ({
    title: how === 'dismiss' ? pick(lang, 'Dismiss alert', 'Alert dismiss') : pick(lang, 'Resolve alert', 'Alert resolve'),
    target: { label: 'Alert', value: `${a.title} #${String(a._id).slice(-6)}`, link: { to: `/admin/orders/${a.order}` } },
    facts: [{ label: 'Order', value: `${a.orderNumber} (${a.orderStatus})` }, { label: 'Priority', value: PRIORITY_LABEL[a.priority] }, { label: 'Reason', value: a.reason }],
    changes: [{ label: 'Alert', from: STATE[a.status], to: STATE[CLOSED_AS[how]] }],
    impact: [
      pick(lang, 'The order itself is not changed, and the alert stays in the history.', 'Order khud change nahi hota, aur alert history mein rehta hai.'),
      pick(lang, 'The same alert is not raised again for this order.', 'Yehi alert is order ke liye dobara nahi aayega.'),
    ],
    warnings: [],
  }),
  run: (a, { how }, { admin }) => closeAlert(String(a._id), admin, { action: how }),
  snapshot: (a) => ({ status: a.status }),
  done: (a, { how }) => a.status === CLOSED_AS[how],
  success: (a, _values, lang) => pick(lang, `The alert "${a.title}" of ${a.orderNumber} is now ${STATE[a.status].toLowerCase()}.`, `${a.orderNumber} ka alert "${a.title}" ab ${STATE[a.status].toLowerCase()} hai.`),
};

export default [close];
