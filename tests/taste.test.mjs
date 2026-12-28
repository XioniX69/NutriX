import test from 'node:test';
import assert from 'node:assert/strict';
import { favoriteMatchCount, getUnresolvedFavoriteFoods, recipeMatchesTasteFood, scoreTastePreferences } from '../src/taste.js';

const recipe = (title_ru, ...names) => ({ title_ru, ingredients: names.map(name => ({ name })), total_time_min: 20 });

test('favorites must match a whole token inside one actual ingredient, never the title', () => {
    const food = recipe('Гречневая каша и рис', 'Ирис', 'Грудка индейки', 'Шампиньоны', 'Лук зелёный');
    assert.equal(recipeMatchesTasteFood(food, 'гречка'), false);
    assert.equal(recipeMatchesTasteFood(food, 'рис'), false);
    assert.equal(recipeMatchesTasteFood(food, 'грудка курицы'), false);
    assert.equal(recipeMatchesTasteFood(food, 'зелёные шампиньоны'), false);
    assert.equal(recipeMatchesTasteFood(food, 'зеленый лук'), true);
});

test('common aliases resolve with ingredient modifiers, and aliases do not double count', () => {
    const food = recipe('Обед', 'Гречка ядрица', 'Грудка куриная', 'Томаты свежие');
    assert.equal(recipeMatchesTasteFood(food, 'помидоры'), true);
    assert.equal(favoriteMatchCount(food, { favoriteFoods: ['томаты', 'помидоры', 'курицы'] }), 2);
    assert.deepEqual(getUnresolvedFavoriteFoods([food], 'курица, кукуруза, рис'), ['кукуруза', 'рис']);
    assert.equal(scoreTastePreferences(food), 0);
    assert.ok(scoreTastePreferences(food, { favoriteFoods: ['курица'] }) > 0);
    assert.ok(scoreTastePreferences(food, { lessPreferredFoods: ['курица'] }) < 0);
});


test('real weekly plan prioritizes actual favorite ingredients without sacrificing familiar share or nutrition', async () => {
    const { readFileSync } = await import('node:fs');
    globalThis.window ||= {};
    globalThis.localStorage ||= { getItem: () => null, setItem: () => {} };
    const { appState, store, parseLiteMasterJson, getDayNutritionStats } = await import('../src/storage.js');
    const { calculateTargets, recipeMatchesUserConstraints } = await import('../src/math.js');
    const { generateWeeklyPlanOptimized } = await import('../src/planner.js');
    const json = path => JSON.parse(readFileSync(new URL(path, import.meta.url)));
    const profiles = json('../data/nutrition/familiar-meals-profiles.json');
    store.MASTER_RECIPES_DB = parseLiteMasterJson(json('../public/nutrix_db_lite_5500.json'));
    store.proStatus = { isPro: false };
    const byId = new Map(store.MASTER_RECIPES_DB.map(recipe => [recipe.recipe_id, recipe]));
    const favoriteFoods = ['курица', 'гречка'];
    const run = active => {
        const user = { preferencesText: '', sportTypes: ['none'], ...profiles.find(p => p.id === 'maintain-female'), ...(active ? { favoriteFoods } : {}) };
        appState.user = user;
        appState.targets = appState.activeTargets = calculateTargets(user);
        appState.weekPlan = [];
        appState.pinnedSlots = {};
        appState.weeklyBudgetRub = 0;
        store.variationSeed = 0;
        generateWeeklyPlanOptimized();
        const meals = appState.weekPlan.flatMap(day => day.meals).map(meal => byId.get(meal.recipeId) || meal);
        assert.equal(meals.length, 28);
        assert.ok(meals.filter(recipe => recipe.is_familiar).length >= Math.ceil(meals.length * 0.8));
        assert.ok(meals.every(recipe => recipeMatchesUserConstraints(recipe, user)));
        for (let i = 0; i < 7; i++) {
            const { goal, planned } = getDayNutritionStats(i);
            for (const key of ['kcal', 'protein', 'fat', 'carbs']) assert.equal(planned[key], goal[key]);
        }
        return meals.filter(recipe => favoriteMatchCount(recipe, { favoriteFoods })).length;
    };
    const baseline = run(false);
    assert.ok(run(true) >= baseline + 2, 'favorite selection should measurably change the plan');
});
