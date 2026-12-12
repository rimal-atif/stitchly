import { ApiError as GeminiApiError, GoogleGenAI } from '@google/genai';
import ApiError from '../utils/ApiError.js';
import { FREE_TIER_MODELS, stylistSettings } from '../config/stylist.js';

/*
 * The AI provider for the Outfit Stylist: Google Gemini (free tier), through Google's official
 * Gen AI SDK (@google/genai).
 *
 * - The API key comes ONLY from server/.env (GEMINI_API_KEY). The SDK sends it in a request header
 *   to Google; it is never sent to the browser, never put in a response and never logged.
 * - Only free-tier models listed in config/stylist.js can be used, and there is no fallback to any
 *   other (paid) model or provider: if Gemini fails, the request fails with a clear message.
 * - Only product facts and the shopper's style preferences are sent — no names, emails, addresses
 *   or any other customer data. (Google may use free-tier prompts to improve its products.)
 */

export const isStylistConfigured = () => Boolean(process.env.GEMINI_API_KEY?.trim());

// A provider problem with a message that is safe to show to the shopper (see errorMiddleware.js)
export const stylistError = (status, message) => Object.assign(new ApiError(status, message), { expose: true });

let cached = { key: null, client: null };
const getClient = () => {
  const key = process.env.GEMINI_API_KEY.trim();
  if (cached.client && cached.key === key) return cached.client;
  cached = { key, client: new GoogleGenAI({ apiKey: key }) };
  return cached.client;
};

// Server log line for a provider problem: status + a short reason, with the key scrubbed just in case
const logProblem = (what, err) => {
  const key = process.env.GEMINI_API_KEY?.trim();
  let reason = String(err?.message || '').replace(/\s+/g, ' ').slice(0, 240);
  if (key) reason = reason.split(key).join('[key]');
  console.warn(`[stylist] ${what}${err?.status ? ` (HTTP ${err.status})` : ''}${reason ? `: ${reason}` : ''}`);
};

// Turns provider errors into safe, customer-friendly API errors (details stay in the server log)
const toApiError = (err, { timedOut }) => {
  if (timedOut || err?.name === 'AbortError') {
    logProblem('Gemini timed out', {});
    return stylistError(504, 'The stylist took too long to respond. Please try again.');
  }
  if (err instanceof GeminiApiError) {
    const { status } = err;
    if (status === 429) {
      logProblem('Gemini free-tier quota or rate limit reached', err);
      return stylistError(503, 'The AI stylist has reached its free usage limit for now. Please try again later.');
    }
    if (status === 401 || status === 403 || (status === 400 && /api key/i.test(err.message))) {
      logProblem('Gemini rejected the API key or the model is not allowed on this project', err);
      return stylistError(503, 'The AI stylist is not available right now (provider configuration problem).');
    }
    if (status === 404) {
      logProblem('Gemini model not found', err);
      return stylistError(502, 'The AI stylist is not available right now (model not found).');
    }
    if (status === 400) {
      logProblem('Gemini rejected the request', err);
      return stylistError(502, 'The AI stylist could not process this request. Please try again later.');
    }
    logProblem('Gemini error', err);
    return status >= 500
      ? stylistError(503, 'The AI stylist is busy right now. Please try again in a minute.')
      : stylistError(502, 'The AI stylist is having trouble right now. Please try again.');
  }
  if (err instanceof TypeError) {
    logProblem('Could not reach Gemini', err);
    return stylistError(503, 'The AI stylist could not be reached. Please try again.');
  }
  return err;
};

const BLOCKED = ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'LANGUAGE', 'IMAGE_SAFETY'];

/**
 * Asks Gemini for outfits. Returns { data, model } where data is the parsed JSON object that
 * matches `schema` (JSON mode; the caller still validates every value against the database).
 * `options.client` is only passed by the automated tests (a stand-in for the SDK client).
 */
export const requestOutfits = async ({ system, prompt, schema }, { client } = {}) => {
  if (!isStylistConfigured() && !client) {
    throw stylistError(503, 'The AI stylist has not been set up yet.');
  }
  const { model, timeoutMs } = stylistSettings();
  if (!FREE_TIER_MODELS.includes(model)) {
    console.warn(`[stylist] STYLIST_MODEL "${model}" is not in the free-tier list; refusing to call it`);
    throw stylistError(503, 'The AI stylist is not available right now (provider configuration problem).');
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let response;
  try {
    response = await (client || getClient()).models.generateContent({
      model,
      contents: prompt,
      config: {
        systemInstruction: system,
        responseMimeType: 'application/json',
        responseJsonSchema: schema,
        maxOutputTokens: 8192,
        abortSignal: controller.signal,
        // One retry for temporary server errors only — never for 429, so a used-up quota is not hit again
        httpOptions: { retryOptions: { attempts: 2, httpStatusCodes: [500, 502, 503, 504] } },
      },
    });
  } catch (err) {
    throw toApiError(err, { timedOut });
  } finally {
    clearTimeout(timer);
  }

  const blockReason = response?.promptFeedback?.blockReason;
  const finish = response?.candidates?.[0]?.finishReason;
  if (blockReason || BLOCKED.includes(finish)) {
    console.warn(`[stylist] Gemini declined the request (${blockReason || finish})`);
    throw stylistError(502, 'The AI stylist could not help with this request. Try changing your instructions.');
  }
  if (finish === 'MAX_TOKENS') {
    console.warn('[stylist] Gemini answer was cut off (MAX_TOKENS)');
    throw stylistError(502, 'The AI stylist could not finish its answer. Please try again.');
  }

  try {
    return { data: JSON.parse(response?.text ?? ''), model };
  } catch {
    console.warn('[stylist] Gemini answer was not valid JSON');
    throw stylistError(502, 'The AI stylist returned an unreadable answer. Please try again.');
  }
};
