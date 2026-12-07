import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';

test('ES module local dependencies exist and are acyclic', async () => {
  const files = (await readdir('src')).filter(f => f.endsWith('.js'));
  const graph = new Map();
  for (const file of files) {
    const source = await readFile(`src/${file}`, 'utf8');
    const deps = [...source.matchAll(/\b(?:import|export)\s+(?:[^'";]*?\s+from\s+)?['"]\.\/([^'"]+)['"]/g)]
      .map(m => m[1]).filter(f => f.endsWith('.js'));
    for (const dep of deps) assert.ok(files.includes(dep), `${file} imports missing module ${dep}`);
    graph.set(file, deps);
  }
  const visited = new Set(), active = new Set();
  function visit(file) {
    assert.ok(!active.has(file), `circular dependency involving ${file}`);
    if (visited.has(file)) return;
    active.add(file);
    for (const dep of graph.get(file)) visit(dep);
    active.delete(file); visited.add(file);
  }
  for (const file of files) visit(file);
});
