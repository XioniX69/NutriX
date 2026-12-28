import test from "node:test";
import assert from "node:assert/strict";
globalThis.window ||= {};
globalThis.localStorage ||= {getItem:()=>null,setItem(){}};
const RealDate=Date;
let now="2026-12-23T12:00:00";
globalThis.Date=class extends RealDate {
    constructor(...args){super(...(args.length?args:[now]));}
    static now(){return new RealDate(now).getTime();}
};
const {appState,store,ensureCurrentWeekRollover,CloudSync}=await import("../src/storage.js");
const {recipePortion}=await import("../src/homeRecipe.js");
const {getPersonalGroceryConsumption}=await import("../src/family.js");
const {rebuildGroceryList,setGroceryPurchase,getGroceryPurchaseRow}=await import("../src/planner.js");
const {optionsForMeal,moveServing,repeatNextWeek,shareText,applyOption,rememberChoice,repeatBreakfast}=await import("../src/weekActions.js");
const recipe=(id,title,product,time,amount=100)=>({recipe_id:id,title_ru:title,meal_type:"Обед",total_time_min:time,
    nutrition:{serving_kcal:350,serving_protein_g:7,serving_fat_g:1,serving_carbs_g:78},
    ingredients:[{name:product,amount_g:amount,state:"сырой",dept:"Бакалея и крупы"}]});
const dish=(count=1)=>({...recipePortion({title:"Мой рис",items:[["Рис",400]],portions:4,output:1100,kcal:1400,protein:28,fat:4,carbs:312},count),
    id:"lunch",name:"Обед",slotKey:"lunch",eaten:false,prepTime:"30 мин"});
function seed(count=1) {
    now="2026-12-23T12:00:00";
    Object.assign(appState,{user:{name:"Личные данные",weight:73},weekStartDate:"2026-12-21",pinnedSlots:{},groceryInputs:{Рис:{stockGrams:150,stockWeek:"2026-12-21",packGrams:500,priceRub:90}},
        groceryPurchases:{},groceryDeferrals:{},pantryItems:{},customGroceries:[],weekTools:{},weekPlan:Array.from({length:7},(_,i)=>({dayIndex:i,short:"День "+i,meals:i===2?[dish(count)]:[]}))});
    Object.assign(store,{selectedDayIndex:2,groceryPeriod:1,groceryScope:"personal",MASTER_RECIPES_DB:[
        recipe("a","Быстрый суп","Картофель",8),recipe("b","Плов","Рис",25),
        recipe("c","Запеканка в духовке","Творог",5)]});
    rebuildGroceryList();
    return appState.weekPlan[2].meals[0];
}
test("compare before committing, skip missing equipment, respect held slots and stale choices",()=>{
    const meal=seed();
    const before=JSON.stringify(appState.weekPlan);
    const choices=optionsForMeal(2,meal,{without:["oven"]});
    assert.equal(choices.fast.entry.recipeId,"a");
    assert.equal(choices.free.entry.recipeId,"b");
    assert.equal(JSON.stringify(appState.weekPlan),before);
    meal.eaten=true;
    assert.throws(()=>applyOption(choices.fast));
    meal.eaten=false;
    applyOption(choices.free,"always");
    assert.equal(appState.weekPlan[2].meals[0].dishTitle,"Плов");
    const locked=seed();locked.isPinned=true;
    assert.throws(()=>optionsForMeal(2,locked));
});
test("no valid recipe never weakens exclusions, no free claim outside the purchase range",()=>{
    const meal=seed();
    appState.user.isVegan=true;
    store.MASTER_RECIPES_DB=[recipe("x","Курица","Куриное филе",8)];
    assert.equal(optionsForMeal(2,meal).fast,undefined);
    assert.equal(appState.weekPlan[2].meals[0],meal);
    seed();
    store.selectedDayIndex=4;
    assert.equal(optionsForMeal(2,appState.weekPlan[2].meals[0]).free,undefined);
});
test("two rice servings split into one now and one later, undo, restore, no duplicate consumption",()=>{
    const meal=seed(2);
    setGroceryPurchase("Рис",500);
    meal.prepared=true;
    const before=JSON.stringify(appState.weekPlan);
    const undo=moveServing(2,meal,4);
    const later=appState.weekPlan[4].meals[0];
    assert.equal(later.cookedWeightG,275);
    assert.equal(later.prepared,true);
    assert.equal(appState.weekPlan[2].meals[0].kcal,350);
    assert.equal(getPersonalGroceryConsumption().get("рис"),200);
    undo();
    assert.equal(JSON.stringify(appState.weekPlan),before);
    const revert=moveServing(2,appState.weekPlan[2].meals[0],4);
    appState.weekPlan[2].meals[0].eaten=true;
    assert.throws(revert);
    appState.weekPlan=CloudSync.hydrateCompactWeek(JSON.parse(CloudSync.packState().nx_w)).weekPlan;
    appState.weekPlan[4].meals[0].eaten=true;
    assert.equal(getPersonalGroceryConsumption().get("рис"),200);
});
test("week repeat excludes actual meals, breakfast needs confirmation, no past diary generated",()=>{
    const meal=seed();
    meal.name="Завтрак";meal.slotKey="breakfast";
    appState.weekPlan[3].meals=[{...meal,dishTitle:"Другой завтрак"}];
    rememberChoice(meal);
    repeatBreakfast(3);
    assert.equal(appState.weekPlan[3].meals[0].dishTitle,"Мой рис");
    repeatNextWeek();
    appState.weekPlan[2].meals=[{...meal,foodSource:"outside",eaten:true,dishTitle:"Кафе"}];
    now="2026-12-29T12:00:00";
    ensureCurrentWeekRollover();
    assert.equal(appState.weekPlan[2].meals[0].dishTitle,"Мой рис");
    assert.equal(appState.weekPlan[2].meals[0].eaten,false);
    assert.ok(!appState.dateLogs["2026-12-28"]);
    assert.ok(!appState.weekTools.repeat);
});

test("repeat rechecks dietary tags after a change of profile",()=>{
    const meal=seed();
    appState.user.isVegan=true;
    meal.dietaryTags=["Веганское"];
    repeatNextWeek();
    appState.weekPlan[2].meals=[];
    appState.user.isVegan=false;
    now="2026-12-29T12:00:00";
    ensureCurrentWeekRollover();
    assert.equal(appState.weekPlan[2].meals.length,0);
});

test("rounding three servings is conserved after a split and cloud restore",()=>{
    seed();
    const m=appState.weekPlan[2].meals[0];
    Object.assign(m,recipePortion({...m.homeRecipe,portions:3},2),{prepared:true});
    const grams=m.ingredients[0].weight;
    moveServing(2,m,4);
    appState.weekPlan=CloudSync.hydrateCompactWeek(JSON.parse(CloudSync.packState().nx_w)).weekPlan;
    assert.equal(getPersonalGroceryConsumption().get("рис"),grams);
    assert.equal(appState.weekPlan[2].meals[0].cookedWeightG+appState.weekPlan[4].meals[0].cookedWeightG,m.cookedWeightG);
});

test("prioritize ingredients and distinguish a dated refusal from an indefinite one",()=>{
    const meal=seed();
    const pick=optionsForMeal(2,meal,{first:"Рис"});
    assert.equal(pick.fast.entry.recipeId,"b");
    applyOption(pick.fast);
    const second=optionsForMeal(2,pick.fast.entry,{first:"Картофель"});
    applyOption(second.other,"week");
    assert.equal(optionsForMeal(2,second.other.entry,{first:"Рис"}).other,undefined);
    assert.equal(appState.weekTools.avoid[0].week,appState.weekStartDate);
});

test("a prepared portion placed on a future date cannot be edited or moved into a past day",()=>{
    const meal=seed();
    meal.prepared=true;
    assert.throws(()=>moveServing(2,meal,0));
    moveServing(2,meal,3);
    const saved=appState.weekPlan[3].meals[0];
    assert.throws(()=>optionsForMeal(3,saved));
    moveServing(3,saved,5);
    assert.equal(getPersonalGroceryConsumption().get("рис"),100);
});
test("dated private preview omits purchased items and private indicators, period does not mutate app",()=>{
    seed(2);
    const before=JSON.stringify(appState);
    const text=shareText("both",3);
    assert.match(text,/23.12.*25.12/);
    assert.match(text,/Мой рис/);
    assert.match(text,/1 × 500 г/);
    assert.doesNotMatch(text,/Личные данные|ккал|73 кг|белок|цель/i);
    assert.equal(before,JSON.stringify(appState));
    setGroceryPurchase("Рис",500);
    assert.doesNotMatch(shareText("shopping",1),/500 г/);
    assert.equal(store.groceryPeriod,1);
    assert.ok(getGroceryPurchaseRow("Рис"));
});
