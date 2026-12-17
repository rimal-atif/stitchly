import orderActions from './orders.js';
import reviewActions from './reviews.js';
import alertActions from './alerts.js';
import priceActions from './prices.js';
import cancelActions from './cancel.js';
import stockActions from './stock.js';
import statusActions from './status.js';
import ApiError from '../../../utils/ApiError.js';
import { validateArgs } from '../args.js';
import { pick } from '../format.js';

/*
 * The fixed list of changes the assistant can PREPARE. It is separate from the list of lookups (../registry.js), and
 * nothing here is carried out because the AI or a message says so: proposeAction() only reads and describes. The one place
 * that calls run() is confirmations.js, after the admin pressed "Confirm Action".
 *
 * An action: said (which of the new values the admin really wrote) → find (which record) → load → values (the checked new values) → blocked (why it is not possible) → version
 * (what must stay the same until it is confirmed) + card (the preview). Then run → done (is it really so now?) → success
 * (the result in words). run() also gets `expected`, the version of the preview: a change to one field hands it to the
 * service, which compares that field inside its write (services/fieldVersions.js), so a sale does not refuse a price change. done() and
 * success() get what run() returned as their last argument. Optional: meant (a question when the admin did not write what this
 * action does), stale (what to say when something changed after the preview), affected (figures for the audit record),
 * request (what was asked for, for the audit record), enabled (false: the action does not exist right now), unfinished (says
 * what is still open when done() is false), records (true: a preview is written to the activity log as well).
 */
export class ActionNotAllowedError extends Error {}
/** Switched off in the configuration; also refuses a preview made before that */
export class ActionDisabledError extends ActionNotAllowedError {}

const ALL = [...orderActions, ...reviewActions, ...alertActions, ...stockActions, ...statusActions, ...priceActions, ...cancelActions];
// No prototype, so names such as "constructor" are not found either
const ACTIONS = Object.freeze(ALL.reduce((map, a) => Object.assign(map, { [a.name]: Object.freeze({ ...a, args: Object.freeze({ ...a.args }) }) }), Object.create(null)));

export const ACTION_NAMES = Object.freeze(Object.keys(ACTIONS));

const isEnabled = (name) => ACTIONS[name].enabled?.() ?? true;

export const actionOf = (name) => {
  if (typeof name !== 'string' || !(name in ACTIONS)) throw new ActionNotAllowedError('This action is not available to the assistant');
  if (!isEnabled(name)) throw new ActionDisabledError('This action is switched off');
  return ACTIONS[name];
};
/** Throws unless the action exists and the arguments fit its declaration; returns the checked arguments. */
export const checkAction = (name, raw) => validateArgs(actionOf(name), raw);

/**
 * The preview for one record and checked values. Only reads.
 * @returns { text, proposal: { action, targetType, targetId, values, before, card } }, or { text } when it cannot be done
 */
export const proposeFor = async (name, id, values, lang) => {
  const action = actionOf(name);
  const record = await action.load(id);
  if (!record) return { text: pick(lang, 'That record no longer exists. Nothing was changed.', 'Wo record ab mojood nahi. Kuch change nahi hua.') };
  const reason = action.blocked(record, values, lang);
  if (reason) return { text: reason };
  return {
    text: pick(lang, 'Nothing has been changed yet. Please check the details; only the Confirm Action button carries this out.', 'Abhi kuch change nahi hua. Tafseel check kar lein; ye sirf Confirm Action button dabane se hoga.'),
    proposal: { action: name, targetType: action.targetType, targetId: String(id), values, before: action.version(record), card: { type: 'action', ...action.card(record, values, lang) } },
  };
};

/**
 * Turns a planned action into a preview, or into a question when something is missing or not clear. Only reads.
 * ctx: { admin, lang, message, turns, refs, draft }
 * @returns proposeFor()'s result, or { text, blocks, draft }: `draft` is the request the admin's next message completes
 */
export const proposeAction = async (name, rawArgs, ctx) => {
  if (ctx.admin?.role !== 'admin') throw new ApiError(403, 'Forbidden: you do not have permission to access this resource');
  const action = actionOf(name);
  let args = checkAction(name, rawArgs);
  if (action.settle) args = action.settle(args, ctx); // a misreading the admin's own words clear up
  // A value the admin did not write is never assumed: it is dropped here and asked for below
  for (const [key, wasWritten] of Object.entries(action.said?.(args, ctx) || {})) if (!wasWritten) delete args[key];
  const unclear = action.meant?.(args, ctx);
  if (unclear) return { text: unclear, blocks: [], draft: null };
  const found = await action.find(args, ctx);
  if (!found.id) {
    const rest = { ...args };
    delete rest[action.target];
    return { text: found.ask, blocks: found.blocks, draft: found.blocks.length ? { tool: name, args: rest, missing: action.target } : null };
  }
  const record = await action.load(found.id);
  if (!record) return proposeFor(name, found.id, {}, ctx.lang);
  const given = action.values(args, record, ctx);
  if (given.ask) return { text: given.ask, blocks: [], draft: { tool: name, args: { ...given.keep, [action.target]: found.id }, missing: 'values' } };
  return proposeFor(name, found.id, given.values, ctx.lang);
};

// ---------- what Gemini is told ----------
const told = (name) => Object.entries(ACTIONS[name].args).filter(([, spec]) => !spec.internal);
export const describeActions = () => ACTION_NAMES.filter(isEnabled).map((name) => `- ${name}: ${ACTIONS[name].about}\n    ${told(name).map(([key, spec]) => `${key}: ${spec.describe}`).join('\n    ')}`).join('\n');

// One flat set of arguments for all actions (which argument belongs to which action is checked by checkAction)
export const actionSchema = () => ({
  type: 'object',
  properties: {
    tool: { type: 'string', enum: ACTION_NAMES.filter(isEnabled) },
    args: { type: 'object', properties: Object.assign({}, ...ACTION_NAMES.filter(isEnabled).map((n) => Object.fromEntries(told(n).map(([key, { schema }]) => [key, schema])))) },
  },
  required: ['tool'],
});
