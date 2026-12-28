import test from "node:test";
import assert from "node:assert/strict";

globalThis.window ||= {};
globalThis.localStorage ||= { getItem: () => null, setItem() {} };
const { appState, store, CloudSync } = await import("../src/storage.js");
const { familyStore, buildMyGroceryContribForWorker } = await import("../src/family.js");
const { getWeekStartDateStr, getDateStrForWeekDay, getTodayDayIndex, getTodayStr } = await import("../src/math.js");
const { familyGroceryPrefix, groceryCreditKey } = await import("../src/groceryLedger.js");
const { rebuildGroceryList, getGroceryRangeInfo, getGroceryPurchaseRow, setGroceryPurchase, clearGroceryPurchases, setGroceryDeferred } = await import("../src/planner.js");

const name = "Куриное филе";
function meal(weight, ingredient = name, eaten = false) {
    return { slotKey: "lunch", name: "Обед", ingredients: [{ name: ingredient, weight, state: "сырой" }], eaten };
}
const start = getWeekStartDateStr();
const day = getTodayDayIndex();
function seed({ days = {}, week = start, period = 7 } = {}) {
    Object.assign(appState, { weekStartDate: week, user: null, weekPlan: Array.from({ length: 7 }, (_, i) => ({ dayIndex: i, short: String(i), meals: days[i] || [] })), customGroceries: [], groceryPurchases: {}, groceryDeferrals: {}, groceryInputs: {}, pantryItems: {}, groceryNotes: {}, checkedGroceries: {} });
    Object.assign(store, { groceryScope: "personal", groceryPeriod: period, selectedDayIndex: day });
    Object.assign(familyStore, { family: null, pendingGroceryChecks: [] });
    rebuildGroceryList();
}
function buy(amount, item = name) { assert.equal(setGroceryPurchase(item, amount), true); rebuildGroceryList(); }
function row(item = name) { return getGroceryPurchaseRow(item); }

test("meal/portion changes retain confirmed bought weight, not the previous completion flag", () => {
    seed({ days: { [day]: [meal(300)] } });
    buy(300);
    assert.equal(row().isChecked, true);
    appState.weekPlan[day].meals = [meal(650)];
    rebuildGroceryList();
    assert.equal(row().isChecked, false);
    assert.equal(row().purchase.boughtGrams, 300);
    assert.equal(row().purchase.neededGrams, 350);
    assert.match(row().gramsSub, /куплено 300 г.*не хватает 350 г/);
    buy(650);
    assert.equal(row().isChecked, true);
    assert.equal(row().purchase.neededGrams, 0);
    assert.deepEqual(JSON.parse(CloudSync.packState().nx_m).gp, { "i:куриное филе": 650 });
});

test("quantified pantry and purchase remain separate, unquantified legacy pantry does not silently cover demand", () => {
    seed({ days: { [day]: [meal(500)] } });
    appState.pantryItems[name] = true;
    appState.groceryInputs[name] = { stockGrams: 500, stockWeek: start, packGrams: 500 };
    rebuildGroceryList();
    assert.equal(row().purchase.covered, true);
    appState.weekPlan[day].meals = [meal(1400)];
    rebuildGroceryList();
    assert.equal(row().purchase.neededGrams, 900);
    buy(300);
    assert.equal(row().purchase.neededGrams, 600);
    assert.equal(row().purchase.packCount, 2);
    delete appState.groceryInputs[name].stockGrams;
    rebuildGroceryList();
    assert.equal(row().purchase.neededGrams, 1100);
});

test("purchase range is dated; purchased/deferred rows do not carry into a different week", () => {
    seed({ days: { [day]: [meal(300)] }, period: 3 });
    buy(300);
    setGroceryDeferred(name, true);
    store.selectedDayIndex = 6;
    appState.weekPlan[6].meals = [meal(50)];
    const info = getGroceryRangeInfo();
    assert.equal(info.days.length, 1);
    assert.deepEqual(info.missingDates, [getDateStrForWeekDay(7, start), getDateStrForWeekDay(8, start)]);
    appState.weekStartDate = getDateStrForWeekDay(7, start);
    for (const day of appState.weekPlan) day.meals = [];
    appState.weekPlan[0].meals = [meal(80)];
    store.groceryPeriod = 7;
    rebuildGroceryList();
    assert.equal(row().isChecked, false);
    assert.equal(row().isDeferred, false);
    assert.equal(row().purchase.neededGrams, 80);
    assert.equal(appState.groceryPurchases[`personal:${start}`]["i:куриное филе"], 300);
});

test("safe aliases merge, manual weights are added, distinct cuts and cooked/ready items stay separate", () => {
    seed({ days: { [day]: [meal(300, "Филе куриное"), meal(200, "куриное филЕ"), meal(400, "Курица целая"), meal(100, "Рис (варёный)"), meal(70, "Рис")] } });
    appState.customGroceries = [{ name, weight: 100 }, { name: "Салфетки", weight: 0 }];
    rebuildGroceryList();
    assert.equal(row().weight, 600);
    assert.equal(row().plannedWeight, 500);
    assert.equal(row().manualWeight, 100);
    assert.equal(row("Курица целая").weight, 400);
    assert.equal(row("Рис (варёный)").weight, 100);
    assert.equal(row("Рис").weight, 70);
    buy(true, "Салфетки");
    clearGroceryPurchases();
    rebuildGroceryList();
    assert.equal(row("Салфетки").isChecked, false);
    assert.equal(appState.customGroceries.length, 2);
});

test("family offline overlay is scoped; old-week weights and eaten history do not inflate shared list", () => {
    seed({ days: { [day]: [meal(300), meal(900, name, true)] } });
    familyStore.family = { id: "family-a", myTgId: 1, members: [{ tgId: 1, role: "owner" }, { tgId: 2, groceryContrib: [{ n: name, g: 220, w: start }, { n: name, g: 999, w: getDateStrForWeekDay(-7, start) }] }], groceryChecks: {} };
    store.groceryScope = "family";
    const prefix = familyGroceryPrefix(start, "куриное филе");
    familyStore.pendingGroceryChecks = [{ familyId: "family-a", userId: 1, itemKey: prefix + groceryCreditKey([300, 900, 0]), checked: true }, { familyId: "family-b", userId: 1, itemKey: prefix + "500", checked: true }];
    rebuildGroceryList();
    assert.equal(row().weight, 520);
    assert.equal(row().purchase.neededGrams, 220);
    assert.equal(row().purchase.boughtGrams, 300);
    assert.deepEqual(buildMyGroceryContribForWorker().map(x => [x.n, x.g, x.w]), [[name, 300, start]]);
    assert.equal(clearGroceryPurchases({ onFamilyChange: () => false }), false);
    assert.equal(setGroceryPurchase(name, 520, { onFamilyChange: () => false }), false);
    store.groceryScope = "personal";
    rebuildGroceryList();
    assert.equal(row().purchase.neededGrams, 300);
    assert.ok(getTodayStr() >= start);
});
