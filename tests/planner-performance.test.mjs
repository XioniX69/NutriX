import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('weekly portions match the source recipe and reach daily energy targets', {timeout:30000}, async () => {
 globalThis.window ||= {};
 globalThis.localStorage ||= {getItem:()=>null,setItem:()=>{}};
 const {appState,store,parseLiteMasterJson,CloudSync,registerStorageHooks}=await import('../src/storage.js');
 const {calculateTargets}=await import('../src/math.js');
 const {generateWeeklyPlanOptimized,scaleMasterRecipeToMeal,rebuildGroceryList,filterMasterRecipesForUser}=await import('../src/planner.js');
 const {withRiceSides}=await import('../src/recipeVariants.js');
 const {USDA_REFERENCE}=await import('../src/usda-reference.js');
 const snapshot = {...appState};
 const oldDb = store.MASTER_RECIPES_DB;
 const oldPro = store.proStatus;
 const oldSeed = store.variationSeed;
 const oldCloudTargets = CloudSync._cloudPlanTargets;
 const oldGroceryPeriod = store.groceryPeriod;
 try {
   store.MASTER_RECIPES_DB=parseLiteMasterJson(JSON.parse(readFileSync(new URL('../public/nutrix_db_lite_5500.json',import.meta.url))));
   store.proStatus={isPro:false};store.variationSeed=0;
   appState.user={gender:'male',age:35,height:180,weight:80,goal:'maintain',activityScore:5,mealsCount:3,sportTypes:['none'],preferencesText:'рыба'};
   assert.equal(withRiceSides(store.MASTER_RECIPES_DB), store.MASTER_RECIPES_DB);
   const withoutRice = filterMasterRecipesForUser('lunch', {...appState.user, preferencesText:'рыба, рис'});
   assert.ok(withoutRice.length > 0);
   assert.ok(withoutRice.every(recipe => !recipe.sideDish));
   appState.targets=appState.activeTargets=calculateTargets(appState.user);appState.weekPlan=[];appState.pinnedSlots={};
   generateWeeklyPlanOptimized();
   const recipes = new Map(store.MASTER_RECIPES_DB.map(r => [r.recipe_id, r]));
   const {getDayNutritionStats} = await import('../src/storage.js');
   const sideWeights = new Map();
   const fields = {kcal:'serving_kcal',protein:'serving_protein_g',fat:'serving_fat_g',carbs:'serving_carbs_g'};
   for (const [i,day] of appState.weekPlan.entries()) {
     assert.equal(day.meals.length, 3);
     const {planned,goal} = getDayNutritionStats(i);
     assert.deepEqual(planned,goal);
     for (const meal of day.meals) {
       const recipe = recipes.get(meal.recipeId);
       for (const [key, field] of Object.entries(fields)) {
         assert.equal(meal[key], Math.round(recipe.nutrition[field] * meal.portionScale));
       }
       if (!recipe.sideDish) continue;
       const {baseRecipeId, fdcId, weightG} = recipe.sideDish;
       const base = recipes.get(baseRecipeId);
       const rice = USDA_REFERENCE.records.find(food => food.fdcId === String(fdcId));
       assert.equal(rice.fdcId, '2512381');
       for (const [key, field] of Object.entries(fields)) {
         assert.ok(Math.abs(recipe.nutrition[field] - (base.nutrition[field] + rice.nutrients[key].value * weightG / 100)) < 1e-8);
       }
       const ingredient = meal.ingredients.at(-1);
       assert.equal(ingredient.state, 'сырой');
       assert.equal(ingredient.weight, Math.round(weightG * meal.portionScale));
       sideWeights.set(ingredient.name, (sideWeights.get(ingredient.name) ?? 0) + ingredient.weight);
     }
   }
   assert.ok(sideWeights.size > 0);
   store.groceryPeriod = 7;
   rebuildGroceryList();
   const groceries = Object.values(appState.groceryList).flat();
   for (const [name, weight] of sideWeights) {
     assert.ok(groceries.find(item => item.name === name)?.weight >= weight);
   }
   registerStorageHooks({scaleMasterRecipeToMeal});
   const packed = CloudSync.packState();
   CloudSync._cloudPlanTargets = JSON.parse(packed.nx_p).pt;
   const restored = CloudSync.hydrateCompactWeek(JSON.parse(packed.nx_w));
   assert.equal(restored.hydrated, true);
   assert.deepEqual(restored.weekPlan.map(day => day.meals.map(meal => meal.ingredients)),
     appState.weekPlan.map(day => day.meals.map(meal => meal.ingredients)));
 } finally {
   Object.assign(appState, snapshot);
   store.MASTER_RECIPES_DB = oldDb;
   store.proStatus = oldPro;
   store.variationSeed = oldSeed;
   CloudSync._cloudPlanTargets = oldCloudTargets;
   store.groceryPeriod = oldGroceryPeriod;
 }
});
