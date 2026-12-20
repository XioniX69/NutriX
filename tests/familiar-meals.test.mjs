import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { build, PATHS } from '../scripts/import-familiar-meals.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const dbText = read(PATHS.db);
const db = JSON.parse(dbText);
const spec = JSON.parse(read(PATHS.spec));
const registry = JSON.parse(read(PATHS.registry));
const ledger = JSON.parse(read(PATHS.ledger));
const profiles = JSON.parse(read('data/nutrition/familiar-meals-profiles.json'));
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const BASE_ROWS = 5630;
const newRows = db.r.slice(BASE_ROWS);
const QUALIA_ROWS = 45;
const refs = new Map([...Object.entries(registry.ingredients), ...spec.newIngredients.map(item => [item.code, item])]);

test('the legacy rows and product dictionary are unchanged, with reviewed step edits', () => {
  assert.equal(sha(db.r.slice(0, BASE_ROWS)), 'fc80cad017a1b6594a9229dd70d6eaeb9a457d2c110d7becaa2d443cb3096a7e');
  assert.equal(sha(db.ings.slice(0, 735)), '151dc97ff1c70864eed7f8d0d46d654e3326cb91e776b9ae285b0a3075447185');
  assert.equal(sha(db.steps.slice(0, 935)), '008338f9150b3f23ccd761a6da0a7238617b1ead62283bb695514deecee9a94f');
  const rest = Object.fromEntries(Object.entries(db).filter(([key]) => !['r', 'ings', 'steps', 'fam'].includes(key)));
  assert.equal(sha(rest), 'af835677988c1b9c1b0f04944e7bc962fc605d8572a8b315059d7c77c5d721e9');
});

test('the database is exactly the reviewed batch applied to the first 5630 rows', () => {
  const result = build({ dbText, spec, registry, ledger });
  assert.equal(result.text, dbText);
  assert.deepEqual(result.check.issues, []);
  assert.ok(result.check.maxDelta <= 0.01);
});

test('the batch holds 100–150 unique dishes with consecutive identifiers', () => {
  assert.ok(newRows.length >= 100 && newRows.length <= 150);
  assert.equal(newRows.length, spec.recipes.length);
  assert.equal(newRows[QUALIA_ROWS - 1][13], 'RU-DAILY-0175');
  const normalize = title => title.toLowerCase().replaceAll('ё', 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const seen = new Set(db.r.slice(0, BASE_ROWS + QUALIA_ROWS).map(row => normalize(row[0])));
  for (const row of newRows.slice(QUALIA_ROWS)) {
    const key = normalize(row[0]);
    assert.ok(!seen.has(key), row[0]);
    seen.add(key);
  }
  assert.deepEqual(newRows.map(row => row[13]), Array.from({ length: newRows.length }, (_, i) => `RU-DAILY-${String(131 + i).padStart(4, '0')}`));
  const titles = db.r.filter(row => row[13].startsWith('RU-DAILY-')).map(row => row[0].trim().toLowerCase());
  assert.equal(new Set(titles).size, titles.length);
  for (const row of newRows) {
    assert.equal(row[6], 35);
    assert.ok([0, 1, 2].includes(row[14]), row[13]);
    assert.ok(row[3] >= 5 && row[3] <= 150, `${row[13]} minutes`);
  }
});

test('legacy ingredient amounts scale without changing cooking instructions', async () => {
  globalThis.window ||= {};
  const { parseLiteMasterJson } = await import('../src/storage.js');
  const { scaleMasterRecipeToMeal } = await import('../src/planner.js');
  const recipes = new Map(parseLiteMasterJson(db).map(recipe => [recipe.recipe_id, recipe]));
  const scale = (id, kcal) => scaleMasterRecipeToMeal(recipes.get(id), 'Завтрак', 'breakfast', 'audit', kcal);
  const weights = meal => meal.ingredients.map(item => item.weight);
  const steps = meal => meal.stepsStructured.map(step => step.instruction).join(' ');
  for (const id of ['RU-RCP-3893', 'RU-RCP-3894', 'RU-RCP-3895', 'RU-RCP-3896']) {
    const base = scale(id, recipes.get(id).nutrition.serving_kcal);
    const large = scale(id, Number(recipes.get(id).nutrition.serving_kcal) * (844 / 361.2));
    assert.deepEqual(weights(base).slice(0, 2), [55, 150]);
    assert.deepEqual(weights(large).slice(0, 2), [129, 350]);
    assert.equal(steps(base), steps(large));
    assert.match(steps(large), /кускус.*10–12 минут.*молоко/iu);
    assert.doesNotMatch(steps(large), /(?:55|150)\s*г(?!\p{L})/iu);
  }
  const cutlets = recipes.get('RU-DAILY-0051');
  const normal = scale(cutlets.recipe_id, cutlets.nutrition.serving_kcal);
  const double = scale(cutlets.recipe_id, Number(cutlets.nutrition.serving_kcal) * 2);
  const milk = meal => meal.ingredients.find(item => /молоко/iu.test(item.name)).weight;
  assert.equal(milk(double), milk(normal) * 2);
  assert.equal(steps(normal), steps(double));
  assert.match(steps(double), /половине молока.*190 °C.*22 минут.*оставшимся тёплым молоком/iu);
  const usedSteps = new Set(db.r.slice(0, BASE_ROWS).flatMap(row => row[11]));
  for (const index of usedSteps) {
    assert.doesNotMatch(db.steps[index], /\d+(?:[.,]\d+)?\s*(?:г|гр|кг|мл|л|шт|штук|ст\.\s*л|ч\.\s*л|стакан\p{L}*|ложк\p{L}*)(?!\p{L})/iu, String(index));
  }
});

test('products repeat across dishes only when the cooking method differs', () => {
  const generic = /^(вода|соль|сахар|перец|масло|подсолнечн|оливков|специи|зелень|петрушка|укроп|чеснок|лук|уксус|лимон|сода|мука)/;
  const names = new Map([...Object.entries(registry.ingredients).map(([code, item]) => [code, item.name]), ...spec.newIngredients.map(item => [item.code, item.name])]);
  const key = codes => [...new Set(codes)].filter(code => !generic.test(names.get(code).toLowerCase().replace(/ё/g, 'е'))).sort().join('|');
  const groups = new Map();
  const add = (id, codes) => groups.set(key(codes), [...(groups.get(key(codes)) || []), id]);
  registry.recipes.forEach(recipe => add(recipe.id, Object.keys(recipe.ingredientGrams)));
  spec.recipes.forEach(recipe => add(recipe.id, recipe.ingredients.map(([code]) => code)));
  // Cottage cheese fritters (0131) are fried, lazy dumplings (0094) are boiled, the sochen (0128) is baked.
  // The planner treats the three as alike, so they never share a day or replace one another.
  // Onion soup with a toast garnish is not a baked sandwich; apple rings in batter are not smetannik.
  assert.deepEqual([...groups.values()].filter(ids => ids.length > 1), [
    ['RU-DAILY-0048', 'RU-DAILY-0266'],
    ['RU-DAILY-0094', 'RU-DAILY-0128', 'RU-DAILY-0131'],
    ['RU-DAILY-0234', 'RU-DAILY-0268']
  ]);
});

test('every dish nutrition equals the sum of the reviewed references', () => {
  for (const recipe of spec.recipes) {
    const row = db.r.find(r => r[13] === recipe.id);
    let mass = 0, kcal = 0, protein = 0, fat = 0, carbs = 0, fiber = 0, fiberKnown = true;
    recipe.ingredients.forEach(([code, grams], i) => {
      const ref = refs.get(code);
      const [idx, storedGrams, state] = row[10][i];
      assert.equal(db.ings[idx][0], ref.name, `${recipe.id} ${code}`);
      assert.equal(storedGrams, grams);
      assert.equal(db.states[state], ref.state);
      mass += grams; kcal += grams * ref.values.kcal / 100; protein += grams * ref.values.protein / 100;
      fat += grams * ref.values.fat / 100; carbs += grams * ref.values.carbs / 100;
      if (ref.values.fiber == null) fiberKnown = false; else fiber += grams * ref.values.fiber / 100;
    });
    const [, yieldG, rowKcal, rowP, rowF, rowC, rowFiber] = row[9];
    assert.equal(yieldG, mass, recipe.id);
    for (const [actual, expected] of [[rowKcal, kcal], [rowP, protein], [rowF, fat], [rowC, carbs]]) assert.ok(Math.abs(actual - expected) < 0.011, recipe.id);
    if (fiberKnown) assert.ok(Math.abs(rowFiber - fiber) < 0.011, recipe.id); else assert.equal(rowFiber, null);
    assert.ok(rowKcal >= 200 && rowKcal <= 700, `${recipe.id} ${rowKcal} kcal`);
  }
});

test('steps hold no portion dependent quantities', () => {
  const quantity = /\d+(?:[.,]\d+)?\s*(?:г|гр|кг|мл|л|шт|штук|ст\.\s*л|ч\.\s*л|стакан\p{L}*|ложк\p{L}*)(?!\p{L})/iu;
  for (const row of newRows) {
    assert.ok(row[11].length >= 3, `${row[13]} has too few steps`);
    for (const index of row[11]) {
      const step = db.steps[index];
      assert.match(step, /^[^:]{3,40}: .{15,}/u, `${row[13]}: ${step}`);
      assert.doesNotMatch(step, quantity, `${row[13]}: ${step}`);
    }
  }
});

test('allergen masks cover every product of the new dishes', () => {
  const bits = [
    [1, /хлеб|мук[аи]|манк|сухар|макарон|вермишел|лапш|хлопь|перловк/iu],
    [2, /молок|сметан|творог|сыр|йогурт|сливк|кефир|масло сливочное/iu],
    [4, /яйц|яичн|майонез/iu],
    [8, /минта|сельд|горбуш|рыб|скумбр|треск|форел|семг|сёмг|тунец|лосос/iu],
    [16, /кревет|кальмар|краб|миди/iu],
    [32, /орех|миндал|фундук|кешью|фисташ/iu]
  ];
  for (const row of newRows) {
    const names = row[10].map(([idx]) => db.ings[idx][0]);
    for (const [bit, pattern] of bits) {
      assert.equal(Boolean(row[8] & bit), names.some(name => pattern.test(name)), `${row[13]} bit ${bit}: ${names.join(', ')}`);
    }
    const meat = names.some(name => /говяд|свин|куриц|(?<!яйца )курин|бедр|печень|минта|сельд|треск|скумбри|кревет|кальмар|горбуш|фарш|вырезк/iu.test(name));
    assert.equal(Boolean(row[7] & 16), !meat, `${row[13]} vegetarian tag`);
  }
});

test('every dish names its sources and every source states its author and date', () => {
  for (const recipe of spec.recipes) {
    assert.ok(recipe.sources.length + recipe.book.length > 0, recipe.id);
    for (const id of recipe.sources) assert.ok(spec.sources[id], `${recipe.id}: ${id}`);
    assert.ok(recipe.notes.length > 10, recipe.id);
  }
  const used = new Set(spec.recipes.flatMap(recipe => recipe.sources));
  for (const id of used) {
    const source = spec.sources[id];
    assert.match(source.url, /^https:\/\//);
    assert.ok(source.title && source.author && source.publisher, id);
    assert.match(source.published, /^\d{4}(?:-\d{2}-\d{2})?$/, id);
  }
  assert.ok(spec.sources['kvzp-1952']);
});

test('each new product has a reviewed nutrition record and a retail check in three chains', () => {
  assert.equal(spec.newIngredients.length, 5);
  for (const item of spec.newIngredients) {
    assert.match(item.url, /^https:\/\/fdc\.nal\.usda\.gov\/food-details\/\d+\/nutrients$/);
    assert.ok(item.values.kcal > 0 && item.values.protein >= 0 && item.values.fat >= 0 && item.values.carbs >= 0, item.code);
    const chains = spec.retailChecks.filter(check => check.ingredient === item.code).map(check => check.chain);
    assert.deepEqual(chains.sort(), ['Магнит', 'Пятёрочка', 'ВкусВилл'].sort(), item.code);
  }
  for (const check of spec.retailChecks.filter(item => item.chain === 'Пятёрочка')) {
    assert.ok(check.url === null ? /не подтверждено/.test(check.result) : /HTTP 403/.test(check.result), check.ingredient);
  }
});

test('the ledger covers every recipe of the first two batches and agrees with the database', () => {
  const daily = db.r.filter(row => row[13].startsWith('RU-DAILY-'));
  assert.deepEqual(ledger.existing.map(entry => entry.id), daily.slice(0, 130).map(row => row[13]));
  assert.deepEqual(ledger.added.map(entry => entry.id), newRows.map(row => row[13]));
  for (const entry of [...ledger.existing, ...ledger.added]) assert.ok(entry.title, entry.id);
  for (const entry of ledger.existing) assert.ok(entry.reason.length > 10 && typeof entry.familiar === 'boolean', entry.id);
  for (const entry of ledger.added) assert.ok(entry.sources.length + entry.bookSections.length > 0, entry.id);
  const familiar = new Set([...ledger.existing.filter(entry => entry.familiar).map(entry => entry.id), ...ledger.added.map(entry => entry.id)]);
  assert.deepEqual(db.fam, [...familiar].sort());
  assert.deepEqual(ledger.summary, {
    existingTotal: 130, existingFamiliar: ledger.existing.filter(e => e.familiar).length,
    existingNotFamiliar: ledger.existing.filter(e => !e.familiar).length, added: newRows.length, familiarTotal: familiar.size
  });
  assert.ok(ledger.rejected.length > 0 && ledger.rejected.every(entry => entry.title && entry.reason));
  assert.ok(ledger.candidates.length > 0 && ledger.candidates.every(entry => entry.title && entry.note));
});

test('reviewed vegan tags exclude animal ingredients and honey', () => {
  const nonVegan = new Set('bv bf tk ck ckc th pl lv cod pol ls tr mk her sh sq tu sa pg tv yg ml ke sm sl gd mo bc ft ei eg nd mn pc hny'.split(' '));
  const reviewed = new Map([...registry.recipes.map(r => [r.id, Object.keys(r.ingredientGrams)]), ...spec.recipes.map(r => [r.id, r.ingredients.map(([code]) => code)])]);
  for (const row of db.r.filter(row => reviewed.has(row[13]))) {
    assert.equal(Boolean(row[7] & 32), !reviewed.get(row[13]).some(code => nonVegan.has(code)), row[13]);
    if (row[7] & 32) assert.equal(row[8] & (2 | 4 | 8 | 16), 0, row[13]);
  }
});

test('the loader marks exactly the dishes of the ledger as familiar', async () => {
  globalThis.window ||= {};
  globalThis.localStorage ||= { getItem: () => null, setItem: () => {} };
  const { parseLiteMasterJson } = await import('../src/storage.js');
  const recipes = parseLiteMasterJson(db);
  const marked = new Set(recipes.filter(recipe => recipe.is_familiar).map(recipe => recipe.recipe_id.replace(/\+rice\d+$/i, '')));
  assert.deepEqual([...marked].sort(), db.fam);
  assert.ok(recipes.filter(recipe => !db.fam.includes(recipe.recipe_id.replace(/\+rice\d+$/i, ''))).every(recipe => recipe.is_familiar === false));
  const withoutList = parseLiteMasterJson({ ...db, fam: undefined });
  assert.ok(withoutList.every(recipe => recipe.is_familiar === false));
});

async function setupPlanner(userExtra = {}, { weeklyBudgetRub = 0 } = {}) {
  globalThis.window ||= {};
  globalThis.localStorage ||= { getItem: () => null, setItem: () => {} };
  const storage = await import('../src/storage.js');
  const math = await import('../src/math.js');
  const planner = await import('../src/planner.js');
  const { appState, store } = storage;
  store.MASTER_RECIPES_DB = storage.parseLiteMasterJson(db);
  store.proStatus = { isPro: false };
  store.variationSeed = 0;
  const user = { preferencesText: '', sportTypes: ['none'], ...profiles.find(p => p.id === 'maintain-female'), ...userExtra };
  appState.user = user;
  appState.targets = appState.activeTargets = math.calculateTargets(user);
  appState.weekPlan = []; appState.pinnedSlots = {}; appState.weeklyBudgetRub = weeklyBudgetRub;
  return { ...storage, ...math, ...planner, user };
}
const baseId = id => String(id || '').replace(/\+rice\d+$/i, '');

test('weekly lunch and dinner share only suitable familiar dishes when opted in', async () => {
  const { user, filterMasterRecipesForUser, recipeMatchesUserConstraints } = await setupPlanner();
  for (const profile of [user, { ...user, isVegan: true }, { ...user, planModes: ['quick'] }]) {
    for (const [slot, mealType, otherMain] of [['lunch', 'Обед', 'Ужин'], ['dinner', 'Ужин', 'Обед']]) {
      const standard = filterMasterRecipesForUser(slot, profile);
      const broadened = filterMasterRecipesForUser(slot, profile, null, { includeFamiliarMain: true });
      const added = broadened.filter(recipe => recipe.meal_type !== mealType);
      assert.ok(standard.every(recipe => recipe.meal_type === mealType));
      assert.ok(added.length, slot);
      for (const recipe of added) {
        assert.equal(recipe.meal_type, otherMain);
        assert.ok(recipe.is_familiar && recipeMatchesUserConstraints(recipe, profile), recipe.title_ru);
        if (profile.planModes?.includes('quick')) assert.ok(recipe.total_time_min <= 20, recipe.title_ru);
      }
    }
  }
});

test('the familiar bonus applies only when the plan modes allow the dish', async () => {
  const { store, user, scoreRecipeWithModeAndOverlap } = await setupPlanner();
  const familiar = store.MASTER_RECIPES_DB.find(recipe => recipe.is_familiar && recipe.price_tier < 2 && recipe.total_time_min > 20);
  const twin = { ...familiar, recipe_id: 'TWIN', is_familiar: false };
  const gap = (who, recipe, copy) => scoreRecipeWithModeAndOverlap(recipe, who, new Set(), new Set()) - scoreRecipeWithModeAndOverlap(copy, who, new Set(), new Set());
  assert.equal(gap(user, familiar, twin), 36);
  const budgetUser = { ...user, planModes: ['budget'] };
  assert.equal(gap(budgetUser, { ...familiar, price_tier: 2 }, { ...twin, price_tier: 2 }), 0);
  assert.equal(gap(budgetUser, familiar, twin), 36);
  assert.equal(gap({ ...user, planModes: ['quick'] }, familiar, twin), 0);
});

test('alike dishes are recognised by name and by composition', async () => {
  const { store, dishesAreAlike } = await setupPlanner();
  const find = title => store.MASTER_RECIPES_DB.find(recipe => recipe.title_ru.startsWith(title));
  const alike = [
    ['Омлет натуральный', 'Омлет с сыром'], ['Сырники из творога', 'Творожная запеканка с манкой'],
    ['Греческий йогурт со сладкой хурмой', 'Термостатный йогурт со сладкой хурмой'], ['Минтай с картофелем', 'Минтай в сухарях']
  ];
  const different = [
    ['Борщ с говядиной', 'Куриный суп с лапшой'], ['Гуляш из говядины', 'Плов с говядиной'],
    ['Минтай с картофелем', 'Куриные бёдра с картофелем'], ['Омлет натуральный', 'Сырники из творога'],
    ['Гороховый суп с картофелем', 'Грибной суп с вермишелью']
  ];
  for (const [a, b] of alike) assert.ok(dishesAreAlike(find(a), find(b)), `${a} / ${b}`);
  for (const [a, b] of different) assert.ok(!dishesAreAlike(find(a), find(b)), `${a} / ${b}`);
  const sameName = find('Борщ с говядиной');
  assert.ok(dishesAreAlike(sameName, { ...sameName, recipe_id: 'OTHER' }));
  assert.ok(!dishesAreAlike({ title_ru: '' }, { title_ru: '' }));
});

test('the weekly plan favours familiar dishes, stays on target and respects exclusions', async () => {
  for (const extra of [{}, { preferencesText: 'яйца, свинина' }, { preferencesText: 'рыба', mealsCount: 3 }]) {
    const { appState, store, user, getDayNutritionStats, generateWeeklyPlanOptimized, recipeMatchesUserConstraints } = await setupPlanner(extra);
    generateWeeklyPlanOptimized();
    const meals = appState.weekPlan.flatMap(day => day.meals);
    const recipes = new Map(store.MASTER_RECIPES_DB.map(recipe => [recipe.recipe_id, recipe]));
    const familiar = meals.filter(meal => recipes.get(meal.recipeId).is_familiar).length;
    assert.ok(familiar / meals.length >= 0.3, `${JSON.stringify(extra)}: ${familiar} of ${meals.length}`);
    for (const [i] of appState.weekPlan.entries()) {
      const { planned, goal } = getDayNutritionStats(i);
      assert.deepEqual(planned, goal, `${JSON.stringify(extra)} day ${i + 1}`);
    }
    for (const meal of meals) assert.ok(recipeMatchesUserConstraints(recipes.get(meal.recipeId), user), meal.dishTitle);
    const titles = meals.map(meal => meal.dishTitle.toLowerCase());
    assert.ok(titles.length - new Set(titles).size <= 3, `${JSON.stringify(extra)} repeats`);
  }
});

test('ordinary and vegan profiles stay separate in the menu and another-dish swap', async () => {
  for (const isVegan of [false, true]) {
    const { appState, store, user, generateWeeklyPlanOptimized, replaceMealWithDifferentDish, recipeMatchesUserConstraints } = await setupPlanner({ isVegan, mealsCount: 5, goal: 'healthy' });
    const recipes = new Map(store.MASTER_RECIPES_DB.map(recipe => [recipe.recipe_id, recipe]));
    const allowed = id => recipeMatchesUserConstraints(recipes.get(id), user);
    if (!isVegan) for (const recipe of recipes.values()) {
      assert.ok(!(recipeMatchesUserConstraints(recipe, user) && recipeMatchesUserConstraints(recipe, { ...user, isVegan: true })), recipe.title_ru);
    }
    for (const id of ['RU-DAILY-0176', 'RU-DAILY-0192']) assert.equal(allowed(id), isVegan, id);
    for (const id of ['RU-DAILY-0131', 'RU-DAILY-0146', 'RU-RCP-0809', 'RU-RCP-4617', 'RU-RCP-0816', 'RU-RCP-0814']) assert.equal(allowed(id), !isVegan, id);
    generateWeeklyPlanOptimized();
    const kitchen = meal => recipes.get(meal.recipeId);
    const check = meal => {
      assert.ok(allowed(meal.recipeId), meal.dishTitle);
      if (!isVegan) assert.ok(!kitchen(meal).dietary_tags_ru.includes('Веганское'), meal.dishTitle);
      else assert.ok(!kitchen(meal).allergens_ru.some(name => /молочный белок|яйца|рыба|морепродукты/iu.test(name)), meal.dishTitle);
    };
    const meals = appState.weekPlan.flatMap(day => day.meals);
    assert.ok(meals.length);
    meals.forEach(check);
    const day = appState.weekPlan[0];
    const used = new Set(meals.map(meal => meal.recipeId));
    for (const original of [...day.meals]) {
      const replacement = replaceMealWithDifferentDish(0, original.id, used);
      assert.ok(replacement, original.dishTitle);
      check(replacement);
    }
  }
});

test('quick swap returns a different dish that fits the user and keeps eaten meals', async () => {
  const { appState, store, user, generateWeeklyPlanOptimized, replaceMealWithDifferentDish, dishesAreAlike, recipeMatchesUserConstraints } = await setupPlanner();
  generateWeeklyPlanOptimized();
  const snapshot = JSON.stringify(appState.weekPlan);
  const recipes = new Map(store.MASTER_RECIPES_DB.map(recipe => [recipe.recipe_id, recipe]));
  let swapped = 0, familiar = 0;
  for (const dayIdx of [0, 3]) {
    for (const original of JSON.parse(snapshot)[dayIdx].meals) {
      appState.weekPlan = JSON.parse(snapshot);
      const used = new Set(appState.weekPlan.flatMap(day => day.meals.map(meal => meal.recipeId)));
      const result = replaceMealWithDifferentDish(dayIdx, original.id, used);
      assert.ok(result, original.dishTitle);
      const before = recipes.get(original.recipeId), after = recipes.get(result.recipeId);
      assert.notEqual(baseId(result.recipeId), baseId(original.recipeId));
      assert.ok(!dishesAreAlike(before, after, false), `${before.title_ru} -> ${after.title_ru}`);
      assert.ok(recipeMatchesUserConstraints(after, user));
      assert.equal(appState.weekPlan[dayIdx].meals.length, JSON.parse(snapshot)[dayIdx].meals.length);
      swapped++;
      if (after.is_familiar) familiar++;
    }
  }
  assert.ok(familiar / swapped >= 0.3, `${familiar} of ${swapped}`);
  appState.weekPlan = JSON.parse(snapshot);
  appState.weekPlan[0].meals[0].eaten = true;
  const eaten = JSON.stringify(appState.weekPlan[0].meals);
  assert.equal(replaceMealWithDifferentDish(0, appState.weekPlan[0].meals[0].id), false);
  assert.equal(JSON.stringify(appState.weekPlan[0].meals), eaten);
});
