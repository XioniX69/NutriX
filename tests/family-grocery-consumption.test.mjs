import test from "node:test";
import assert from "node:assert/strict";

globalThis.window ||= {};
const {appState}=await import("../src/storage.js");
const {groceryIdentity}=await import("../src/groceryLedger.js");
const {COOKING_WATER_NAME,getTodayStr,getDateStrForWeekDay}=await import("../src/math.js");
const {familyStore,getPersonalGroceryConsumption,buildMyGroceryContribForWorker}=await import("../src/family.js");

const meal = (day, name, weight, flags = {}, ingredientFields = {}) => ({
    id:"meal-"+day+"-"+name, slotKey:"dinner", dishTitle: name+" по рецепту",
    ingredients:[{ name, weight, state:"сырой", dept:"Бакалея и крупы", ...ingredientFields }], ...flags
});
function fixture() {
    const today=getTodayStr();
    const week=getDateStrForWeekDay(-2,today);
    appState.weekStartDate=week;
    appState.user={preferencesText:""};
    appState.weekPlan=Array.from({length:7},(_,dayIndex)=>({dayIndex,meals:[]}));
    familyStore.family={id:"synthetic",myTgId:55,sharedSlots:["dinner"],eatingOut:{
        [getDateStrForWeekDay(1,week)+":dinner"]:[55]
    }};
    return week;
}

test("eaten home meals publish raw consumption separately from planned demand",()=>{
    const week=fixture();
    const {weekPlan}=appState;
    weekPlan[0].meals.push(
        meal(0,"Рис (варёный)",750,{eaten:true},{state:"варёный",yieldFactor:2.5}),
        meal(0,"Филе куриное",100,{eaten:true}),
        meal(0,"Гречка",200,{eaten:false}),
        meal(0,COOKING_WATER_NAME,900,{eaten:true}),
        meal(0,"Булочка",100,{eaten:true,isOffPlan:true}),
        meal(0,"Своя запись",99,{eaten:true,isCustom:true},{dept:"Собственные блюда"})
    );
    weekPlan[1].meals.push(meal(1,"Рис",600,{eaten:true})); // ate away, not household stock
    weekPlan[2].meals.push(meal(2,"Рис",40,{eaten:true}),meal(2,"Рис",120,{eaten:false}));
    weekPlan[3].meals.push(meal(3,"Рис",45,{eaten:false}),meal(3,"Рис",800,{eaten:true})); // future eaten flag never counts yet
    assert.deepEqual([...getPersonalGroceryConsumption()],[["рис",340],[groceryIdentity("Филе куриное").id,100]]);
    const rows=buildMyGroceryContribForWorker();
    const rice=rows.find(row=>groceryIdentity(row.n).id==="рис");
    const chicken=rows.find(row=>groceryIdentity(row.n).id===groceryIdentity("Филе куриное").id);
    assert.deepEqual(rice,{n:"Рис",d:"Бакалея и крупы",g:165,w:week,u:340});
    assert.equal(chicken.g,0);
    assert.equal(chicken.u,100,"new preference exclusions must not change already eaten grams");
    assert.equal(rows.length,2);
    const justDayThree=buildMyGroceryContribForWorker([3]);
    assert.equal(justDayThree.find(row=>groceryIdentity(row.n).id==="рис").g,45);
    assert.equal(justDayThree.find(row=>groceryIdentity(row.n).id==="рис").u,340,"period filters must not reset used stock");
    appState.user.preferencesText="курица";
    assert.equal(getPersonalGroceryConsumption().get(groceryIdentity("Филе куриное").id),100);
    assert.equal(buildMyGroceryContribForWorker().find(row=>groceryIdentity(row.n).id===groceryIdentity("Филе куриное").id).u,100);
});

test("undoing eaten returns the recipe to planned demand; a custom pseudo-ingredient never counts",()=>{
    fixture();
    const {weekPlan}=appState;
    const rice=meal(2,"Рис",300,{eaten:true});
    weekPlan[2].meals.push(rice,
        meal(2,"Ручная запись",44,{eaten:true,isCustom:true,dishTitle:"Ручная запись"}));
    assert.equal(getPersonalGroceryConsumption().get("рис"),300);
    assert.deepEqual(buildMyGroceryContribForWorker().map(({g,u})=>[g,u]),[[0,300]]);
    rice.eaten=false;
    assert.equal(getPersonalGroceryConsumption().size,0);
    assert.deepEqual(buildMyGroceryContribForWorker().map(({g,u})=>[g,u]),[[300,0]]);
});
