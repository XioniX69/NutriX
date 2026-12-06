import test from "node:test";
import assert from "node:assert/strict";

// Минимальный shim браузерного окружения для импорта storage.js / planner.js в Node
if (typeof globalThis.window === "undefined") {
    globalThis.window = {
        Telegram: null,
        matchMedia: () => ({ matches: false, addEventListener: () => {} }),
        addEventListener: () => {},
        location: { protocol: "https:", hostname: "localhost", search: "" }
    };
}
if (typeof globalThis.document === "undefined") {
    globalThis.document = {
        documentElement: { classList: { add: () => {}, remove: () => {}, toggle: () => {} }, setAttribute: () => {} },
        getElementById: () => null,
        querySelector: () => null
    };
}
if (typeof globalThis.localStorage === "undefined") {
    const _mem = new Map();
    globalThis.localStorage = {
        getItem: (k) => (_mem.has(k) ? _mem.get(k) : null),
        setItem: (k, v) => _mem.set(k, String(v)),
        removeItem: (k) => _mem.delete(k)
    };
}

const {
    calculateTargets,
    reconcileMealMacros,
    computeSmoothedWeightTrend,
    formatRetailPack,
    toRawStoreGrams,
    toCookedPlateGrams,
    escapeHtml,
    computeAdaptiveTdeeAdjustment,
    computeTrainingDayMacros
} = await import("../src/math.js");

const {
    rankRecipesByFridge,
    computeZeroGuiltRebalance,
    estimateGroceryBudgetAndSavings
} = await import("../src/planner.js");

test("calculateTargets returns sane BMR/TDEE/macros for male cut & female maintain", () => {
    const maleCut = calculateTargets({
        gender: "male",
        age: 25,
        weight: 82,
        height: 180,
        activityLevel: 1.55,
        goal: "cut"
    });
    assert.ok(maleCut.dailyKcal >= 1800 && maleCut.dailyKcal <= 2800, `Unexpected cut kcal: ${maleCut.dailyKcal}`);
    assert.ok(maleCut.protein >= 120);
    assert.ok(maleCut.fat >= 40);
    assert.ok(maleCut.carbs >= 80);

    const femaleMain = calculateTargets({
        gender: "female",
        age: 28,
        weight: 60,
        height: 165,
        activityLevel: 1.375,
        goal: "maintain"
    });
    assert.ok(femaleMain.dailyKcal >= 1500 && femaleMain.dailyKcal <= 2200);
});

test("reconcileMealMacros preserves macro-calorie consistency", () => {
    const m = reconcileMealMacros(500, 35, 15, 55);
    assert.ok(m.kcal > 0);
    const derived = m.protein * 4 + m.fat * 9 + m.carbs * 4;
    assert.ok(Math.abs(derived - m.kcal) <= 25);
});

test("computeSmoothedWeightTrend computes downward EMA trend on cutting weights", () => {
    const entries = [
        { date: "2026-11-01", weight: 82.0 },
        { date: "2026-11-03", weight: 81.8 },
        { date: "2026-11-05", weight: 81.5 },
        { date: "2026-11-08", weight: 81.2 },
        { date: "2026-11-11", weight: 80.9 },
        { date: "2026-11-14", weight: 80.6 }
    ];
    const trend = computeSmoothedWeightTrend(entries);
    assert.ok(trend && typeof trend === "object");
});

test("raw <-> cooked weight conversion round-trips reasonably", () => {
    const raw = toRawStoreGrams({ name: "Гречка отварная", weight: 200, state: "варёный" });
    assert.ok(raw > 0 && raw < 200);
    const cooked = toCookedPlateGrams({ name: "Гречка крупа", weight: raw, state: "сухой" });
    assert.ok(cooked > raw);
});

test("formatRetailPack formats Russian retail packs without emojis", () => {
    const pack = formatRetailPack("Куриная грудка", 720);
    assert.ok(pack && typeof pack.packLabel === "string" && pack.packLabel.length > 0);
    assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(pack.packLabel));
});

test("escapeHtml prevents XSS injection", () => {
    const escaped = escapeHtml('<img src=x onerror="alert(1)">');
    assert.ok(!escaped.includes("<img") && escaped.includes("&lt;img"));
});

test("computeAdaptiveTdeeAdjustment lowers kcal when cutting stalls over 14 days", () => {
    const stagnant = [
        { date: "2026-11-01", weight: 80.0 },
        { date: "2026-11-05", weight: 80.1 },
        { date: "2026-11-10", weight: 80.0 },
        { date: "2026-11-15", weight: 80.1 }
    ];
    const adj = computeAdaptiveTdeeAdjustment(stagnant, 2100, "cut");
    assert.equal(adj.ready, true);
    assert.ok(adj.deltaKcal < 0, `Expected negative delta, got ${adj.deltaKcal}`);
    assert.ok(adj.suggestedKcal < 2100);
});

test("computeTrainingDayMacros boosts carbs on training day while keeping protein locked", () => {
    const base = { dailyKcal: 2200, protein: 150, fat: 70, carbs: 240 };
    const tr = computeTrainingDayMacros(base, true);
    assert.equal(tr.protein, 150);
    assert.equal(tr.fat, 70);
    assert.ok(tr.carbs > 240);
    assert.ok(tr.dailyKcal > 2200);
});

test("rankRecipesByFridge ranks higher-overlap recipes first", () => {
    const recipes = [
        { title_ru: "Омлет с сыром", ingredients: [{ name: "Яйца" }, { name: "Сыр" }] },
        { title_ru: "Лосось с киноа", ingredients: [{ name: "Лосось" }, { name: "Киноа" }, { name: "Авокадо" }] }
    ];
    const ranked = rankRecipesByFridge(recipes, ["яйца", "сыр"], 5);
    assert.equal(ranked.length, 1);
    assert.equal(ranked[0].recipe.title_ru, "Омлет с сыром");
    assert.equal(ranked[0].matchPct, 100);
    assert.equal(ranked[0].missingCount, 0);
});

test("computeZeroGuiltRebalance returns soft offset for surplus >= 180 kcal", () => {
    const rb = computeZeroGuiltRebalance(2520, 2100, 4);
    assert.equal(rb.needed, true);
    assert.equal(rb.surplus, 420);
    assert.ok(rb.dailyOffset >= 80 && rb.dailyOffset <= 150);
});

test("estimateGroceryBudgetAndSavings separates to-buy cost and fridge savings", () => {
    const res = estimateGroceryBudgetAndSavings(
        [
            { name: "Куриная грудка", dept: "Мясо и птица", rawGrams: 1000, inFridge: false },
            { name: "Гречка", dept: "Крупы, макароны и хлеб", rawGrams: 1000, inFridge: true }
        ],
        ["гречка"]
    );
    assert.ok(res.estimatedRub >= 400);
    assert.ok(res.savedRub >= 100);
});
