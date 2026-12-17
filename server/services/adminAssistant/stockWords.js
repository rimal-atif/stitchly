import { itemNumberIn } from './actionWords.js';
import { numberIn, without } from './numbers.js';

/*
 * What a message says about a stock change, in English and Roman Urdu. Used to understand one without AI, and to check a
 * plan made by Gemini: an operation or a quantity the admin did not write is never used.
 */
export const STOCK_OPERATIONS = ['set', 'increase', 'decrease'];
const MORE = /\b(?:increas\w*|add(?:ed|ing)?|raise|barh\w*|badh\w*|izafa|zyada|ziada|more|extra|plus|jama|arrived|received|aa ?ga[iy]\w*|aaye|up by|(?:aur|mein [\d.,]+) (?:daal|dal|add)\w*)\b/g;
const LESS = /\b(?:decreas\w*|reduc\w*|lower|remov\w*|subtract\w*|deduct\w*|minus|less|fewer|kam|ghat\w*|nikal\w*|down by|take\b.{0,60}\b(?:out|away|off))\b/g;
const TO = /\b(?:to|upto|equals?)\s+(?:rs\.?\s*)?\d|\b\d[\d.,]*\s*(?:k|hazaa?r|thousand|lakh)?\s+tak\b/; // "increase to 50" names the result, not the difference
const SET = /\b(?:set|rakh\w*)\b/;
const URDU = /[\u0600-\u06ff]/;
const test = (re, t) => new RegExp(re.source).test(t);

/** 'set' | 'increase' | 'decrease' | 'conflict' | '' (not said) */
export const stockOperation = (text) => {
  const t = String(text).toLowerCase();
  const [more, less] = [test(MORE, t), test(LESS, t)];
  if (more && less) return 'conflict';
  if (test(TO, t) || (!more && !less && SET.test(t))) return 'set';
  return more ? 'increase' : less ? 'decrease' : '';
};
/** "increase to 50": the AI often says increase, but 50 is the result. The admin's words decide. */
export const settledOperation = ({ product, operation }, { message }) => (operation && test(TO, without(message, [product]).toLowerCase()) && stockOperation(without(message, [product])) === 'set' ? 'set' : operation);
const relative = (operation) => ({ relative: ['increase', 'decrease'].includes(operation) });

/**
 * Which of { product, operation, quantity } the admin really gave: now, or before when this message only adds the missing
 * part. The product's own name and the "number 2" of a choice are not quantities.
 */
export const stockWasSaid = ({ product, operation, quantity }, { message, draft }) => {
  const n = itemNumberIn(message);
  const chosen = n && product === `item:${n}`;
  let text = without(message, [product]);
  if (chosen) text = text.replace(new RegExp(`\\b(?:number|no\\.?|option|item|product)\\s*#?${n}\\b`, 'i'), ' | ');
  if (chosen && draft?.missing === 'product' && /^\s*#?\d{1,2}[.)]?\s*$/.test(text)) text = '';

  const kept = draft && (draft.missing === 'product' || product === draft.args.product) ? draft.args : {};
  const said = stockOperation(text);
  const number = numberIn(text, relative(operation));
  return {
    // (a message in Urdu script cannot be compared; the preview shows what was understood)
    operation: said === operation || (!said && (operation === kept.operation || operation === 'set' || URDU.test(message))),
    quantity: Number.isSafeInteger(quantity) && (number.value === quantity || (number.problem === 'none' && quantity === kept.quantity)),
  };
};

const VERBS = /\b(?:set|update|change|make|put|rakh\w*|increas\w*|decreas\w*|reduc\w*|raise|lower|add|remove|subtract|deduct|barh\w*|badh\w*|ghat\w*|nikal\w*|kar|kr|karo|kro|kardo|krdo|kardein|krdein|karna|krna|karein|krein|daal\w*|dal)\b/;
const POINTS = /^(?:(?:this|that|the|same|is|us|usi|isi)\s*)?(?:product|item|one)?$|^(?:its?|is|us)$/i;
const given = (operation, number) => ({ ...(operation ? { operation } : {}), ...(number.value === undefined ? {} : { quantity: number.value }) });

const productIn = (text) => {
  const named = /["“']([^"”']{2,80})["”']/.exec(text)?.[1]
    || /\bstock\s+(?:of|for)\s+(.+?)(?:\s+(?:to|by|at|=)\s+.*\d.*)?$/i.exec(text)?.[1]
    || /^(.+?)\s+(?:ka|ke|ki)\s+stock\b/i.exec(text)?.[1]
    || /\b(?:set|update|change|make|increase|decrease|reduce|raise|lower)\s+(.+?)(?:['’]s)?\s+stock\b/i.exec(text)?.[1]
    || '';
  return named.trim().replace(/^(?:please\s+)?(?:the\s+)?(?:product\s+(?=\S))?/i, '');
};

/** { tool, args } when the message asks for a stock change, otherwise null. `pointed`: "item:2" when a listed one is meant. */
export const stockChangeIn = (message, pointed) => {
  const text = String(message).trim().replace(/[.!?]+$/, '');
  const t = text.toLowerCase();
  if (!/\bstock\b/.test(t) || !VERBS.test(t) || /\b(?:orders?|reviews?|alerts?|prices?|qeemat|low stock|stock alert)\b/.test(t)) return null;
  const name = productIn(text);
  const product = pointed || (/\b(?:iska|uska|iske|uske|its)\b/.test(t) || (name && POINTS.test(name)) ? 'item:1' : name);
  const rest = without(text, [product]);
  const said = stockOperation(rest);
  const n = itemNumberIn(text);
  const number = numberIn(n ? rest.replace(new RegExp(`\\b(?:number|no\\.?|option|item|product)\\s*#?${n}\\b`, 'i'), ' | ') : rest, relative(said));
  const operation = said === 'conflict' ? '' : said || (number.value === undefined ? '' : 'set');
  return { tool: 'change_stock', args: { ...(product ? { product } : {}), ...given(operation, number) } };
};

const FILLER = /\b(?:stock|quantity|by|to|tak|se|it|its|the|please|pls|ka|ke|ko|ki|mein|k|rs|hazaa?r|thousand|lakh|lac|pieces?|items?|units?|set|rakh\w*|kar|kr|do|dein|kardo|krdo|karo|kro|make|just|only|sirf|bas)\b/g;
/** The answer to "by how much?" ("10", "increase by 10") → { operation?, quantity? }; null when it is about something else. */
export const stockAnswerIn = (message, draft) => {
  const t = String(message).toLowerCase();
  if (/\p{L}/u.test(t.replace(MORE, ' ').replace(LESS, ' ').replace(/\d[\d.,]*(?:k|hazaa?r)?/g, ' ').replace(FILLER, ' '))) return null;
  const said = stockOperation(t);
  const operation = said === 'conflict' ? '' : said;
  const number = numberIn(t, relative(operation || draft.args.operation));
  return operation || number.problem !== 'none' ? given(operation, number) : null;
};
