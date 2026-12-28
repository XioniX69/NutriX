import test from "node:test";
import assert from "node:assert/strict";
globalThis.window ||= {};
globalThis.localStorage ||= { getItem: () => null, setItem() {} };
const RealDate = Date;
let calendar = "2026-12-14T12:00:00";
globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [calendar])); }
    static now() { return new RealDate(calendar).getTime(); }
};
const { appState, store, CloudSync } = await import("../src/storage.js");
const { familyStore } = await import("../src/family.js");
const { groceryIdentity, familyGroceryPrefix } = await import("../src/groceryLedger.js");
const { getGroceryPurchaseRow, getGroceryRangeInfo, rebuildGroceryList, setGroceryPurchase } = await import("../src/planner.js");

const week = "2026-12-14", name = "Куриное филе";
const id = groceryIdentity(name).id;
function meal(weight) {
    return { name: "Обед", slotKey: "lunch", ingredients: [{ name, weight, state: "сырой" }] };
}
function seed() {
    calendar = "2026-12-14T12:00:00";
    Object.assign(appState, { weekStartDate: week, user: null, weekPlan: [0, 1, 2].map(dayIndex => ({ dayIndex, short: String(dayIndex), meals: [meal(300)] })),
        groceryPurchases: {}, groceryDeferrals: {}, groceryInputs: {}, pantryItems: {}, customGroceries: [] });
    Object.assign(store, { selectedDayIndex: 0, groceryPeriod: 1, groceryScope: "personal" });
    Object.assign(familyStore, { family: null, pendingGroceryChecks: [] });
    rebuildGroceryList();
}
function row() { return getGroceryPurchaseRow(name); }
function buy(n) { assert.ok(setGroceryPurchase(name, n)); rebuildGroceryList(); }
function moveToTuesday() {
    calendar = "2026-12-15T12:00:00";
    store.selectedDayIndex = 1;
    rebuildGroceryList();
}

test("same purchase cannot cover a different day after cooking; partial balance and undo are exact", () => {
    seed();
    buy(500);
    assert.equal(row().isChecked, true);
    appState.weekPlan[0].meals[0].eaten = true;
    moveToTuesday();
    assert.equal(row().purchase.boughtGrams, 200);
    assert.equal(row().purchase.neededGrams, 100);
    appState.weekPlan[0].meals[0].eaten = false;
    rebuildGroceryList();
    assert.equal(row().purchase.boughtGrams, 500);
    assert.equal(row().purchase.neededGrams, 0);
    appState.weekPlan[0].meals[0].eaten = true;
    rebuildGroceryList();
    buy(300);
    assert.equal(row().purchase.neededGrams, 0);
    assert.deepEqual(JSON.parse(CloudSync.packState().nx_m).gp[`i:${id}`], [300, 300, 0]);
    appState.weekPlan[1].meals[0].eaten = true;
    calendar = "2026-12-16T12:00:00";
    store.selectedDayIndex = 2;
    rebuildGroceryList();
    assert.equal(row().purchase.neededGrams, 300);
});

test("a single purchase of two portions remains valid for a two-day cooking plan", () => {
    seed();
    store.groceryPeriod = 3;
    rebuildGroceryList();
    buy(600);
    appState.weekPlan[0].meals[0].eaten = true;
    moveToTuesday();
    store.groceryPeriod = 1;
    rebuildGroceryList();
    assert.equal(row().purchase.boughtGrams, 300);
    assert.equal(row().purchase.neededGrams, 0);
});

test("recording outside food does not consume pantry; home uses stock before purchased weight", () => {
    seed();
    appState.groceryInputs[name] = { stockGrams: 200, stockWeek: week };
    rebuildGroceryList();
    buy(300);
    appState.weekPlan[0].meals.push({ ...meal(500), eaten: true, isOffPlan: true });
    appState.weekPlan[0].meals[0].eaten = true;
    moveToTuesday();
    assert.equal(row().purchase.stockGrams, 0);
    assert.equal(row().purchase.boughtGrams, 200);
    assert.equal(row().purchase.neededGrams, 100);
    calendar = "2026-12-21T12:00:00";
    appState.weekStartDate = "2026-12-21";
    store.selectedDayIndex = 0;
    appState.weekPlan[0].meals = [meal(300)];
    rebuildGroceryList();
    assert.equal(row().purchase.stockGrams, 0);
    assert.equal(row().purchase.neededGrams, 300);
});

test("family home consumption subtracts from a scoped credit with a check point", () => {
    seed();
    store.groceryScope = "family";
    appState.weekPlan = [{ dayIndex: 0, short: "Пн", meals: [] }];
    const first = familyGroceryPrefix(week, id);
    familyStore.family = { id: "f", myTgId: 1, sharedSlots: ["lunch"], members: [{ tgId: 1 }, { tgId: 2, groceryContrib: [{ n: name, g: 300, u: 300, w: week }] }], groceryChecks: { [first + "500"]: { checked: true } } };
    rebuildGroceryList();
    assert.equal(row().purchase.boughtGrams, 200);
    assert.equal(row().purchase.neededGrams, 100);
    setGroceryPurchase(name, 300);
    rebuildGroceryList();
    assert.equal(row().purchase.neededGrams, 0);
    familyStore.family.members[1].groceryContrib[0].u = 600;
    rebuildGroceryList();
    assert.equal(row().purchase.neededGrams, 300);
});

test("a dated placeholder without meals is not mistaken for a completed plan", () => {
    seed();
    store.groceryPeriod = 3;
    appState.weekPlan[1].meals = [];
    assert.deepEqual(getGroceryRangeInfo().missingDates, ["2026-12-15"]);
});


test("seeded inventory combinations conserve grams across meals and package rounding", () => {
    let seedValue = 42197;
    const rand = max => ((seedValue = (Math.imul(seedValue, 1664525) + 1013904223) >>> 0) % max);
    for (let sample = 0; sample < 64; sample++) {
        seed();
        const stock = rand(501), bought = rand(601), cooked = 10 + rand(520), need = 10 + rand(620);
        appState.weekPlan[0].meals[0].ingredients[0].weight = cooked;
        appState.weekPlan[1].meals[0].ingredients[0].weight = need;
        appState.groceryInputs[name] = { stockGrams: stock, stockWeek: week, packGrams: 150 };
        rebuildGroceryList();
        buy(bought);
        appState.weekPlan[0].meals[0].eaten = true;
        moveToTuesday();
        const { purchase } = row();
        const expectedStock = Math.max(0, stock - cooked);
        const expectedBought = Math.max(0, bought - Math.max(0, cooked - stock));
        const missing = Math.max(0, need - expectedStock - expectedBought);
        assert.equal(purchase.stockGrams, expectedStock, `fixture ${sample}`);
        assert.equal(purchase.boughtGrams, expectedBought, `fixture ${sample}`);
        assert.equal(purchase.neededGrams, missing, `fixture ${sample}`);
        assert.equal(purchase.packCount, Math.ceil(missing / 150), `fixture ${sample}`);
    }
});
