// Runs every API test file in this folder, one after another.
//   npm run test:api        (from the server folder)
//
// Requirements: MongoDB running, the API server running on http://localhost:5000 (or the address in STITCHLY_API_URL),
// and server/.env filled in. Tests only create temporary accounts/products
// (emails ending in @p4.test … @p8.test, products starting with "P6 " … "P9 ")
// and remove them again at the end. Real data is never changed.
// Automation events the fixtures cause are removed by each file itself, by the exact ids of its own
// records (lib/testEvents.mjs) — never by email or name patterns, and never in a broad sweep.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('.', import.meta.url));
const files = readdirSync(dir).filter((f) => f.endsWith('.test.mjs')).sort();

let failed = 0;
for (const file of files) {
  console.log(`\n=== ${file}`);
  const result = spawnSync(process.execPath, [dir + file], { stdio: 'inherit' });
  if (result.status !== 0) failed += 1;
}

console.log(`\n${files.length - failed} of ${files.length} test files passed`);
process.exit(failed ? 1 : 0);
