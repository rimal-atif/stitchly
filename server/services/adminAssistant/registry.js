import orderTools from './tools/orders.js';
import productTools from './tools/products.js';
import salesTools from './tools/sales.js';
import customerTools from './tools/customers.js';
import operationTools from './tools/operations.js';
import { validateArgs } from './args.js';
import { maskBlock, maskPersonal } from './privacy.js';
import ApiError from '../../utils/ApiError.js';

/*
 * The fixed list of things the admin assistant can do. Every entry only READS, through the same services the admin pages
 * use. There is no tool that writes, and none that takes a query, a collection or a field name.
 *
 * runTool() is the only way to a tool, and the only place that has to be right for the assistant to stay read-only:
 *   1. the person must be an admin (checked here as well as by the route),
 *   2. the name must be in this list. Anything else is refused, however it got into the plan,
 *   3. the arguments must match the tool's declaration exactly (args.js).
 */
export class ToolNotAllowedError extends Error {}

const ALL = [...orderTools, ...productTools, ...salesTools, ...customerTools, ...operationTools];
// No prototype, so names such as "constructor" are not found either
const TOOLS = Object.freeze(ALL.reduce((map, tool) => Object.assign(map, { [tool.name]: Object.freeze({ ...tool, args: Object.freeze({ ...tool.args }) }) }), Object.create(null)));

export const TOOL_NAMES = Object.freeze(Object.keys(TOOLS));
export const isTool = (name) => typeof name === 'string' && name in TOOLS;

/** Throws unless the tool exists and the arguments are valid; returns the checked arguments. */
export const checkCall = (name, rawArgs) => {
  if (!isTool(name)) throw new ToolNotAllowedError('This action is not available to the assistant');
  return validateArgs(TOOLS[name], rawArgs);
};

/** Runs one read-only lookup → { text, blocks } with e-mail addresses and phone numbers masked. ctx: { admin, lang, now, refs } */
export const runTool = async (name, rawArgs, { admin, lang = 'en', now = Date.now(), refs = [] } = {}) => {
  if (admin?.role !== 'admin') throw new ApiError(403, 'Forbidden: you do not have permission to access this resource');
  const args = checkCall(name, rawArgs);
  const { text, blocks } = await TOOLS[name].run(args, { lang, now, refs });
  return { text: maskPersonal(text), blocks: blocks.map(maskBlock) };
};

// ---------- what Gemini is told about the tools ----------

export const describeTools = () => TOOL_NAMES.map((name) => {
  const t = TOOLS[name];
  const args = Object.entries(t.args).map(([key, spec]) => `${key}${t.required?.includes(key) ? ' (required)' : ''}: ${spec.describe}`);
  return `- ${name}: ${t.about}${args.length ? `\n    ${args.join('\n    ')}` : ''}`;
}).join('\n');

// One flat set of arguments for all tools (which argument belongs to which tool is checked by validateArgs)
const mergedArgs = () => {
  const out = {};
  for (const name of TOOL_NAMES) {
    for (const [key, { schema }] of Object.entries(TOOLS[name].args)) {
      if (!out[key]) out[key] = { ...schema };
      else if (out[key].enum && schema.enum) out[key].enum = [...new Set([...out[key].enum, ...schema.enum])];
    }
  }
  return out;
};
export const callSchema = () => ({
  type: 'object',
  properties: { tool: { type: 'string', enum: [...TOOL_NAMES] }, args: { type: 'object', properties: mergedArgs() } },
  required: ['tool'],
});
