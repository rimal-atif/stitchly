import { itemNumberIn } from './actionWords.js';
import { numberIn, without } from './numbers.js';
import { stockOperation } from './stockWords.js';

/*
 * What a message says about the price of a product, in English and Roman Urdu. The server reads the field, the operation
 * and the amount from the administrator's own words; whatever Gemini says about them is not used. Anything that is not
 * completely clear is left out here, so the admin is asked for it.
 */
export const PRICE_FIELDS = ['regular', 'sale'];
export const PRICE_OPERATIONS = ['set', 'increase', 'decrease', 'remove'];
export const PRICE_UNITS = ['rupees', 'percent'];

const PRICE = /\b(?:prices?|qeemat|qimat|keemat|rate)\b/;
const SALE = /\bsale\b|\bdiscounted price\b/;
const REGULAR = /\b(?:regular|original|normal|actual|asal|asli)\b/;
const PERCENT = /\s*(?:%|\b(?:percent|per cent|fee?sad|fi ?sad)\b)/g;
const FOREIGN = /[$€£₹¥]|\b(?:usd|dollars?|euros?|eur|pounds?|gbp|inr|aed|dirhams?|sar|riyals?)\b/;
const REMOVE = /\b(?:remov\w*|delet\w*|clear|cancel\w*|end|stop|hata\w*|khatam|khatm|band|nikal\w*)\b|\boff (?:the )?sale\b/;
const REMOVES_SALE = /\b(?:remov\w*|delet\w*|clear|end|stop)\s+(?:the\s+)?sale\b|\bsale(?: price)?\s+(?:hata|khatam|khatm|band|nikal)/;
// "20% off" does not say which price should result, so the exact sale price is asked for
const DISCOUNT = /\bdiscounts?\b|%\s*off\b|\d\s*(?:percent|feesad|rs|rupees?)?\s+off\b/;
const ADD_SALE = /\b(?:add|put|create|start)\w*\s+(?:a\s+|the\s+)?sale\b/;
const URDU = /[؀-ۿ]/;

const plain = (text) => String(text).toLowerCase().replace(/(?:\brs\.?|\bpkr|₨)\s*(?=\d)/g, '');
const operationIn = (t) => {
  const same = t
    .replace(/\bmehng\w*|\bexpensive\b|\bhike\w*/g, 'increase')
    .replace(/\bsast\w*|\bcheap\w*|\bcut\b|\bslash\w*|\bdrop\w*/g, 'decrease');
  return stockOperation(ADD_SALE.test(t) ? same.replace(/\badd\w*\b/g, 'set') : same);
};

/** The one amount written in a text: { amount, unit } or { problem } */
const amountIn = (t, relative) => {
  if (FOREIGN.test(t)) return { problem: 'unclear' };
  const percent = new RegExp(PERCENT.source).test(t);
  const { value, problem } = numberIn(percent ? t.replace(PERCENT, ' ') : t, { relative });
  return value === undefined ? { problem } : { amount: value, unit: percent ? 'percent' : 'rupees' };
};

/** What a text (without the product's name) says: { field?, operation?, amount?, unit?, problem } */
const partsIn = (text, kept = {}) => {
  const t = plain(text);
  const [sale, regular] = [SALE.test(t), REGULAR.test(t)];
  if (DISCOUNT.test(t)) return { field: 'sale', operation: 'set', problem: 'unclear' };
  const field = sale && regular ? 'conflict' : sale ? 'sale' : regular ? 'regular' : '';
  const anyNumber = numberIn(t).problem !== 'none';
  if (REMOVES_SALE.test(t) && anyNumber && /\b(?:set|and|aur)\b/.test(t)) return { field: 'sale', problem: 'unclear' }; // two requests in one
  if (sale && !anyNumber && REMOVE.test(t)) return { field, operation: 'remove', problem: '' };
  const operation = operationIn(t);
  const { amount, unit, problem = '' } = amountIn(t, ['increase', 'decrease'].includes(operation || kept.operation));
  return { ...(field ? { field } : {}), ...(operation ? { operation } : {}), ...(amount === undefined ? {} : { amount, unit }), problem };
};

/**
 * The request as the administrator wrote it: now, or in the request this message completes.
 * @param args  the plan; only its product is used (and, for a message in Urdu script, its field and operation, which the
 *              preview then shows)
 * @returns { product?, field?, operation?, amount?, unit? } — what is missing or not clear is left out
 */
export const priceRequestIn = ({ product, field: planField, operation: planOperation }, { message, draft }) => {
  const n = itemNumberIn(message);
  const chosen = n && product === `item:${n}`;
  let text = without(message, [product]);
  if (chosen) text = text.replace(new RegExp(`\\b(?:number|no\\.?|option|item|product)\\s*#?${n}\\b`, 'i'), ' | ');
  if (chosen && draft?.missing === 'product' && /^\s*#?\d{1,2}[.)]?\s*$/.test(text)) text = '';

  const kept = draft?.tool === 'change_price' && (draft.missing === 'product' || product === draft.args.product) ? draft.args : {};
  const said = partsIn(text, kept);
  const urdu = URDU.test(message);
  const field = said.field || kept.field || (urdu && planField) || 'regular';
  const out = { ...(product ? { product } : {}), ...(field === 'conflict' ? {} : { field }) };

  if (said.operation === 'conflict') return out;
  const operation = said.operation || kept.operation || (urdu && planOperation) || '';
  if (operation === 'remove') return { ...out, field: 'sale', operation };
  const amount = said.amount !== undefined ? { amount: said.amount, unit: said.unit } : said.problem === 'none' && kept.amount !== undefined ? { amount: kept.amount, unit: kept.unit } : {};
  // "price 5000 kar do" sets it; in Urdu script an unknown direction is asked for
  const final = operation || (amount.amount !== undefined && !urdu ? 'set' : '');
  return { ...out, ...(final ? { operation: final } : {}), ...amount };
};

// ---------- without AI ----------
const VERBS = /\b(?:set|update|change|make|put|add|take|rakh\w*|increas\w*|decreas\w*|reduc\w*|raise|lower|cut|drop|remov\w*|delet\w*|clear|end|stop|barh\w*|badh\w*|ghat\w*|hata\w*|nikal\w*|laga\w*|discount|kar|kr|karo|kro|kardo|krdo|kardein|krdein|karna|krna|karein|krein)\b/;
// A message that is also about something else is not a price change
const OTHER = /\b(?:stock|orders?|reviews?|alerts?|categor\w*|delivery|shipping|status|activat\w*|deactivat\w*|coupons?|customers?|automat\w*|e?-?mails?|names?|descriptions?|images?|pictures?)\b/;
const POINTS = /^(?:(?:this|that|the|same|is|us|usi|isi)\s*)?(?:product|item|one)?$|^(?:its?|is|us|iska|uska|iski|uski)$/i;
const KIND = '(?:(?:regular|original|normal|actual|asal|asli|sale|discounted|current|present)\\s+)*';
const WORD = '(?:prices?|qeemat|qimat|keemat|rate)';

const nameIn = (text) => {
  const raw = /["“']([^"”']{2,120})["”']/.exec(text)?.[1]
    || new RegExp(`\\b${WORD}\\s+of\\s+(?:rs\\.?|pkr)?\\s*\\d[\\d.,]*k?\\s+(?:to|for|on)\\s+(.+)$`, 'i').exec(text)?.[1]
    || new RegExp(`\\b${WORD}\\s+(?:of|for|from|on)\\s+(.+?)(?:\\s+(?:to|by|at|from|=)\\s+.*\\d.*)?$`, 'i').exec(text)?.[1]
    || new RegExp(`^(.+?)\\s+(?:ka|ke|ki|se|par|pe)\\s+${KIND}(?:${WORD}|sale)\\b`, 'i').exec(text)?.[1]
    || /\b(?:put|place)\s+(.+?)\s+on sale\b/i.exec(text)?.[1]
    || /\b(?:end|stop|remove|clear)\s+(?:the\s+)?sale\s+(?:of|for|from|on)\s+(.+)$/i.exec(text)?.[1]
    || /\btake\s+(.+?)\s+off\s+(?:the\s+)?sale\b/i.exec(text)?.[1]
    || new RegExp(`\\b(?:set|update|change|make|increase|decrease|reduce|raise|lower|cut|drop|remove)\\s+(.+?)(?:['’]s)?\\s+${KIND}${WORD}\\b`, 'i').exec(text)?.[1]
    || '';
  const name = raw.trim().replace(/^please\s+/i, '').replace(/^the\s+(?=\S)/i, '').replace(/^product\s+(?=\S)/i, '');
  return new RegExp(`^(?:the|a|${KIND.slice(0, -1)})$`, 'i').test(name) || /^(?:regular|original|sale|current)$/i.test(name) ? '' : name;
};
const tidy = (message) => String(message).trim().replace(/[.!?]+$/, '').replace(/\s+/g, ' ');
const aboutPrice = (t) => PRICE.test(t) || /\bon sale\b|\boff (?:the )?sale\b/.test(t) || REMOVES_SALE.test(t);

/** { tool, args } when the message asks to change a price, otherwise null. `pointed`: "item:2" when a listed one is meant. */
export const priceChangeIn = (message, pointed) => {
  const text = tidy(message);
  const t = text.toLowerCase();
  const name = nameIn(text);
  if (!aboutPrice(t) || !VERBS.test(t) || OTHER.test(without(text, [name]).toLowerCase())) return null;
  const product = itemNumberIn(text) && pointed ? pointed : /\b(?:its|iski|uski|iska|uska)\b/.test(t) || (name && POINTS.test(name)) ? 'item:1' : name || pointed;
  return { tool: 'change_price', args: product ? { product } : {} };
};

const FILLER = /\b(?:regular|original|normal|sale|price|qeemat|by|to|tak|se|it|its|the|please|pls|ka|ke|ko|ki|mein|k|rs|pkr|rupees?|rupay|percent|per|cent|feesad|fee|sad|hazaa?r|thousand|lakh|lac|set|rakh\w*|kar|kr|do|dein|kardo|krdo|karo|kro|make|just|only|sirf|bas|remov\w*|hata\w*|increas\w*|decreas\w*|reduc\w*|raise|lower|barh\w*|badh\w*|ghat\w*|zyada|ziada|kam|more|less)\b/g;
/** Is this the answer to the question about a price ("5000", "by 10%", "sale price")? What it says is read by priceRequestIn(). */
export const answersPrice = (message) => {
  const t = String(message).toLowerCase();
  return /[\p{L}\p{Nd}]/u.test(t) && !/\p{L}/u.test(t.replace(/\d[\d.,]*(?:k|hazaa?r|rs|pkr)?/g, ' ').replace(FILLER, ' '));
};

/** "What is the current price of product X?" → the product's name, or '' */
export const priceQuestionIn = (message) => {
  const text = tidy(message);
  const t = text.toLowerCase();
  if (!PRICE.test(t) || !/^(?:what|show|tell|how much|kya|batao?|dikha\w*)\b|\b(?:kya|kitn\w*|dikha\w*|batao?|btao)\b/.test(t) || OTHER.test(t)) return '';
  const name = nameIn(text);
  return POINTS.test(name) ? (name ? 'item:1' : '') : name;
};
