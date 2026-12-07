import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/worker.js';

test('new checkout endpoints fail closed', async () => {
  for (const path of ['/pro/checkout/platega', '/pro/checkout/stars']) {
    const response = await worker.fetch(new Request(`https://example.com${path}`, { method: 'POST' }), {});
    assert.equal(response.status, 503, path);
  }
});
