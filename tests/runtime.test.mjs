import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchWithTimeout } from '../src/network.js';
import { recipeMatchesUserConstraints } from '../src/math.js';

test('network timeout and caller cancellation abort pending fetch', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (_url, { signal }) => new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  try {
    await assert.rejects(fetchWithTimeout('https://example.invalid', {}, 10), { name: 'TimeoutError' });
    const controller = new AbortController();
    const request = fetchWithTimeout('https://example.invalid', { signal: controller.signal });
    controller.abort();
    await assert.rejects(request, { name: 'AbortError' });
  } finally { globalThis.fetch = original; }
});

test('vegan mode is explicit and contradictory labels cannot hide animal ingredients', () => {
  const fakeVegan = { title_ru: 'Блюдо', dietary_tags_ru: ['Веганское'], ingredients: [{ name: 'Куриное филе' }] };
  const vegan = { title_ru: 'Тофу с рисом', dietary_tags_ru: ['Веганское'], ingredients: [{ name: 'Тофу' }] };
  assert.equal(recipeMatchesUserConstraints(fakeVegan, { isVegan: true }), false);
  assert.equal(recipeMatchesUserConstraints(vegan, { isVegan: false, preferencesText: 'не веган' }), false);
  assert.equal(recipeMatchesUserConstraints(vegan, { isVegan: true }), true);
});

test('planner never falls back to a recipe that violates exclusions', async () => {
  globalThis.window = {};
  const { store } = await import('../src/storage.js');
  const { filterMasterRecipesForUser, optimizeDayMealsForMacros } = await import('../src/planner.js');
  const old = store.MASTER_RECIPES_DB;
  try {
    store.MASTER_RECIPES_DB = [{ recipe_id: '1', meal_type: 'Обед', title_ru: 'Курица', ingredients: [{name: 'Курица'}] }];
    assert.deepEqual(filterMasterRecipesForUser('lunch', { isVegan: true }), []);
    assert.throws(() => optimizeDayMealsForMacros(0, [{name:'Обед',slot:'lunch',share:1}], {dailyKcal: 1000}, [[]]), /Нет блюд/);
  } finally { store.MASTER_RECIPES_DB = old; }
});

test('loader hides even if task throws', async () => {
  globalThis.window ||= {};
  const { runWithLoader } = await import('../src/storage.js');
  const classes = new Set(['hidden']);
  const el = { classList: { add: x => classes.add(x), remove: x => classes.delete(x) } };
  globalThis.document = { getElementById: id => id === 'nx-global-loader' ? el : null };
  globalThis.requestAnimationFrame = cb => setTimeout(cb, 0);
  try {
    await assert.rejects(runWithLoader('test', () => { throw new Error('boom'); }), /boom/);
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.ok(classes.has('hidden'));
    assert.ok(!classes.has('is-visible'));
  } finally { delete globalThis.document; delete globalThis.requestAnimationFrame; }
});

test('zero calories and malformed macro inputs remain finite', async () => {
  const { reconcileMealMacros, calculateTargets } = await import('../src/math.js');
  assert.deepEqual(reconcileMealMacros(0, 50, 20, 20), { kcal: 0, protein: 0, fat: 0, carbs: 0 });
  const result = reconcileMealMacros(250, NaN, -3, 20);
  assert.ok(Object.values(result).every(Number.isFinite));
  const target = calculateTargets({ weight: -20, height: Infinity, age: -1 });
  assert.ok(Number.isFinite(target.dailyKcal) && target.dailyKcal > 0);
});

test('taste scores favor matching ingredients, disfavor dislikes and respect exclusions', async () => {
  const { scoreTastePreferences, parseTasteList } = await import('../src/taste.js');
  globalThis.window ||= {};
  const { scoreRecipeForUser, filterMasterRecipesForUser, optimizeDayMealsForMacros } = await import('../src/planner.js');
  const { store } = await import('../src/storage.js');
  const recipe = (id, name, time) => ({ recipe_id: id, meal_type: 'Обед', title_ru: name, total_time_min: time, ingredients: [{ name, amount_g: 100 }], nutrition: { serving_kcal: 400, serving_protein_g: 25, serving_fat_g: 15, serving_carbs_g: 40, serving_weight_g: 300 } });
  const chicken = recipe('chicken', 'Курица', 15), fish = recipe('fish', 'Рыба', 40);
  const user = { favoriteFoods: ['курица'], lessPreferredFoods: ['рыба'], preferredCookMinutes: 30 };
  assert.deepEqual(parseTasteList(' Курица, курица; рыба\nяблоко '), ['курица','рыба','яблоко']);
  assert.ok(scoreTastePreferences(chicken, user) > scoreTastePreferences(fish, user));
  assert.ok(scoreRecipeForUser(chicken, user) > scoreRecipeForUser(fish, user));
  const old = store.MASTER_RECIPES_DB;
  try {
    store.MASTER_RECIPES_DB = [fish, chicken];
    const pool = filterMasterRecipesForUser('lunch', user).sort((a,b) => scoreRecipeForUser(b,user) - scoreRecipeForUser(a,user));
    const result = optimizeDayMealsForMacros(0, [{name:'Обед',slot:'lunch',share:1}], {dailyKcal:400, protein:25, fat:15, carbs:40}, [pool]);
    assert.equal(result[0].recipeId, 'chicken');
    assert.deepEqual(filterMasterRecipesForUser('lunch', {...user, preferencesText:'курица'}).map(r => r.recipe_id), ['fish']);
  } finally { store.MASTER_RECIPES_DB = old; }
});

test('ranking computes each recipe score once and preserves tie order', async () => {
  globalThis.window ||= {};
  const { rankRecipesOnce } = await import('../src/planner.js');
  const items = [{id:'a',score:2},{id:'b',score:5},{id:'c',score:2}];
  let calls = 0;
  const ranked = rankRecipesOnce(items, r => { calls++; return r.score; });
  assert.equal(calls, items.length);
  assert.deepEqual(ranked.map(r => r.id), ['b','a','c']);
});
