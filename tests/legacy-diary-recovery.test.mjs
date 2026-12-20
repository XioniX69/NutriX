import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'vite';
import { launchBrowser } from './browser.mjs';
import { getTodayStr, getWeekStartDateStr } from '../src/math.js';

test('old diary: restore only in standalone browser, preserve Telegram isolation and show a late cloud restore', { timeout: 90000 }, async () => {
    const server = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { host: '127.0.0.1', port: 0, hmr: false, watch: null } });
    await server.listen();
    const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
    const today = getTodayStr();
    const weekStart = getWeekStartDateStr();
    const user = { name: 'QA OLD PROFILE', gender: 'female', age: 30, height: 170, weight: 65, goal: 'maintain', activityScore: 4, mealsCount: 4 };
    const meal = { name: 'Перекус', dishTitle: 'QA OLD FOOD', isCustom: true, isExtra: true, eaten: true, kcal: 100, protein: 5, fat: 4, carbs: 11, rawWeightG: 120, ingredients: [] };
    const oldDiary = JSON.stringify({
        user, weekStartDate: weekStart, updatedAt: 1700000000000, waterLog: { [today]: 0.25 },
        weekPlan: Array.from({ length: 7 }, (_, dayIndex) => ({ dayIndex, meals: [{ ...meal, id: 'old_' + dayIndex }] }))
    });
    let browser;
    async function start({ telegram = false, delayedCloud = false, launchFragment = false, scoped = false } = {}) {
        const ctx = await browser.newContext({ viewport: { width: 375, height: 667 }, serviceWorkers: 'block' });
        const page = await ctx.newPage();
        await page.addInitScript(({ oldDiary, telegram, cloudData, delayedCloud, scoped }) => {
            if (!localStorage.getItem('nutrix_v8_state')) {
                localStorage.setItem('nutrix_v8_state', oldDiary);
                localStorage.setItem('nutrix_seen_welcome', '1');
                if (scoped) {
                    const actual = JSON.parse(oldDiary);
                    actual.user.name = 'CURRENT SCOPED PROFILE';
                    localStorage.setItem('nutrix_v8_state:web', JSON.stringify(actual));
                }
            }
            if (telegram) {
                const noop = () => {};
                window.Telegram = { WebApp: {
                    platform: 'android', initData: 'mock-init-data',
                    initDataUnsafe: { user: { id: 60258, first_name: 'Other' } },
                    colorScheme: 'light', themeParams: {}, ready: noop, expand: noop,
                    BackButton: { show: noop, hide: noop, onClick: noop, offClick: noop },
                    HapticFeedback: { impactOccurred: noop, selectionChanged: noop, notificationOccurred: noop },
                    CloudStorage: {
                        getItems: (keys, callback) => setTimeout(() => callback(null,
                            Object.fromEntries(keys.filter(key => key in cloudData).map(key => [key, cloudData[key]]))
                        ), delayedCloud ? 5200 : 0),
                        setItem: (_k, _v, cb) => cb(null, true)
                    }
                } };
            }
        }, {
            oldDiary, telegram, delayedCloud, scoped,
            cloudData: delayedCloud ? {
                nx_p: JSON.stringify({ v: 10, ts: Date.now(), u: { ...user, name: 'QA CLOUD PROFILE' }, ws: weekStart }),
                nx_w: JSON.stringify(Array.from({ length: 7 }, () => [[1, 'Перекус', 'QA CLOUD FOOD', 100, 5, 4, 11, 1, 0, 1, 120]])),
                nx_m: JSON.stringify({ w: { [today]: 0.75 } })
            } : {}
        });
        await page.route('**/*', route => {
            if (new URL(route.request().url()).origin === origin) return route.continue();
            if (route.request().url().startsWith('https://telegram.org/js/')) return route.fulfill({ contentType: 'application/javascript', body: '' });
            return route.fulfill({ json: { ok: true, isPro: false, family: null, logged: 2 } });
        });
        await page.goto(origin + (launchFragment ? '/#tgWebAppPlatform=android' : ''), { waitUntil: 'domcontentloaded' });
        return { ctx, page };
    }
    try {
        browser = await launchBrowser();
        {
            const { ctx, page } = await start();
            await page.getByRole('button', { name: 'Вернуть дневник' }).click();
            await page.locator('#main-view').waitFor({ state: 'visible' });
            const data = await page.evaluate(() => [localStorage.getItem('nutrix_v8_state'), JSON.parse(localStorage.getItem('nutrix_v8_state:web'))]);
            assert.equal(data[0], oldDiary);
            assert.equal(data[1].user.name, user.name);
            assert.equal(data[1].waterLog[today], 0.25);
            assert.equal(data[1].weekPlan.flatMap(d => d.meals).filter(m => m.dishTitle === 'QA OLD FOOD' && m.eaten).length, 7);
            await ctx.close();
        }
        {
            const { ctx, page } = await start({ scoped: true });
            await page.locator('#main-view').waitFor({ state: 'visible' });
            assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('nutrix_v8_state:web')).user.name), 'CURRENT SCOPED PROFILE');
            assert.equal(await page.locator('#welcome-diary-recovery').isVisible(), false);
            await ctx.close();
        }
        for (const launchFragment of [false, true]) {
            const { ctx, page } = await start({ telegram: !launchFragment, launchFragment });
            await page.locator('#welcome-diary-recovery').waitFor({ state: 'visible' });
            assert.match(await page.locator('#welcome-diary-message').textContent(), /не указан аккаунт Telegram/);
            assert.equal(await page.getByRole('button', { name: 'Вернуть дневник' }).isVisible(), false);
            assert.equal(await page.locator('#main-view').isVisible(), false);
            assert.equal(await page.evaluate(async () => (await import('/src/storage.js')).restoreLegacyBrowserDiary()), false);
            assert.equal(await page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith('nutrix_v8_state:'))), false);
            assert.equal(await page.evaluate(() => localStorage.getItem('nutrix_v8_state')), oldDiary);
            await ctx.close();
        }
        {
            const { ctx, page } = await start({ telegram: true, delayedCloud: true });
            await page.locator('#welcome-diary-recovery').waitFor({ state: 'visible' });
            await page.locator('#main-view:not(.hidden)').waitFor({ state: 'visible', timeout: 25000 });
            const restored = await page.evaluate(() => JSON.parse(localStorage.getItem('nutrix_v8_state:tg:60258')));
            assert.equal(restored.user.name, 'QA CLOUD PROFILE');
            assert.equal(restored.waterLog[today], 0.75);
            assert.equal(restored.weekPlan.flatMap(d => d.meals).filter(m => m.dishTitle === 'QA CLOUD FOOD' && m.eaten).length, 7);
            assert.equal(await page.evaluate(() => localStorage.getItem('nutrix_v8_state')), oldDiary);
            await ctx.close();
        }
    } finally {
        await browser?.close();
        await server.close();
    }
});
