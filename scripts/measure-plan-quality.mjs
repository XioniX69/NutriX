import {readFileSync, writeFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
globalThis.window ||= {};
globalThis.localStorage ||= {getItem:()=>null,setItem:()=>{}};
const {appState,store,parseLiteMasterJson,getDayNutritionStats}=await import('../src/storage.js');
const {calculateTargets,recipeMatchesUserConstraints}=await import('../src/math.js');
const {generateWeeklyPlanOptimized,optimizeDayMealsForMacros}=await import('../src/planner.js');
store.MASTER_RECIPES_DB=parseLiteMasterJson(JSON.parse(readFileSync('public/nutrix_db_lite_5500.json')));
store.proStatus={isPro:false};
const common={preferencesText:'',sportTypes:['none']};
const scenarios=[
  {id:'maintain-female',gender:'female',age:30,height:170,weight:65,goal:'maintain',activityScore:4,mealsCount:4},
  {id:'exclude-fish',gender:'male',age:35,height:180,weight:80,goal:'maintain',activityScore:5,mealsCount:3,preferencesText:'рыба'},
  {id:'vegan',gender:'female',age:25,height:165,weight:60,goal:'healthy',activityScore:3,mealsCount:5,isVegan:true},
  {id:'larger-target',gender:'male',age:25,height:190,weight:105,goal:'gain',activityScore:7,mealsCount:5}
];
const results=[];
for (const c of scenarios) {
 const user={...common,...c}; appState.user=user;appState.targets=appState.activeTargets=calculateTargets(user);appState.weekPlan=[];appState.pinnedSlots={};store.variationSeed=0;
 const start=performance.now();
 try {
  generateWeeklyPlanOptimized();
  const durationMs=Math.round(performance.now()-start);
  const days=appState.weekPlan.map((day,i)=>{
    const {goal,planned}=getDayNutritionStats(i);
    const delta=Object.fromEntries(['kcal','protein','fat','carbs'].map(k=>[k,planned[k]-goal[k]]));
    const relativePercent=Object.fromEntries(Object.keys(delta).map(k=>[k,goal[k]>0?Math.round(Math.abs(delta[k])/goal[k]*10000)/100:null]));
    const violations=day.meals.filter(m=>!m.isCustom&&!recipeMatchesUserConstraints(store.MASTER_RECIPES_DB.find(r=>r.recipe_id===m.recipeId),user)).length;
    return {goal,planned,delta,relativePercent,violations};
  });
  results.push({id:c.id,durationMs,days});
 } catch(e) { results.push({id:c.id,error:e.message}); }
}
const impossible={dailyKcal:300,protein:20,fat:8,carbs:30};
const fixed={id:'fixed',kcal:600,protein:40,fat:10,carbs:60,eaten:true,isCustom:true};
const unchanged=JSON.stringify(fixed);
const result=optimizeDayMealsForMacros(0,[{name:'Обед',slot:'lunch',share:1}],impossible,[[]],{0:fixed});
const incompatible={fixedUnchanged:JSON.stringify(fixed)===unchanged && result[0]===fixed,goal:impossible,actual:{kcal:fixed.kcal,protein:fixed.protein,fat:fixed.fat,carbs:fixed.carbs}};
const output={schemaVersion:1,generatedAt:new Date().toISOString(),runtime:process.version,environment:'Node.js sandbox; timing is not a mobile benchmark',recipeDatabase:'nutrix_db_lite_5500 v4-lite; nutrition unverified',seed:0,results,incompatible};
const path=process.argv[2] || 'data/nutrition/plan-quality-baseline.json';
writeFileSync(path,JSON.stringify(output,null,2)+'\n');
console.log(JSON.stringify({file:path,scenarios:results.map(x=>({id:x.id,durationMs:x.durationMs,error:x.error,maxErrorPercent:x.days?Math.max(...x.days.flatMap(d=>Object.values(d.relativePercent).filter(Number.isFinite))):null,violations:x.days?.reduce((n,d)=>n+d.violations,0)})),incompatible},null,2));
if(results.some(x=>x.error || x.days.some(d=>d.violations)) || !incompatible.fixedUnchanged) process.exitCode=1;
