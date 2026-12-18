import { esc } from '../monitoring/notifier.js';
import { showDateTime } from '../../utils/pakistanTime.js';
import { limitations } from './calculate.js';
import { dayLabel, periodLabel } from './period.js';

/*
 * What people read: the short summary, the admin views and the e-mail. Everything is built from the stored figures with fixed
 * sentences (no AI), so a report always says the same thing.
 */
export const rs = (value) => `Rs ${Math.round(value).toLocaleString('en-PK')}`;
const num = (value) => value.toLocaleString('en-PK');
const many = (n, one, more = `${one}s`) => `${num(n)} ${n === 1 ? one : more}`;
const percent = (value) => (value === null ? 'N/A' : `${value}%`);
const signed = (value, show) => (value > 0 ? `+${show(value)}` : value < 0 ? `-${show(-value)}` : show(0));

const SHOW = { count: num, money: rs, rate: percent };
/** One line of the comparison as text. "N/A" where nothing can be said, never a made-up percentage. */
export const metricText = ({ kind, previous, current, difference, percent: pc }) => {
  const show = (v) => (v === null ? 'N/A' : SHOW[kind](v));
  return {
    previous: show(previous),
    current: show(current),
    difference: difference === null ? 'N/A' : signed(difference, kind === 'rate' ? (v) => `${v} points` : SHOW[kind]),
    percent: pc === null ? 'N/A' : signed(pc, (v) => `${v}%`),
  };
};

const periodOf = (r) => ({ type: r.type, key: r.period, from: new Date(r.from), to: new Date(r.to) });

/** Warnings worth acting on, most important first */
export const warningsOf = (data) => {
  const { inventory: i, operations: o, overview } = data;
  const m = o.monitoring;
  return [
    m?.openSerious > 0 && `${many(m.openSerious, 'critical or high system alert is', 'critical or high system alerts are')} open: ${m.openList.slice(0, 3).map((a) => a.title).join('; ')}${m.openSerious > 3 ? ' and more' : ''}.`,
    o.failedNotifications > 0 && `${many(o.failedNotifications, 'customer notification')} of this period could not be processed.`,
    o.failedEmails > 0 && `${many(o.failedEmails, 'e-mail')} of this period ${o.failedEmails === 1 ? 'was' : 'were'} reported as failed.`,
    m?.automation > 0 && `${many(m.automation, 'automation problem')} ${m.automation === 1 ? 'was' : 'were'} detected in this period.`,
    i.warnings.total > 0 && `${many(i.warnings.total, 'product needs', 'products need')} restocking soon: ${i.warnings.items.slice(0, 3).map((x) => `${x.name} (${x.stock} left)`).join('; ')}${i.warnings.total > 3 ? ' and more' : ''}.`,
    overview.deliveredNotPaid.count > 0 && `${many(overview.deliveredNotPaid.count, 'delivered order is', 'delivered orders are')} not marked as paid (${rs(overview.deliveredNotPaid.value)}).`,
    o.waitingOrders > 0 && `${many(o.waitingOrders, 'order is', 'orders are')} waiting for confirmation.`,
    o.openOrderAlerts > 0 && `${many(o.openOrderAlerts, 'order alert is', 'order alerts are')} open.`,
  ].filter(Boolean);
};

export const summaryOf = (type, data) => {
  const { overview: o, cancellations: c, products, customers, inventory: i } = data;
  const best = products.byUnits[0];
  const compared = data.comparison?.metrics.find((x) => x.key === 'netOrderValue');
  const moved = !compared || !compared.difference ? '' : ` That is ${rs(Math.abs(compared.difference))} ${compared.difference > 0 ? 'more' : 'less'} than the week before${compared.percent === null ? '' : ` (${metricText(compared).percent})`}.`;
  return [
    o.ordersPlaced ? `${many(o.ordersPlaced, 'order')} worth ${rs(o.grossOrderValue)} ${o.ordersPlaced === 1 ? 'was' : 'were'} placed.${c.ofOrdersPlaced ? ` ${many(c.ofOrdersPlaced, 'was', 'were')} cancelled (${percent(c.rate)}), which leaves ${rs(o.netOrderValue)}.` : ' None was cancelled.'}${moved}` : `No orders were placed ${type === 'daily' ? 'on this day' : 'in this week'}.${moved}`,
    o.completedSales.count ? `${many(o.completedSales.count, 'order was', 'orders were')} delivered, worth ${rs(o.completedSales.value)}; ${rs(o.revenue.value)} of it is marked as paid.` : 'No orders were delivered.',
    best && `Best seller: ${best.name} (${many(best.units, 'unit')}).`,
    `${many(customers.newRegistrations, 'new customer account')}. ${many(i.outOfStock, 'active product is', 'active products are')} out of stock and ${num(i.lowStock)} low on stock.`,
  ].filter(Boolean);
};

// ---------------------------------------------------------------- admin views
const deliveryView = (r) => {
  const { status, attempts, lastAttemptAt, nextAt, sentAt, revision, error } = r.delivery;
  return { status, attempts, lastAttemptAt, nextAt: status === 'waiting' ? nextAt : null, sentAt, revision, error };
};
const base = (r, now) => ({
  type: r.type,
  period: r.period,
  label: periodLabel(periodOf(r)),
  revision: r.revision,
  generatedAt: r.generatedAt || null,
  generatedBy: r.generatedBy,
  generation: { status: r.generation.status, error: r.generation.error, running: Boolean(r.generation.lockUntil && new Date(r.generation.lockUntil).getTime() > now) },
  delivery: deliveryView(r),
});

export const listView = (r, now = Date.now()) => {
  const d = r.data;
  return { ...base(r, now), figures: d ? { ordersPlaced: d.overview.ordersPlaced, netOrderValue: d.overview.netOrderValue, completedSales: d.overview.completedSales.value, cancelled: d.cancellations.ofOrdersPlaced, lowStock: d.inventory.lowStock, outOfStock: d.inventory.outOfStock } : null };
};

/** @param revision an earlier version, or undefined for the current one; null when there is no such version */
export const reportView = (r, revision, now = Date.now()) => {
  const shown = revision === undefined || revision === r.revision ? r : r.revisions.find((x) => x.revision === revision);
  if (!shown) return null;
  const { data, generatedAt, generatedBy, calculationVersion } = shown;
  const versions = [...(r.revisions || []), ...(r.data ? [r] : [])].map((x) => ({ revision: x.revision, generatedAt: x.generatedAt, generatedBy: x.generatedBy })).reverse();
  const view = { ...base(r, now), shownRevision: shown.revision, generatedAt: generatedAt || null, generatedBy, calculationVersion, versions, from: r.from, to: r.to };
  if (!data) return { ...view, data: null, summary: [], warnings: [], notes: [] };
  return { ...view, data, summary: summaryOf(r.type, data), warnings: warningsOf(data), notes: limitations(periodOf(r), data, generatedAt) };
};

// ---------------------------------------------------------------- e-mail
const CELL = 'padding:7px 8px;border-bottom:1px solid #f1e8dc;font-size:14px';
const table = (head, rows) =>
  `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;margin:0 0 18px"><tr>${head.map((h, i) => `<th align="${i ? 'right' : 'left'}" style="padding:6px 8px;border-bottom:2px solid #eadfd3;font-size:12px;color:#6a574a">${esc(h)}</th>`).join('')}</tr>${rows
    .map((r) => `<tr>${r.map((c, i) => `<td align="${i ? 'right' : 'left'}" style="${CELL}${i ? ';white-space:nowrap' : ''}">${esc(c)}</td>`).join('')}</tr>`)
    .join('')}</table>`;
const title = (text) => `<h3 style="margin:0 0 6px;color:#6b422f;font-size:16px">${esc(text)}</h3>`;
const bullets = (list) => `<ul style="margin:0 0 18px;padding-left:20px;font-size:14px;line-height:1.5">${list.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;

/** The e-mail of a report to the shop's own alert address */
export const reportMail = (r, { to, from }) => {
  const { data: d } = r;
  const { overview: o, cancellations: c, inventory: i } = d;
  const site = String(process.env.CLIENT_URL || 'http://localhost:5173').split(',')[0].trim().replace(/\/+$/, '');
  const link = `${site}/admin/automation?tab=reports&report=${r.type}-${r.period}`;
  const label = periodLabel(periodOf(r));
  const name = r.type === 'daily' ? 'Daily business report' : 'Weekly business report';
  const orders = [
    ['Orders placed', `${num(o.ordersPlaced)} (${rs(o.grossOrderValue)})`],
    ['Cancelled of these', `${num(c.ofOrdersPlaced)} (${percent(c.rate)})`],
    ['Net order value', rs(o.netOrderValue)],
    ['Average order value', o.averageOrderValue === null ? 'N/A' : rs(o.averageOrderValue)],
    ['Completed sales (delivered)', `${num(o.completedSales.count)} (${rs(o.completedSales.value)})`],
    ['Revenue (delivered and paid)', rs(o.revenue.value)],
    ['New customer accounts', num(d.customers.newRegistrations)],
  ];
  const sections = [
    { title: 'Orders and sales', head: ['', 'Result'], rows: orders },
    d.days && { title: 'Day by day', head: ['Day', 'Orders', 'Net value', 'Completed'], rows: d.days.map((x) => [dayLabel(x.day), num(x.ordersPlaced), rs(x.netOrderValue), rs(x.completedSales)]) },
    d.comparison && {
      title: `Compared with ${d.comparison.label}`,
      head: ['', 'Before', 'Now', 'Change'],
      rows: d.comparison.metrics.map((m) => { const t = metricText(m); return [m.label, t.previous, t.current, `${t.difference}${t.percent === 'N/A' ? '' : ` (${t.percent})`}`]; }),
    },
    { title: 'Best-selling products', head: ['Product', 'Units', 'Value'], rows: d.products.byUnits.slice(0, 5).map((x) => [x.name, num(x.units), rs(x.value)]), empty: 'Nothing was sold in this period.' },
    r.type === 'weekly' && { title: 'Best categories', head: ['Category', 'Units', 'Value'], rows: d.categories.slice(0, 5).map((x) => [x.name, num(x.units), rs(x.value)]), empty: 'Nothing was sold in this period.' },
  ].filter(Boolean);
  const stock = `${num(i.activeProducts)} active products: ${num(i.available)} in stock, ${num(i.lowStock)} low (${i.threshold} or fewer), ${num(i.outOfStock)} out of stock.`;
  const warnings = warningsOf(d);
  const made = `Made ${showDateTime(r.generatedAt)} (Pakistan time). Net order value leaves out cancelled orders and is money ordered, not money received. Refund amounts are not recorded.`;
  return {
    sender: { name: 'Stitchly reports', email: from },
    to: [{ email: to }],
    subject: `[Stitchly] ${name}: ${label}`.slice(0, 200),
    textContent: [
      `${name}\n${label}`,
      summaryOf(r.type, d).join('\n'),
      ...sections.map((s) => `${s.title}\n${s.rows.length ? s.rows.map((x) => `- ${x[0]}: ${x.slice(1).map((v, n) => (s.head.length > 2 ? `${s.head[n + 1]} ${v}` : v)).join(', ')}`).join('\n') : s.empty}`),
      `Stock\n${stock}`,
      `Warnings\n${warnings.length ? warnings.map((w) => `- ${w}`).join('\n') : 'None.'}`,
      made,
      `Full report: ${link}`,
    ].join('\n\n'),
    htmlContent: [
      '<div style="font-family:Arial,sans-serif;color:#33251f;max-width:600px;margin:0 auto;padding:8px">',
      `<h2 style="color:#6b422f;margin:0 0 2px">${esc(name)}</h2><p style="margin:0 0 16px;color:#6a574a">${esc(label)}</p>`,
      `<p style="margin:0 0 18px;font-size:15px;line-height:1.5">${summaryOf(r.type, d).map(esc).join('<br>')}</p>`,
      ...sections.map((s) => title(s.title) + (s.rows.length ? table(s.head, s.rows) : `<p style="margin:0 0 18px;font-size:14px">${esc(s.empty)}</p>`)),
      `${title('Stock')}<p style="margin:0 0 18px;font-size:14px">${esc(stock)}</p>`,
      title('Warnings') + (warnings.length ? bullets(warnings) : '<p style="margin:0 0 18px;font-size:14px">None.</p>'),
      `<p style="margin:0 0 18px"><a href="${esc(link)}" style="display:inline-block;background:#6b422f;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px">Open the full report</a></p>`,
      `<p style="font-size:12px;color:#6a574a;margin:0">${esc(made)}</p></div>`,
    ].join(''),
    tags: ['stitchly', 'business-report'],
  };
};
