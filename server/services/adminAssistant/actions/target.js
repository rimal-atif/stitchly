import { ITEM } from '../lookup.js';
import { itemNumberIn } from '../actionWords.js';
import { list, pick, plural } from '../format.js';

/*
 * Which record an action is about. Nothing is ever guessed: a name or number must have been written by the admin, and
 * "this one" counts only when the previous answer showed exactly one record of that kind. Everything else becomes a
 * question with the possible records, each with a number to choose it by.
 */
const ID = /^[a-f\d]{24}$/i;

/** Did the admin write this (now, earlier in this conversation, or in the request this one completes)? */
export const wasSaid = (value, { message = '', turns = [], draft = null } = {}) => {
  if (Object.values(draft?.args || {}).includes(value)) return true;
  const said = [message, ...turns.map((t) => t.question)].join(' ').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const parts = String(value).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return parts.length > 0 && parts.every((w) => said.includes(w));
};

/**
 * What was pointed at: { id } | { value } (a name or number to search for) | { choose: ids } (shown before, several are
 * possible) | {} (nothing usable).
 */
export const pointedAt = (type, value, ctx) => {
  const shown = (ctx.refs || []).filter((r) => r.type === type).map((r) => r.id);
  const item = value && ITEM.exec(value);
  if (item) {
    const n = Number(item[1]);
    if (shown.length === 1 && n === 1) return { id: shown[0] };
    if (shown[n - 1] && itemNumberIn(ctx.message) === n) return { id: shown[n - 1] };
    return shown.length ? { choose: shown } : {};
  }
  if (!value || !wasSaid(value, ctx)) return shown.length ? { choose: shown } : {};
  return ID.test(value) ? { id: value.toLowerCase() } : { value };
};

/** A question with numbered records to choose from; `empty` is the answer when there are none. */
export const askWhich = (lang, what, items, empty) => {
  if (!items.length) return { ask: empty, blocks: [] };
  return {
    ask: pick(lang, `Which ${what} do you mean? ${plural(items.length, 'possible match', 'possible matches')} below: choose one, or write its number.`, `Kaunsa ${what}? Neeche ${items.length} mumkin hain: ek chunein ya us ka number likhein.`),
    blocks: [list(pick(lang, `Choose the ${what}`, `${what} chunein`), items.map((item, i) => ({ ...item, title: `${i + 1}. ${item.title}`, pick: `Number ${i + 1}` })))],
  };
};
