import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { calculateReviewedRecipe, indexIngredientNames, resolveIngredientName } from '../src/nutrition-data.js';
const composition = {state:'сырой', basis:'per_100g', kcal:200, protein:10, fat:0, carbs:30, source:{name:'Test',recordId:'a',version:'1',date:'2026-01-01',method:'analysis',license:'test'}};
const ingredient = {id:'a',name:'Продукт',aliases:['пища'],verification:'reviewed',composition};
test('reviewed input is scaled without inventing zero or cooking conversions',()=>{
  const map=new Map([['a',ingredient]]);
  const recipe={ingredients:[{ingredientId:'a',quantity:50,unit:'g',state:'сырой'}]};
  assert.deepEqual(calculateReviewedRecipe(recipe,map).nutrition,{kcal:100,protein:5,fat:0,carbs:15});
  assert.equal(calculateReviewedRecipe({ingredients:[{...recipe.ingredients[0],state:'варёный'}]},map).nutrition,null);
  assert.equal(calculateReviewedRecipe({ingredients:[{...recipe.ingredients[0],unit:'ml'}]},map).nutrition,null);
  assert.equal(calculateReviewedRecipe(recipe,new Map([['a',{...ingredient,composition:{...composition,fat:null}}]])).nutrition,null);
  assert.equal(calculateReviewedRecipe(recipe,new Map([['a',{...ingredient,verification:'unverified'}]])).nutrition,null);
  assert.equal(calculateReviewedRecipe({ingredients:[...recipe.ingredients,{ingredientId:'missing',quantity:1,unit:'g',state:'сырой'}]},map).nutrition,null);
});
test('aliases do not silently resolve ambiguity',()=>{
  const index=indexIngredientNames([ingredient,{id:'b',name:'Другой',aliases:['пища']}]);
  assert.equal(resolveIngredientName(index,'ПРОДУКТ'),'a');
  assert.equal(resolveIngredientName(index,'пища'),null);
});
test('all legacy recipes are linked without invented provenance',()=>{
 const i=JSON.parse(readFileSync(new URL('../data/nutrition/legacy-ingredients.json',import.meta.url)));
 const r=JSON.parse(readFileSync(new URL('../data/nutrition/legacy-recipe-links.json',import.meta.url)));
 const db=JSON.parse(readFileSync(new URL('../public/nutrix_db_lite_5500.json',import.meta.url)));
 const ids=new Set(i.ingredients.map(x=>x.id));
 assert.equal(ids.size,i.ingredients.length); assert.equal(r.recipes.length,db.r.length);
 assert.ok(i.ingredients.every(x=>x.verification==='unverified' && x.composition===null && x.provenance===null));
 for(const recipe of r.recipes) for(const item of recipe.ingredients) assert.ok(ids.has(item.ingredientId) && item.quantity>0 && item.state && item.unit==='g');
});

test('Open Food Facts keeps true zeros, refuses absent or invalid nutrients and does not rebalance labels', async () => {
  globalThis.window ||= {};
  const {readOpenFoodFactsNutrition, scaleLabelNutrition} = await import('../src/storage.js');
  const n={'energy-kcal_100g':300,proteins_100g:0,fat_100g:4,carbohydrates_100g:5};
  assert.deepEqual(scaleLabelNutrition(readOpenFoodFactsNutrition(n),100),{kcal:300,protein:0,fat:4,carbs:5});
  assert.equal(readOpenFoodFactsNutrition({...n, proteins_100g:null}),null);
  assert.equal(readOpenFoodFactsNutrition({...n, fat_100g:-1}),null);
  assert.equal(readOpenFoodFactsNutrition({...n, 'energy-kcal_100g':undefined,'energy-kcal':300}),null);
  assert.equal(scaleLabelNutrition(readOpenFoodFactsNutrition(n),0),null);
});

test('saved custom meals retain explicit zero values', async () => {
  globalThis.window ||= {};
  const {appState} = await import('../src/storage.js');
  const {saveCustomMealToLibrary} = await import('../src/planner.js');
  const before=appState.savedCustomMeals;
  try {appState.savedCustomMeals=[];saveCustomMealToLibrary({title:'Ноль',kcal:0,protein:0,fat:0,carbs:0,weight:100});
    assert.deepEqual([appState.savedCustomMeals[0].kcal,appState.savedCustomMeals[0].protein,appState.savedCustomMeals[0].fat,appState.savedCustomMeals[0].carbs],[0,0,0,0]);
  } finally {appState.savedCustomMeals=before;}
});

test('incompatible fixed meal is preserved and missing candidates never bypass restrictions', async () => {
  globalThis.window ||= {};
  const { optimizeDayMealsForMacros } = await import('../src/planner.js');
  const target={dailyKcal:300,protein:20,fat:8,carbs:30};
  const fixed={id:'fixed',kcal:600,protein:40,fat:10,carbs:60,eaten:true,isCustom:true};
  const before=structuredClone(fixed);
  const slots=[{name:'Обед',slot:'lunch',share:1}];
  assert.deepEqual(optimizeDayMealsForMacros(0,slots,target,[[]],{0:fixed})[0],before);
  assert.deepEqual(fixed,before);
  assert.throws(()=>optimizeDayMealsForMacros(0,slots,target,[[]]),/Нет блюд/);
});

test('recipe scaling refuses missing nutrition rather than inventing values', async () => {
 globalThis.window ||= {};
 const {scaleMasterRecipeToMeal,hasUsableRecipeNutrition}=await import('../src/planner.js');
 const recipe={recipe_id:'r',title_ru:'r',nutrition:{serving_kcal:100,serving_protein_g:0,serving_fat_g:0,serving_carbs_g:0},ingredients:[]};
 assert.equal(hasUsableRecipeNutrition(recipe),true);
 assert.equal(scaleMasterRecipeToMeal(recipe,'Перекус','snack','id',100).fiber,null);
 assert.throws(()=>scaleMasterRecipeToMeal({...recipe,nutrition:{...recipe.nutrition,serving_protein_g:null}},'Перекус','snack','id',100),/отсутствуют данные/);
});
