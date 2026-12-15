import { compareSales, getBestSellers, getSalesReport } from '../../salesAnalyticsService.js';
import { getInventorySummary } from '../../inventoryService.js';
import { orderStats } from '../../orderAdminService.js';
import { listAlerts } from '../../orderRiskService.js';
import { verificationQueueCounts } from '../../orderVerificationService.js';
import { PERIODS } from '../../../utils/pakistanTime.js';
import { oneOf, PERIOD_ARGS, periodOf, whole } from '../args.js';
import { figures, formatRs, list, note, percentText, periodText, periodTitle, pick, plural, productItem, rangeText, sentence } from '../format.js';

const MEANING = (lang) => note(pick(lang,
  'Delivered revenue counts only orders that were delivered and paid, on the day of delivery. Orders placed counts everything ordered that is not cancelled, delivered or not. Both include delivery charges. Days are in Pakistan time.',
  'Delivered revenue mein sirf wo orders hain jo deliver aur paid ho chuke, delivery ke din ke hisab se. Orders placed mein cancel ke ilawa sab orders hain, chahe deliver na hue hon. Dono mein delivery charges shamil hain. Din Pakistan time ke hisab se hain.'));

const salesCard = (title, r) => figures(title, [
  ['Delivered revenue', formatRs(r.delivered.revenue), `${plural(r.delivered.count, 'order')}, delivered and paid`],
  ['Orders placed', r.placed.count, 'not cancelled'],
  ['Value of orders placed', formatRs(r.placed.grossSales), 'ordered, not all received yet'],
  ['Average order value', formatRs(r.placed.average)],
  ['Cancelled', r.cancelled.count, r.cancelled.count ? `${formatRs(r.cancelled.amount)}, not counted` : ''],
]);
const warnings = (r, p, lang) => {
  const out = [];
  const { unpaid } = r.delivered;
  if (unpaid.count) {
    out.push(note(pick(lang, `${plural(unpaid.count, 'delivered order')} (${formatRs(unpaid.amount)}) ${unpaid.count === 1 ? 'is' : 'are'} not marked as paid and not counted as revenue.`, `${unpaid.count} delivered orders (${formatRs(unpaid.amount)}) paid nahi hain, is liye revenue mein shamil nahi.`)));
  }
  if (p.from && r.undatedDelivered) {
    out.push(note(pick(lang, `${plural(r.undatedDelivered, 'delivered order')} without a recorded delivery date can only be counted in the all-time total.`, `${r.undatedDelivered} delivered orders ki delivery date record mein nahi, wo sirf kul total mein shamil hain.`)));
  }
  return out;
};

const salesReport = {
  name: 'sales_report',
  about: 'Sales of a period: delivered (paid) revenue, orders placed and their value, average order value, cancelled orders. Use all_time for the total revenue so far.',
  args: PERIOD_ARGS,
  run: async (args, { lang, now }) => {
    const p = periodOf(args, 'this_month', now);
    const r = await getSalesReport(p);
    const when = sentence(periodText(p, lang));
    return {
      text: pick(lang,
        `${when}: ${formatRs(r.delivered.revenue)} in delivered, paid sales (${plural(r.delivered.count, 'order')}). ${plural(r.placed.count, 'order')} worth ${formatRs(r.placed.grossSales)} ${r.placed.count === 1 ? 'was' : 'were'} placed, not counting cancelled ones.`,
        `${when}: ${formatRs(r.delivered.revenue)} ki delivered aur paid sales hui (${r.delivered.count} orders). ${r.placed.count} orders aaye jin ki value ${formatRs(r.placed.grossSales)} hai (cancelled shamil nahi).`),
      blocks: [salesCard(periodTitle(p), r), ...warnings(r, p, lang), MEANING(lang)],
    };
  },
};

const METRICS = [
  ['Delivered revenue', 'revenue', (r) => r.delivered.revenue, true],
  ['Orders placed', 'orders', (r) => r.placed.count, false],
  ['Value of orders placed', 'grossSales', (r) => r.placed.grossSales, true],
  ['Average order value', 'average', (r) => r.placed.average, true],
];

const compareTool = {
  name: 'compare_sales',
  about: 'Compares the sales of a period with the period before it (this week with last week, this month with last month). Give compare_to for another named period.',
  args: { ...PERIOD_ARGS, compare_to: oneOf(PERIODS.filter((p) => !['all_time', 'custom'].includes(p))) },
  run: async (args, { lang, now }) => {
    const p = periodOf(args, 'this_month', now);
    if (!p.previous) return { text: pick(lang, 'All-time sales have no earlier period to compare with.', 'Kul sales ka koi pehla period nahi jis se compare karein.'), blocks: [] };
    // "this month" with "last month" means the same stretch of both while this month is still running
    const natural = { today: 'yesterday', this_week: 'last_week', this_month: 'last_month' }[p.key];
    const other = args.compare_to && args.compare_to !== natural ? periodOf({ period: args.compare_to }, '', now) : null;
    const before = other || { key: 'custom', ...p.previous };
    const c = await compareSales(p, before);
    const beforeName = `${rangeText(before)}${!other && p.ongoing ? pick(lang, ', up to the same time of day', ', isi waqt tak') : ''}`;
    const when = periodText(p, lang);
    const { revenue } = c.change;
    const amount = `${formatRs(Math.abs(revenue.difference))}${revenue.percent === null ? '' : ` (${percentText(revenue)})`}`;
    const moved = revenue.difference > 0
      ? pick(lang, `up by ${amount}`, `${amount} zyada`)
      : revenue.difference < 0 ? pick(lang, `down by ${amount}`, `${amount} kam`) : pick(lang, 'unchanged', 'barabar');
    return {
      text: pick(lang,
        `Delivered revenue ${when} is ${formatRs(c.current.delivered.revenue)}, ${moved} compared with ${formatRs(c.previous.delivered.revenue)} (${beforeName}). Orders placed: ${c.current.placed.count}, before ${c.previous.placed.count}.`,
        `${sentence(when)} delivered revenue ${formatRs(c.current.delivered.revenue)} hai, ${moved}; pehle ${formatRs(c.previous.delivered.revenue)} thi (${beforeName}). Orders: ${c.current.placed.count}, pehle ${c.previous.placed.count}.`),
      blocks: [
        list(`${periodTitle(p)} compared with ${rangeText(before)}`, METRICS.map(([title, key, get, money]) => {
          const show = (v) => (money ? formatRs(v) : v.toLocaleString('en-PK'));
          const { difference } = c.change[key];
          return { title, detail: `Before: ${show(get(c.previous))}`, value: show(get(c.current)), badge: percentText(c.change[key]), tone: difference > 0 ? 'on' : difference < 0 ? 'bad' : 'off' };
        })),
        MEANING(lang),
      ],
    };
  },
};

const sellerItem = (r, extra) => (r.exists
  ? productItem({ _id: r.productId, name: r.name, stock: r.stock }, extra)
  : { title: r.name, ...extra, detail: [extra.detail, 'no longer in the catalogue'].filter(Boolean).join(' · ') });

const bestSellers = {
  name: 'best_sellers',
  about: 'Best-selling products of a period by units or by value, from orders that are not cancelled.',
  args: { ...PERIOD_ARGS, by: oneOf(['units', 'revenue']), limit: whole(1, 20) },
  run: async (args, { lang, now }) => {
    const p = periodOf(args, 'last_30_days', now);
    const rows = await getBestSellers(p, { by: args.by || 'units', limit: args.limit || 5 });
    const when = periodText(p, lang);
    if (!rows.length) return { text: pick(lang, `No products were sold ${when}.`, `${sentence(when)} koi product nahi bika.`), blocks: [] };
    const top = rows[0];
    return {
      text: pick(lang,
        `${top.name} is the best seller ${when}${args.by === 'revenue' ? ' by value' : ''}: ${plural(top.units, 'unit')} for ${formatRs(top.amount)}.`,
        `${sentence(when)} sab se zyada bikne wala product ${top.name} hai: ${top.units} units, ${formatRs(top.amount)}.`),
      blocks: [
        list(`Best sellers · ${periodTitle(p)}`, rows.map((r) => sellerItem(r, { detail: `${plural(r.orders, 'order')} · ${r.deliveredUnits} of ${r.units} delivered`, value: `${plural(r.units, 'unit')} · ${formatRs(r.amount)}` }))),
        note(pick(lang, 'Counts every order that is not cancelled, also those not delivered yet. Values are product prices without delivery charges.', 'Cancel ke ilawa sab orders shamil hain, jo abhi deliver nahi hue wo bhi. Value mein delivery charges nahi hain.')),
      ],
    };
  },
};

const businessSummary = {
  name: 'business_summary',
  about: 'A short overview of recent business activity: today, the last 7 days against the 7 days before, pending orders, alerts and stock.',
  args: {},
  run: async (_args, { lang, now }) => {
    const today = periodOf({}, 'today', now);
    const week = periodOf({}, 'last_7_days', now);
    const [t, w, stats, queue, alerts, stock, best] = await Promise.all([
      getSalesReport(today), compareSales(week, week.previous), orderStats(), verificationQueueCounts(), listAlerts({ limit: 1 }), getInventorySummary(), getBestSellers(week, { limit: 3 }),
    ]);
    const { current, previous } = w;
    const open = alerts.pagination.total;
    return {
      text: pick(lang,
        `Today: ${plural(t.placed.count, 'new order')} worth ${formatRs(t.placed.grossSales)} and ${formatRs(t.delivered.revenue)} in delivered sales. Last 7 days: ${plural(current.placed.count, 'order')} placed (${previous.placed.count} in the 7 days before) and ${formatRs(current.delivered.revenue)} delivered. ${plural(stats.byStatus.Pending, 'order')} pending, ${plural(open, 'open alert')}, ${plural(stock.outOfStock, 'product')} out of stock.`,
        `Aaj: ${t.placed.count} naye orders (${formatRs(t.placed.grossSales)}) aur ${formatRs(t.delivered.revenue)} ki delivered sales. Pichle 7 din: ${current.placed.count} orders (us se pehle ke 7 din mein ${previous.placed.count}) aur ${formatRs(current.delivered.revenue)} delivered. ${stats.byStatus.Pending} orders pending, ${open} alerts open, ${stock.outOfStock} products out of stock.`),
      blocks: [
        figures('Today', [['Orders placed', t.placed.count, formatRs(t.placed.grossSales)], ['Delivered revenue', formatRs(t.delivered.revenue), plural(t.delivered.count, 'order')], ['Cancelled', t.cancelled.count]]),
        figures('Last 7 days', [['Orders placed', current.placed.count, `${previous.placed.count} before`], ['Delivered revenue', formatRs(current.delivered.revenue), `${formatRs(previous.delivered.revenue)} before`], ['Average order value', formatRs(current.placed.average)]]),
        figures('Needs attention', [['Pending orders', stats.byStatus.Pending, `${queue.needs_review} need a review`], ['Open alerts', open], ['Low stock', stock.lowStock], ['Out of stock', stock.outOfStock]]),
        ...(best.length ? [list('Best sellers, last 7 days', best.map((r) => sellerItem(r, { value: plural(r.units, 'unit') })))] : []),
      ],
    };
  },
};

export default [salesReport, compareTool, bestSellers, businessSummary];
