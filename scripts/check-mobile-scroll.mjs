// Local diagnostic only. No access to real Telegram, Worker, or profile data.
import { createServer } from 'vite';
import { launchBrowser } from '../tests/browser.mjs';

process.env.VITE_NUTRIX_TEST_MODE = 'true';
const probe = process.argv.includes('--probe-body-clip');
const dimensions = [[320, 568], [390, 740]];
const server = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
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
            await context.route("**/*", route =>
                new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
            const x = Math.round(width / 2), y = Math.round(height * 0.69);
            const sendSwipe = async page => {
                const cdp = await context.newCDPSession(page);
                await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
                for (let i = 1; i <= 10; i++) {
                    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - 23 * i }] });
                    await new Promise(resolve => setTimeout(resolve, 25)); // Physical input cadence.
                }
                await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
            };
            const scroll = page => page.evaluate(() => {
                const doc = document.scrollingElement;
                return { top: doc.scrollTop, max: doc.scrollHeight - doc.clientHeight };
            });
            const moved = async (page, from = 0) => {
                try {
                    await page.waitForFunction(top => document.scrollingElement.scrollTop > top + 20, from, { timeout: 1400 });
                    return true;
                } catch (error) {
                    if (error.name !== "TimeoutError") throw error;
                    return false;
                }
            };
            const openScreen = async screen => {
                const page = await context.newPage();
                await page.goto(origin, { waitUntil: "domcontentloaded" });
                await page.locator(".nx-demo-banner").waitFor({ state: "visible", timeout: 30000 });
                if (probe) await page.addStyleTag({ content: "body { overflow-x: clip !important; }" });
                await page.evaluate(name => window.switchTab(name), screen);
                await page.locator("#tab-" + screen).waitFor({ state: "visible" });
                return page;
            };
            const control = await context.newPage();
            await control.setContent('<meta name="viewport" content="width=device-width, initial-scale=1"><body style="min-height:2400px"><p>Control</p></body>');
            await sendSwipe(control);
            if (!(await moved(control))) throw new Error("Touch input could not scroll the plain control page");
            await control.close();

            for (const screen of ["meal-settings", "profile"]) {
                const finger = await openScreen(screen);
                const before = await scroll(finger);
                if (before.max < 150) throw new Error("Expected a page with more than 150 px of overflow: " + screen);
                await sendSwipe(finger);
                const touchPassed = await moved(finger, before.top);
                const touch = (await scroll(finger)).top - before.top;
                await finger.close();

                // A fresh document keeps a physical fling from interfering with the wheel test.
                const mouse = await openScreen(screen);
                const wheelBefore = (await scroll(mouse)).top;
                await mouse.mouse.move(x, y);
                await mouse.mouse.wheel(0, 340);
                const wheelPassed = await moved(mouse, wheelBefore);
                const wheel = (await scroll(mouse)).top - wheelBefore;
                await mouse.close();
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
