import assert from "node:assert/strict";
import { createServer } from "vite";
import { firefox, webkit } from "playwright-core";

const server = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { host: "127.0.0.1", port: 0, watch: null, hmr: false } });
await server.listen();
const base = "http://127.0.0.1:" + server.httpServer.address().port;
const summary = [];
try {
    for (const [name, engine, viewport] of [["Firefox", firefox, { width: 320, height: 568 }], ["WebKit", webkit, { width: 390, height: 844 }]]) {
        let browser;
        try {
            browser = await engine.launch();
            const context = await browser.newContext({ viewport, serviceWorkers: "block", ...(name === "WebKit" ? { isMobile: true, hasTouch: true } : {}) });
            const page = await context.newPage();
            page.setDefaultTimeout(18000);
            const errors = [];
            page.on("pageerror", error => errors.push(error.message));
            await page.route("**/*", route => route.request().url().startsWith(base) ? route.continue() : route.abort());
            await page.goto(base, { waitUntil: "domcontentloaded" });
            const opener = page.locator('#welcome-view button[onclick="openQuickQuiz()"]');
            await opener.waitFor();
            await opener.focus();
            await page.keyboard.press("Enter");
            const quiz = page.locator("#nx-quiz-overlay");
            await quiz.waitFor({ state: "visible" });
            await page.keyboard.press("Tab");
            assert.ok(await quiz.evaluate(el => el.contains(document.activeElement)));
            await page.keyboard.press("Escape");
            await quiz.waitFor({ state: "hidden" });
            assert.ok(await opener.evaluate(el => el === document.activeElement));
            await page.goto(base + "/?demo=1", { waitUntil: "domcontentloaded" });
            await page.locator("#tab-home .dt-settings").waitFor({ state: "visible", timeout: 40000 });
            await page.evaluate(() => { window.dismissNiko?.(); switchTab("meal-settings"); });
            await page.locator("#pref-favorites").waitFor();
            const overflow = await page.evaluate(() => document.scrollingElement.scrollHeight - document.scrollingElement.clientHeight);
            assert.ok(overflow > 100, "menu settings page needs vertical scrolling");
            if (name === "WebKit") {
                // Playwright cannot issue a mouse wheel event to its emulated mobile WebKit.
                await page.evaluate(() => document.scrollingElement.scrollTop = 400);
            } else {
                await page.mouse.move(viewport.width / 2, viewport.height / 2);
                await page.mouse.wheel(0, 400);
            }
            await page.waitForFunction(() => document.scrollingElement.scrollTop > 20, null, { timeout: 5000 });
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
            await page.evaluate(() => { switchTab("nutrition"); switchNutritionSubtab("recipes"); });
            await page.locator("#catalog-search-input").fill("гречка  с");
            const result = page.locator("#recipes-catalog-list button.nx-cat-row").first();
            await result.waitFor({ state: "visible" });
            await result.click();
            const preview = page.getByRole("dialog").filter({ hasText: "Выбрать приём пищи" });
            await preview.waitFor({ state: "visible" });
            await page.keyboard.press("Escape");
            await preview.waitFor({ state: "hidden" });
            await page.evaluate(() => switchNutritionSubtab("groceries"));
            const actions = page.locator(".dt-shop-actions summary");
            await (name === "WebKit" ? actions.tap() : actions.click());
            const input = page.locator("#custom-grocery-input");
            await input.fill("Бумажные салфетки QA");
            await input.press("Enter");
            const row = page.locator("#groceries-container .grocery-row").filter({ hasText: "Бумажные салфетки QA" });
            await row.waitFor({ state: "visible" });
            await page.evaluate(() => { window.qaEvents = []; for (const type of ['touchstart','touchend','pointerdown','pointerup','mousedown','mouseup','click']) document.addEventListener(type, event => window.qaEvents.push([type, event.target?.className, event.target?.tagName]), true); });
            if (name === "WebKit") await row.locator(".custom-checkbox").tap();
            else await row.locator(".custom-checkbox").click();
            try {
                await row.locator('.custom-checkbox[aria-pressed="true"]').waitFor({ state: "visible", timeout: 5000 });
            } catch (error) { throw Error(error.message + ' events=' + JSON.stringify(await page.evaluate(() => window.qaEvents)) + ' errors=' + JSON.stringify(errors)); }
            await page.evaluate(() => { switchTab("home"); openWaterModal(); });
            const water = page.locator("#water-modal");
            const originalWater = Number(await water.locator("#wm-cur-l").innerText());
            const waterAdd = water.locator(".water-glass-btn");
            await (name === "WebKit" ? waterAdd.tap() : waterAdd.click());
            assert.equal(Number(await water.locator("#wm-cur-l").innerText()), originalWater + 0.25);
            const undoWater = water.locator("#wm-undo");
            await (name === "WebKit" ? undoWater.tap() : undoWater.click());
            assert.equal(Number(await water.locator("#wm-cur-l").innerText()), originalWater);
            await page.evaluate(() => { closeModal("water-modal"); switchTab("progress"); openCheckInModal(); });
            const checkin = page.locator("#checkin-modal");
            await checkin.locator("#ci-weight-input").fill("73.5");
            const saveWeight = checkin.locator('[onclick="submitCheckIn()"]');
            await (name === "WebKit" ? saveWeight.tap() : saveWeight.click());
            const lastCheck = await page.evaluate(async () => (await import("/src/storage.js")).appState.checkIns.at(-1)?.weight);
            assert.equal(lastCheck, 73.5);
            assert.deepEqual(errors, []);
            summary.push({ engine: name, viewport, success: true, cases: ["keyboard quiz", name === "WebKit" ? "menu scroll layout (programmatic)" : "menu wheel", "catalog preview", "manual grocery check", "water and undo", "weight check-in"] });
        } catch (error) {
            summary.push({ engine: name, viewport, success: false, error: error.message });
        } finally { await browser?.close(); }
    }
} finally { await server.close(); }
console.log(JSON.stringify(summary, null, 2));
if (summary.some(row => !row.success)) process.exitCode = 1;
