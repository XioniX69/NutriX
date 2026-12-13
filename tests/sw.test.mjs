import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

test('service worker prefers fresh scripts and falls back to cache offline', async () => {
  const handlers = {};
  const values = new Map();
  const cache = {
    async match(req) { return values.get(typeof req === 'string' ? req : req.url)?.clone(); },
    async put(req, res) { values.set(typeof req === 'string' ? req : req.url, res.clone()); },
    async addAll() {}
  };
  let offline = false;
  let version = 'old';
  const context = {
    self: { location: { origin: 'https://app.test' }, addEventListener: (name, fn) => { handlers[name] = fn; }, clients: { claim: async () => {} }, skipWaiting() {} },
    caches: { open: async () => cache, match: req => cache.match(req), keys: async () => [], delete: async () => {} },
    fetch: async () => { if (offline) throw new Error('offline'); return new Response(version); },
    URL, Response, Promise, setTimeout
  };
  vm.runInNewContext(await readFile(new URL('../public/sw.js', import.meta.url), 'utf8'), context);
  async function request(path, destination) {
    let response;
    const pending = [];
    const req = { method: 'GET', url: `https://app.test/${path}`, destination, mode: 'same-origin', headers: new Headers() };
    handlers.fetch({ request: req, respondWith: p => { response = p; }, waitUntil: p => pending.push(p) });
    const result = await response;
    await Promise.all(pending);
    return result.text();
  }
  assert.equal(await request('app.js', 'script'), 'old');
  version = 'new';
  assert.equal(await request('app.js', 'script'), 'new');
  offline = true;
  assert.equal(await request('app.js', 'script'), 'new');
});

test('activation preserves caches belonging to other applications', async () => {
  let activate;
  const deleted = [];
  const context = {
    self: { addEventListener(name, fn) { if (name === 'activate') activate = fn; }, clients: { claim() {} } },
    caches: { keys: async () => ['nutrix-shell-old', 'other-app'], delete: async key => deleted.push(key) }
  };
  vm.runInNewContext(await readFile(new URL('../public/sw.js', import.meta.url), 'utf8'), context);
  let pending;
  activate({ waitUntil(value) { pending = value; } });
  await pending;
  assert.deepEqual(deleted, ['nutrix-shell-old']);
});
