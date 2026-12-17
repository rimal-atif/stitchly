import { adminAssistantSettings } from '../../config/adminAssistant.js';
import { answersReason, cancelRequestInWords, keepsOrder } from './cancelWords.js';
import { answersPrice, priceChangeIn } from './priceWords.js';
import { statusChangeIn } from './statusWords.js';
import { stockAnswerIn, stockChangeIn } from './stockWords.js';

/*
 * Understanding a requested change without AI, in English and Roman Urdu, plus the checks that also apply to a plan made
 * by Gemini. It only says WHAT was asked for; preparing and confirming it happens elsewhere.
 */
// Stitchly's own order numbers; a tracking number such as TCS-998877 is not one
const ORDER_NUMBER = /\bSTL-[a-z0-9][a-z0-9-]{2,24}\b/gi;
const orderNumbers = (text) => [...new Set((String(text).match(ORDER_NUMBER) || []).map((n) => n.toUpperCase()))];

const ITEM_WORDS = [['first', 'pehl[aeiy]'], ['second', 'd(?:oo|u)sr[aeiy]'], ['third', 't(?:ee|i)sr[aeiy]'], ['fourth', 'chauth[aeiy]'], ['fifth', 'panchw[aeiy]']];
/** The position the admin named: "the second one", "number 3", "2" → 2, 3, 2; otherwise 0. "This order" is not a position. */
export const itemNumberIn = (message = '') => {
  const t = String(message).toLowerCase().trim();
  const n = ITEM_WORDS.findIndex(([en, ur]) => new RegExp(`\\b(?:${en}|${ur})\\b`).test(t));
  if (n >= 0) return n + 1;
  return Number((/^#?(\d{1,2})[.)]?$/.exec(t) || /\b(?:number|no\.?|option|item)\s*#?(\d{1,2})\b(?!-)/.exec(t))?.[1] || 0);
};

const STATUS_WORDS = [
  ['Delivered', /\bdeliver(?:ed)?\b/],
  ['Shipped', /\b(?:ship|shipped|dispatch(?:ed)?|rawana)\b/],
  ['Preparing', /\b(?:prepar(?:e|ing|ed)|tay+ar)\b/],
  ['Confirmed', /\bconfirm(?:ed)?\b/],
];
export const statusSaid = (text) => STATUS_WORDS.filter(([, re]) => re.test(String(text).toLowerCase())).map(([s]) => s);

/** Why a request is not turned into a preview: 'negated' | 'bulk' | 'unavailable' | '' */
export const objection = (message) => {
  const t = String(message).toLowerCase().replace(/\b(?:delet\w*|cancel\w*)(?=\s+(?:the\s+)?sale price\b)/, 'remove');
  if (/\b(?:don'?t|dont|do not|never|mat|na\s+(?:kar\w*|kr\w*))\b/.test(t)) return 'negated';
  if (orderNumbers(message).length > 1 || /\b(?:all|every|each|both|sab|saa?r[aeiy]|tamam|dono|(?:orders|reviews|alerts)\s+ko)\b/.test(t)) return 'bulk';
  // Planned for later, with its own controlled workflow
  return /\b(?:cancel\w*|delet\w*|refund\w*)\b/.test(t) ? 'unavailable' : '';
};

const COURIERS = /\b(?:TCS|Leopards?(?:\s+Courier)?|M\s?&\s?P|MNP|Call\s?Courier|PostEx|Trax|BlueEx|Pakistan\s+Post|DHL|FedEx|Swyft|Daewoo|Rider)\b/i;
const NOT_A_COURIER = /^(?:update|change|set|add|save|details?|info|and|aur|number|name|company|service|ka|ki|ke|ko|kar|kr|for|of|to|is|hai|karna|maloomat|tracking|bhi|ya|or)$/i;
const TRACKING = /\btracking(?:\s*(?:number|no\.?|id|code))?\s*(?:is|hai|to|as|=|:|#)?\s*#?((?=[\w/-]*\d)[A-Za-z0-9][\w/-]*)/i;
/**
 * The courier and tracking number written in a message. A tracking number follows the word ("tracking 123"), or is the one
 * other number in a message about tracking ("tracking of order … to 123456"). `bare`: they were just asked for, so
 * "TCS 123456" is enough.
 */
const shippingIn = (message, { bare = false } = {}) => {
  const text = String(message);
  const rest = text.replace(ORDER_NUMBER, ' ').replace(/\border\s*(?:number|no\.?)?\s*#?\d+\b/gi, ' ');
  const others = (bare || /\btracking\b/i.test(text)) && (rest.match(/[A-Za-z0-9][\w/-]*/g) || []).filter((w) => /\d{4}/.test(w));
  const tracking = TRACKING.exec(rest)?.[1] || (others && others.length === 1 && others[0]) || '';
  const named = /\bcourier\s*(?:company|name)?\s*(?:is|hai|to|as|=|:)?\s*([A-Za-z][\w&.]*)/i.exec(rest)?.[1] || '';
  const courier = COURIERS.exec(tracking ? rest.replace(tracking, ' ') : rest)?.[0] || (named && !NOT_A_COURIER.test(named) ? named : '');
  return { ...(courier ? { courier } : {}), ...(tracking ? { tracking_number: tracking } : {}) };
};

const VERBS = /\b(?:add|update|change|set|save|enter|edit|mark|move|make|put|confirm|prepare|ship|deliver|dispatch|approve|publish|unhide|hide|close|resolve|dismiss|retry|re-?run|verify|check|kar|kr|karo|kro|kardo|krdo|kardein|krdein|karna|krna|karein|krein|daal|dal|likh|laga\w*|chupa\w*)\b/;
const QUESTION = /^(?:how|why|when|which|what|who|where|is|are|was|were|did|does|do|has|have|show|list|kitn\w*|ktn\w*|kyun|kyu|kaun\w*|kons\w*)\b(?!\s+(?:order|review|alert|product|category)\s+(?:ko|ka|ki|ke)\b)|\b(?:kya|kyun|kyu|kitn\w*|kab|dikha\w*|batao?|btao)\b/;

/** { tool, args } for a change the assistant can prepare, or null */
export const actionInWords = (message, { itemIn }) => {
  const text = String(message);
  const t = text.toLowerCase().replace(/[?!.,;:]+(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
  const has = (re) => re.test(t);
  const n = itemNumberIn(text);
  const pointed = n ? `item:${n}` : itemIn(t);
  // (its own rule for questions: a reason such as "because what was sent is wrong" is not one)
  const cancel = adminAssistantSettings().cancelActions && !/^(?:how|why|when|which|what|who|where|is|are|was|were|did|does|do|has|have|show|list|kya)\b(?!\s+order\s+(?:ko|ka|ki|ke)\b)/.test(t) && cancelRequestInWords(text, pointed);
  if (cancel) return cancel;
  if (has(QUESTION)) return null;
  const stock = stockChangeIn(text, pointed);
  if (stock) return stock;
  const price = adminAssistantSettings().priceActions && priceChangeIn(text, pointed);
  if (price) return price;
  const status = statusChangeIn(text, pointed);
  if (status) return status;
  if (!has(VERBS)) return null;

  const number = orderNumbers(text)[0] ? text.match(ORDER_NUMBER)[0] : /\border\s*(?:number|no\.?)?\s*#?((?=[a-z0-9-]*\d)[a-z0-9-]{3,30})\b/i.exec(text)?.[1] || '';
  const target = (key, value) => (value ? { [key]: value } : {});

  if (has(/\breviews?\b/)) {
    const id = /#([a-f\d]{6})\b/i.exec(text)?.[0] || /["“']([^"”']{2,80})["”']/.exec(text)?.[1]?.trim() || pointed || (has(/\b(?:this|that|is|us)\s+review\b/) ? 'item:1' : '');
    if (has(/\b(?:hide|chupa\w*)\b/)) return { tool: 'hide_review', args: target('review', id) };
    if (has(/\b(?:approve|publish|unhide)\b/)) return { tool: 'approve_review', args: target('review', id) };
    return null;
  }
  if (has(/\balerts?\b/)) {
    if (!has(/\b(?:close|resolve|dismiss|band|khatam|hal)\b/)) return null;
    return { tool: 'close_alert', args: { ...target('alert', number || pointed || (has(/\b(?:this|that|is|us)\s+alert\b/) ? 'item:1' : '')), how: has(/\bdismiss\b/) ? 'dismiss' : 'resolve' } };
  }
  const order = target('order', number || pointed);
  if (has(/\b(?:verif\w*|checks?)\b/) && has(/\b(?:again|retry|re-?run|dobara|dubara|phir)\b|^(?:please )?verify\b/)) return { tool: 'retry_order_verification', args: order };
  if (has(/\b(?:tracking|courier)\b/)) return { tool: 'update_shipping', args: { ...order, ...shippingIn(text) } };
  const said = statusSaid(t);
  if (said.length === 1 && (has(/\borders?\b/) || number || pointed)) return { tool: 'update_order_status', args: { ...order, status: said[0] } };
  if (has(/\bstatus\b/) && has(/\b(?:update|change|set|move|badal\w*)\b/) && (number || has(/\border\b/))) return { tool: 'update_order_status', args: order };
  return null;
};

/** The admin's answer to the assistant's last question ("number 2", "TCS 12345", "Shipped") → the completed request, or null */
export const completedInWords = (message, draft) => {
  if (!draft) return null;
  const done = (args) => ({ tool: draft.tool, args: { ...draft.args, ...args } });
  if (draft.tool === 'cancel_order' && draft.missing === 'values') return adminAssistantSettings().cancelActions && (answersReason(message, draft) || keepsOrder(message, draft)) ? done({}) : null;
  if (draft.missing !== 'values') {
    const n = itemNumberIn(message);
    const number = orderNumbers(message);
    if (n && String(message).trim().split(/\s+/).length <= 4) return done({ [draft.missing]: `item:${n}` });
    if (number.length === 1 && draft.missing !== 'review' && String(message).trim().split(/\s+/).length <= 3) return done({ [draft.missing]: String(message).match(ORDER_NUMBER)[0] });
    const review = draft.missing === 'review' && /^(?:review\s*)?(#?[a-f\d]{6})$/i.exec(String(message).trim());
    return review ? done({ review: review[1] }) : null;
  }
  if (orderNumbers(message).length) return null; // about another order: understood as a new request
  if (draft.tool === 'change_stock') {
    const given = stockAnswerIn(message, draft);
    return given && done(given);
  }
  if (draft.tool === 'change_price') return adminAssistantSettings().priceActions && answersPrice(message) ? done({}) : null;
  if (draft.tool === 'update_shipping') {
    const given = shippingIn(message, { bare: true });
    return Object.keys(given).length ? done(given) : null;
  }
  const said = statusSaid(message);
  return draft.tool === 'update_order_status' && said.length === 1 && !QUESTION.test(String(message).toLowerCase()) ? done({ status: said[0] }) : null;
};

/** "yes", "okay", "kar do", "confirm": never a confirmation, only a reason to point at the button */
export const isBareAnswer = (message) =>
  /^(?:(?:yes|yeah|yep|ok|okay|okey|sure|done|go ahead|do it|confirm(?: it| action)?|proceed|haa?n|jee|ji|theek(?: hai)?|thik(?: hai)?|bilkul|kar ?do|kr ?do|kardo|krdo|no|nahi|cancel(?: it)?|please|han|g|confirm kar ?do)[\s,.!]*){1,3}$/i.test(String(message).trim());
