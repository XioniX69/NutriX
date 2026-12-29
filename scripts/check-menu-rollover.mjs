import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { launchBrowser } from '../tests/browser.mjs';

// Synthetic browser calendar; no real account, network, or diary is used.
const server = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true },
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
await server.listen();
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
let browser;
try {
    browser = await launchBrowser();
    const context = await browser.newContext({ viewport: { width: 390, height: 844 },
        isMobile: true, hasTouch: true, timezoneId: 'UTC', serviceWorkers: 'block' });
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date('2026-12-20T23:58:00Z'));
    await page.addInitScript(() => {
        const noop = () => {};
        window.Telegram = { WebApp: {
            initData: 'mock-init-data', initDataUnsafe: { user: { id: 98761, first_name: 'QA' } },
            platform: 'android', colorScheme: 'light', themeParams: {},
            ready: noop, expand: noop, onEvent: noop, offEvent: noop,
            HapticFeedback: { impactOccurred: noop, selectionChanged: noop, notificationOccurred: noop },
            BackButton: { show: noop, hide: noop, onClick: noop, offClick: noop },
            CloudStorage: { getItems: (_keys, cb) => cb(null, {}), setItem: (_key, _value, cb) => cb(null, true) }
        } };
    });
    page.on('dialog', async dialog => { console.warn(dialog.message()); await dialog.accept(); });

    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin === origin) return route.continue();
        if (url.hostname === 'telegram.org') return route.fulfill({ contentType: 'application/javascript', body: '' });
        return route.fulfill({ json: { ok: true, isPro: false, family: null, logged: 2 } });
    });
    const tap = selector => page.locator(selector).first().tap();
    const dismissGuide = async () => {
        for (const selector of ['#nx-niko-stage-secondary', '#nx-niko-stage-close', '#nx-niko-coach-close']) {
            if (await page.locator(selector).isVisible()) await tap(selector);
        }
    };
    const switchDiary = async () => {
        await dismissGuide();
        await tap('#nav-nutrition');
        await page.locator('#tab-nutrition:not(.hidden)').waitFor();
        await dismissGuide();
        await tap('#nut-sub-diary');
    };
    const read = () => page.evaluate(async () => {
        const { appState } = await import('/src/storage.js');
        return { weekStart: appState.weekStartDate, eaten: appState.weekPlan.map(d => d.meals.filter(m => m.eaten).map(m => m.dishTitle)),
            logDates: Object.keys(appState.dateLogs || {}) };
    });

    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await tap('#welcome-view button[onclick="openQuickQuiz()"]');
    for (let step = 0; step < 3; step++) await tap('#nx-quiz-primary-btn');
    await page.locator('#nx-c-offer').check();
    await page.locator('#nx-c-pd').check();
    await tap('#nx-quiz-primary-btn');
    await page.locator('#main-view:not(.hidden)').waitFor({ timeout: 65000 });
    await page.locator('#nx-niko-stage-secondary').waitFor({ timeout: 3500 }).catch(() => {});
    await switchDiary();
    await page.locator('#week-strip-container button').nth(6).tap();
    await tap('#meals-container [data-act=eat]');
    const sunday = await read();
    assert.equal(sunday.weekStart, '2026-12-14');
    assert.equal(sunday.eaten[6].length, 1);

    await page.clock.setFixedTime(new Date('2026-12-21T00:03:00Z'));
    // Trigger foreground handling without reloading the app or its local state.
    if (!process.argv.includes("--stay-foreground")) await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await tap('#nav-home');
    await switchDiary();
    const label = await page.locator('#week-strip-container .today').getAttribute('aria-label');
    assert.match(label, /Понедельник, 21/);
    await page.locator('#week-strip-container button').nth(0).tap();
    await tap('#meals-container [data-act=eat]');
    const beforeReload = await read();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#main-view:not(.hidden)').waitFor({ timeout: 30000 });
    const afterReload = await read();
    console.log(JSON.stringify({ sunday, mondayCalendar: label, beforeReload, afterReload }, null, 2));

    assert.equal(beforeReload.weekStart, '2026-12-21', 'UI switched to Monday but the diary still uses the previous week');
    assert.ok(beforeReload.logDates.includes('2026-12-21'), 'the Monday entry must use its real date');
    assert.ok(afterReload.logDates.includes('2026-12-20'), 'Sunday history must remain');
    assert.equal(afterReload.eaten[0].length, 1, 'the new Monday entry must survive a reload');
} finally {
    await browser?.close();
    await server.close();
}
