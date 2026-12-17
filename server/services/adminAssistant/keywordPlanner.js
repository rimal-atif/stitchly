import { ORDER_STATUSES } from '../../models/Order.js';
import { dateKey } from '../../utils/pakistanTime.js';
import { detectLanguage } from '../supportLanguage.js';
import { actionInWords, itemNumberIn } from './actionWords.js';
import { cancelQuestionIn } from './cancelWords.js';
import { priceQuestionIn } from './priceWords.js';
import { statusQuestionIn } from './statusWords.js';

/*
 * Understanding everyday questions without AI, in English and Roman Urdu. Used when Gemini is not configured, busy, out
 * of its free quota or gives an unusable plan, so the usual questions keep working. Returns { kind, calls } like
 * planner.js, or null when the question is not recognised. It picks from the same lists of lookups and actions.
 */
const ROMAN = /\b(aaj|kal|kitn[aeiy]|ktn[aeiy]|konsi|konsa|kaunsi?|kaunsa|kaun|kon|hain|hai|hein|mahin[ae]y?|haft[ae]y?|saal|dino?|bik[ai]|bike|bikri|kamai|gahak|khatam|dikha\w*|batao?|btao|naye|nay[ae]|purane|pichh?l[aeiy]|sab\s?se|abhi|kyun|kyu|mein|aur|ke|ka|ki|ko|nahi|nhi)\b/i;
export const answerLanguage = (text, previous = 'en') => {
  const lang = detectLanguage(text);
  if (lang !== 'en' || (String(text).match(new RegExp(ROMAN.source, 'gi')) || []).length >= 2) return 'roman_ur';
  // "item 2", "STL-261128-7K3QD", "M": no language of its own, keep the conversation's
  return String(text).trim().split(/\s+/).length <= 1 && !/^[a-z]{3,}\W*$/i.test(String(text).trim()) ? previous : 'en';
};

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** The period named in a question → { period, from?, to? } or {} */
export const periodIn = (t, now = Date.now()) => {
  const iso = [...t.matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)].map((m) => m[1]);
  if (iso.length) return { period: 'custom', from: iso[0], to: iso[1] || iso[0] };
  const days = /\b(?:last|past|pichh?l[aeiy]y?)\s+(\d{1,3}|seven|saat|thirty|tees)\s+(?:days?|din|dino)\b/.exec(t);
  if (days) {
    const n = { seven: 7, saat: 7, thirty: 30, tees: 30 }[days[1]] || Number(days[1]);
    if (n === 7) return { period: 'last_7_days' };
    if (n === 30) return { period: 'last_30_days' };
    if (n >= 1) return { period: 'custom', from: dateKey(now - (n - 1) * 86400e3), to: dateKey(now) };
  }
  if (/\b(?:last|previous|pichh?l[aeiy]y?|guzishta)\s+(?:month|mahin[ae]y?|maheen[ae]y?)\b/.test(t)) return { period: 'last_month' };
  if (/\b(?:last|previous|pichh?l[aeiy]y?|guzishta)\s+(?:week|haft[ae]y?)\b/.test(t)) return { period: 'last_week' };
  if (/\b(?:today|todays|today's|aaj)\b/.test(t)) return { period: 'today' };
  if (/\b(?:yesterday|yesterday's|kal)\b/.test(t)) return { period: 'yesterday' };
  if (/\b(?:(?:this|current|is)\s+(?:month|mahin[ae]y?|maheen[ae]y?)|monthly|mahana)\b/.test(t)) return { period: 'this_month' };
  if (/\b(?:(?:this|current|is)\s+(?:week|haft[ae]y?)|weekly|haftawar)\b/.test(t)) return { period: 'this_week' };
  if (/\b(?:this|current|is)\s+(?:year|saal)\b/.test(t)) return { period: 'this_year' };
  if (/\b(?:all[\s-]?time|ever|so far|overall|altogether|total revenue|ab\s?tak|shuru se)\b/.test(t)) return { period: 'all_time' };
  const month = MONTHS.findIndex((m, i) => new RegExp(i === 4 ? '\\b(?:in|of|for)\\s+may\\b|\\bmay\\s+(?:sales|orders|ki|ke|mein|\\d{4})' : `\\b(?:${m}|${m.slice(0, 3)})\\b`).test(t));
  if (month >= 0) {
    const [y, m] = dateKey(now).split('-').map(Number);
    const named = /\b(20\d{2})\b/.exec(t);
    const year = named ? Number(named[1]) : month + 1 > m ? y - 1 : y; // "november" asked in december 2026 is november 2026
    const first = `${year}-${String(month + 1).padStart(2, '0')}-01`;
    const last = new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0, 10);
    return { period: 'custom', from: first, to: last };
  }
  return {};
};

const CHANGE = 'cancel|delete|remove|update|change|edit|set|mark|confirm|approve|hide|refund|enable|disable|turn (?:on|off)|switch (?:on|off)|add|create|send|increase|reduce|ship|restock|reject|dismiss|resolve|close|move|publish|unhide|verify|retry|activate|deactivate';
const CHANGE_EN = new RegExp(`^(?:(?:please|pls|kindly)\\s+)?(?:(?:can|could|would|will) you\\s+)?(?:(?:please|pls)\\s+)?(?:${CHANGE})\\b`);
const CHANGE_UR = new RegExp(`\\b(?:${CHANGE}|deliver(?:ed)?|shipped|active|inactive|pending|band|khatam|chalu|on|off|zyada|ziada|kam|\\d+)\\s+(?:kar|kr)\\s?(?:do|dein|den|dijiye|dena)\\b|\\b(?:${CHANGE}|band|khatam|chalu|\\d+)\\s+(?:krdo|kardo|krdein|kardein|karo|kro|krna|karna)\\b`);

const lookup = (tool, args = {}) => ({ kind: 'lookup', calls: [{ tool, args }] });
const statusIn = (t) => ORDER_STATUSES.find((s) => new RegExp(`\\b${s === 'Cancelled' ? 'cancell?(?:ed)?' : s.toLowerCase()}\\b`).test(t));
const quoted = (text) => /["“']([^"”']{2,80})["”']/.exec(text)?.[1]?.trim() || '';
const itemIn = (t) => {
  const n = itemNumberIn(t);
  if (n) return `item:${n}`;
  return /\b(?:that|this|same|is|us|usi|isi)\s+(?:one|order|customer|product|category|wal[aeiy]|gahak)\b/.test(t) ? 'item:1' : '';
};

/** `listed`: how many orders / products / customers the previous answer had, to understand "the first one". */
export const planWithKeywords = (message, { now = Date.now(), listed = {} } = {}) => {
  const text = String(message);
  const t = text.toLowerCase().replace(/[?!.,;:]+(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
  const has = (re) => re.test(t);
  const period = periodIn(t, now);
  const name = quoted(text);
  const number = /\b(?=[a-z0-9-]*\d)[a-z]{2,5}-[a-z0-9-]{3,24}\b/i.exec(text)?.[0];

  const possible = cancelQuestionIn(text, itemIn(t));
  if (possible) return lookup('order_details', possible);
  const action = actionInWords(text, { itemIn });
  if (action) return { kind: 'action', calls: [], action };
  const asked = statusQuestionIn(text);
  if (asked) return lookup(asked.type === 'category' ? 'category_status' : 'product_details', { [asked.type]: asked.name });
  const priced = priceQuestionIn(text);
  if (priced) return lookup('product_details', { product: priced });
  if (CHANGE_EN.test(t) || CHANGE_UR.test(t)) return { kind: 'change_request', calls: [] };
  if (has(/^(?:hi|hello|hey|salam|salaam|assalam\w*(?: o? ?alaikum)?|aoa)\b.{0,12}$/) || has(/\b(?:what can you do|help|madad|kya kar sakt[ei])\b/)) return { kind: 'help', calls: [] };

  const why = has(/\b(?:why|kyun|kyu|kiun|reason|waja)\b/);
  const confirming = has(/\b(?:auto[\s-]?confirm\w*|confirm\w*|verif\w*)\b/);
  if (number) return lookup((why && !has(/\bcancel/)) || confirming ? 'order_verification' : 'order_details', { order: number });
  const item = itemIn(t);
  if (item) {
    const kinds = ['order', 'customer', 'product'].filter((k) => listed[k]);
    const kind = kinds.find((k) => new RegExp(k === 'customer' ? 'customer|gahak' : k).test(t)) || (kinds.length === 1 ? kinds[0] : '');
    if (kind === 'order') return lookup(why || confirming ? 'order_verification' : 'order_details', { order: item });
    if (kind) return lookup(`${kind}_details`, { [kind]: item });
  }

  const stock = has(/\b(?:stock|inventory)\b/);
  if (!stock && has(/\b(?:summar\w*|khulasa|business (?:activity|overview|update)|recent activity|karobar|overview of (?:the )?business)\b/)) return lookup('business_summary');
  if (has(/\b(?:chatwoot|support (?:chats?|conversations?|tickets?|messages?)|unresolved (?:chats?|conversations?)|live chats?)\b/)) return lookup('support_status');
  if (has(/\b(?:alerts?|exceptions?|needs? attention)\b/)) return lookup('open_alerts', has(/\bhigh\b/) ? { priority: 'high' } : {});
  if (has(/\b(?:automations?|n8n|workflows?|failed events?|auto[\s-]?confirm\w* (?:on|off|setting|enabled)|settings?)\b/)) return lookup('automation_status');
  if (has(/\bverif\w*\b/) || (confirming && (why || has(/\b(?:not|nahi|nhi|waiting|awaiting|intezar)\b/)))) return lookup('verification_queue');

  const sales = has(/\b(?:sales?|revenue|bikri|kamai|aamdani|amdani|earnings?|income|turnover|average order|aov)\b/);
  if (has(/\b(?:compare\w*|comparison|vs|versus|muqabl[ae]|mawazna|growth)\b/) || (sales && has(/\b(?:than|se)\s+(?:last|pichl\w*)\b/))) {
    const pair = ['today', 'week', 'month'].find((w) => has(new RegExp(`\\b${w}|${{ today: 'aaj', week: 'haft', month: 'mahin' }[w]}`)));
    return lookup('compare_sales', pair ? { period: { today: 'today', week: 'this_week', month: 'this_month' }[pair] } : period);
  }
  if (has(/\b(?:slow|not selling|no sales|dead stock|unsold|(?:nahi|nhi) bik\w*)\b/)) return lookup('slow_products');
  if (has(/\b(?:best[\s-]?sell\w*|top[\s-]?sell\w*|most sold|top products?|popular products?)\b/) || has(/\b(?:sab\s?se|sabse)\s+(?:zyada|ziada|zayada|zyda)\s+(?:bik\w*|sell\w*|sale)\b/)) {
    return lookup('best_sellers', { ...period, ...(has(/\b(?:value|revenue|amount)\b/) ? { by: 'revenue' } : {}) });
  }
  if (has(/\b(?:customers?|clients?|buyers?|gahak\w*)\b/)) {
    if (name) return lookup(has(/\b(?:orders?|history|details?|spen\w*)\b/) ? 'customer_details' : 'search_customers', has(/\b(?:orders?|history|details?|spen\w*)\b/) ? { customer: name } : { search: name });
    if (has(/\b(?:spen\w*|value|kharid\w*|revenue|amount)\b/)) return lookup('top_customers', { by: 'spending' });
    if (has(/\b(?:new|newest|nay[ae]|naye|recent|how many|kitn\w*|total)\b/) && !has(/\border/)) return lookup('top_customers', { by: 'newest' });
    return lookup('top_customers', { by: 'orders' });
  }
  if (has(/\b(?:reviews?|ratings?|moderation)\b/)) {
    return lookup('reviews_overview', { ...(has(/\bhidden\b/) ? { status: 'hidden' } : has(/\bpending\b/) ? { status: 'pending' } : has(/\bapproved\b/) ? { status: 'approved' } : {}), ...(name ? { product: name } : {}) });
  }
  if (has(/\bcategor\w*\b/) && !stock) {
    const sort = has(/\b(?:fewest|least|kam|lowest|smallest)\b/) ? 'fewest' : has(/\b(?:most|zyada|ziada|largest|biggest)\b/) ? 'most' : '';
    return lookup('categories_overview', { ...(sort ? { sort } : {}), ...(has(/\binactive\b/) ? { status: 'inactive' } : {}) });
  }
  if (has(/\b(?:out[\s-]of[\s-]stock|sold out|stock khatam|khatam)\b/)) return lookup('stock_list', { level: 'out' });
  if (has(/\b(?:low[\s-](?:on )?stock|stock (?:is )?low|kam stock|stock kam|running (?:low|out)|restock)\b/)) return lookup('stock_list', { level: 'low' });
  if (has(/\b(?:stock|inventory|available)\b/)) return name ? lookup('product_details', { product: name }) : lookup('inventory_summary');
  if (sales) return lookup('sales_report', period);
  if (has(/\border\w*\b/)) {
    const status = statusIn(t);
    if (name) return lookup('list_orders', { search: name, ...(status ? { status } : {}), ...period });
    if (has(/\b(?:latest|last|newest|recent|aakhri|akhri)\s+order\b(?!s)/)) return lookup('list_orders', { limit: 1 });
    const counting = has(/\b(?:how many|kitn\w*|ktn\w*|count|number of|by status|total)\b/);
    return lookup(counting ? 'orders_overview' : 'list_orders', { ...(status ? { status } : {}), ...period });
  }
  if (has(/\bproducts?\b/)) return name ? lookup('product_details', { product: name }) : lookup('search_products', {});
  return null;
};
