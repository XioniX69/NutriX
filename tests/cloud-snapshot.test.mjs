import test from 'node:test';
import assert from 'node:assert/strict';

const stash = new Map();
const cloud = {
    failPart: false,
    failPublish: false,
    getItems(keys, cb) { cb(null, Object.fromEntries(keys.map(k => [k, stash.get(k) || ""]))); },
    setItem(key, value, cb) {
        assert.match(key, /^[A-Za-z0-9_-]{1,128}$/);
        assert.ok(Buffer.byteLength(value, 'utf8') <= 4000, "each CloudStorage value is byte-bounded");
        if (this.failPart && key.endsWith("_1")) return cb("offline");
        if (this.failPublish && key === "nx_snapshot_v1") return cb("offline");
        stash.set(key, value);
        cb(null, true);
    },
    removeItems(keys, cb) { keys.forEach(k => stash.delete(k)); cb(null, true); },
    getKeys(cb) { cb(null, [...stash.keys()]); }
};

const local = new Map();
globalThis.localStorage = {
    getItem: key => local.get(key) ?? null,
    setItem: (key, value) => local.set(key,value)
};
globalThis.window = {
    Telegram: { WebApp: { initData: "synthetic", initDataUnsafe: { user: { id: 123 } }, CloudStorage: cloud } }
};

const { appState, store, CloudSync, registerStorageHooks } = await import('../src/storage.js');
const {getTodayStr,getWeekStartDateStr} = await import('../src/math.js');
const sourceRecipe = store.MASTER_RECIPES_DB[0];
registerStorageHooks({
    scaleMasterRecipeToMeal: (recipe, name, slotKey, id, kcal, options) => ({
        recipeId: recipe.recipe_id, name, slotKey, id, kcal, protein: 0, fat: 0, carbs: 0, portionScale: options.savedScale
    })
});

const titles = ["Йогурт натуральный со свежим яблоком", "Бутерброд с сыром, томатами и длинным названием 🥪"];
const recorded = n => ({
    isCustom: true, name: "Перекус", dishTitle: titles[n], kcal: 200, protein: 10, fat: 7, carbs: 23,
    rawWeightG: 95, eaten: true, isExtra: true
});
const plannerMeal = {
    recipeId: sourceRecipe.recipe_id, name: "Завтрак", slotKey: "breakfast", kcal: 400, protein: 20, fat: 16, carbs: 44,
    portionScale: 1.23, eaten: false
};
const originalState = structuredClone(appState);
function populate({ dense = true, water = 0.25 } = {}) {
    const birth = getTodayStr();
    Object.assign(appState, structuredClone(originalState), {
        updatedAt: Date.now(),
        startedAt: birth,
        weekStartDate: getWeekStartDateStr(),
        user: { age: 30, height: 170, weight: 70, favoriteFoods: ["не отправлять"] },
        activeTargets: { kcal: 2000, protein: 100, fat: 70, carbs: 250 },
        weekPlan: Array.from({ length: 7 }, () => ({
            meals: Array.from({length: 5}, () => ({...plannerMeal})).concat(dense ? titles.map((_, n) => recorded(n)) : [])
        })),
        waterLog: { [birth]: water }
    });
    store.cloudSyncStatus = "local";
}
function fresh() {
    Object.assign(appState, structuredClone(originalState));
    CloudSync._pendingCompactWeek = null;
    store.cloudSyncStatus = "local";
}
const names = () => appState.weekPlan.map(d => d.meals.filter(m => m.isCustom).map(m => m.dishTitle));
const head = () => JSON.parse(stash.get('nx_snapshot_v1'));
const parts = () => [...stash.keys()].filter(k => k.startsWith('nx_part_'));

test('legacy backup -> dense new diary -> restore; failed staged or manifest writes keep previous snapshot', async () => {
    populate({dense:false});
    const legacy = CloudSync.packState();
    Object.entries(legacy).forEach(([k, v]) => stash.set(k, v));
    fresh();
    assert.equal(await CloudSync.pull(), true);
    assert.equal(appState.weekPlan.length, 7);
    assert.ok(appState.weekPlan.every(day => day.meals.length === 5));

    populate();
    const notes = Object.fromEntries(Array.from({length: 55}, (_, n) => [
        "Товар " + n, "Покупка " + n + ": проверить состав и выбрать упаковку подходящего размера 🛒"
    ]));
    appState.groceryNotes = notes;
    appState.checkedGroceries = {"Товар 1": true, "Товар 2": false};
    appState.savedCustomMeals = titles.map(title => ({ title, kcal: 200, protein: 10, fat: 7, carbs: 23, weight: 95 }));
    const dense = CloudSync.packState();
    assert.ok(Buffer.byteLength(dense.nx_w, "utf8") > 4000);
    assert.ok(Buffer.byteLength(dense.nx_m, "utf8") > 4000);
    assert.equal(await CloudSync.push(), true);
    assert.equal(store.cloudSyncStatus, 'synced');
    assert.ok(head().count > 1);
    const previous = head();
    assert.equal(parts().length, previous.count);
    assert.equal(stash.get('nx_w'), legacy.nx_w, "legacy keys cannot be partially overwritten");
    fresh();
    assert.equal(await CloudSync.pull(), true);
    assert.deepEqual(names(), Array.from({ length: 7 }, () => titles));
    assert.ok(appState.weekPlan.every(day => day.meals.filter(m => m.eaten).length === 2));
    assert.equal(appState.weekPlan[0].meals[0].portionScale, 1.23);
    assert.equal((appState.user.favoriteFoods || []).length, 0);
    assert.deepEqual(appState.groceryNotes, notes);
    assert.deepEqual(appState.checkedGroceries, {"Товар 1": 1});
    assert.equal(appState.savedCustomMeals.length, titles.length);

    for (const fail of ['failPart', 'failPublish']) {
        populate({ water: 0.5 });
        cloud[fail] = true;
        assert.equal(await CloudSync.push(), false);
        assert.equal(store.cloudSyncStatus, 'error');
        assert.deepEqual(head(), previous);
        cloud[fail] = false;
        fresh();
        assert.equal(await CloudSync.pull(), true);
        assert.deepEqual(names(), Array.from({ length: 7 }, () => titles));
        assert.equal(appState.waterLog[getTodayStr()], 0.25, "stable committed backup was not replaced");
    }

    populate({water: 0.5});
    assert.equal(await CloudSync.push(), true);
    assert.notEqual(head().id, previous.id);
    assert.ok(parts().every(k => !k.includes(previous.id)), "known obsolete revision cleaned up");
    fresh();
    assert.equal(await CloudSync.pull(), true);
    assert.equal(appState.waterLog[getTodayStr()], 0.5);
});

test('incomplete snapshot is not applied to a valid local diary', async () => {
    populate();
    assert.equal(await CloudSync.push(), true);
    stash.delete("nx_part_" + head().id + "_1");
    populate({water:0.75});
    const current = structuredClone(appState);
    assert.equal(await CloudSync.pull(), false);
    assert.equal(store.cloudSyncStatus, "readError");
    assert.deepEqual(appState, current);
    // No new upload is allowed until a cloud read succeeds, as before.
    assert.equal(await CloudSync.push(), false);
});

test('an acknowledgement error does not delete a published backup', async () => {
    const previousSetter = cloud.setItem;
    cloud.setItem = function(key, value, cb) {
        if (key === 'nx_snapshot_v1') {
            // Simulate Telegram storing the manifest before its connection drops.
            stash.set(key, value);
            cb("lost acknowledgement");
        } else previousSetter.call(this, key, value, cb);
    };
    try {
        populate({water: 1});
        assert.equal(await CloudSync.push(), false);
    } finally {
        cloud.setItem = previousSetter;
    }
    fresh();
    assert.equal(await CloudSync.pull(), true);
    assert.equal(appState.waterLog[getTodayStr()], 1);
    assert.deepEqual(names(), Array.from({ length: 7 }, () => titles));
});

test('autosave during an ongoing upload also publishes newest local changes', async () => {
    const previousSetter = cloud.setItem;
    let pause;
    let reachedPart;
    const reached = new Promise(resolve => { reachedPart = resolve; });
    cloud.setItem = function(key, value, cb) {
        if (key.startsWith('nx_part_') && !pause) {
            pause = () => previousSetter.call(this, key, value, cb);
            reachedPart();
        } else previousSetter.call(this, key, value, cb);
    };
    try {
        populate({water: 0.5});
        const first = CloudSync.push();
        await reached;
        appState.waterLog[getTodayStr()] = 1.5;
        const next = CloudSync.push();
        pause();
        assert.equal(await first, true);
        assert.equal(await next, true);
    } finally {
        cloud.setItem = previousSetter;
    }
    fresh();
    assert.equal(await CloudSync.pull(), true);
    assert.equal(appState.waterLog[getTodayStr()], 1.5);
});
