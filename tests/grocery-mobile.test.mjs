import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { launchBrowser } from "./browser.mjs";

test("mobile checkout reflects increased recipe weight, household stock and preserved manual rows", { timeout: 90000 }, async () => {
    const server = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { host: "127.0.0.1", port: 0, watch: null, hmr: false } });
    await server.listen();
    const base = `http://127.0.0.1:${server.httpServer.address().port}`;
    let browser;
    try {
        browser = await launchBrowser();
        const ctx = await browser.newContext({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true, serviceWorkers: "block" });
        const page = await ctx.newPage();
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.route("**/*", route => route.request().url().startsWith(base) ? route.continue() : route.abort());
        await page.addInitScript(() => {
            Object.defineProperty(navigator, "clipboard", { value: { writeText(text) { window.copiedGroceryText = text; return Promise.resolve(); } } });
        });
        await page.goto(base + "/?demo=1", { waitUntil: "domcontentloaded" });
        await page.locator("#bottom-nav #nut-sub-groceries").waitFor({ state: "visible", timeout: 45000 });
        await page.evaluate(async () => {
            const { appState, store } = await import("/src/storage.js");
            const { getTodayDayIndex, getWeekStartDateStr } = await import("/src/math.js");
            window.dismissNiko?.();
            const idx = getTodayDayIndex();
            appState.weekStartDate = getWeekStartDateStr();
            store.selectedDayIndex = idx;
            store.groceryPeriod = 1;
            appState.groceryPurchases = {};
            appState.customGroceries = [];
            appState.groceryInputs = {};
            appState.pantryItems = {};
            appState.weekPlan = Array.from({ length: 7 }, (_, i) => ({ dayIndex: i, short: "День " + i, full: "День " + i,
                meals: idx === i ? [{ name: "Контрольное блюдо", slotKey: "lunch", ingredients: [{ name: "Куриное филе", weight: 300, dept: "Мясо и птица" }] }] : []
            }));
            switchTab("nutrition");
            switchNutritionSubtab("groceries");
        });
        const row = page.locator("#groceries-container .grocery-row").filter({ hasText: "Куриное филе" });
        {
            await page.locator("#nut-sub-groceries").tap();
            assert.deepEqual(await page.locator("#bottom-nav .active").evaluateAll(items => items.map(el => el.id)), ["nut-sub-groceries"]);
        }
        await row.locator(".custom-checkbox").tap();
        assert.equal(await row.locator(".custom-checkbox").getAttribute("aria-pressed"), "true");
        await page.evaluate(async () => {
            const { appState, store } = await import("/src/storage.js");
            appState.weekPlan[store.selectedDayIndex].meals[0].ingredients[0].weight = 650;
            switchNutritionSubtab("groceries");
        });
        assert.equal(await row.locator(".custom-checkbox").getAttribute("aria-pressed"), "false");
        assert.match(await row.innerText(), /не хватает 350 г/);
        await row.locator(".dt-more").tap();
        await row.getByRole("button", { name: "Есть дома" }).tap();
        await page.locator("#grocery-stock").fill("150");
        await page.locator("#grocery-save").tap();
        assert.match(await row.innerText(), /не хватает 200 г/);
        await page.locator(".dt-shop-actions summary").tap();
        await page.locator('button[onclick="copyGroceriesToClipboard()"]').tap();
        await page.waitForFunction(() => window.copiedGroceryText?.includes("не хватает 200 г"));
        const input = page.locator("#custom-grocery-input");
        await input.fill("Салфетки");
        await input.press("Enter");
        const manual = page.locator("#groceries-container .grocery-row").filter({ hasText: "Салфетки" });
        await manual.locator(".custom-checkbox").tap();
        await page.locator("#btn-reset-grocery-checks").tap();
        assert.equal(await manual.locator(".custom-checkbox").getAttribute("aria-pressed"), "false");
        await page.locator(".store-launch-cta").tap();
        const storeRow = page.locator("#store-items-list .store-item-row").filter({ hasText: "Куриное филе" });
        assert.ok(await storeRow.isVisible());
        await storeRow.locator(".store-item-title").tap();
        await page.locator(".store-undo-btn").tap();
        assert.ok(await storeRow.isVisible());
        assert.deepEqual(errors, []);
        await ctx.close();
    } finally {
        await browser?.close();
        await server.close();
    }
});
