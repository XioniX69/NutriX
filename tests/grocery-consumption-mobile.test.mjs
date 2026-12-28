import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { launchBrowser } from "./browser.mjs";

test("mobile: cooked purchase stops covering the same quantity on the next day", { timeout: 80000 }, async () => {
    const dev = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { host: "127.0.0.1", port: 0, watch: null, hmr: false } });
    await dev.listen();
    const base = "http://127.0.0.1:" + dev.httpServer.address().port;
    let browser;
    try {
        browser = await launchBrowser();
        const ctx = await browser.newContext({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true, serviceWorkers: "block" });
        const page = await ctx.newPage();
        const errors = [];
        page.on("pageerror", e => errors.push(e.message));
        await page.route("**/*", route => route.request().url().startsWith(base) ? route.continue() : route.abort());
        await page.addInitScript(() => {
            window.testLocalDate = "2026-12-14T12:00:00";
            const RealDate = Date;
            Date = class extends RealDate {
                constructor(...args) { super(...(args.length ? args : [window.testLocalDate])); }
                static now() { return new RealDate(window.testLocalDate).getTime(); }
            };
        });
        await page.goto(base + "/?demo=1", { waitUntil: "domcontentloaded" });
        await page.locator("#tab-home .dt-settings").waitFor({ state: "visible", timeout: 45000 });
        await page.evaluate(async () => {
            const { appState, store } = await import("/src/storage.js");
            Object.assign(appState, { weekStartDate: "2026-12-14", groceryPurchases: {}, groceryInputs: {}, customGroceries: [] });
            Object.assign(store, { selectedDayIndex: 0, groceryPeriod: 1, groceryScope: "personal" });
            appState.weekPlan = Array.from({ length: 7 }, (_, i) => ({ dayIndex: i, full: "День " + i, short: "Д" + i, meals: i < 2 ? [{
                id: "home-" + i, slotKey: "lunch", name: "Обед", dishTitle: "Куриное филе", kcal: 300, protein: 50, fat: 10, carbs: 0,
                ingredients: [{ name: "Куриное филе", weight: 300, state: "сырой", dept: "Мясо и птица" }]
            }] : [] }));
            window.dismissNiko?.();
            switchTab("nutrition");
            switchNutritionSubtab("groceries");
        });
        const row = page.locator("#groceries-container .grocery-row").filter({ hasText: "Куриное филе" });
        await row.locator(".custom-checkbox").tap();
        assert.equal(await row.locator(".custom-checkbox").getAttribute("aria-pressed"), "true");
        await page.evaluate(async () => {
            const { toggleMealEaten } = await import("/src/ui.js");
            switchNutritionSubtab("diary");
            toggleMealEaten("home-0");
            window.testLocalDate = "2026-12-15T12:00:00";
            selectDay(1);
            switchNutritionSubtab("groceries");
        });
        assert.equal(await page.locator("#grocery-range-title").innerText(), "15.12");
        assert.equal(await row.locator(".custom-checkbox").getAttribute("aria-pressed"), "false");
        await row.waitFor({ state: "visible" });
        assert.match(await row.textContent(), /300 г/);
        await page.evaluate(async () => {
            const { appState, store } = await import("/src/storage.js");
            const meal = appState.weekPlan[1].meals[0];
            appState.weekPlan[1].meals.push({ ...meal, id: "alias", ingredients: [{ ...meal.ingredients[0], name: "Филе куриное" }] });
            store.DYNAMIC_SUBS_V4 = [{ source: "Куриное филе", target: "Филе индейки", ratio: 1, dKcal: 0, dP: 0, dF: 0, dC: 0 }];
            switchNutritionSubtab("groceries");
        });
        await row.locator(".dt-more").tap();
        await row.getByRole("button", { name: "Заменить" }).tap();
        const replacement = page.locator("#sub-options-container").getByRole("button", { name: /Филе индейки/ });
        assert.match(await replacement.getAttribute("aria-label"), /блюд: 2/);
        await replacement.tap();
        const names = await page.evaluate(async () => {
            const { appState } = await import("/src/storage.js");
            return appState.weekPlan.slice(0, 2).map(day => day.meals.map(meal => meal.ingredients[0].name));
        });
        assert.deepEqual(names, [["Куриное филе"], ["Филе индейки", "Филе индейки"]]);
        assert.deepEqual(errors, []);
        await ctx.close();
    } finally {
        await browser?.close();
        await dev.close();
    }
});
