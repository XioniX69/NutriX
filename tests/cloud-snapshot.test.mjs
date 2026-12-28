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
        if (this.failPublish && key.startsWith("nx_commit_v2_")) return cb("offline");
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
const head = () => JSON.parse([...stash].filter(([k]) => k.startsWith('nx_commit_v2_')).at(-1)[1]);
const parts = () => [...stash.keys()].filter(k => k.startsWith('nx_part_v2_'));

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
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.ok(parts().every(k => !k.includes(previous.id)), "known obsolete revision cleaned up");
    fresh();
    assert.equal(await CloudSync.pull(), true);
    assert.equal(appState.waterLog[getTodayStr()], 0.5);
});

test('incomplete snapshot is not applied to a valid local diary', async () => {
    populate();
    assert.equal(await CloudSync.push(), true);
    stash.delete("nx_part_v2_" + head().id + "_1");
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
        if (key.startsWith("nx_commit_v2_")) {
            // Simulate Telegram storing the manifest before its connection drops.
            stash.set(key, value);
            cb("lost acknowledgement");
        } else previousSetter.call(this, key, value, cb);
    };
    try {
        populate({water: 1});
        assert.equal(await CloudSync.push(), true);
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
        if (key.startsWith('nx_part_v2_') && !pause) {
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

test("two independent writers cannot silently overwrite a newer cloud revision", async () => {
    const data = new Map();
    let release, awaiting = 0;
    const ready = new Promise(resolve => { release = resolve; });
    const concurrentStorage = {
        getKeys: cb => cb(null, [...data.keys()]),
        getItems: (keys,cb) => cb(null,Object.fromEntries(keys.map(k => [k,data.get(k) || ""]))),
        setItem(key,value,cb) {
            if (key.startsWith("nx_commit_v2_")) {
                awaiting++;
                if (awaiting === 2) release();
                ready.then(() => {data.set(key,value);cb(null,true);});
            } else {data.set(key,value);cb(null,true);}
        }
    };
    const {CloudSnapshotConflict,readCloudSnapshot,writeCloudSnapshot} = await import("../src/cloudSnapshot.js");
    const payload = name => ({nx_p:JSON.stringify({u:{name}}),nx_w:"[]",nx_m:"{}"});
    const results = await Promise.allSettled([
        writeCloudSnapshot(concurrentStorage,payload("first"),4000,"empty"),
        writeCloudSnapshot(concurrentStorage,payload("second"),4000,"empty")
    ]);
    assert.ok(results.some(result=>result.status === "rejected" && result.reason instanceof CloudSnapshotConflict));
    assert.equal([...data.keys()].filter(key=>key.startsWith("nx_commit_v2_")).length,2);
    await assert.rejects(readCloudSnapshot(concurrentStorage),error=>error instanceof CloudSnapshotConflict&&error.multiple);
    await assert.rejects(writeCloudSnapshot(concurrentStorage,payload("bad"),4000,"empty"),CloudSnapshotConflict);
});

test("a stale sequential upload is refused before any parts are written", async () => {
    const data = new Map();
    const sdk = {
        getKeys: cb => cb(null,[...data.keys()]),
        getItems: (keys,cb) => cb(null,Object.fromEntries(keys.map(k=>[k,data.get(k)||""]))),
        setItem: (key,value,cb) => {data.set(key,value);cb(null,true);},
        removeItems: (keys,cb) => {keys.forEach(key=>data.delete(key));cb(null,true);}
    };
    const {CloudSnapshotConflict,readCloudSnapshot,writeCloudSnapshot} = await import("../src/cloudSnapshot.js");
    const payload = eaten => ({ nx_p:'{"u":{}}', nx_w:JSON.stringify([{eaten}]), nx_m:"{}" });
    const before = await writeCloudSnapshot(sdk,payload(false),4000,"empty");
    const now = await writeCloudSnapshot(sdk,payload(true),4000,before);
    await new Promise(resolve => setTimeout(resolve, 0));
    const count = data.size;
    await assert.rejects(writeCloudSnapshot(sdk,payload(false),4000,before),CloudSnapshotConflict);
    const current = await readCloudSnapshot(sdk);
    assert.equal(current.revision,now);
    assert.deepEqual(JSON.parse(current.nx_w),[{eaten:true}]);
    assert.equal(data.size,count);
});

test("reads previous v1 chunked snapshots without changing their data", async () => {
    const id = "legacy-v1";
    const snapshot = {nx_p:{u:{name:"v1"}},nx_w:[[]],nx_m:{w:{"2026-01-01":0.25}}};
    const text = JSON.stringify(snapshot);
    const midpoint = Math.floor(text.length/2);
    const data = {
        nx_snapshot_v1: JSON.stringify({v:1,id,count:2}),
        ["nx_part_"+id+"_0"]:text.slice(0,midpoint),
        ["nx_part_"+id+"_1"]:text.slice(midpoint)
    };
    const sdk = {getKeys:cb=>cb(null,Object.keys(data)),getItems:(keys,cb)=>cb(null,Object.fromEntries(keys.map(key=>[key,data[key]||""])))};
    const {readCloudSnapshot}=await import("../src/cloudSnapshot.js");
    const restored=await readCloudSnapshot(sdk);
    assert.equal(restored.revision,"v1:"+id);
    for (const key of ["nx_p","nx_w","nx_m"]) assert.deepEqual(JSON.parse(restored[key]),snapshot[key]);
});

test("cloud round-trip keeps ingredient overrides, revert data, exact portions and meal-prep exceptions", async () => {
    populate({dense:false});
    const ingredient = {
        name:"Рис арборио", weight:203, state:"сырой", yieldFactor:1, dept:"Крупы", alt:"",
        originalSnapshot:{name:"Рис круглозерный",weight:189,dK:20,dP:1,dF:0,dC:4}
    };
    appState.weekPlan[0].mealPrepRelaxedSlots = 1;
    Object.assign(appState.weekPlan[0].meals[0], {kcal:420,ingredients:[ingredient]});
    assert.equal(await CloudSync.push(),true);
    fresh();
    assert.equal(await CloudSync.pull(),true);
    const day = appState.weekPlan[0];
    assert.deepEqual(day.meals[0].ingredients,[ingredient]);
    assert.equal(day.meals[0].portionScale,1.23);
    assert.equal(day.meals[0].kcal,420);
    assert.equal(day.mealPrepRelaxedSlots,1);
});
