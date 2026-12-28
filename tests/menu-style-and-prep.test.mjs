import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

globalThis.window ||= {};
globalThis.localStorage ||= {getItem:()=>null,setItem:()=>{}};
const {appState,store,parseLiteMasterJson,getDayNutritionStats}=await import('../src/storage.js');
const {calculateTargets,recipeMatchesUserConstraints}=await import('../src/math.js');
const {generateWeeklyPlanOptimized,isUnusualRecipe,recipeMatchesMenuStyle}=await import('../src/planner.js');
const recipes=parseLiteMasterJson(JSON.parse(readFileSync(new URL('../public/nutrix_db_lite_5500.json',import.meta.url))));
const byId=new Map(recipes.map(recipe=>[recipe.recipe_id,recipe]));
const normal={gender:'male',age:33,height:177,weight:77,goal:'maintain',activityScore:4,mealsCount:4,sportTypes:['none'],isVegan:false,preferencesText:''};
const edge={gender:'female',age:56,height:150,weight:47,goal:'cut',activityScore:2,mealsCount:4,sportTypes:['fitness'],dietType:'standard',appetite:'normal',isVegan:true,preferencesText:'грибы и баклажаны',planModes:['mealprep']};
const baseline=structuredClone(appState);
function plan(user) {
    Object.assign(appState,structuredClone(baseline));
    Object.assign(store,{MASTER_RECIPES_DB:recipes,variationSeed:0,proStatus:{isPro:false}});
    appState.user={...user};
    appState.targets=calculateTargets(user);
    generateWeeklyPlanOptimized();
    return appState.weekPlan.flatMap(day=>day.meals.map(meal=>byId.get(meal.recipeId)));
}

test('simple filters complex and unusual dishes; Exotic increases unusual choices without removing hard safety filters', {timeout:90000}, () => {
    assert.equal(isUnusualRecipe({title_ru:'Омлет с овощами', ingredients:['яйцо','лук','перец','морковь','картофель','соль','укроп'].map(name=>({name}))}),false);
    assert.equal(recipeMatchesMenuStyle({title_ru:'Хумус',total_time_min:12,ingredients:[{name:'Нут'},{name:'Тахини'}]}, {cuisineStyle:'simple'}),false);
    assert.equal(recipeMatchesMenuStyle({title_ru:'Курица с картофелем',total_time_min:45,ingredients:[{name:'Курица'}]}, {cuisineStyle:'simple'}),false);
    const ordinary=plan(normal);
    const simple=plan({...normal,cuisineStyle:'simple'});
    assert.equal(simple.length,28);
    assert.ok(simple.every(recipe=>recipeMatchesMenuStyle(recipe,{cuisineStyle:'simple'})));
    const exotic=plan({...normal,cuisineStyle:'exotic'});
    assert.ok(exotic.filter(isUnusualRecipe).length >= ordinary.filter(isUnusualRecipe).length + 4);
    assert.ok(exotic.every(recipe=>recipeMatchesUserConstraints(recipe,normal)));
});

test('sufficiently large meal-prep deficit releases repeat pairs, not hard exclusions', {timeout:90000}, () => {
    const meals=plan(edge);
    assert.equal(meals.length,28);
    assert.ok(meals.every(recipe=>recipeMatchesUserConstraints(recipe,edge)));
    assert.ok(appState.weekPlan.some(day=>day.planTarget.mealPrepRelaxedSlots>0));
    for(let day=0;day<7;day++) {
        const {planned,goal}=getDayNutritionStats(day);
        assert.deepEqual(planned,goal);
    }
});

test('Diverse prefers different dishes without giving up exact daily nutrition', {timeout:90000}, () => {
    const unique = recipes => new Set(recipes.map(recipe => recipe.title_ru)).size;
    const ordinary = unique(plan(normal));
    const varied = unique(plan({...normal,planModes:['diverse']}));
    assert.ok(varied >= ordinary, JSON.stringify({ordinary,varied}));
    for(let day=0;day<7;day++) {
        const {planned,goal}=getDayNutritionStats(day);
        assert.deepEqual(planned,goal);
    }
});
