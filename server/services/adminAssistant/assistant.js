import { ADMIN_CHAT_LIMITS, adminAssistantSettings, SUGGESTIONS } from '../../config/adminAssistant.js';
import { isStylistConfigured } from '../stylistAI.js';
import ApiError from '../../utils/ApiError.js';
import { ToolArgumentError } from './args.js';
import { runTool, ToolNotAllowedError } from './registry.js';
import { ActionNotAllowedError, actionOf, proposeAction } from './actions/registry.js';
import { wasSaid } from './actions/target.js';
import { completedInWords, isBareAnswer, objection } from './actionWords.js';
import { asksIfCancellable, cancelObjection, isCancelRequest } from './cancelWords.js';
import { planWithAi } from './planner.js';
import { answerLanguage, planWithKeywords } from './keywordPlanner.js';
import { maskBlock, maskPersonal, redact } from './privacy.js';
import { pick, refsIn } from './format.js';

/*
 * Admin AI Assistant: one question → one answer.
 *
 *   question → plan (which read-only lookups) → run them → answer written by the server from what they read
 *
 *   requested change → plan (which one action) → a preview, or a question when something is missing. Nothing is changed
 *                      here; see confirmations.js for what happens when the admin presses "Confirm Action".
 *
 * The plan comes from a suggested question (already known), else Gemini (planner.js), else keyword rules. Whatever made
 * the plan, every lookup goes through runTool() in registry.js and every action through actions/registry.js.
 */
const TEXT = {
  change_request: [
    'That is not available in the assistant yet, because it needs its own controlled workflow. Please do it on its admin page; nothing was changed. I can prepare: the next status of an order, its courier and tracking number, checking an order again, {cancel}approving or hiding a review, closing an alert, setting, increasing or decreasing the stock of one product, {price}and activating or deactivating one product or category.',
    'Ye kaam abhi assistant mein available nahi, is ke liye alag controlled workflow chahiye. Us ke admin page par karein; kuch change nahi hua. Main ye tayyar kar sakta hoon: order ka agla status, courier aur tracking number, order dobara check, {cancel}review approve ya hide, alert close, ek product ka stock set, zyada ya kam, {price}aur ek product ya category activate ya deactivate.',
  ],
  bulk: [
    'I can prepare one change at a time, so that you can check each one. Please name one record. Nothing was changed.',
    'Main ek waqt mein ek hi change tayyar karta hoon, taake aap har ek check kar sakein. Ek record ka naam likhein. Kuch change nahi hua.',
  ],
  negated: [
    'All right, nothing was changed.',
    'Theek hai, kuch change nahi hua.',
  ],
  press_button: [
    'A message never confirms an action. Please use the Confirm Action or Cancel button on the preview above. Nothing has been changed by this message.',
    'Message likhne se koi kaam confirm nahi hota. Upar preview par Confirm Action ya Cancel button dabayein. Is message se kuch change nahi hua.',
  ],
  nothing_open: [
    'There is no prepared action waiting for you. Please write what you need, with the order number if it is about an order.',
    'Is waqt koi tayyar action aap ke intezar mein nahi. Jo chahiye wo likhein, order ke liye order number ke sath.',
  ],
  help: [
    'I can look up orders, products and stock, sales, customers, categories, reviews, alerts, automations and support chats. I can also prepare a change for you to confirm: the next order status, courier and tracking number, checking an order again, {cancel}approving or hiding a review, closing an alert, changing the stock of a product, {price}activating or deactivating a product or category. Ask in English or Roman Urdu, for example "How many orders are pending?" or "Is mahine ki sales kitni hain?".',
    'Main orders, products aur stock, sales, customers, categories, reviews, alerts, automations aur support chats ki maloomat de sakta hoon. Ye changes bhi aap ke confirm ke liye tayyar kar sakta hoon: order ka agla status, courier aur tracking number, order dobara check, {cancel}review approve ya hide, alert close, product ka stock change, {price}product ya category activate ya deactivate. Jaise "Kitne orders pending hain?" ya "Is mahine ki sales kitni hain?".',
  ],
  unrelated: [
    'I can only answer questions about this shop: orders, products, stock, sales, customers, reviews and automations.',
    'Main sirf is shop ke baare mein bata sakta hoon: orders, products, stock, sales, customers, reviews aur automations.',
  ],
  unclear: [
    'I am not sure what to look up. Try naming it, for example "pending orders", "low stock products" or "sales last week".',
    'Samajh nahi aaya ke kya dekhna hai. Thora wazeh likhein, jaise "pending orders", "low stock products" ya "pichle hafte ki sales".',
  ],
  ai_down: [
    'The AI is not available right now, and I could not understand this question without it. The usual questions still work, for example "pending orders", "today\'s sales" or "low stock products".',
    'AI abhi available nahi, aur is ke baghair ye sawal samajh nahi aaya. Aam sawal phir bhi chalte hain, jaise "pending orders", "aaj ki sales" ya "low stock products".',
  ],
};

// What is possible depends on two switches
const textOf = (kind, lang) => pick(lang, ...TEXT[kind]).replace('{cancel}', adminAssistantSettings().cancelActions ? pick(lang, 'cancelling one order, ', 'ek order cancel, ') : '').replace('{price}', adminAssistantSettings().priceActions ? pick(lang, 'changing the regular or sale price of one product, ', 'ek product ki regular ya sale price change, ') : '');

const sameText = (a, b) => a.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim() === b.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();

const isExpected = (err) => err?.expose || err instanceof ToolArgumentError || (err instanceof ApiError && err.statusCode < 500);

// A request and the detail given afterwards belong together ("mark as shipped" → "which order?" → "the second one")
const completed = (action, draft, message) => {
  if (draft?.tool !== action.tool) return action;
  const key = actionOf(action.tool).target;
  const args = { ...draft.args, ...action.args };
  if (draft.args[key] && !wasSaid(action.args[key] || '', { message })) args[key] = draft.args[key];
  return { tool: action.tool, args };
};

const makePlan = async (message, { safe, restore, turns, listed, draft, pending, now, provider }) => {
  if (isBareAnswer(message)) return { kind: pending ? 'press_button' : 'nothing_open', calls: [] };
  const answered = completedInWords(message, draft);
  if (answered) return { kind: 'action', calls: [], action: answered };
  const suggestion = SUGGESTIONS.find((s) => sameText(s.text, message));
  if (suggestion) return { kind: 'lookup', calls: [{ tool: suggestion.tool, args: suggestion.args }] };

  let aiProblem = !provider && !isStylistConfigured();
  if (!aiProblem) {
    try {
      const plan = await planWithAi({ question: safe, turns, listed, draft, now }, { provider, restore });
      if (plan.kind === 'change_request') {
        // A complete request the AI mistook for an unavailable one; it still only becomes a preview
        const action = planWithKeywords(message, { now, listed })?.action;
        const needs = { change_stock: ['product', 'operation', 'quantity'], activate_product: ['product'], deactivate_product: ['product'], activate_category: ['category'], deactivate_category: ['category'], change_price: [], cancel_order: [] }[action?.tool];
        if (needs?.every((k) => action.args[k] !== undefined)) return { kind: 'action', calls: [], action };
      }
      // "Can this order be cancelled?" is a question, whatever the AI made of it
      const asked = plan.action?.tool === 'cancel_order' && asksIfCancellable(message) && planWithKeywords(message, { now, listed });
      if (asked) return asked;
      // … and "cancel order X because …" is a request, also when the AI made that question of it
      if (plan.calls?.some((c) => c.args?.ask === 'cancel') && isCancelRequest(message) && !asksIfCancellable(message)) return planWithKeywords(message, { now, listed }) || { kind: 'change_request', calls: [] };
      if (plan.kind !== 'unclear') return plan;
    } catch (err) {
      if (err instanceof ToolNotAllowedError || err instanceof ActionNotAllowedError) throw err;
      // A wrong argument or an AI problem (both already logged where useful): the keyword rules take over
      if (!isExpected(err)) console.warn(`[admin-assistant] no usable plan from the AI: ${err?.name || 'Error'}`);
      aiProblem = !(err instanceof ToolArgumentError);
    }
  }
  const plan = planWithKeywords(message, { now, listed });
  return { ...(plan || { kind: aiProblem ? 'ai_down' : 'unclear', calls: [] }), ...(aiProblem ? { notice: 'ai_unavailable' } : {}) };
};

/**
 * @param admin    the signed-in admin (checked again before every lookup)
 * @param context  { turns: [{ question, calls }], refs: [{ type, id }], lang, draft, pending } of the conversation so far
 * @returns { text, blocks, calls, refs, lang, notice, draft?, proposal? } with personal data masked, ready to show and to store
 */
export const answerAdmin = async ({ admin, message, context = {}, now = Date.now(), provider }) => {
  if (admin?.role !== 'admin') throw new ApiError(403, 'Forbidden: you do not have permission to access this resource');
  const { turns = [], refs = [], lang: previous = 'en', draft = null, pending = 0 } = context;
  const lang = answerLanguage(message, previous);
  const listed = refs.reduce((n, r) => ({ ...n, [r.type]: (n[r.type] || 0) + 1 }), {});
  const { text: safe, restore } = redact(message);
  const reply = (kind, extra = {}) => ({ text: textOf(kind, lang), blocks: [], calls: [], refs: [], lang, notice: '', ...extra });

  let plan;
  try {
    plan = await makePlan(message, { safe, restore, turns, listed, draft, pending, now, provider });
  } catch (err) {
    if (!(err instanceof ToolNotAllowedError || err instanceof ActionNotAllowedError)) throw err;
    console.warn('[admin-assistant] refused a plan with something that is not on the fixed lists');
    return reply('change_request');
  }
  if (plan.kind === 'action') {
    const no = plan.action.tool === 'cancel_order' ? cancelObjection(message, draft) : objection(message);
    if (no) return reply({ unavailable: 'change_request' }[no] || no, { notice: plan.notice || '' });
    const action = completed(plan.action, draft, message);
    let out;
    try {
      out = await proposeAction(action.tool, action.args, { admin, lang, message, turns, refs, draft });
    } catch (err) {
      if (!isExpected(err)) throw err;
      out = { text: err.message.endsWith('.') ? err.message : `${err.message}.` };
    }
    const blocks = maskBlock(out.blocks || []);
    return {
      text: maskPersonal(out.text),
      blocks,
      calls: [{ tool: action.tool, args: maskBlock(action.args) }],
      refs: out.proposal ? [{ type: out.proposal.targetType, id: out.proposal.targetId }] : refsIn(blocks),
      lang,
      notice: plan.notice || '',
      draft: out.draft || null,
      proposal: out.proposal ? { ...out.proposal, card: maskBlock(out.proposal.card) } : null,
    };
  }
  if (plan.kind !== 'lookup') return reply(plan.kind, { notice: plan.notice || '' });

  const texts = [];
  const blocks = [];
  for (const { tool, args } of plan.calls) {
    try {
      const out = await runTool(tool, args, { admin, lang, now, refs });
      texts.push(out.text);
      blocks.push(...out.blocks);
    } catch (err) {
      if (err instanceof ToolNotAllowedError) return reply('change_request');
      // A date the wrong way round, a record deleted a moment ago …: said in words. Anything else is a real error.
      if (!isExpected(err)) throw err;
      texts.push(err.message.endsWith('.') ? err.message : `${err.message}.`);
    }
  }
  return {
    text: texts.join('\n'),
    blocks,
    calls: plan.calls.map(({ tool, args }) => ({ tool, args: maskBlock(args) })),
    refs: refsIn(blocks),
    lang,
    notice: plan.notice || '',
  };
};

// eslint-disable-next-line no-control-regex
const clean = (s) => s.replace(/[\u0000-\u001f\u007f​-‏‪-‮]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Request body { message, sessionId? } → checked values (400 with a field message otherwise). */
export const validateAdminMessage = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'Request body is missing');
  const errors = {};
  const message = typeof body.message === 'string' ? clean(body.message) : '';
  if (!message) errors.message = 'Please type a question';
  else if (message.length > ADMIN_CHAT_LIMITS.message) errors.message = `Questions must be ${ADMIN_CHAT_LIMITS.message} characters or fewer`;
  const { sessionId = null } = body;
  if (sessionId !== null && (typeof sessionId !== 'string' || !/^[a-f\d]{24}$/i.test(sessionId))) errors.sessionId = 'sessionId is not a valid id';
  if (Object.keys(errors).length) throw new ApiError(400, Object.values(errors)[0], errors);
  return { message, sessionId };
};
