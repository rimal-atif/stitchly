import { itemNumberIn } from './actionWords.js';
import { without } from './numbers.js';
import { maskPersonal } from './privacy.js';

/*
 * What a message says about cancelling ONE order, in English and Roman Urdu: which order, and why. The reason is taken from
 * the administrator's own words, because the customer reads it in the cancellation e-mail; nothing Gemini says about it is
 * used. A message has a command ("cancel order X") and perhaps a reason ("because …", ", customer wants …"). The rules
 * about several orders, "don't" and refunds look at the command only, so they do not trip over words in the reason.
 */
export const MAX_REASON = 300; // as on the order page
const URDU = /[؀-ۿ]/;
const REFERENCE = /\bSTL-[a-z0-9][a-z0-9-]{2,24}\b/gi;
const CANCEL = /\bcance?l\b|\b(?:mark|set|make|change|move)\b.*\bcancell?ed\b|\bcancell?ed\s+(?:kar|kr|mark)|کینسل|منسوخ/i;
const ORDER = /\borders?\b|\bSTL-[a-z0-9]|آرڈر/i;
const FILLER = /\b(?:please|pls|plz|kindly|thanks|thank you|shukriya|now|asap|urgent|urgently|jaldi|abhi|foran|ok|okay|it|this|that|the|is|ko|order|cance?l|kar|kr|karo|kro|karna|krna|karein|krein|do|dein|den|kardo|krdo|kardein|krdein|hai|hain|reason)\b/gi;

// "because X", "reason: X", "kyunke X", "wajah X"
const AFTER = /\b(?:because(?:\s+of)?|due\s+to|since|reason(?:\s+(?:is|hai))?|waj(?:a|ah|eh)(?:\s+(?:yeh?\s+hai|yeh?|hai))?|kyun\s?k[aei]h?|kiun\s?k[aei]h?|as(?=\s+(?:the\s+|this\s+|our\s+)?(?:customer|product|item|order|payment|address)\b))\b\s*[:=,-]*\s*|(?:کیونکہ|وجہ)\s*[:,]?\s*/i;
// "X, so cancel …", "X is liye cancel …", "X ki wajah se cancel …"
const BEFORE = /^(.+?(?:\s+ki\s+waj\w+\s+se(?=\s))?)[\s,;.]*(?:\b(?:so|therefore|is\s?liye)\b|(?<=\bse))[\s,]*(.+)$/i;
// "The customer asked to cancel …", "customer ne … cancel karne ko kaha hai", "customer ki request par"
const ASKED = [
  /\bcustomer\b(?:\s+\S+){0,4}?\s+(?:asked|requested|wants?|wanted|told|called)\b.*\bcancel/i,
  /\bcustomer\s+(?:ne|khud)\b.*\bcancel.*\b(?:kaha|bola|keh|request|darkhwast)\b/i,
  /\bcustomer\b.*\bcancel\s+(?:karna|karwana|krna|krwana|karana)\s+chah\w*/i,
  /\b(?:on|at|per|upon|by)\s+(?:the\s+)?customer'?s?\s+request\b|\brequested\s+by\s+(?:the\s+)?customer\b/i,
  /\bcustomer\s+k[ie]\s+(?:request|darkhwast|kehne)\s+(?:par|pe|per)\b/i,
];
const ASKED_REASON = 'Customer requested cancellation';
const SAME_REASON = /^(?:the\s+)?customer\s+(?:has\s+)?(?:asked|requested|wants?|wanted)(?:\s+(?:for\s+)?(?:it|this|that|so|(?:the\s+|a\s+)?cancellation|to\s+cancel(?:\s+(?:it|this|that|(?:the|this)\s+order))?))?$|^customer\s+ne\s+(?:kaha|bola|request\s+ki|request\s+kiya)(?:\s+(?:hai|tha|thi))?$/i;

const tidy = (s) => String(s).replace(/\s+/g, ' ').trim().replace(/^[\s,;:.–—-]+|[\s,;:–—-]+$/g, '').replace(/[.!?]+$/, '').trim();
const isCommand = (s) => CANCEL.test(s);
const bare = (s) => !/\p{L}/u.test(s.replace(REFERENCE, ' ').replace(FILLER, ' '));
const asked = (s) => ASKED.some((re) => re.test(s));

/** { command, reason }: both as written, reason '' when none was given */
export const splitRequest = (message) => {
  const text = String(message).replace(/\s+/g, ' ').trim();
  const before = BEFORE.exec(text);
  // ("order X product na hone ki wajah se cancel kar do" names the order on the reason's side)
  if (before && !isCommand(before[1]) && isCommand(before[2])) return { command: before[2].match(REFERENCE) ? before[2] : `${before[2]} ${before[1].match(REFERENCE)?.[0] || ''}`, reason: before[1] };
  const marker = AFTER.exec(text);
  if (marker) {
    const [left, right] = [text.slice(0, marker.index), text.slice(marker.index + marker[0].length)];
    if (isCommand(left)) return { command: left, reason: right };
    const comma = right.search(/[,;]\s*(?=\S)/); // "Because X, cancel order Y"
    if (comma > 0 && isCommand(right.slice(comma))) return { command: `${left} ${right.slice(comma + 1)}`, reason: right.slice(0, comma) };
  }
  const clauses = text.split(/[,;:–—]|[.!]\s|\s-\s/).map((c) => c.trim()).filter(Boolean);
  const first = clauses.findIndex((c) => isCommand(c) && !(asked(c) && clauses.length > 1 && !ORDER.test(c)));
  if (first < 0) return { command: text, reason: '' };
  const mine = (c, i) => i === first || bare(c) || (isCommand(c) && !asked(c));
  return { command: clauses.filter(mine).join(' , '), reason: clauses.filter((c, i) => !mine(c, i)).join(', ') };
};

const cleaned = (reason) => {
  const r = tidy(tidy(reason).replace(new RegExp(`^(?:order\\s*)?${REFERENCE.source}\\s*(?:ko\\s+)?`, 'i'), '').replace(/^["“'](.*)["”']$/, '$1').replace(/^(?:that|ye|yeh)\s+(?:is\s+)?/i, '').replace(/[\s,]+(?:please|pls|thanks|thank you)$/i, ''));
  if (!r) return '';
  return SAME_REASON.test(r) || (isCommand(r) && asked(r)) ? ASKED_REASON : r.slice(0, 1).toUpperCase() + r.slice(1);
};

const VAGUE = /^(?:no|none|no reason|nothing|others?|reason|n ?\/? ?a|any|any reason|whatever|unknown|just because|just|because|bas|bus|aise hi|aisay hi|koi (?:bhi )?(?:reason|waj\w+)(?: nahi)?(?: hai)?|pata nahi|test|testing)$/i;
/** Why a reason cannot be used: 'missing' | 'long' | 'unsafe' | 'personal' | '' */
export const reasonProblem = (reason) => {
  const r = String(reason || '').trim();
  if ((r.replace(FILLER, ' ').match(/\p{L}/gu) || []).length < 4 || VAGUE.test(r)) return 'missing';
  if (r.length > MAX_REASON) return 'long';
  if (/[<>]|&(?:#|lt|gt)|https?:|www\.|javascript:/i.test(r)) return 'unsafe';
  return maskPersonal(r) !== r ? 'personal' : '';
};

// A new question or request instead of an answer. ("change of mind" and "is waqt …" are reasons.)
const OTHER_START = /^(?:show|list|how|what|which|who|when|why|where|kitn\w*|kya|kaun\w*|dikha\w*|set|increase|decrease|update|change(?!\s+of\b)|activate|deactivate|approve|help|hi|hello|salam|assalam\w*|(?:mark|hide|close|confirm|ship|deliver)\s+(?:the\s+|this\s+)?(?:order|review|alert|product|it)|today'?s|aaj k[iae])\b/i;
const NEVER_MIND = /^(?:no|nope|nahi|nhi)(?:[\s,]+(?:don'?t|leave|thanks|thank you|rehne|rehn|chh?or)\b.*)?$|^(?:leave it|forget it|never ?mind|(?:rehne|chh?or)\s*d(?:o|ein|en))\b|\b(?:don'?t|dont|do not|mat)\b.*\bcancel|\bcancel\s+(?:mat|na\s+kar\w*)\b/i;
const waiting = (draft) => draft?.tool === 'cancel_order' && draft.missing === 'values';
/** Is this the answer to "Why should it be cancelled?" — the whole message is then the reason */
export const answersReason = (message, draft) => {
  const t = String(message).trim();
  if (!waiting(draft) || t.endsWith('?') || OTHER_START.test(t) || NEVER_MIND.test(t)) return false;
  return !isCommand(t) || asked(t);
};

/** "No, leave it" to that question */
export const keepsOrder = (message, draft) => waiting(draft) && NEVER_MIND.test(String(message).trim());

/** The reason in a message (or in the request it completes) → { reason, problem } */
export const reasonIn = (message, draft) => {
  const { command, reason: given } = splitRequest(message);
  const whole = answersReason(message, draft);
  const own = whole && !(AFTER.exec(message)?.index === 0) ? cleaned(message) : cleaned(whole ? message.replace(AFTER, '') : given);
  const reason = own || (asked(command) ? ASKED_REASON : '');
  const problem = reasonProblem(reason);
  if (problem !== 'missing') return { reason, problem };
  const kept = draft?.tool === 'cancel_order' ? draft.args.reason || '' : '';
  return { reason: kept, problem: kept ? '' : problem };
};

/** The customer's e-mail cannot be left out here, so a message that asks for that is not carried on */
export const wantsSilence = (message) => /\b(?:don'?t|dont|do not|without|no|bina|baghair)\b[^,.;]*\b(?:e-?mails?|e-?mailing|notif\w*|inform\w*|telling|tell|messages?)\b|\b(?:e-?mail|notification|message)\s+(?:mat|na|nahi)\b/i.test(message);

/** 'negated' | 'bulk' | 'unavailable' | '' for a message understood as a cancellation */
export const cancelObjection = (message, draft) => {
  if (keepsOrder(message, draft)) return 'negated';
  if (answersReason(message, draft)) return '';
  const t = splitRequest(message).command.toLowerCase();
  if (/\b(?:don'?t|dont|do not|never|mat|na\s+(?:kar|kr)\w*|nahi\s+(?:kar|kr)\w*)\b/.test(t)) return 'negated';
  if (new Set((t.match(REFERENCE) || [])).size > 1 || /\b(?:all|every|each|both|sab|saa?r[aeiy]|tamam|dono|orders|\d+\s+order)\b/.test(t)) return 'bulk';
  return /\b(?:refund|delet)\w*/.test(t) ? 'unavailable' : '';
};

/** "Can this order be cancelled?", "kya order X cancel ho sakta hai?": only a question */
export const asksIfCancellable = (message) => {
  const { command: c } = splitRequest(message);
  if (/\bcancell?able\b/i.test(c)) return true;
  if (/^(?:please\s+|pls\s+)?(?:can|could|would|will)\s+you\b/i.test(c)) return false;
  return /\b(?:can|could|may|possible|allowed|able|eligible|should)\b.*\bcance?l/i.test(c) || /\bcance?l(?:led)?\b.*\b(?:sak\w*|possible|allowed|mumkin)\b/i.test(c);
};

// ---------- which order ----------
const THIS_CUSTOMER = /^(?:this|that|the|same|is|us|usi|isi)\s+customer$/i;
const customerIn = (command) => {
  const t = tidy(command);
  const raw = /\border\s+(?:(?:was|is)\s+)?(?:placed\s+)?(?:of|from|by|for)\s+(.+?)(?:\s+(?:ko\b.*|please|now))?$/i.exec(t)?.[1]
    || /\bcancel\s+(?:the\s+)?(.+?)['’]s\s+(?:\w+\s+)?order\b/i.exec(t)?.[1]
    || /^(?:please\s+)?(.+?)\s+(?:ka|ki|ke)\s+(?:\w+\s+)?order\b/i.exec(t)?.[1] || '';
  const name = raw.trim().replace(/^["“'](.*)["”']$/, '$1');
  if (/^this$|^(?:is|us)\s*$/i.test(name)) return '';
  return THIS_CUSTOMER.test(name) ? 'item:1' : name.replace(/^customer\s+(?=\S)/i, '').slice(0, 80);
};
const numberIn = (command) => {
  const own = command.match(REFERENCE);
  if (own) return own[0];
  return /\b[a-f\d]{24}\b/i.exec(command)?.[0] || /\border\s*(?:number|no\.?|id)?\s*[#:]?\s*((?=[a-z0-9-]*\d)[a-z0-9-]{3,30})\b/i.exec(command)?.[1] || '';
};

/** The plan corrected by the administrator's own words: { order?, customer?, reason? } */
export const cancelRequestIn = ({ order, customer }, { message, draft }) => {
  const { command, reason: said } = splitRequest(message);
  const { reason, problem } = reasonIn(message, draft);
  const why = reason && !problem ? { reason } : {};
  if (answersReason(message, draft)) return { order: draft.args.order, ...why };
  const n = itemNumberIn(command);
  const written = n && draft ? '' : numberIn(command);
  // A number that only the reason mentions ("duplicate of …") is not the order to cancel
  const fromReason = order && said && without(said, [order]) !== said && without(command, [order]) === command && order !== draft?.args.order;
  const named = customerIn(command); // "the order placed by this customer" points at a customer, not at an order
  const target = written || (fromReason || (named && !n) ? '' : order);
  const who = target ? '' : customer || named;
  return { ...(target ? { order: target } : {}), ...(who ? { customer: who } : {}), ...why };
};

/** { tool, args } when the message asks to cancel an order, otherwise null. `pointed`: "item:2" when a listed one is meant. */
export const cancelRequestInWords = (message, pointed) => {
  const { command } = splitRequest(message);
  if (!isCommand(command) || !(ORDER.test(command) || pointed || /\b[a-f\d]{24}\b/i.test(command)) || asksIfCancellable(message)) return null;
  if (/\b(?:sale|price|alerts?|reviews?|products?|categor\w*|preview|action)\b/i.test(command) && !/\border\b/i.test(command)) return null;
  const named = customerIn(command);
  const order = numberIn(command) || (named && !itemNumberIn(command) ? '' : pointed);
  const customer = order ? '' : named;
  return { tool: 'cancel_order', args: { ...(order ? { order } : {}), ...(customer ? { customer } : {}) } };
};
export const isCancelRequest = (message, draft) => isCommand(splitRequest(message).command) || answersReason(message, draft) || draft?.tool === 'cancel_order' || URDU.test(message);

/** "Can order X be cancelled?" → { order, ask } for the lookup, or null */
export const cancelQuestionIn = (message, pointed) => {
  if (!asksIfCancellable(message)) return null;
  const order = numberIn(splitRequest(message).command) || pointed;
  return order ? { order, ask: 'cancel' } : null;
};
