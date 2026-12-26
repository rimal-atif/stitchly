// Checks the exported n8n workflows without n8n:   npm run check:workflows   (project root)
// Valid JSON, complete connections, resolvable sub-workflows, only documented credentials and data tables, inactive on
// import, nothing personal from n8n's own export, and no secret values.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const files = readdirSync(`${root}workflows`).filter((f) => f.endsWith('.json')).sort();
const credentials = JSON.parse(readFileSync(`${root}n8n-credentials.example.json`, 'utf8'));
const documented = new Set(credentials.map((c) => `${c.type}|${c.id}|${c.name}`));
const TABLES = new Set(['stitchly_settings', 'stitchly_event_log', 'stitchly_whatsapp_log']);
const ALLOWED_KEYS = new Set(['id', 'name', 'nodes', 'connections', 'settings', 'pinData', 'active', 'tags']);
const SECRETS = [
  ['Brevo key', /x(?:keysib|smtpsib)-[a-z0-9]{16,}/i], ['Google key', /AIza[\w-]{30,}|\bAQ\.[\w-]{30,}/], ['bearer token', /Bearer\s+[\w.-]{16,}/i],
  ['JWT', /eyJ[\w-]{15,}\.eyJ[\w-]{15,}/], ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/], ['long hex value', /\b[0-9a-f]{32,}\b/i],
  ['address with a login', /\b[a-z+]+:\/\/[^\s/"'@]+:[^\s/"'@]+@/i],
];
const EMAIL = /[\w.+-]+@(?!example\.com\b|c\.us\b)[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/gi;

const problems = [];
const workflows = files.map((file) => {
  const text = readFileSync(`${root}workflows/${file}`, 'utf8');
  try { return { file, text, wf: JSON.parse(text) }; } catch (error) { problems.push(`${file}: invalid JSON (${error.message})`); return null; }
}).filter(Boolean);
const ids = new Map(workflows.map(({ file, wf }) => [wf.id, file]));
if (ids.size !== workflows.length) problems.push('two files share a workflow id');

for (const { file, text, wf } of workflows) {
  const bad = (message) => problems.push(`${file}: ${message}`);
  const names = new Set(wf.nodes.map((n) => n.name));
  for (const key of Object.keys(wf)) if (!ALLOWED_KEYS.has(key)) bad(`unexpected field "${key}"`);
  if (!wf.id || !wf.name || !wf.nodes.length) bad('id, name and nodes are required');
  if (wf.active) bad('must be exported as inactive');
  if (Object.keys(wf.pinData || {}).length) bad('contains pinned test data');
  if (names.size !== wf.nodes.length) bad('duplicate node names');
  for (const [from, outputs] of Object.entries(wf.connections)) {
    if (!names.has(from)) bad(`connection from the unknown node "${from}"`);
    for (const target of Object.values(outputs).flat(2)) if (target && !names.has(target.node)) bad(`connection to the unknown node "${target.node}"`);
  }
  for (const node of wf.nodes) {
    const called = node.type.endsWith('.executeWorkflow') ? node.parameters.workflowId?.value : null;
    if (called && !String(called).startsWith('=') && !ids.has(called)) bad(`"${node.name}" calls the missing workflow ${called}`);
    for (const [type, ref] of Object.entries(node.credentials || {})) if (!documented.has(`${type}|${ref.id}|${ref.name}`)) bad(`"${node.name}" needs an undocumented credential (${ref.name})`);
    const table = node.parameters.dataTableId;
    if (table && !(table.mode === 'name' && TABLES.has(table.value))) bad(`"${node.name}" must refer to a documented data table by name`);
  }
  // The router chooses its message workflow from ids in its code
  const routed = text.match(/const WORKFLOWS = \{.*?\};|const REVIEW_WORKFLOW = [^;]+;/g) || [];
  for (const id of routed.join(' ').match(/(?<=\\")[A-Za-z0-9]{16}(?=\\")/g) || []) if (!ids.has(id)) bad(`routes to the missing workflow ${id}`);
  if (wf.settings?.errorWorkflow && !ids.has(wf.settings.errorWorkflow)) bad('its error workflow is missing');
  for (const [label, pattern] of SECRETS) if (pattern.test(text)) bad(`looks like it contains a secret (${label})`);
  for (const email of new Set((text.match(EMAIL) || []))) bad(`contains an e-mail address (${email.slice(0, 2)}…)`);
}
for (const c of credentials) for (const [key, value] of Object.entries(c.data)) if (value !== 'X-Api-Key' && !value.startsWith('REPLACE_WITH_')) problems.push(`n8n-credentials.example.json: ${c.name}.${key} is not a placeholder`);

const nodes = workflows.reduce((sum, { wf }) => sum + wf.nodes.length, 0);
console.log(`${workflows.length} workflows, ${nodes} nodes, ${credentials.length} credential templates checked`);
for (const problem of problems) console.error(`✘ ${problem}`);
console.log(problems.length ? `${problems.length} problem(s) found` : '✔ No problems found');
process.exit(problems.length ? 1 : 0);
