import test from 'node:test';
import assert from 'node:assert/strict';
import { findPlanConflicts } from '../src/plan-conflicts.js';
import { scoreTastePreferences } from '../src/taste.js';
import { recipeMatchesUserConstraints, reconcileMealMacros } from '../src/math.js';

const recipe = (id, title, ingredients, minutes = 30) => ({recipe_id: id, title_ru: title, ingredients: ingredients.map(name => ({name})), total_time_min: minutes});
const chicken = recipe('chicken', 'Курица с рисом', ['Курица', 'Рис'], 20);
const fish = recipe('fish', 'Рыба с картофелем', ['Рыба', 'Картофель'], 45);
const tofu = recipe('tofu', 'Тофу с рисом', ['Тофу', 'Рис']);

test('milk protein, lactose and plant milk use the individual ingredients', async () => {
  globalThis.window ||= {};
  const {readFileSync} = await import('node:fs');
  const {parseLiteMasterJson} = await import('../src/storage.js');
  const db = parseLiteMasterJson(JSON.parse(readFileSync(new URL('../public/nutrix_db_lite_5500.json',import.meta.url),'utf8')));
  const dairy = db.filter(r => !r.sideDish && r.allergens_ru.includes('Молочный белок') && r.dietary_tags_ru.includes('Без лактозы'));
  const allowed = (r, preferencesText) => recipeMatchesUserConstraints(r, {preferencesText});
  assert.ok(dairy.some(r => r.recipe_id === 'RU-RCP-0952'));
  for (const r of dairy) {
    assert.equal(allowed(r,'молоко'),false,r.recipe_id);
    assert.equal(allowed(r,'молочный белок'),false,r.recipe_id);
    assert.equal(allowed(r,'лактоза'),true,r.recipe_id);
  }
  const dal = db.find(r => r.recipe_id === 'RU-RCP-5001');
  assert.equal(recipeMatchesUserConstraints(dal,{isVegan:true}),true);
  assert.equal(recipeMatchesUserConstraints(dal,{isVegan:false}),false);
  for (const ingredients of [['Кокосовое молоко','Молоко 1.5%'], ['Творог безлактозный','Кефир']]) {
    const mixed = {...recipe('mixed','Тест',ingredients),dietary_tags_ru:['Без лактозы']};
    assert.equal(allowed(mixed,'лактоза'),false);
    assert.equal(recipeMatchesUserConstraints(mixed,{isVegan:true}),false);
  }
});

test('ingredient substitutions respect personal and shared meal exclusions', async () => {
  globalThis.window ||= {};
  const {appState} = await import('../src/storage.js');
  const {familyStore} = await import('../src/family.js');
  const {findInlineSubs} = await import('../src/planner.js');
  const {user,weekPlan} = appState, {family} = familyStore;
  try {
    appState.user = {preferencesText:'лактоза'};
    familyStore.family = {id:'family',sharedSlots:['dinner'],members:[{preferencesText:'молочный белок'}]};
    appState.weekPlan = [{meals:[{slotKey:'dinner',ingredients:[{name:'Творог'}]}]}];
    assert.equal(findInlineSubs('Творог','','breakfast')[0].target,'Творог безлактозный 1.8%');
    assert.deepEqual(findInlineSubs('Творог','','dinner'),[]);
    assert.deepEqual(findInlineSubs('Творог','Молоко 1,5%, творог безлактозный, кокосовое молоко').map(x => x.target),['кокосовое молоко']);
    assert.deepEqual(findInlineSubs('Рис басмати','', 'breakfast').map(x => x.target),['Булгур из твёрдой пшеницы']);
    appState.user = {preferencesText:'глютен'};
    assert.deepEqual(findInlineSubs('Рис басмати','', 'breakfast'),[]);
  } finally { Object.assign(appState,{user,weekPlan}); familyStore.family = family; }
});

test('whole eggs use one serving scale and preserve previously saved portions', async () => {
  globalThis.window ||= {};
  const {scaleMasterRecipeToMeal,balanceDayMealPortions} = await import('../src/planner.js');
  const source = {...recipe('egg','Омлет',[]),ingredients:[{name:'Яйца куриные',amount_g:110,state:'сырой'},{name:'Томаты',amount_g:80}],
    nutrition:{serving_kcal:400,serving_protein_g:20,serving_fat_g:10,serving_carbs_g:50}};
  const scale = (kcal,options) => scaleMasterRecipeToMeal(source,'Завтрак','breakfast','id',kcal,options);
  const meal = scale(555);
  assert.deepEqual([meal.portionScale,meal.kcal,meal.protein,meal.fat,meal.carbs,...meal.ingredients.map(i => i.weight)],[1.5,600,30,15,75,165,120]);
  assert.equal(scale(5000).portionScale,2);
  assert.equal(scale(10).portionScale,0.5);
  assert.equal(scale(555,{restore:true}).kcal,555);
  const eaten = {...meal,eaten:true}, pinned = {...meal,isPinned:true};
  const meals = [meal,eaten,pinned], snapshot = structuredClone(meals);
  balanceDayMealPortions(meals,{dailyKcal:2000,protein:110,fat:60,carbs:260});
  assert.deepEqual(meals,snapshot);
  source.ingredients[0] = {name:'Яйца куриные',amount_g:95,state:'варёный'};
  assert.equal(scale(555).portionScale,1);
  source.ingredients[0] = {name:'Яичный белок жидкий',amount_g:110,state:'сырой'};
  assert.equal(scale(555).kcal,555);
});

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
    const pin = buildPinnedMealForSlot({isCustom:true,dishTitle:'Рис',kcal:100,protein:0,fat:0,carbs:25}, 'Обед','lunch','id',400);
    assert.deepEqual([pin.kcal,pin.protein,pin.fat,pin.carbs], [100,0,0,25]);
  } finally { appState.user = old; }
});

test('editing a day uses the saved goal, preserves fixed meals and refreshes the ring', async () => {
  globalThis.window ||= {};
  const {appState,store,getDayNutritionStats} = await import('../src/storage.js');
  const {rebalanceEditedDay,scaleMasterRecipeToMeal} = await import('../src/planner.js');
  const snapshot = {...appState}, oldDb = store.MASTER_RECIPES_DB;
  try {
    const source = {...recipe('r','Рис',[]), ingredients:[{name:'Рис',amount_g:100}],
      nutrition:{serving_kcal:400,serving_protein_g:20,serving_fat_g:10,serving_carbs_g:50}};
    store.MASTER_RECIPES_DB = [source];
    appState.pinnedSlots = {};
    const fixed = {id:'fixed',eaten:true,kcal:600,protein:30,fat:15,carbs:75};
    const extra = {id:'extra',isExtra:true,kcal:99,protein:1,fat:2,carbs:3};
    const meals = [fixed,scaleMasterRecipeToMeal(source,'Обед','lunch','slot',500),extra];
    appState.weekPlan = [{planTarget:{dailyKcal:1000,protein:50,fat:25,carbs:125},meals}];
    rebalanceEditedDay(0);
    assert.equal(meals[0],fixed);
    assert.equal(meals[2],extra);
    assert.equal(meals[1].id,'slot');
    assert.deepEqual(getDayNutritionStats(0).planned,getDayNutritionStats(0).goal);
    Object.assign(meals[1],{isCustom:true,nutritionProvenance:{kind:'ai_photo'}});
    rebalanceEditedDay(0,'slot',[source]);
    assert.equal(meals[1].nutritionProvenance,undefined);
    assert.equal(meals[1].isCustom,false);
    meals[1].eaten = true;
    assert.equal(getDayNutritionStats(0).rawPctKcal,100);
    meals[1].kcal--;
    assert.ok(getDayNutritionStats(0).rawPctKcal < 100);
    meals[1].kcal += 2;
    assert.ok(getDayNutritionStats(0).rawPctKcal > 100);
  } finally {
    Object.assign(appState,snapshot);
    store.MASTER_RECIPES_DB = oldDb;
  }
});

test('scaled recipe uses one portion factor for calories, macros and ingredients, including zero values', async () => {
  globalThis.window ||= {};
  const { scaleMasterRecipeToMeal } = await import('../src/planner.js');
  const r = {...recipe('x','Тест',[]), nutrition:{serving_kcal:400,serving_protein_g:20,serving_fat_g:0,serving_carbs_g:60}, ingredients:[{name:'Рис',amount_g:100}]};
  const meal = scaleMasterRecipeToMeal(r,'Обед','lunch','id',600);
  assert.deepEqual([meal.kcal,meal.protein,meal.fat,meal.carbs,meal.ingredients[0].weight], [600,30,0,90,150]);
  const capped = scaleMasterRecipeToMeal(r,'Обед','lunch','id',2000);
  assert.equal(capped.kcal, 960);
});

test('goal stays unchanged, off-plan food counts as eaten but not as generated menu', async () => {
  globalThis.window ||= {};
  const {appState, getDayNutritionStats} = await import('../src/storage.js');
  const previous = {weekPlan:appState.weekPlan, user:appState.user};
  try {
    appState.user = {sportTypes:['none']};
    appState.weekPlan = [{ planTarget:{dailyKcal:800,protein:50,fat:20,carbs:100}, meals:[
      {kcal:300,protein:20,fat:10,carbs:30,eaten:true},
      {kcal:200,protein:10,fat:5,carbs:20,eaten:false},
      {kcal:100,protein:3,fat:2,carbs:15,eaten:true,isOffPlan:true}
    ]}];
    const s = getDayNutritionStats(0);
    assert.deepEqual(s.eaten, {kcal:400,protein:23,fat:12,carbs:45});
    assert.deepEqual(s.planned, {kcal:500,protein:30,fat:15,carbs:50});
    assert.equal(s.goal.kcal,800);
    assert.equal(s.remainingKcal,400);
  } finally { Object.assign(appState,previous); }
});

test('compact cloud week round trip preserves meal values and PRO day target', async () => {
  globalThis.window ||= {};
  const {appState,store,CloudSync,registerStorageHooks} = await import('../src/storage.js');
  const {scaleMasterRecipeToMeal} = await import('../src/planner.js');
  const before = {weekPlan:appState.weekPlan,user:appState.user,db:store.MASTER_RECIPES_DB,targets:CloudSync._cloudPlanTargets};
  try {
    const r = {...recipe('roundtrip','Рис',[]), nutrition:{serving_kcal:400,serving_protein_g:20,serving_fat_g:10,serving_carbs_g:50},ingredients:[{name:'Рис',amount_g:100}]};
    store.MASTER_RECIPES_DB = [r];
    registerStorageHooks({scaleMasterRecipeToMeal});
    appState.user = {};
    appState.weekPlan = Array.from({length:7}, (_,i)=>({planTarget:i===0?{dailyKcal:900,protein:50,fat:20,carbs:100}:null,meals:[]}));
    const m = scaleMasterRecipeToMeal(r,'Обед','lunch','id',600); m.eaten = true;
    appState.weekPlan[0].meals.push(m);
    const packed=CloudSync.packState();
    CloudSync._cloudPlanTargets=JSON.parse(packed.nx_p).pt;
    const result=CloudSync.hydrateCompactWeek(JSON.parse(packed.nx_w));
    assert.equal(result.hydrated,true);
    assert.deepEqual(result.weekPlan[0].planTarget,appState.weekPlan[0].planTarget);
    for (const key of ['kcal','protein','fat','carbs','eaten']) assert.equal(result.weekPlan[0].meals[0][key],m[key]);
  } finally {appState.weekPlan=before.weekPlan;appState.user=before.user;store.MASTER_RECIPES_DB=before.db;CloudSync._cloudPlanTargets=before.targets;}
});

test('real recipe corpus: weekly arithmetic, preferences, and preservation of consumed meals', {timeout:30000}, async () => {
  globalThis.window ||= {};
  globalThis.localStorage ||= {getItem: () => null, setItem: () => {}};
  const {readFileSync} = await import('node:fs');
  const {appState,store,parseLiteMasterJson,getDayNutritionStats} = await import('../src/storage.js');
  const {calculateTargets,recipeMatchesUserConstraints} = await import('../src/math.js');
  const {generateWeeklyPlanOptimized} = await import('../src/planner.js');
  const snapshot = {...appState}; const oldDb=store.MASTER_RECIPES_DB, oldPro=store.proStatus;
  try {
    store.MASTER_RECIPES_DB = parseLiteMasterJson(JSON.parse(readFileSync(new URL('../public/nutrix_db_lite_5500.json',import.meta.url),'utf8')));
    store.proStatus = {isPro:false};
    const cases = [
      {gender:'female',age:30,height:170,weight:65,goal:'maintain',activityScore:4,mealsCount:4,sportTypes:['fitness'],preferencesText:''},
      {gender:'male',age:35,height:180,weight:80,goal:'maintain',activityScore:5,mealsCount:3,sportTypes:['none'],preferencesText:'рыба'},
      {gender:'female',age:25,height:165,weight:60,goal:'healthy',activityScore:3,mealsCount:5,sportTypes:['none'],isVegan:true,preferencesText:''}
    ];
    for (const user of cases) {
      appState.user = user; appState.activeTargets=appState.targets=calculateTargets(user); appState.weekPlan=[]; appState.pinnedSlots={};
      generateWeeklyPlanOptimized();
      assert.equal(appState.weekPlan.length,7);
      for(let i=0;i<7;i++) {
        const meals = appState.weekPlan[i].meals, stats = getDayNutritionStats(i);
        const sums = meals.reduce((a,m)=>{for(const k of ['kcal','protein','fat','carbs']) a[k]+=m[k]||0;return a;},{kcal:0,protein:0,fat:0,carbs:0});
        assert.deepEqual(stats.planned,sums);
        assert.ok(meals.every(m=>Number.isFinite(m.kcal) && m.kcal>0));
        assert.ok(meals.every(m=>recipeMatchesUserConstraints(store.MASTER_RECIPES_DB.find(r=>r.recipe_id===m.recipeId),user)));
      }
      // Внеплановая запись не меняет цель и не входит в подбор составленного меню.
      const original = appState.weekPlan[0].meals.map(m => [m.recipeId,m.kcal,m.protein,m.fat,m.carbs]);
      appState.weekPlan[0].meals.push({id:'extra-test',dishTitle:'Добавлено отдельно',kcal:250,protein:10,fat:5,carbs:35,isExtra:true,isOffPlan:true,eaten:true,ingredients:[]});
      generateWeeklyPlanOptimized();
      assert.deepEqual(appState.weekPlan[0].meals.filter(m=>!m.isExtra&&!m.isOffPlan).map(m=>[m.recipeId,m.kcal,m.protein,m.fat,m.carbs]),original);
      assert.ok(appState.weekPlan[0].meals.some(m=>m.id==='extra-test' && m.eaten));
      const eaten=appState.weekPlan[0].meals.find(m=>!m.isExtra); eaten.eaten=true;
      const saved=JSON.stringify(eaten);
      generateWeeklyPlanOptimized();
      assert.ok(appState.weekPlan[0].meals.some(m=>JSON.stringify(m)===saved));
    }
  } finally {Object.assign(appState,snapshot);store.MASTER_RECIPES_DB=oldDb;store.proStatus=oldPro;}
});

test('joint recipe and portion selection fits remaining nutrients without rewriting locked food', async () => {
  globalThis.window ||= {};
  const { optimizeDayMealsForMacros } = await import('../src/planner.js');
  const make = (id, protein, fat, carbs) => ({ recipe_id:id,title_ru:id,ingredients:[{name:'Рис',amount_g:100}],nutrition:{serving_kcal:400,serving_protein_g:protein,serving_fat_g:fat,serving_carbs_g:carbs} });
  const poor = make('poor',10,30,10), good=make('good',30,10,40);
  const other = {kcal:400,protein:20,fat:10,carbs:40,eaten:true};
  const target={dailyKcal:800,protein:50,fat:20,carbs:80};
  const before=structuredClone(other);
  const [selected]=optimizeDayMealsForMacros(0,[{name:'Обед',slot:'lunch',share:1}],target,[[poor,good]],{},0,null,[other]);
  assert.equal(selected.recipeId,'good');
  assert.deepEqual([selected.kcal,selected.protein,selected.fat,selected.carbs],[400,30,10,40]);
  assert.deepEqual(other,before);
});

test('nutrition fit takes priority over recipe rank even for a small difference', async () => {
  globalThis.window ||= {};
  const { optimizeDayMealsForMacros } = await import('../src/planner.js');
  const make = (id, protein) => ({recipe_id:id,title_ru:id,ingredients:[{name:'Рис',amount_g:100}],nutrition:{serving_kcal:400,serving_protein_g:protein,serving_fat_g:10,serving_carbs_g:50}});
  const target = {dailyKcal:400,protein:100,fat:10,carbs:50};
  const result = optimizeDayMealsForMacros(0,[{name:'Обед',slot:'lunch',share:1}],target,[[make('near',99),make('exact',100)]]);
  assert.equal(result[0].recipeId,'exact');
  assert.deepEqual([result[0].kcal,result[0].protein,result[0].fat,result[0].carbs],[400,100,10,50]);
});
