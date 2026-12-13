import assert from 'node:assert/strict';
import { preview } from 'vite';
import { launchBrowser } from '../tests/browser.mjs';

const server = await preview({
  configFile: false,
  base: '/NutriX/',
  preview: { host: '127.0.0.1', port: 0 }
});
let browser;
try {
  browser = await launchBrowser();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.on('pageerror', e => console.error(e.message));
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  await page.route('https://**/*', route => route.abort());
  await page.goto(origin + '/NutriX/');
  await page.locator('#welcome-view').waitFor();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await context.setOffline(true);
  await page.reload();
  await page.locator('#welcome-view').waitFor();
  const recipes = await page.evaluate(async () => (await fetch('./nutrix_db_lite_5500.json')).json());
  assert.ok(Object.keys(recipes).length > 0);
  await page.evaluate(() => window.openQuickQuiz());
  await page.locator('#nx-quiz-primary-btn').waitFor();
  console.log('Offline reload, recipes and onboarding passed under /NutriX/');
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
