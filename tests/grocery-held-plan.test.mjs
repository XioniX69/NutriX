import test from 'node:test';
import assert from 'node:assert/strict';
import { getTodayStr } from '../src/math.js';

test('held future meals do not contribute to groceries, budget or family payload', async () => {
    globalThis.window ||= {};
    globalThis.localStorage ||= { getItem: () => null, setItem: () => {} };
    const { appState, store } = await import('../src/storage.js');
    const { familyStore, isHeldPlanMeal, buildMyGroceryContribForWorker } = await import('../src/family.js');
    const { estimateWeeklyMenuBudget, rebuildGroceryList } = await import('../src/planner.js');
    const ingredients = name => [{ name, weight: 140, state: 'сырой', dept: 'Овощи, фрукты и зелень', yieldFactor: 1 }];
    const meal = (id, ingredient, slotKey = 'dinner') => ({ id, recipeId: id, dishTitle: id, slotKey, ingredients: ingredients(ingredient) });
    const held = meal('held', 'Томаты');
    const allowed = meal('allowed', 'Картофель', 'lunch');
    const historical = meal('past', 'Томатная паста');
    const start = new Date(getTodayStr() + 'T12:00:00Z');
    start.setUTCDate(start.getUTCDate() - 1);
    Object.assign(appState, {
        user: { preferencesText: '' }, weekStartDate: start.toISOString().slice(0, 10),
        weekPlan: [{ dayIndex: 0, meals: [historical] }, { dayIndex: 1, meals: [held, allowed] }],
        customGroceries: [{name: 'Томаты вручную', weight: 200}]
    });
    Object.assign(store, { MASTER_RECIPES_DB: [], groceryScope: 'personal', groceryPeriod: 7 });
    familyStore.family = { id: 'fixture', sharedSlots: ['dinner'], myTgId: 1, members: [{ tgId: 2, preferencesText: 'без помидоров' }] };

    assert.equal(isHeldPlanMeal(held), true);
    assert.equal(isHeldPlanMeal(allowed), false);
    rebuildGroceryList();
    const items = Object.values(appState.groceryList).flat().map(row => row.name).sort();
    assert.deepEqual(items, ['Картофель', 'Томаты вручную'].sort());
    assert.equal(appState.weekPlan[0].meals[0], historical);
    assert.deepEqual(buildMyGroceryContribForWorker().map(x => x.n), ['Картофель']);
    const heldBudget = estimateWeeklyMenuBudget();
    appState.weekPlan[1].meals = [allowed];
    assert.deepEqual(estimateWeeklyMenuBudget(), heldBudget);
});
