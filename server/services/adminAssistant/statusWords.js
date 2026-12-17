import { itemNumberIn } from './actionWords.js';
import { without } from './numbers.js';

/*
 * What a message says about switching a product or category on or off, in English and Roman Urdu. Used to understand one
 * without AI, and to check a plan made by Gemini: a direction the admin did not write is never used.
 */
const ON = /\b(?:(?:re-?)?activat\w*|(?:re-?)?enabl\w*|active|un-?hid\w*|visible|chalu|(?:turn|switch)\b.{0,130}\bon|on (?:kar|kr)\w*|bring back)\b/;
const OFF = /\b(?:de-?activat\w*|disabl\w*|inactive|(?:not|non)[ -](?:active|visible)|hid(?:e|den|ing)|invisible|band|chupa\w*|(?:turn|switch)\b.{0,130}\boff|off (?:kar|kr)\w*)\b/;

/** 'on' | 'off' | 'conflict' | '' (not said). `name`: the record's name, whose words do not count ("Active Wear"). */
export const directionIn = (text, name = '') => {
  const t = without(String(text), [name]).toLowerCase();
  const off = OFF.test(t);
  const on = ON.test(t.replace(new RegExp(OFF.source, 'g'), ' '));
  return on && off ? 'conflict' : on ? 'on' : off ? 'off' : '';
};

// Everything else that can be switched, hidden or closed: never understood as a product
const OTHER = /\b(?:orders?|reviews?|alerts?|automat\w*|auto|confirm\w*|settings?|workflows?|n8n|e?-?mails?|notifications?|messages?|whats ?app|chats?|chatwoot|bot|ai|customers?|users?|accounts?|admins?|coupons?|discounts?|sales?|prices?|qeemat|stock|delivery|payments?|cod|banners?|website|site)\b/;
const VERB = '(?:(?:re-?|de-?)?activate|(?:re-?)?enable|disable|un-?hide|hide|bring back|(?:turn|switch) (?:on|off))';
const STATE = '(?:active|inactive|not active|on|off|visible|hidden|chalu|band)';
const TAIL = /\s+(?:again|temporarily|now|right now|for now|for a while|please|pls|today|(?:from|in|on) (?:the )?(?:shop|store|website|storefront))$/i;
const POINTS = /^(?:this|that|the|same|is|us|usi|isi|it|isko|usko|ise|use)$/i;
const QUOTED = /["“']([^"”']{2,120})["”']/;

const tidy = (message) => String(message).trim().replace(/[.!?]+$/, '').replace(/\s+/g, ' ');
const bareName = (raw) => raw.trim().replace(/^the\s+/i, '').replace(/^(?:product|category|item)\s+(?=\S)/i, '').replace(/\s*\b(?:product|category|item)$/i, '').trim();

const nameIn = (text) => {
  const quoted = QUOTED.exec(text)?.[1];
  if (quoted) return quoted.trim();
  let t = text.replace(/^(?:(?:please|pls|kindly|can you|could you)\s+)+/i, '');
  while (TAIL.test(t)) t = t.replace(TAIL, '');
  return bareName(/^(?:is|us)(?:ko|e)\b/i.exec(t)?.[0]
    || /^(.+?)\s+ko\b/i.exec(t)?.[1]
    || new RegExp(`^${VERB}\\s+(.+)$`, 'i').exec(t)?.[1]
    || new RegExp(`^(?:make|mark|set|turn|switch|put)\\s+(.+?)\\s+(?:as\\s+|to\\s+)?${STATE}$`, 'i').exec(t)?.[1]
    || new RegExp(`^(.+?)\\s+(?:${VERB}|${STATE})\\s+(?:kar|kr)`, 'i').exec(t)?.[1]
    || '');
};

/** { tool, args } when the message asks to switch one product or category on or off, otherwise null. */
export const statusChangeIn = (message, pointed) => {
  const text = tidy(message);
  const found = nameIn(text);
  const same = POINTS.test(found);
  const name = same ? '' : found;
  const direction = directionIn(text, name);
  if (!['on', 'off'].includes(direction) || OTHER.test(without(text, [name]).toLowerCase())) return null;
  // Without the word "product" or "category" a name is needed, and one that is about something else is not a name
  if (!/\b(?:category|products?|items?)\b/i.test(text) && (!name || OTHER.test(name.toLowerCase())) && !same && !pointed) return null;
  const noun = /\bcategory\b/i.test(text) ? 'category' : 'product';
  const value = itemNumberIn(text) && pointed ? pointed : same ? 'item:1' : name;
  return { tool: `${direction === 'on' ? 'activate' : 'deactivate'}_${noun}`, args: value ? { [noun]: value } : {} };
};

/** "Is product X currently active?", "what is affected if I deactivate category X?" → { type, name }, or null */
export const statusQuestionIn = (message) => {
  const text = tidy(message);
  const type = /\bcategory\b/i.test(text) ? 'category' : /\bproduct\b/i.test(text) ? 'product' : '';
  if (!type || !directionIn(text)) return null;
  const raw = new RegExp(`\\bif\\s+(?:i|we)\\s+${VERB}\\s+(.+)$`, 'i').exec(text)?.[1]
    || new RegExp(`^(?:is|kya)\\s+(.+?)\\s+(?:currently\\s+|abhi\\s+)?${STATE}(?:\\s+(?:hai|he|now))?$`, 'i').exec(text)?.[1]
    || '';
  const name = QUOTED.exec(raw)?.[1]?.trim() || bareName(raw);
  return name && !OTHER.test(without(text, [name]).toLowerCase()) ? { type, name: POINTS.test(name) ? 'item:1' : name } : null;
};
