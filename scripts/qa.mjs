import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
let tempRoot, output;
const results = [];

function run(label, args, ready = true) {
  if (!ready) { results.push([label, 'SKIP (build failed)']); return false; }
  console.log('\n=== ' + label + ' ===');
  const started = Date.now();
  const child = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (child.error) console.error(child.error.message);
  const ok = child.status === 0 && !child.error;
  const detail = ok ? 'PASS' : 'FAIL (' + (child.signal || (child.status ?? 'launch error')) + ')';
  results.push([label, detail + ' · ' + ((Date.now() - started) / 1000).toFixed(1) + ' s']);
  return ok;
}

try {
  tempRoot = realpathSync(tmpdir());
  output = mkdtempSync(join(tempRoot, 'nutrix-qa-'));
  const tests = readdirSync(join(root, 'tests')).filter(name => name.endsWith('.test.mjs')).sort();
  if (!tests.length) throw new Error('No tests/*.test.mjs found');
  run('Node and Chromium tests', ['--test', '--test-concurrency=2', ...tests.map(name => join('tests', name))]);
  run('Mobile touch scrolling', ['scripts/check-mobile-scroll.mjs']);
  run('Week rollover in foreground', ['scripts/check-menu-rollover.mjs', '--stay-foreground']);
  const built = run('Fresh production build', ['node_modules/vite/bin/vite.js', 'build', '--outDir', output, '--emptyOutDir=false']);
  run('Production bundle budget', ['scripts/check-bundle-budget.mjs', output], built);
  run('Offline production startup', ['scripts/check-offline.mjs', output], built);
  run('Familiar menu thresholds', ['scripts/measure-familiar-meals.mjs', '--check-familiar-80']);
} catch (error) {
  console.error(error.message);
  results.push(['QA runner', 'FAIL']);
} finally {
  // Delete only this invocation's newly created temp directory, never dist or a user path.
  try {
    if (output) {
      const resolved = realpathSync(output);
      if (dirname(resolved) !== tempRoot || basename(resolved) !== basename(output)
          || !basename(resolved).startsWith('nutrix-qa-')) throw new Error('Unexpected QA temporary directory');
      rmSync(resolved, { recursive: true, force: true, maxRetries: 2 });
    }
  } catch (error) {
    console.error(error.message);
    results.push(['Temporary build cleanup', 'FAIL']);
  }
}
console.log('\n=== NutriX QA summary ===');
for (const [name, status] of results) console.log(status + ' | ' + name);
const passed = results.filter(([, status]) => status.startsWith('PASS')).length;
console.log(passed + '/' + results.length + ' checks passed.');
process.exitCode = passed === results.length ? 0 : 1;
