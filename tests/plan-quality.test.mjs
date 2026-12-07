import test from 'node:test';
import assert from 'node:assert/strict';
import { findPlanConflicts } from '../src/plan-conflicts.js';
import { scoreTastePreferences } from '../src/taste.js';
import { recipeMatchesUserConstraints, reconcileMealMacros } from '../src/math.js';

const recipe = (id, title, ingredients, minutes = 30) => ({recipe_id: id, title_ru: title, ingredients: ingredients.map(name => ({name})), total_time_min: minutes});
const chicken = recipe('chicken', 'Курица с рисом', ['Курица', 'Рис'], 20);
const fish = recipe('fish', 'Рыба с картофелем', ['Рыба', 'Картофель'], 45);
const tofu = recipe('tofu', 'Тофу с рисом', ['Тофу', 'Рис']);

test('synthetic preference corpus: ranking, exclusions and time', () => {
  const cases = [
    {user:{favoriteFoods:['курица']}, winner:chicken, other:fish},
    {user:{lessPreferredFoods:['рыба']}, winner:chicken, other:fish},
    {user:{favoriteFoods:['рис']}, winner:chicken, other:fish},
    {user:{preferredCookMinutes:30}, winner:chicken, other:fish}
  ];
  const hits = cases.filter(c => scoreTastePreferences(c.winner,c.user) > scoreTastePreferences(c.other,c.user)).length;
  assert.equal(hits, cases.length, `ranking hits ${hits}/${cases.length}`);
  const exclusions = [
    {user:{preferencesText:'курица'}, blocked:chicken, allowed:fish},
    {user:{preferencesText:'рыба'}, blocked:fish, allowed:chicken},
    {user:{isVegan:true}, blocked:chicken, allowed:tofu}
  ];
  for (const c of exclusions) { assert.equal(recipeMatchesUserConstraints(c.blocked,c.user),false); assert.equal(recipeMatchesUserConstraints(c.allowed,c.user),true); }
  for (const kcal of [150, 400, 800]) {
    const m = reconcileMealMacros(kcal, 25, 15, 40);
    assert.ok(Math.abs(m.protein*4 + m.fat*9 + m.carbs*4 - m.kcal) <= 12);
  }
});

test('flags preserved eaten and incompatible or missing pinned recipes without mutating input', () => {
  const week = [{meals:[{eaten:true,recipeId:'chicken',dishTitle:'Курица'}, {eaten:false,recipeId:'chicken'}, {eaten:true,dishTitle:'Рис',ingredients:[{name:'Рис'}]}]}];
  const pins = { 'Обед':{recipeId:'chicken'}, 'Ужин':{isCustom:true,dishTitle:'Курица с овощами'}, 'Завтрак':{recipeId:'missing'} };
  const before = JSON.stringify([week,pins]);
  assert.deepEqual(findPlanConflicts(week,pins,[chicken,fish],{preferencesText:'курица'}), {eaten:1,pinned:2,unknownPins:1});
  assert.equal(JSON.stringify([week,pins]),before);
});

test('custom pins obey text constraints when building a meal', async () => {
  globalThis.window ||= {};
  const { appState } = await import('../src/storage.js');
  const { buildPinnedMealForSlot } = await import('../src/planner.js');
  const old = appState.user;
  try {
    appState.user = {preferencesText:'курица'};
    assert.equal(buildPinnedMealForSlot({isCustom:true,dishTitle:'Курица'}, 'Обед','lunch','id',400), null);
    assert.ok(buildPinnedMealForSlot({isCustom:true,dishTitle:'Рис'}, 'Обед','lunch','id',400));
  } finally { appState.user = old; }
});
