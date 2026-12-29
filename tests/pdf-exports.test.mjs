import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createServer } from 'vite';
import { launchBrowser } from './browser.mjs';

test('PRO downloads both real PDFs and defers their module until the first export', { timeout:90000 }, async () => {
  const s = await createServer({ configFile:false, optimizeDeps:{ noDiscovery:true },
    server:{ host:'127.0.0.1', port:0, hmr:false, watch:null }, appType:'spa' });
  await s.listen();
  const base = 'http://127.0.0.1:' + s.httpServer.address().port;
  let browser;
  try {
    browser = await launchBrowser();
    const context = await browser.newContext({ viewport:{ width:390, height:844 }, hasTouch:true,
      isMobile:true, acceptDownloads:true, serviceWorkers:'block' });
    const page = await context.newPage();
    const errors = [];
    let pdfRequests = 0;
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', req => { if (new URL(req.url()).pathname === '/src/pdfReports.js') pdfRequests++; });
    await page.addInitScript(() => {
      const noop = () => {};
      Object.defineProperty(navigator, 'canShare', { configurable:true, value:() => false });
      window.Telegram = { WebApp:{
        initData:'mock', initDataUnsafe:{ user:{ id:7311, first_name:'QA' } },
        platform:'android', colorScheme:'light', themeParams:{}, ready:noop, expand:noop,
        onEvent:noop, offEvent:noop,
        HapticFeedback:{ impactOccurred:noop, selectionChanged:noop, notificationOccurred:noop },
        BackButton:{ show:noop, hide:noop, onClick:noop, offClick:noop },
        CloudStorage:{ getItems:(_keys, cb)=>cb(null, {}), setItem:(_key, _value, cb)=>cb(null, true) }
      }};
    });
    await page.route('**/*', r => {
      const url = new URL(r.request().url());
      if (url.origin === base) return r.continue();
      if (url.hostname === 'telegram.org') return r.fulfill({ contentType:'application/javascript', body:'' });
      return r.fulfill({ json:{ ok:true, isPro:true, family:null, logged:2 } });
    });

    const tap = selector => page.locator(selector).first().tap();
    const dismissCoach = async () => {
      for (const selector of ['#nx-niko-stage-secondary', '#nx-niko-stage-close', '#nx-niko-coach-close']) {
        if (await page.locator(selector).isVisible()) await tap(selector);
      }
    };
    await page.goto(base, { waitUntil:'domcontentloaded' });
    await tap('#welcome-view button[onclick="openQuickQuiz()"]');
    for (let i=0; i<3; i++) await tap('#nx-quiz-primary-btn');
    await page.locator('#nx-c-offer').check();
    await page.locator('#nx-c-pd').check();
    await tap('#nx-quiz-primary-btn');
    await page.locator('#main-view:not(.hidden)').waitFor({ timeout:50000 });
    await page.locator('#nx-niko-stage-secondary').waitFor({ timeout:2500 }).catch(() => {});
    await dismissCoach();
    assert.equal(pdfRequests, 0, 'PDF encoder was loaded before any request');
    await tap('#nav-nutrition');
    await dismissCoach();
    await tap('#nut-sub-groceries');
    await tap('.dt-shop-actions summary');

    const verifyPdf = async (selector, filename) => {
      const [download] = await Promise.all([page.waitForEvent('download'), tap(selector)]);
      assert.equal(download.suggestedFilename(), filename);
      const pdf = await readFile(await download.path());
      const source = pdf.toString('latin1');
      assert.ok(source.startsWith('%PDF-1.4'));
      assert.match(source, /\/Type \/Pages[\s\S]*?\/Count [1-9]\d*/u);
      const xref = Number(source.match(/startxref\n(\d+)\n%%EOF$/u)?.[1]);
      assert.ok(xref > 0);
      assert.equal(pdf.subarray(xref, xref+4).toString('ascii'), 'xref');
    };
    await verifyPdf('#subtab-groceries button[onclick="exportGroceryListPdf()"]', 'nutrix-korzina.pdf');
    assert.equal(pdfRequests, 1);
    await tap('#nav-progress');
    await dismissCoach();
    await tap('#tab-progress details:has(button[onclick="exportProgressPdfReport()"]) > summary');
    await page.evaluate(async () => {
      const {appState} = await import('/src/storage.js');
      const {getTodayStr, getDateStrForWeekDay} = await import('/src/math.js');
      appState.user.goal = 'cut';
      appState.weightHistory = [{date:getDateStrForWeekDay(-31,getTodayStr()),weight:77}];
      appState.checkIns = [{date:getTodayStr(),weight:73}];
      const draw = CanvasRenderingContext2D.prototype.fillText;
      window.reportLabels = [];
      CanvasRenderingContext2D.prototype.fillText = function(label,...args) {
        window.reportLabels.push(String(label));
        return draw.call(this,label,...args);
      };
    });
    await verifyPdf('button[onclick="exportProgressPdfReport()"]', 'nutrix-progress-report.pdf');
    const labels = await page.evaluate(() => window.reportLabels.join(' '));
    assert.match(labels, /Цель: Похудение/);
    assert.match(labels, /минимум 2 замера/);
    assert.doesNotMatch(labels, /77\.0|t\.me\/NutriX/);
    assert.equal(pdfRequests, 1, 'The second export must reuse the already loaded module');
    assert.deepEqual(errors, []);
    await context.close();
  } finally {
    await browser?.close();
    await s.close();
  }
});
