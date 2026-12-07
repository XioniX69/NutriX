import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

test('bounded search caches preserve the pre-optimization recipe and portion choices', {timeout:30000}, async () => {
 globalThis.window ||= {};
 globalThis.localStorage ||= {getItem:()=>null,setItem:()=>{}};
 const {appState,store,parseLiteMasterJson}=await import('../src/storage.js');
 const {calculateTargets}=await import('../src/math.js');
 const {generateWeeklyPlanOptimized}=await import('../src/planner.js');
 const snapshot={...appState}, oldDb=store.MASTER_RECIPES_DB, oldPro=store.proStatus, oldSeed=store.variationSeed;
 try {
   store.MASTER_RECIPES_DB=parseLiteMasterJson(JSON.parse(readFileSync(new URL('../public/nutrix_db_lite_5500.json',import.meta.url))));
   store.proStatus={isPro:false};store.variationSeed=0;
   appState.user={gender:'male',age:35,height:180,weight:80,goal:'maintain',activityScore:5,mealsCount:3,sportTypes:['none'],preferencesText:'рыба'};
   appState.targets=appState.activeTargets=calculateTargets(appState.user);appState.weekPlan=[];appState.pinnedSlots={};
   generateWeeklyPlanOptimized();
   const result=appState.weekPlan.map(d=>d.meals.map(m=>[m.recipeId,m.kcal,m.protein,m.fat,m.carbs]));
   assert.equal(createHash('sha256').update(JSON.stringify(result)).digest('hex'),'26516fc7c31b354a192499602ab1b025bc8f53660acb0dcfd05b5374b840a7e3');
 } finally { Object.assign(appState,snapshot);store.MASTER_RECIPES_DB=oldDb;store.proStatus=oldPro;store.variationSeed=oldSeed; }
});
