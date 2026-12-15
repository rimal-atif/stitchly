import { customerStats, getCustomerById, listCustomers } from '../../customerAdminService.js';
import { showDate } from '../../../utils/pakistanTime.js';
import { maskEmail } from '../privacy.js';
import { findCustomer } from '../lookup.js';
import { oneOf, whole, words } from '../args.js';
import { figures, formatRs, list, note, orderItem, pick, plural } from '../format.js';

/*
 * Customers: name, a masked e-mail address (to tell two people with one name apart) and order figures. Phone numbers,
 * addresses and the full e-mail address are never returned here; the customer page has them.
 */
const DAY = 86400e3;
const customerItem = (c) => ({
  title: c.name,
  detail: [maskEmail(c.email), c.lastOrderAt ? `last order ${showDate(c.lastOrderAt)}` : 'no orders yet'].filter(Boolean).join(' · '),
  value: formatRs(c.totalSpending),
  badge: plural(c.totalOrders, 'order'),
  tone: 'on',
  link: { to: `/admin/customers/${c._id}` },
  ref: { type: 'customer', id: String(c._id) },
});
const VALUE_NOTE = (lang) => note(pick(lang, 'Amounts are orders that are not cancelled, delivered or not. The number of orders includes cancelled ones.', 'Amount mein cancel ke ilawa sab orders hain, chahe deliver na hue hon. Orders ki ginti mein cancelled bhi shamil hain.'));
const nobody = (lang, search) => ({ text: pick(lang, `No customer matches "${search}".`, `"${search}" se koi customer nahi mila.`), blocks: [] });

const topCustomers = {
  name: 'top_customers',
  about: 'Customers ranked by number of orders or by purchase value, or the newest accounts. Also gives the total number of customers.',
  args: { by: oneOf(['orders', 'spending', 'newest']), limit: whole(1, 20) },
  run: async ({ by = 'orders', limit = 5 }, { lang }) => {
    const [{ customers }, stats] = await Promise.all([listCustomers({ sort: by, limit, ...(by === 'newest' ? {} : { orders: 'with' }) }), customerStats()]);
    const card = figures('Customers', [['Total', stats.total], ['With orders', stats.withOrders], ['New, last 30 days', stats.newLast30Days]]);
    if (!customers.length) return { text: pick(lang, 'No customer has placed an order yet.', 'Abhi kisi customer ne order nahi diya.'), blocks: [card] };
    const c = customers[0];
    // Several customers with the same highest number are named together, not just whoever happens to be first
    const tied = customers.filter((x) => x.totalOrders === c.totalOrders);
    const more = tied.length === customers.length && customers.length === limit;
    const names = tied.map((x) => x.name).join(', ');
    const text = {
      orders: tied.length > 1 ? pick(lang, `The highest is ${plural(c.totalOrders, 'order')} each: ${names}${more ? ' and possibly others' : ''}.`, `Sab se zyada ${c.totalOrders} orders hain: ${names}${more ? ' waghera' : ''}.`) : pick(lang, `${c.name} has placed the most orders: ${c.totalOrders}, worth ${formatRs(c.totalSpending)} without cancelled ones.`, `Sab se zyada orders ${c.name} ne diye hain: ${c.totalOrders}, cancelled ke baghair value ${formatRs(c.totalSpending)}.`),
      spending: pick(lang, `${c.name} has ordered the most by value: ${formatRs(c.totalSpending)} in ${plural(c.totalOrders, 'order')}.`, `Sab se zyada kharidari ${c.name} ki hai: ${formatRs(c.totalSpending)}, ${c.totalOrders} orders.`),
      newest: pick(lang, `${plural(stats.total, 'customer')} in total, ${stats.newLast30Days} new in the last 30 days.`, `Kul ${stats.total} customers hain, pichle 30 din mein ${stats.newLast30Days} naye.`),
    }[by];
    const title = { orders: 'Most orders', spending: 'Highest purchase value', newest: 'Newest customers' }[by];
    return { text, blocks: [card, list(title, customers.map(customerItem), { more: { to: '/admin/customers', search: {} } }), VALUE_NOTE(lang)] };
  },
};

const searchCustomers = {
  name: 'search_customers',
  about: 'Find customers by name, e-mail or phone number.',
  args: { search: words(80, 'name, e-mail or phone number'), limit: whole(1, 20) },
  required: ['search'],
  run: async ({ search, limit = 10 }, { lang }) => {
    const { customers, pagination } = await listCustomers({ search, limit });
    if (!customers.length) return nobody(lang, search);
    return {
      text: pick(lang, `${plural(pagination.total, 'customer')} ${pagination.total === 1 ? 'matches' : 'match'} "${search}".`, `"${search}" se ${pagination.total} customers mile hain.`),
      blocks: [list('Customers', customers.map(customerItem)), VALUE_NOTE(lang)],
    };
  },
};

const customerDetails = {
  name: 'customer_details',
  about: 'One customer: order history, how often they order and their total purchase value.',
  args: { customer: words(80, 'name, e-mail or phone number, or item:N from the previous answer') },
  required: ['customer'],
  run: async ({ customer }, { lang, refs }) => {
    const found = await findCustomer(customer, refs);
    if (!found.id) {
      if (!found.choices.length) return nobody(lang, customer);
      return {
        text: pick(lang, `${plural(found.choices.length, 'customer')} match "${customer}". Which one do you mean?`, `"${customer}" se ${found.choices.length} customers milte hain. Kaunsa dekhna hai?`),
        blocks: [list('Matching customers', found.choices.map(customerItem))],
      };
    }
    const { customer: c, summary: s, orders } = await getCustomerById(found.id);
    const row = list('Customer', [customerItem({ ...c, totalOrders: s.totalOrders, totalSpending: s.totalSpending, lastOrderAt: s.lastOrderAt })]);
    if (!s.totalOrders) {
      return { text: pick(lang, `${c.name} has not placed an order yet. Customer since ${showDate(c.createdAt)}.`, `${c.name} ne abhi koi order nahi diya. ${showDate(c.createdAt)} se customer hain.`), blocks: [row] };
    }
    const days = s.totalOrders > 1 ? Math.round((new Date(s.lastOrderAt) - new Date(s.firstOrderAt)) / DAY / (s.totalOrders - 1)) : null;
    const often = days === null ? ['—', 'needs at least two orders'] : [days < 1 ? 'Within a day' : `Every ${plural(days, 'day')}`, 'between the first and last order'];
    return {
      text: pick(lang,
        `${c.name} has placed ${plural(s.totalOrders, 'order')}. The ${s.totalOrders - s.cancelledOrders} not cancelled are worth ${formatRs(s.totalSpending)}, of which ${formatRs(s.deliveredSpending)} has been delivered. Last order: ${showDate(s.lastOrderAt)}.`,
        `${c.name} ne ${s.totalOrders} orders diye hain. Cancelled ke baghair ${s.totalOrders - s.cancelledOrders} orders ki value ${formatRs(s.totalSpending)} hai, jis mein se ${formatRs(s.deliveredSpending)} deliver ho chuka hai. Aakhri order: ${showDate(s.lastOrderAt)}.`),
      blocks: [
        row,
        figures('Purchases', [['Orders', s.totalOrders, `${s.cancelledOrders} cancelled`], ['Purchase value', formatRs(s.totalSpending), 'not cancelled'], ['Delivered', formatRs(s.deliveredSpending)], ['Average order', formatRs(s.averageOrderValue)], ['How often', ...often]]),
        list('Order history', orders.slice(0, 10).map(orderItem), { more: { to: `/admin/customers/${found.id}`, search: {} } }),
      ],
    };
  },
};

export default [topCustomers, searchCustomers, customerDetails];
