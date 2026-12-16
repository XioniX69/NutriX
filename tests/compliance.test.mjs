import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/worker.js';

test('new checkout endpoints fail closed', async () => {
  for (const path of ['/pro/checkout/platega', '/pro/checkout/stars']) {
    const response = await worker.fetch(new Request(`https://example.com${path}`, { method: 'POST' }), {});
    assert.equal(response.status, 503, path);
  }
});

test('bot terms commands offer distinct document and support links', async t => {
  const keyboard = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    keyboard.push(JSON.parse(options.body).reply_markup.inline_keyboard);
    return new Response(null, { status: 200 });
  });
  const env = { TELEGRAM_WEBHOOK_SECRET: 'test-hook', BOT_TOKEN: 'test-token' };
  for (const text of ['/terms', '/start legal']) {
    const response = await worker.fetch(new Request('https://example.com/bot/webhook', {
      method: 'POST',
      headers: { 'X-Telegram-Bot-Api-Secret-Token': 'test-hook' },
      body: JSON.stringify({ message: { text, chat: { id: 100, type: 'private' } } })
    }), env);
    assert.equal(response.status, 200);
  }
  assert.equal(keyboard.length, 2);
  for (const rows of keyboard) {
    assert.deepEqual(rows.map(row => new URL(row[0].url).hash), ['#offer', '#privacy', '#prices', '#support']);
  }
});
