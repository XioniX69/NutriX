import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { launchBrowser } from "./browser.mjs";

test("new Telegram launch does not send optional telemetry, and reminders load saved switches", { timeout: 70000 }, async () => {
    const dev = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { host: "127.0.0.1", port: 0, watch: null, hmr: false } });
    await dev.listen();
    const base = "http://127.0.0.1:" + dev.httpServer.address().port;
    let browser;
    try {
        browser = await launchBrowser();
        const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: "block" });
        const page = await ctx.newPage();
        const errors = [], calls = [], writes = [];
        page.on("pageerror", e => errors.push(e.message));
        await page.addInitScript(() => {
            const noop = () => {};
            window.Telegram = { WebApp: { initData: "fixture-only", initDataUnsafe: { user: { id: 81772, first_name: "Fixture" } },
                platform: "web", ready: noop, expand: noop, onEvent: noop, offEvent: noop,
                HapticFeedback: { impactOccurred: noop, selectionChanged: noop, notificationOccurred: noop }
            } };
        });
        await page.route("**/*", route => {
            const req = route.request();
            if (req.url().startsWith(base)) return route.continue();
            const path = new URL(req.url()).pathname;
            calls.push(path);
            if (path.includes("telegram-web-app.js")) return route.fulfill({ body: "", contentType: "application/javascript" });
            if (path === "/user/push-prefs" && req.method() === "GET") {
                return route.fulfill({ json: { prefs: { morningEnabled: false, eveningEnabled: true, sundayEnabled: false, tzOffsetMin: 0 } } });
            }
            if (path === "/user/push-prefs" && req.method() === "POST") writes.push(req.postDataJSON());
            return route.fulfill({ json: { ok: true, isPro: false, family: null } });
        });
        const bootstrap = page.waitForRequest(req => new URL(req.url()).pathname === "/pro/status");
        await page.goto(base, { waitUntil: "domcontentloaded" });
        await bootstrap;
        await page.locator("#welcome-view").waitFor({ state: "visible", timeout: 30000 });
        await page.waitForFunction(() => typeof window.openPushPrefsModal === "function");
        assert.ok(calls.includes("/pro/status"), "bootstrap reached authenticated status lookup");
        assert.equal(calls.includes("/ping"), false);
        await page.evaluate(() => openPushPrefsModal());
        const submit = page.locator("#nx-push-save");
        await page.waitForFunction(() => document.getElementById("nx-push-save")?.disabled === false);
        assert.equal(await page.locator("#nx-push-morning").isChecked(), false);
        assert.equal(await page.locator("#nx-push-evening").isChecked(), true);
        assert.equal(await page.locator("#nx-push-sunday").isChecked(), false);
        await submit.tap();
        await page.locator("#nx-smart-modal").waitFor({ state: "hidden" });
        assert.equal(writes.length, 1);
        assert.deepEqual([writes[0].morningEnabled, writes[0].eveningEnabled, writes[0].sundayEnabled], [false, true, false]);
        assert.deepEqual(errors, []);
        await ctx.close();
    } finally {
        await browser?.close();
        await dev.close();
    }
});
