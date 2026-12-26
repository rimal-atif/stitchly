// Validates the Compose files without starting anything and without real values:   npm run check:compose
// Needs only the Docker command line: every variable gets a dummy value in a temporary file.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const FILES = [
  { file: 'docker/compose.mongo.yaml', example: 'docker/.env.example' },
  { file: 'docker/compose.n8n.yaml', example: 'docker/.env.example' },
  { file: 'deploy/azure/compose.yaml', example: 'deploy/azure/env.example' },
];
const temp = mkdtempSync(join(tmpdir(), 'stitchly-compose-'));
let problems = 0;
const problem = (text) => { problems += 1; console.error(`✘ ${text}`); };

try {
  for (const { file, example } of FILES) {
    const text = readFileSync(root + file, 'utf8');
    const names = [...new Set([...text.matchAll(/\$\{([A-Z0-9_]+)/g)].map((m) => m[1]))];
    const documented = new Set([...readFileSync(root + example, 'utf8').matchAll(/^([A-Z0-9_]+)=/gm)].map((m) => m[1]));
    for (const name of names) if (!documented.has(name)) problem(`${file}: ${name} is not in ${example}`);
    if (/\$\{[A-Z0-9_]+:\?\s*\}/.test(text)) problem(`${file}: a required variable has no message`);
    // A password, key, token or secret written into the file instead of ${VARIABLE}
    for (const m of text.matchAll(/^\s+([A-Z0-9_]*(?:PASSWORD|SECRET|TOKEN|API_KEY|ENCRYPTION_KEY)[A-Z0-9_]*(?<!_PATH)):\s*(?!\$\{)(\S.*)$/gm)) problem(`${file}: ${m[1]} has a fixed value`);

    const env = join(temp, 'dummy.env');
    writeFileSync(env, names.map((n) => `${n}=${/PORT$/.test(n) ? 20000 + names.indexOf(n) : `dummy-${n.toLowerCase()}`}`).join('\n'));
    const args = ['compose', '--env-file', env, '-f', root + file, 'config', '--services'];
    const run = spawnSync('docker', args, { encoding: 'utf8' });
    if (run.error) { problem('the "docker" command was not found'); break; }
    if (run.status !== 0) problem(`${file}: ${run.stderr.trim().split('\n').pop()}`);
    else console.log(`✔ ${file}: valid, ${run.stdout.trim().split('\n').length} service(s), ${names.length} variable(s), all documented`);
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
process.exit(problems ? 1 : 0);
