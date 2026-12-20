// Local diagnostic only. No access to real Telegram, Worker, or profile data.
import { createServer } from 'vite';
import { launchBrowser } from '../tests/browser.mjs';

process.env.VITE_NUTRIX_TEST_MODE = 'true';
const probe = process.argv.includes('--probe-body-clip');
const dimensions = [[320, 568], [390, 740]];
const server = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { host: '127.0.0.1', port: 0 },
    appType: 'spa'
});

let browser;
try {
    await server.listen();
    const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
    browser = await launchBrowser();
    const cases = [];
    for (const [width, height] of dimensions) {
        const context = await browser.newContext({
            viewport: { width, height }, isMobile: true, hasTouch: true, serviceWorkers: 'block'
        });
        try {
            const page = await context.newPage();
            await page.route('**/*', route =>
                new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
            const cdp = await context.newCDPSession(page);
            const x = Math.round(width / 2), y = Math.round(height * 0.69);
            const sendSwipe = async () => {
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
                for (let i = 1; i <= 10; i++) {
                    await cdp.send('Input.dispatchTouchEvent', {
                        type: 'touchMove', touchPoints: [{ x, y: y - 23 * i }]
                    });
                    // Cadence of the emulated physical input, not a wait for app state.
                    await new Promise(resolve => setTimeout(resolve, 25));
                }
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            };
            const moved = async () => {
                try {
                    await page.waitForFunction(() => document.scrollingElement.scrollTop > 20, null, { timeout: 900 });
                    return true;
                } catch (error) {
                    if (error.name !== 'TimeoutError') throw error;
                    return false;
                }
            };
            const scroll = () => page.evaluate(() => {
                const doc = document.scrollingElement;
                return { top: doc.scrollTop, max: doc.scrollHeight - doc.clientHeight };
            });
            await page.setContent('<meta name="viewport" content="width=device-width, initial-scale=1"><body style="min-height:2400px"><p>Control</p></body>');
            await sendSwipe();
            if (!(await moved())) throw new Error('Touch input could not scroll the plain control page');
            await page.goto(origin, { waitUntil: 'domcontentloaded' });
            await page.locator('.nx-demo-banner').waitFor({ state: 'visible', timeout: 30000 });
            if (probe) await page.addStyleTag({ content: 'body { overflow-x: clip !important; }' });

            for (const screen of ['meal-settings', 'profile']) {
                // Enter the view directly; this diagnostic measures scrolling, not navigation hit targets.
                await page.evaluate(name => window.switchTab(name), screen);
                await page.locator('#tab-' + screen).waitFor({ state: 'visible' });
                const before = await scroll();
                if (before.max < 150) throw new Error('Expected a page with more than 150 px of overflow: ' + screen);
                await sendSwipe();
                const touchPassed = await moved();
                const touch = (await scroll()).top;
                await page.evaluate(() => window.scrollTo(0, 0));
                await page.waitForFunction(() => document.scrollingElement.scrollTop === 0);
                await page.mouse.move(x, y);
                await page.mouse.wheel(0, 340);
                const wheelPassed = await moved();
                const wheel = (await scroll()).top;
                cases.push({ screen, width, height, max: before.max, touch, wheel, passed: touchPassed && wheelPassed });
            }
        } finally {
            await context.close();
        }
    }
    console.log(JSON.stringify({ probe, cases }, null, 2));
    if (cases.some(c => !c.passed)) process.exitCode = 1;
} finally {
    await browser?.close();
    await server.close();
}
