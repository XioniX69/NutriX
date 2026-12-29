import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

globalThis.window ||= {};
const memory = new Map();
globalThis.localStorage = {
    getItem: key => memory.get(key) ?? null,
    setItem: (key, value) => memory.set(key, value)
};
const { appState, store, parseLiteMasterJson, getDayNutritionStats, STORAGE_KEY } = await import('../src/storage.js');
const { generateDailyPlanInBackground } = await import('../src/plannerAsync.js');
const { generateWeeklyPlanOptimized } = await import('../src/planner.js');
const { calculateTargets, recipeMatchesUserConstraints } = await import('../src/math.js');

const baseline = structuredClone(appState);
const db = parseLiteMasterJson(JSON.parse(readFileSync(new URL('../public/nutrix_db_lite_5500.json', import.meta.url))));
const byId = new Map(db.map(r => [r.recipe_id, r]));
const profile = { gender:'female', age:36, height:166, weight:62, goal:'maintain',
    activityScore:4, mealsCount:4, sportTypes:['none'], preferencesText:'без яиц' };

function reset() {
    Object.assign(appState, structuredClone(baseline));
    Object.assign(store, { MASTER_RECIPES_DB:db, variationSeed:0, selectedDayIndex:4, proStatus:{isPro:false} });
    appState.user = {...profile};
    appState.activeTargets = appState.targets = calculateTargets(profile);
    generateWeeklyPlanOptimized();
}

test('daily fallback updates only the requested day, preserving eaten, pinned, and extra entries', { timeout:60000 }, async () => {
    reset();
    const dayIndex = 1;
    const scheduled = appState.weekPlan[dayIndex];
    scheduled.meals[0].eaten = true;
    const pinned = scheduled.meals.find(meal => meal.slotKey === 'dinner');
    appState.pinnedSlots[pinned.name] = { recipeId:pinned.recipeId };
    const manual = scheduled.meals.find(meal => meal.slotKey === 'lunch');
    manual.ingredients[0].originalSnapshot = {...manual.ingredients[0]};
    const edited = structuredClone(manual);
    const extra = {...scheduled.meals[0], id:'qa-extra', eaten:false, isExtra:true};
    scheduled.meals.push(extra);
    scheduled.planTarget.mealPrepRelaxedSlots = 1;

    const recorded = structuredClone(scheduled.meals[0]);
    const neighbors = structuredClone(appState.weekPlan.filter((_, i) => i !== dayIndex));
    assert.equal(await generateDailyPlanInBackground(dayIndex, 1), true);
    const actual = appState.weekPlan[dayIndex];

    assert.deepEqual(actual.meals.find(meal => meal.id === recorded.id), recorded);
    assert.deepEqual(actual.meals.find(meal => meal.id === edited.id), edited);
    assert.equal(actual.meals.find(meal => meal.slotKey === 'dinner').recipeId, pinned.recipeId);
    assert.deepEqual(actual.meals.find(meal => meal.id === 'qa-extra'), extra);
    assert.deepEqual(appState.weekPlan.filter((_, i) => i !== dayIndex), neighbors);
    assert.ok(actual.meals.every(m => recipeMatchesUserConstraints(byId.get(m.recipeId), profile)));
    assert.equal(actual.planTarget.mealPrepRelaxedSlots, undefined);
    assert.equal(getDayNutritionStats(dayIndex).eatenCount, 1);
    assert.equal(store.selectedDayIndex, 4);
    assert.equal(store.variationSeed, 1);
    assert.deepEqual(JSON.parse(memory.get(STORAGE_KEY)).weekPlan[dayIndex], actual);
});

test('a delayed daily worker result cannot overwrite a concurrent diary edit', { timeout:60000 }, async () => {
    reset();
    const OriginalWorker = globalThis.Worker;
    const { familyStore } = await import('../src/family.js');
    const previousFamily = familyStore.family;
    familyStore.family = { id:"sample", sharedExclusions:["лук"], sharedSlots:["dinner"] };
    appState.rebalance = { start:"2026-12-22", end:"2026-12-25", dailyOffset:80 };
    let reply;
    const posted = new Promise(resolve => {
        globalThis.Worker = class {
            postMessage(message) {
                reply = () => this.onmessage({ data:{ plan:{ day:structuredClone(message.inputs.weekPlan[message.dayIndex]) } } });
                resolve(message);
            }
            terminate() {}
        };
    });
    try {
        const work = generateDailyPlanInBackground(1, 1);
        const message = await posted;
        assert.equal(message.dayIndex, 1);
        assert.deepEqual(message.family.sharedExclusions, familyStore.family.sharedExclusions);
        assert.deepEqual(message.inputs.rebalance, appState.rebalance);
        appState.weekPlan[1].meals[0].eaten = true;
        const current = structuredClone(appState.weekPlan);
        reply();
        await assert.rejects(work, /Изменились|изменились/);
        assert.deepEqual(appState.weekPlan, current);
        assert.equal(store.variationSeed, 0);
    } finally {
        globalThis.Worker = OriginalWorker;
        familyStore.family = previousFamily;
    }
});
