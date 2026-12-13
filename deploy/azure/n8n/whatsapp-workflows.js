// Phase 2 — n8n WhatsApp (WAHA) workflows. Run in the n8n editor's browser session (REST API, same origin).
// Creates/updates: data table stitchly_whatsapp_log, settings rows, and four workflows. Contains no secrets:
// the WAHA API key and webhook HMAC key live in n8n credentials WahaApiKeyCred01 / WahaHookHmacCred1.
//
// Safety: the sender refuses WHATSAPP_MODE=live in this phase (hard stop in code), "off" only logs, "test" sends
// to the mock WAHA workflow. The webhook paths /webhook/waha* are blocked at Caddy (internal Docker network only).
/* global fetch, localStorage */
const PROJECT = 'rLLhU9TnBWwM3KgB';
const SETTINGS_TABLE = 'iAR5OpnQGBa3RYaz';
const H = { 'content-type': 'application/json', 'browser-id': localStorage.getItem('n8n-browserId') || '' };
const api = async (method, path, body) => {
  const r = await fetch('/rest' + path, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { j = t; }
  if (!r.ok) throw new Error(method + ' ' + path + ' -> ' + r.status + ' ' + t.slice(0, 300));
  return j && j.data !== undefined ? j.data : j;
};
const uid = () => crypto.randomUUID();
const rl = (value) => ({ __rl: true, mode: 'id', value });
const node = (name, type, typeVersion, position, parameters, extra = {}) =>
  ({ id: uid(), name, type, typeVersion, position, parameters, ...extra });
const auto = { mappingMode: 'autoMapInputData', value: {}, matchingColumns: [], schema: [], attemptToConvertTypes: false, convertFieldsToString: false };
const eqFilter = (keyName, keyValue) => ({ matchType: 'allConditions', filters: { conditions: [{ keyName, condition: 'eq', keyValue }] } });
const ifNode = (name, position, left, op, right) => node(name, 'n8n-nodes-base.if', 2.2, position, {
  conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
    conditions: [{ id: uid(), leftValue: left, rightValue: right, operator: op }], combinator: 'and' }, options: {} });
const isTrue = { type: 'boolean', operation: 'true', singleValue: true };
const strEq = { type: 'string', operation: 'equals' };
const conn = (pairs) => {
  const c = {};
  for (const [from, to, outIndex = 0] of pairs) {
    c[from] ??= { main: [] };
    while (c[from].main.length <= outIndex) c[from].main.push([]);
    c[from].main[outIndex].push({ node: to, type: 'main', index: 0 });
  }
  return c;
};
const SETTINGS = { executionOrder: 'v1', saveManualExecutions: true, callerPolicy: 'workflowsFromSameOwner' };
const MASK = `const mask = (s) => { const d = String(s || '').split('@')[0].replace(/\\D/g, ''); return d.length > 6 ? d.slice(0, 4) + '*'.repeat(d.length - 7) + d.slice(-3) : (d ? '***' : ''); };`;

// ---------------------------------------------------------------- data table + settings
async function ensureTable() {
  const list = await api('GET', `/projects/${PROJECT}/data-tables?take=100&skip=0`);
  const rows = Array.isArray(list) ? list : (list.data || list.items || []);
  const found = rows.find((t) => t.name === 'stitchly_whatsapp_log');
  if (found) return found.id;
  const cols = ['dedupKey', 'direction', 'event', 'eventId', 'session', 'chat', 'status', 'wahaMessageId', 'mode', 'detail']
    .map((name) => ({ name, type: 'string' })).concat([{ name: 'attempts', type: 'number' }]);
  const t = await api('POST', `/projects/${PROJECT}/data-tables`, { name: 'stitchly_whatsapp_log', columns: cols });
  return t.id;
}
async function ensureSettings() {
  const want = {
    WHATSAPP_MODE: ['off', 'off | test | live. live is refused in code until WhatsApp is approved (Phase 5).'],
    WAHA_API_BASE: ['http://waha:3000', 'WAHA on the private automation network'],
    WAHA_SESSION: ['default', 'WAHA session name (no WhatsApp account linked yet)'],
    WHATSAPP_TEST_URL: ['http://n8n:5678/webhook/waha-mock/api/sendText', 'mock WAHA used when WHATSAPP_MODE=test'],
  };
  const res = await api('GET', `/projects/${PROJECT}/data-tables/${SETTINGS_TABLE}/rows?take=100&skip=0`);
  const have = new Set((res.data || res).map((r) => r.key));
  const add = Object.entries(want).filter(([k]) => !have.has(k)).map(([key, [value, note]]) => ({ key, value, note }));
  if (add.length) await api('POST', `/projects/${PROJECT}/data-tables/${SETTINGS_TABLE}/insert`, { data: add, returnType: 'count' });
  return add.map((r) => r.key);
}

// ---------------------------------------------------------------- 1. inbound WAHA webhook
function inboundWorkflow(LOG) {
  const validate = `const req = $('WAHA webhook').first().json;
const h = Object.fromEntries(Object.entries(req.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
const raw = String($('Raw body').first().json.rawBody ?? '');
const expected = String($input.first().json.expected || '');
const got = (h['x-webhook-hmac'] || '').toLowerCase();
const algo = (h['x-webhook-hmac-algorithm'] || 'sha512').toLowerCase();
const fail = (code, reason) => [{ json: { ok: false, code, reason } }];
const same = (a, b) => { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; };
if (!got) return fail(401, 'missing signature');
if (algo !== 'sha512') return fail(401, 'unsupported signature algorithm');
if (!/^[0-9a-f]{128}$/.test(got) || !same(got, expected)) return fail(401, 'invalid signature');
const ts = Number(h['x-webhook-timestamp']);
if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 5 * 60 * 1000) return fail(401, 'missing or stale timestamp');
let body; try { body = JSON.parse(raw); } catch { return fail(400, 'invalid JSON'); }
const handled = ['session.status', 'message', 'message.ack'];
if (!body || typeof body !== 'object' || typeof body.id !== 'string' || typeof body.event !== 'string' || typeof body.session !== 'string') return fail(400, 'id, event and session are required');
if (!handled.includes(body.event)) return fail(400, 'event not handled: ' + body.event.slice(0, 40));
const p = body.payload || {};
if (body.event !== 'session.status' && typeof p.id !== 'string') return fail(400, 'payload.id is required');
if (body.event === 'session.status' && typeof p.status !== 'string') return fail(400, 'payload.status is required');
${MASK}
// WhatsApp message ids are stable across WAHA retries/duplicate deliveries; other events use the envelope id
const dedupKey = body.event === 'message' ? 'in:msg:' + p.id : body.event === 'message.ack' ? 'in:ack:' + p.id + ':' + String(p.ack ?? '') : 'in:evt:' + body.id;
const status = body.event === 'session.status' ? p.status : body.event === 'message.ack' ? String(p.ackName ?? p.ack) : 'received';
return [{ json: { ok: true, dedupKey, direction: 'inbound', event: body.event, eventId: body.id, session: body.session,
  chat: mask(p.from || p.to), status, wahaMessageId: String(p.id || ''), mode: '',
  detail: JSON.stringify({ requestId: h['x-webhook-request-id'] || '', fromMe: !!p.fromMe, hasMedia: !!p.hasMedia }), attempts: 1 } }];`;
  const nodes = [
    node('WAHA webhook', 'n8n-nodes-base.webhook', 2.1, [0, 300], { httpMethod: 'POST', path: 'waha-events', responseMode: 'responseNode', options: { rawBody: true } }, { webhookId: uid() }),
    node('Raw body', 'n8n-nodes-base.extractFromFile', 1, [220, 300], { operation: 'text', binaryPropertyName: 'data', destinationKey: 'rawBody', options: { keepSource: 'json' } }, { onError: 'continueRegularOutput' }),
    node('HMAC-SHA512', 'n8n-nodes-base.crypto', 2, [440, 300], { action: 'hmac', type: 'SHA512', value: "={{ $json.rawBody ?? '' }}", dataPropertyName: 'expected', encoding: 'hex' },
      { credentials: { crypto: { id: 'WahaHookHmacCred1', name: 'WAHA webhook HMAC (SHA-512)' } } }),
    node('Validate', 'n8n-nodes-base.code', 2, [660, 300], { language: 'javaScript', mode: 'runOnceForAllItems', jsCode: validate }),
    ifNode('Valid?', [880, 300], '={{ $json.ok }}', isTrue, ''),
    node('Reject', 'n8n-nodes-base.respondToWebhook', 1.1, [1100, 480], { respondWith: 'json', responseBody: '={{ JSON.stringify({ ok: false, error: $json.reason }) }}', options: { responseCode: '={{ $json.code }}' } }),
    node('Find duplicate', 'n8n-nodes-base.dataTable', 1.1, [1100, 200], { resource: 'row', operation: 'get', dataTableId: rl(LOG), ...eqFilter('dedupKey', '={{ $json.dedupKey }}'), returnAll: false, limit: 1 }, { alwaysOutputData: true }),
    ifNode('Duplicate?', [1320, 200], '={{ !!$json.dedupKey }}', isTrue, ''),
    node('Count duplicate', 'n8n-nodes-base.dataTable', 1.1, [1540, 80], { resource: 'row', operation: 'update', dataTableId: rl(LOG), ...eqFilter('dedupKey', '={{ $json.dedupKey }}'),
      columns: { ...auto, mappingMode: 'defineBelow', value: { attempts: '={{ Number($json.attempts || 1) + 1 }}' }, schema: [{ id: 'attempts', displayName: 'attempts', type: 'number', display: true, removed: false }] } }),
    node('Respond duplicate', 'n8n-nodes-base.respondToWebhook', 1.1, [1760, 80], { respondWith: 'json', responseBody: '={{ JSON.stringify({ ok: true, duplicate: true }) }}', options: { responseCode: 200 } }),
    node('New event', 'n8n-nodes-base.code', 2, [1540, 300], { language: 'javaScript', mode: 'runOnceForAllItems', jsCode: "const v = $('Validate').first().json; const { ok, ...row } = v; return [{ json: row }];" }),
    node('Log event', 'n8n-nodes-base.dataTable', 1.1, [1760, 300], { resource: 'row', operation: 'insert', dataTableId: rl(LOG), columns: auto }),
    node('Recheck duplicates', 'n8n-nodes-base.dataTable', 1.1, [1980, 300], { resource: 'row', operation: 'get', dataTableId: rl(LOG), ...eqFilter('dedupKey', "={{ $('Validate').first().json.dedupKey }}"), returnAll: true }, { alwaysOutputData: true }),
    node('First copy?', 'n8n-nodes-base.code', 2, [2200, 300], { language: 'javaScript', mode: 'runOnceForAllItems', jsCode: "// Concurrent identical deliveries can both pass the first lookup; only the earliest stored row proceeds.\nconst mine = Number($('Log event').first().json.id);\nconst ids = $input.all().map((i) => Number(i.json.id)).filter((n) => Number.isFinite(n) && n > 0);\nconst first = ids.length ? Math.min(...ids) : mine;\nreturn [{ json: { first: first === mine, mine, firstId: first } }];" }),
    ifNode('Is first?', [2420, 300], '={{ $json.first }}', isTrue, ''),
    node('Mark race duplicate', 'n8n-nodes-base.dataTable', 1.1, [2640, 480], { resource: 'row', operation: 'update', dataTableId: rl(LOG), ...eqFilter('id', '={{ $json.mine }}'),
      columns: { ...auto, mappingMode: 'defineBelow', value: { status: 'duplicate' }, schema: [{ id: 'status', displayName: 'status', type: 'string', display: true, removed: false }] } }),
    ifNode('Delivery ack?', [2640, 300], "={{ $('Validate').first().json.event }}", strEq, 'message.ack'),
    node('Update outbound status', 'n8n-nodes-base.dataTable', 1.1, [2860, 200], { resource: 'row', operation: 'update', dataTableId: rl(LOG), matchType: 'allConditions',
      filters: { conditions: [{ keyName: 'direction', condition: 'eq', keyValue: 'outbound' }, { keyName: 'wahaMessageId', condition: 'eq', keyValue: "={{ $('Validate').first().json.wahaMessageId }}" }] },
      columns: { ...auto, mappingMode: 'defineBelow', value: { status: "={{ 'ack:' + $('Validate').first().json.status }}" }, schema: [{ id: 'status', displayName: 'status', type: 'string', display: true, removed: false }] } },
      { alwaysOutputData: true }),
    node('Respond OK', 'n8n-nodes-base.respondToWebhook', 1.1, [3080, 300], { respondWith: 'json', responseBody: "={{ JSON.stringify({ ok: true, event: $('Validate').first().json.event }) }}", options: { responseCode: 200 } }),
  ];
  const connections = conn([['WAHA webhook', 'Raw body'], ['Raw body', 'HMAC-SHA512'], ['HMAC-SHA512', 'Validate'], ['Validate', 'Valid?'],
    ['Valid?', 'Find duplicate', 0], ['Valid?', 'Reject', 1], ['Find duplicate', 'Duplicate?'], ['Duplicate?', 'Count duplicate', 0], ['Duplicate?', 'New event', 1],
    ['Count duplicate', 'Respond duplicate'], ['New event', 'Log event'], ['Log event', 'Recheck duplicates'], ['Recheck duplicates', 'First copy?'],
    ['First copy?', 'Is first?'], ['Is first?', 'Delivery ack?', 0], ['Is first?', 'Mark race duplicate', 1], ['Mark race duplicate', 'Respond duplicate'], ['Delivery ack?', 'Update outbound status', 0],
    ['Delivery ack?', 'Respond OK', 1], ['Update outbound status', 'Respond OK']]);
  return { name: 'Stitchly - WhatsApp: Inbound events (WAHA webhook)', nodes, connections, settings: SETTINGS };
}

// ---------------------------------------------------------------- 2. send message (sub-workflow)
function sendWorkflow(LOG) {
  const prepare = `const S = Object.fromEntries($('Settings').all().map((i) => [i.json.key, String(i.json.value ?? '')]));
const input = $('Start').first().json;
const mode = (S.WHATSAPP_MODE || 'off').trim().toLowerCase();
const eventId = String(input.eventId || '').trim();
${MASK}
const out = (action, extra = {}) => [{ json: { action, mode, eventId, dedupKey: 'out:' + eventId, direction: 'outbound', event: 'send', ...extra } }];
if (!['off', 'test', 'live'].includes(mode)) return out('reject', { reason: 'invalid WHATSAPP_MODE' });
// HARD STOP for Phase 2: real WhatsApp sending stays disabled until it is explicitly approved and this line is changed.
if (mode === 'live') return out('reject', { reason: 'live WhatsApp sending is disabled in this phase' });
if (!/^[A-Za-z0-9._:-]{6,120}$/.test(eventId)) return out('reject', { reason: 'eventId missing or invalid' });
const digits = String(input.to || '').split('@')[0].replace(/\\D/g, '');
if (digits.length < 10 || digits.length > 15) return out('reject', { reason: 'recipient number invalid' });
const text = String(input.text ?? '');
if (!text.trim() || text.length > 4096) return out('reject', { reason: 'text empty or longer than 4096 characters' });
if (mode === 'off') return out('blocked', { chat: mask(digits), reason: 'WHATSAPP_MODE=off' });
const url = S.WHATSAPP_TEST_URL;
if (!url) return out('reject', { reason: 'WHATSAPP_TEST_URL not set' });
return out('send', { chat: mask(digits), url, body: { session: S.WAHA_SESSION || 'default', chatId: digits + '@c.us', text } });`;
  const logRow = (status, detail) => `const p = $('Prepare').first().json;
return [{ json: { dedupKey: p.dedupKey, direction: 'outbound', event: 'send', eventId: p.eventId, session: p.body?.session || '', chat: p.chat || '',
  status: ${status}, wahaMessageId: ${status === "'failed'" ? "''" : "String((() => { const b = $input.first().json.body ?? $input.first().json; const o = typeof b === 'string' ? (() => { try { return JSON.parse(b); } catch { return {}; } })() : b; return o?.id?.id || o?.id?._serialized || o?.id || ''; })())"},
  mode: p.mode, detail: ${detail}, attempts: 1 } }];`;
  const nodes = [
    node('Start', 'n8n-nodes-base.executeWorkflowTrigger', 1.1, [0, 300], { inputSource: 'passthrough' }),
    node('Settings', 'n8n-nodes-base.dataTable', 1.1, [220, 300], { resource: 'row', operation: 'get', dataTableId: rl(SETTINGS_TABLE), returnAll: true }, { alwaysOutputData: true }),
    node('Prepare', 'n8n-nodes-base.code', 2, [440, 300], { language: 'javaScript', mode: 'runOnceForAllItems', jsCode: prepare }),
    node('Route', 'n8n-nodes-base.switch', 3.2, [660, 300], { rules: { values: ['send', 'blocked', 'reject'].map((a) => ({
      conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 }, conditions: [{ id: uid(), leftValue: '={{ $json.action }}', rightValue: a, operator: strEq }], combinator: 'and' },
      renameOutput: true, outputKey: a })) }, options: {} }),
    node('Find previous send', 'n8n-nodes-base.dataTable', 1.1, [880, 120], { resource: 'row', operation: 'get', dataTableId: rl(LOG), matchType: 'allConditions',
      filters: { conditions: [{ keyName: 'dedupKey', condition: 'eq', keyValue: '={{ $json.dedupKey }}' }, { keyName: 'status', condition: 'eq', keyValue: 'simulated' }] }, returnAll: false, limit: 1 }, { alwaysOutputData: true }),
    ifNode('Already sent?', [1100, 120], '={{ !!$json.dedupKey }}', isTrue, ''),
    node('Skip duplicate', 'n8n-nodes-base.code', 2, [1320, 0], { language: 'javaScript', mode: 'runOnceForAllItems', jsCode: "const p = $('Prepare').first().json; return [{ json: { ok: true, skipped: 'duplicate', eventId: p.eventId, mode: p.mode } }];" }),
    node('Send to WAHA', 'n8n-nodes-base.httpRequest', 4.2, [1320, 200], {
      method: 'POST', url: "={{ $('Prepare').first().json.url }}", authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
      sendHeaders: true, headerParameters: { parameters: [{ name: 'X-Stitchly-Event-Id', value: "={{ $('Prepare').first().json.eventId }}" }] },
      sendBody: true, contentType: 'raw', rawContentType: 'application/json', body: "={{ JSON.stringify($('Prepare').first().json.body) }}",
      options: { timeout: 15000, response: { response: { fullResponse: true, responseFormat: 'json' } } } },
      { credentials: { httpHeaderAuth: { id: 'WahaApiKeyCred01', name: 'WAHA API key (X-Api-Key)' } }, retryOnFail: true, maxTries: 3, waitBetweenTries: 2000, onError: 'continueErrorOutput' }),
    node('Sent row', 'n8n-nodes-base.code', 2, [1540, 140], { language: 'javaScript', mode: 'runOnceForAllItems', jsCode: logRow("p.mode === 'test' ? 'simulated' : 'sent'", "'HTTP ' + ($input.first().json.statusCode ?? '')") }),
    node('Failed row', 'n8n-nodes-base.code', 2, [1540, 300], { language: 'javaScript', mode: 'runOnceForAllItems', jsCode: logRow("'failed'", "String($input.first().json.error?.message || $input.first().json.message || 'request failed').slice(0, 300)") }),
    node('Blocked row', 'n8n-nodes-base.code', 2, [880, 380], { language: 'javaScript', mode: 'runOnceForAllItems', jsCode: "const p = $json; return [{ json: { dedupKey: p.dedupKey, direction: 'outbound', event: 'send', eventId: p.eventId, session: '', chat: p.chat || '', status: 'blocked', wahaMessageId: '', mode: p.mode, detail: p.reason, attempts: 0 } }];" }),
    node('Rejected row', 'n8n-nodes-base.code', 2, [880, 540], { language: 'javaScript', mode: 'runOnceForAllItems', jsCode: "const p = $json; return [{ json: { dedupKey: p.dedupKey, direction: 'outbound', event: 'send', eventId: p.eventId, session: '', chat: '', status: 'rejected', wahaMessageId: '', mode: p.mode, detail: p.reason, attempts: 0 } }];" }),
    node('Log send', 'n8n-nodes-base.dataTable', 1.1, [1760, 300], { resource: 'row', operation: 'insert', dataTableId: rl(LOG), columns: auto }),
    node('Result', 'n8n-nodes-base.code', 2, [1980, 300], { language: 'javaScript', mode: 'runOnceForAllItems', jsCode: "const r = $input.first().json; return [{ json: { ok: ['sent', 'simulated'].includes(r.status), status: r.status, eventId: r.eventId, mode: r.mode, wahaMessageId: r.wahaMessageId || '', detail: r.detail || '' } }];" }),
  ];
  const connections = conn([['Start', 'Settings'], ['Settings', 'Prepare'], ['Prepare', 'Route'], ['Route', 'Find previous send', 0], ['Route', 'Blocked row', 1],
    ['Route', 'Rejected row', 2], ['Find previous send', 'Already sent?'], ['Already sent?', 'Skip duplicate', 0], ['Already sent?', 'Send to WAHA', 1],
    ['Send to WAHA', 'Sent row', 0], ['Send to WAHA', 'Failed row', 1], ['Sent row', 'Log send'], ['Failed row', 'Log send'], ['Blocked row', 'Log send'],
    ['Rejected row', 'Log send'], ['Log send', 'Result']]);
  return { name: 'Stitchly - WhatsApp: Send message', nodes, connections, settings: SETTINGS };
}

// ---------------------------------------------------------------- 3. mock WAHA (test only)
function mockWorkflow(LOG) {
  const scenario = `const b = $json.body || {}; const text = String(b.text || '');
const m = text.match(/\\[mock:(\\w+)\\]/); const scenario = m ? m[1] : 'ok';
const eventId = String(($json.headers || {})['x-stitchly-event-id'] || '');
const valid = typeof b.chatId === 'string' && /^\\d{10,15}@c\\.us$/.test(b.chatId) && typeof b.session === 'string' && text.length > 0;
return [{ json: { scenario, key: 'mock:' + eventId + ':' + scenario, valid } }];`;
  const decide = `const s = $('Scenario').first().json; const prev = $input.first().json;
const count = Number(prev.attempts || 0) + 1;
let status = 201;
if (!s.valid || s.scenario === 'bad') status = 422; else if (s.scenario === 'fail') status = 500; else if (s.scenario === 'flaky' && count <= 2) status = 503;
const body = status === 201 ? { id: 'true_mock_' + Date.now().toString(36) + '_' + count, _data: { mock: true } } : { statusCode: status, message: 'mock ' + s.scenario + ' attempt ' + count };
return [{ json: { dedupKey: s.key, direction: 'mock', event: 'sendText', eventId: '', session: '', chat: '', status: String(status), wahaMessageId: body.id || '', mode: 'test', detail: s.scenario, attempts: count, _status: status, _body: body } }];`;
  const nodes = [
    node('Mock sendText', 'n8n-nodes-base.webhook', 2.1, [0, 300], { httpMethod: 'POST', path: 'waha-mock/api/sendText', authentication: 'headerAuth', responseMode: 'responseNode', options: {} },
      { webhookId: uid(), credentials: { httpHeaderAuth: { id: 'WahaApiKeyCred01', name: 'WAHA API key (X-Api-Key)' } } }),
    node('Scenario', 'n8n-nodes-base.code', 2, [220, 300], { language: 'javaScript', mode: 'runOnceForAllItems', jsCode: scenario }),
    node('Attempts so far', 'n8n-nodes-base.dataTable', 1.1, [440, 300], { resource: 'row', operation: 'get', dataTableId: rl(LOG), ...eqFilter('dedupKey', '={{ $json.key }}'), returnAll: false, limit: 1 }, { alwaysOutputData: true }),
    node('Decide', 'n8n-nodes-base.code', 2, [660, 300], { language: 'javaScript', mode: 'runOnceForAllItems', jsCode: decide }),
    node('Count attempt', 'n8n-nodes-base.dataTable', 1.1, [880, 300], { resource: 'row', operation: 'upsert', dataTableId: rl(LOG), ...eqFilter('dedupKey', '={{ $json.dedupKey }}'),
      columns: { ...auto, mappingMode: 'defineBelow', value: Object.fromEntries(['dedupKey', 'direction', 'event', 'status', 'wahaMessageId', 'mode', 'detail', 'attempts'].map((k) => [k, `={{ $('Decide').first().json.${k} }}`])),
        schema: ['dedupKey', 'direction', 'event', 'status', 'wahaMessageId', 'mode', 'detail'].map((k) => ({ id: k, displayName: k, type: 'string', display: true, removed: false })).concat([{ id: 'attempts', displayName: 'attempts', type: 'number', display: true, removed: false }]) } }),
    node('Respond', 'n8n-nodes-base.respondToWebhook', 1.1, [1100, 300], { respondWith: 'json', responseBody: "={{ JSON.stringify($('Decide').first().json._body) }}", options: { responseCode: "={{ $('Decide').first().json._status }}" } }),
  ];
  const connections = conn([['Mock sendText', 'Scenario'], ['Scenario', 'Attempts so far'], ['Attempts so far', 'Decide'], ['Decide', 'Count attempt'], ['Count attempt', 'Respond']]);
  return { name: 'Stitchly - WhatsApp: Mock WAHA (test only)', nodes, connections, settings: SETTINGS };
}

// ---------------------------------------------------------------- 4. manual test suite for the sender
function suiteWorkflow(SEND_ID) {
  const cases = `const run = Date.now().toString(36);
const n = '923001234567'; // fictitious test number — the mock never contacts WhatsApp
return [
  { name: 'ok', eventId: 'p2test-' + run + '-ok', to: n, text: 'Stitchly mock test [mock:ok]' },
  { name: 'duplicate (same eventId again)', eventId: 'p2test-' + run + '-ok', to: n, text: 'Stitchly mock test [mock:ok]' },
  { name: 'flaky: 503, 503, then 201', eventId: 'p2test-' + run + '-flaky', to: n, text: 'Stitchly mock test [mock:flaky]' },
  { name: 'server error after 3 tries', eventId: 'p2test-' + run + '-fail', to: n, text: 'Stitchly mock test [mock:fail]' },
  { name: 'WAHA rejects (422)', eventId: 'p2test-' + run + '-bad', to: n, text: 'Stitchly mock test [mock:bad]' },
  { name: 'invalid number', eventId: 'p2test-' + run + '-num', to: '12345', text: 'x' },
  { name: 'empty text', eventId: 'p2test-' + run + '-txt', to: n, text: '   ' },
  { name: 'missing eventId', eventId: '', to: n, text: 'x' },
].map((c) => ({ json: c }));`;
  const nodes = [
    node('Run tests', 'n8n-nodes-base.manualTrigger', 1, [0, 300], {}),
    node('Cases', 'n8n-nodes-base.code', 2, [220, 300], { language: 'javaScript', mode: 'runOnceForAllItems', jsCode: cases }),
    node('Send message', 'n8n-nodes-base.executeWorkflow', 1.2, [440, 300], { source: 'database', workflowId: rl(SEND_ID),
      workflowInputs: { mappingMode: 'defineBelow', value: {}, matchingColumns: [], schema: [], attemptToConvertTypes: false, convertFieldsToString: true },
      mode: 'each', options: { waitForSubWorkflow: true } }),
    node('Report', 'n8n-nodes-base.code', 2, [660, 300], { language: 'javaScript', mode: 'runOnceForAllItems', jsCode: "const c = $('Cases').all(); return $input.all().map((r, i) => ({ json: { case: c[i]?.json.name, ...r.json } }));" }),
  ];
  return { name: 'Stitchly - WhatsApp: Test suite (manual, mock only)', nodes, connections: conn([['Run tests', 'Cases'], ['Cases', 'Send message'], ['Send message', 'Report']]), settings: SETTINGS };
}

// ---------------------------------------------------------------- create or update + publish
async function upsertWorkflow(def, publish) {
  const all = await api('GET', '/workflows?take=200');
  const existing = (Array.isArray(all) ? all : all.data || []).find((w) => w.name === def.name);
  let wf;
  if (existing) {
    const cur = await api('GET', `/workflows/${existing.id}`);
    wf = await api('PATCH', `/workflows/${existing.id}`, { ...def, versionId: cur.versionId });
  } else {
    wf = await api('POST', '/workflows', { ...def, active: false, projectId: PROJECT });
  }
  if (publish) wf = await api('POST', `/workflows/${wf.id}/activate`, { versionId: wf.versionId });
  return { id: wf.id, name: wf.name, active: wf.active, versionId: wf.versionId };
}

async function main() {
  const LOG = await ensureTable();
  const addedSettings = await ensureSettings();
  const inbound = await upsertWorkflow(inboundWorkflow(LOG), true);
  const mock = await upsertWorkflow(mockWorkflow(LOG), true);
  const send = await upsertWorkflow(sendWorkflow(LOG), true); // sub-workflow: published so other workflows may call it
  const suite = await upsertWorkflow(suiteWorkflow(send.id), false);
  return { LOG, addedSettings, inbound, mock, send, suite };
}
main();
