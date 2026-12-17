import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

globalThis.window = {};
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const { appState, store, parseLiteMasterJson, getDayNutritionStats } = await import('../src/storage.js');
const { getTodayDayIndex, calculateTargets, formatDateYmd } = await import('../src/math.js');
const { refreshStoredPlan, generateWeeklyPlanOptimized, computeProAutopilotTargets } = await import('../src/planner.js');

test('restore upgrades fallback and stale free days but preserves recorded meals and PRO targets', () => {
    const today = getTodayDayIndex();
    appState.user = {
        gender: 'female', age: 30, height: 170, weight: 65, goal: 'maintain',
        activityScore: 4, mealsCount: 4, sportTypes: ['fitness'], preferencesText: ''
    };
    appState.targets = appState.activeTargets = calculateTargets(appState.user);
    store.proStatus = { isPro: false };
    generateWeeklyPlanOptimized();
    const day = appState.weekPlan[today];
    assert.equal(day.planTarget.revision, 0);
    assert.equal(refreshStoredPlan(), false);
    const expected = getDayNutritionStats(today).goal;
    day.planTarget = { dailyKcal: 999, protein: 99, fat: 23, carbs: 99 };
    const extra = { id: 'extra', isExtra: true, isOffPlan: true, kcal: 42, name: 'Перекус' };
    day.meals.push(extra);
    const db = new URL('../public/nutrix_db_lite_5500.json', import.meta.url);
    store.MASTER_RECIPES_DB = parseLiteMasterJson(JSON.parse(readFileSync(db)));
    assert.equal(refreshStoredPlan(), true);
    assert.deepEqual(getDayNutritionStats(today).goal, expected);
    assert.deepEqual(getDayNutritionStats(today).planned, expected);
    assert.ok(day.meals.includes(extra));
    assert.equal(refreshStoredPlan(), false);

    const eaten = day.meals[0];
    eaten.eaten = true;
    const saved = structuredClone(eaten);
    day.planTarget.revision = 0;
    appState.activeTargets = { dailyKcal: 1900, protein: 100, fat: 60, carbs: 240 };
    refreshStoredPlan();
    assert.deepEqual(getDayNutritionStats(today).goal, expected);
    assert.deepEqual(day.meals[0], saved);
    eaten.eaten = false;
    day.planTarget.source = 'autopilot';
    day.planTarget.revision = 0;
    refreshStoredPlan();
    assert.deepEqual(getDayNutritionStats(today).goal, expected);
    assert.equal(getDayNutritionStats(today).targetSource, 'autopilot');
});

test('autopilot reads the diary snapshot fields for protein and calories', () => {
    const yesterday = formatDateYmd(new Date(Date.now() - 86400000));
    const target = { dailyKcal: 2000, protein: 100, fat: 60, carbs: 265 };
    const history = { [yesterday]: { goalKcal: 2400, eatenKcal: 2400, targetProtein: 120, p: 120 } };
    const result = computeProAutopilotTargets(target, {}, history, [], true);
    assert.deepEqual(result.targets, target);
});
