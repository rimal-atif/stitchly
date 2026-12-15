import { ADMIN_CHAT_LIMITS, SUGGESTIONS } from '../../config/adminAssistant.js';
import { isStylistConfigured } from '../stylistAI.js';
import ApiError from '../../utils/ApiError.js';
import { ToolArgumentError } from './args.js';
import { runTool, ToolNotAllowedError } from './registry.js';
import { planWithAi } from './planner.js';
import { answerLanguage, planWithKeywords } from './keywordPlanner.js';
import { maskBlock, redact } from './privacy.js';
import { pick } from './format.js';

/*
 * Admin AI Assistant: one question → one answer.
 *
 *   question → plan (which read-only lookups) → run them → answer written by the server from what they read
 *
 * The plan comes from a suggested question (already known), else Gemini (planner.js), else keyword rules. Whatever made
 * the plan, every lookup goes through runTool() in registry.js. The assistant cannot change anything in the shop.
 */
const TEXT = {
  change_request: [
    'I can only look things up. I cannot change, create, confirm, cancel or send anything. Please do that on its own admin page; nothing was changed.',
    'Main sirf maloomat dikha sakta hoon. Kuch bhi change, confirm, cancel ya send nahi kar sakta. Ye kaam us ke admin page par karein; kuch change nahi hua.',
  ],
  help: [
    'I can look up orders, products and stock, sales, customers, categories, reviews, alerts, automations and support chats. Ask in English or Roman Urdu, for example "How many orders are pending?" or "Is mahine ki sales kitni hain?".',
    'Main orders, products aur stock, sales, customers, categories, reviews, alerts, automations aur support chats ki maloomat de sakta hoon. Jaise "Kitne orders pending hain?" ya "Is mahine ki sales kitni hain?".',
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

const sameText = (a, b) => a.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim() === b.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();

const isExpected = (err) => err?.expose || err instanceof ToolArgumentError || (err instanceof ApiError && err.statusCode < 500);

const makePlan = async (message, { safe, restore, turns, listed, now, provider }) => {
  const suggestion = SUGGESTIONS.find((s) => sameText(s.text, message));
  if (suggestion) return { kind: 'lookup', calls: [{ tool: suggestion.tool, args: suggestion.args }] };

  let aiProblem = !provider && !isStylistConfigured();
  if (!aiProblem) {
    try {
      const plan = await planWithAi({ question: safe, turns, listed, now }, { provider, restore });
      if (plan.kind !== 'unclear') return plan;
    } catch (err) {
      if (err instanceof ToolNotAllowedError) throw err;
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
 * @param context  { turns: [{ question, calls }], refs: [{ type, id }], lang } of the conversation so far
 * @returns { text, blocks, calls, refs, lang, notice } with personal data masked, ready to show and to store
 */
export const answerAdmin = async ({ admin, message, context = {}, now = Date.now(), provider }) => {
  if (admin?.role !== 'admin') throw new ApiError(403, 'Forbidden: you do not have permission to access this resource');
  const { turns = [], refs = [], lang: previous = 'en' } = context;
  const lang = answerLanguage(message, previous);
  const listed = refs.reduce((n, r) => ({ ...n, [r.type]: (n[r.type] || 0) + 1 }), {});
  const { text: safe, restore } = redact(message);
  const reply = (kind, extra = {}) => ({ text: pick(lang, ...TEXT[kind]), blocks: [], calls: [], refs: [], lang, notice: '', ...extra });

  let plan;
  try {
    plan = await makePlan(message, { safe, restore, turns, listed, now, provider });
  } catch (err) {
    if (!(err instanceof ToolNotAllowedError)) throw err;
    console.warn('[admin-assistant] refused a lookup that is not on the read-only list');
    return reply('change_request');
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
    refs: blocks.flatMap((b) => b.items || []).map((i) => i.ref).filter(Boolean).slice(0, 60),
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
