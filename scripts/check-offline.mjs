import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { preview } from 'vite';
import { launchBrowser } from '../tests/browser.mjs';

const dist = process.argv[2] || 'dist';
const assets = readdirSync(join(dist, 'assets'));
const redesign = assets.some(file => /^preview-.+\.js$/.test(file));
const plannerWorker = assets.find(file => /^planner\.worker-.+\.js$/.test(file));
const pdfRenderer = assets.find(file => /^pdfReports-.+\.js$/.test(file));
const scanner = assets.find(file => /^scanner-.+\.js$/.test(file));
const legalViewer = assets.find(file => /^legalDocument-.+\.js$/.test(file));
const storyRenderer = assets.find(file => /^shareCard-.+\.js$/.test(file));
assert.ok(scanner && legalViewer && storyRenderer, 'Optional tools must have their own lazy chunks');
assert.ok(plannerWorker, 'Production build must include the planner worker');
assert.ok(pdfRenderer, 'Production build must keep the PDF renderer in a lazy chunk');
const server = await preview({
  configFile: false,
  base: '/NutriX/',
  build: { outDir: dist },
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
  if (redesign) {
    assert.ok(await page.locator('html.dt-preview').count(), 'Expected redesign at startup');
    const eager = await page.evaluate(() => performance.getEntriesByType('resource')
      .map(entry => new URL(entry.name).pathname)
      .filter(path => /\/assets\/(screens|smartTools|intake|weekSheet|mealControls|mealEditor)-/.test(path)));
    assert.deepEqual(eager, [], 'Secondary features must not load before the first interaction');
  }
  await context.setOffline(true);
  await page.reload();
  await page.locator('#welcome-view').waitFor();
  const recipes = await page.evaluate(async () => (await fetch('./nutrix_db_lite_5500.json')).json());
  assert.ok(recipes.r?.length > 0, 'Recipe data must be readable offline');
  assert.ok(await page.evaluate(async file => (await fetch('./assets/' + file)).ok, plannerWorker),
    'The production planner worker must be available offline');
  assert.ok(await page.evaluate(async file => (await fetch('./assets/' + file)).ok, pdfRenderer),
    'The lazy PDF renderer must also be available offline');
  assert.ok(await page.evaluate(async file => (await fetch('./assets/' + file)).ok, storyRenderer),
    'The lazy story renderer must be available offline');
  // Exercise the new lazy imports, not just a successful raw fetch.
  await page.evaluate(() => window.openLegalHubModal());
  if (redesign) await page.locator('.dt-search .dt-dept-art').waitFor({state:'attached'});
  await page.locator('#nx-smart-modal a[href="./legal.html#privacy"]').click();
  const legal = page.locator('#nx-legal-dialog[open]');
  await legal.waitFor();
  await legal.frameLocator('iframe').locator('#privacy').waitFor({state:'attached'});
  await legal.locator('button').click();
  await page.evaluate(() => window.closeSmartModal());
  await page.evaluate(() => window.openPhotoFoodScanner());
  await page.locator('#nx-scanner-modal:not(.hidden)').waitFor();
  if (redesign) await page.locator('#nx-scanner-modal .dt-insight').waitFor();
  await page.evaluate(() => window.closeFoodScanner());
  await page.locator('#nx-scanner-modal').waitFor({state:'hidden'});
  await page.evaluate(() => window.openWeekSheet("demo"));
  const demo = page.locator("#nx-meal-editor");
  await demo.getByRole("button",{name:"Заменить обед"}).click();
  assert.match(await demo.innerText(),/останется 50 г/);
  await demo.getByRole("button",{name:"Закрыть"}).click();
  await page.evaluate(() => window.openQuickQuiz());
  await page.locator('#nx-quiz-primary-btn').waitFor();
  console.log('Offline reload, recipes, planner Worker, PDF, story, legal, scanner and onboarding passed under /NutriX/');
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
