import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.window ||= {};
globalThis.localStorage ||= {getItem:()=>null,setItem(){}};
const { appState, store, CloudSync } = await import('../src/storage.js');
const { getWeekStartDateStr,getTodayDayIndex } = await import('../src/math.js');
const { rebuildGroceryList, getGroceryPurchaseRow, setGroceryPurchase, saveCustomMealToLibrary, buildPinnedMealForSlot } = await import('../src/planner.js');
const { recipePortion } = await import('../src/homeRecipe.js');
const { planChange, shoppingDelta } = await import('../src/dayChange.js');
const today=getTodayDayIndex(),week=getWeekStartDateStr();
const rice={title:'Рис',items:[['Рис',400]],portions:4,output:1100,kcal:1400,protein:28,fat:4,carbs:312};
const outside={id:'cafe',dishTitle:'Кафе',kcal:340,protein:10,fat:10,carbs:50,isCustom:true};
const target={kcal:1800,protein:90,fat:60,carbs:210};
const portion=(id)=>({...recipePortion(rice,1), id, name:id,slotKey:'lunch',eaten:false});
function seed(){
    const meals=[portion('Обед'),portion('Ужин')];
    Object.assign(appState,{user:null,weekStartDate:week,pinnedSlots:{},savedCustomMeals:[],groceryPurchases:{},groceryInputs:{Рис:{stockGrams:150,stockWeek:week,packGrams:500,priceRub:90}},pantryItems:{},customGroceries:[],groceryDeferrals:{},
        weekPlan:Array.from({length:7},(_,dayIndex)=>({dayIndex,short:'День',meals:dayIndex===today?meals:[]}))});
    Object.assign(store,{selectedDayIndex:today,groceryPeriod:1,groceryScope:'personal'});
    rebuildGroceryList();return meals;
}
test('batch portions are independent, legacy entries survive and cloud retains both recipe and slots',()=>{
    seed();
    const entry=recipePortion(rice,2);
    assert.deepEqual([entry.rawWeightG,entry.cookedWeightG,entry.ingredients[0].weight,entry.kcal],[200,550,200,700]);
    saveCustomMealToLibrary({...entry,title:rice.title,weight:entry.cookedWeightG});
    assert.equal(appState.savedCustomMeals[0].homeRecipe.count,2);
    const raw=CloudSync.packState();
    const compact=JSON.parse(raw.nx_w);
    compact[today].push([1,'Первый','Старый',120,5,4,20,0,0,1,100]);
    const meals=CloudSync.hydrateCompactWeek(compact).weekPlan[today].meals;
    assert.equal(meals[0].ingredients[0].weight,100);
    assert.equal(meals[0].cookedWeightG,275);
    assert.equal(meals[0].slotKey,'lunch');
    assert.equal(meals[2].dishTitle,'Старый');
    assert.equal(JSON.parse(raw.nx_m).sm[0][7].count,2);
    assert.throws(()=>recipePortion({...rice,items:[['',1]]},1));
    assert.throws(()=>recipePortion({...rice,items:[['Рис',-1]]},1));
    assert.throws(()=>recipePortion({...rice,portions:0},1));
    assert.throws(()=>recipePortion({...rice,protein:Infinity},1));
});
test('outside lunch vs additional intake: preview preserves state, purchases, and locked meals',()=>{
    const meals=seed();
    const row=()=>getGroceryPurchaseRow('Рис')?.purchase;
    assert.equal(row().neededGrams,50);
    assert.equal(row().totalRub,90);
    assert.equal(row().leftoverGrams,450);
    const next=planChange(meals,outside,'Обед',target,false);
    assert.equal(next[0].eaten,true);
    assert.equal(next[0].isOffPlan,false); // keep the lunch slot occupied on regeneration
    assert.equal(next[0].foodSource,"outside");
    assert.equal(shoppingDelta(today,next).changes[0].left,50);
    assert.equal(row().menuRub,36);
    assert.equal(shoppingDelta(today,next).rub,-90);
    assert.equal(row().neededGrams,50);
    assert.equal(meals[0].dishTitle,'Рис');
    const plus=planChange(meals,outside,'',target,false);
    assert.equal(plus.length,3);
    assert.equal(shoppingDelta(today,plus).rub,0);
    for(const flag of ['isPinned','eaten','prepared'])assert.throws(()=>planChange([{...meals[0],[flag]:true}],outside,'Обед',target,true));
    setGroceryPurchase('Рис',500);
    assert.equal(shoppingDelta(today,next).changes[0].left,550);
    appState.weekPlan[today].meals=next;
    rebuildGroceryList();
    assert.equal(row().leftoverGrams,550);
    appState.weekPlan[today].meals=meals;
    rebuildGroceryList();
    assert.equal(row().leftoverGrams,450);
});
test('prepared portions consume raw stock once, even after marking eaten',()=>{
    const meals=seed();
    setGroceryPurchase('Рис',500);
    meals[0].prepared=true;
    rebuildGroceryList();
    const row=()=>getGroceryPurchaseRow('Рис').purchase;
    assert.equal(row().stockGrams,50);
    assert.equal(row().leftoverGrams,450);
    meals[0].eaten=true;rebuildGroceryList();
    assert.equal(row().leftoverGrams,450);
    const restored=CloudSync.hydrateCompactWeek(JSON.parse(CloudSync.packState().nx_w)).weekPlan[today].meals;
    assert.equal(restored[0].prepared,true);
});

test('moving an already cooked serving across dates retains 450 g after either serving is eaten',async()=>{
    const meals=seed();
    const {getPersonalGroceryConsumption}=await import('../src/family.js');
    const {groceryIdentity,remainingGroceryCredit}=await import('../src/groceryLedger.js');
    const id=groceryIdentity("Рис").id;
    setGroceryPurchase('Рис',500);
    meals.forEach(m=>m.prepared=true);
    meals[0].eaten=true;
    const other=appState.weekPlan[(today+1)%7];
    other.meals.push(meals.pop());
    const remaining=()=>remainingGroceryCredit(appState.groceryPurchases["personal:"+week]["i:"+id],getPersonalGroceryConsumption().get(id));
    rebuildGroceryList();
    assert.equal(remaining(),450);
    other.meals[0].eaten=true;
    rebuildGroceryList();
    assert.equal(remaining(),450);
});

test('servings respect exclusions and pins and old snapshots keep their own weights',async()=>{
    const meals=seed();
    const {isHeldPlanMeal}=await import('../src/family.js');
    appState.user={isVegan:true};
    const meat=recipePortion({...rice,items:[["Куриное филе",400]]},1);
    assert.equal(isHeldPlanMeal({...meat,isExtra:true}),true);
    assert.equal(buildPinnedMealForSlot({...meat,weight:275},"Обед","lunch","id",350),null);
    appState.user=null;
    const pin=buildPinnedMealForSlot({...meals[0],weight:275},"Обед","lunch","id",350);
    assert.equal(pin.ingredients[0].weight,100);
    assert.ok(pin.isPinned);
    const edited=recipePortion({...rice,items:[["Рис",200]]},1);
    saveCustomMealToLibrary({...edited,title:"Рис",weight:275});
    assert.equal(meals[0].ingredients[0].weight,100);
    assert.equal(appState.savedCustomMeals[0].homeRecipe.items[0][1],200);
});

test('damaged extra fields fall back to the original entry, missing prices stay unknown',()=>{
    seed();
    const compact=JSON.parse(CloudSync.packState().nx_w);
    compact[today][0][13].items=null;
    const first=CloudSync.hydrateCompactWeek(compact).weekPlan[today].meals[0];
    assert.equal(first.homeRecipe,undefined);
    assert.equal(first.kcal,350);
    appState.groceryInputs={};
    rebuildGroceryList();
    assert.equal(getGroceryPurchaseRow('Рис').purchase.totalRub,null);
});

test('adjusting remaining portions never edits the original meal or an eaten meal',()=>{
    const meals=seed();
    meals[0].eaten=true;
    const dinner={...meals[1],isCustom:false,homeRecipe:undefined,recipeId:"test",kcal:690};
    meals[1]=dinner;
    const previous=structuredClone(meals);
    const next=planChange(meals,outside,'',target,true);
    assert.deepEqual(meals,previous);
    assert.deepEqual(next[0],previous[0]);
    assert.ok(next[1].kcal>690);
    assert.equal(next[2].isExtra,true);
});
