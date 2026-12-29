import {appState,store} from "./storage.js";
import {getDateStrForWeekDay,getTodayStr,recipeMatchesUserConstraints,toRawStoreGrams} from "./math.js";
import {getGroceryRangeInfo,getGroceryRangeLabel,previewGroceries,scaleMasterRecipeToMeal,
    filterMasterRecipesForUser,excludeSameDish,buildDetailedCookingSteps} from "./planner.js";
import {getPlanExclusionError} from "./plannerAsync.js";
import {isHeldPlanMeal,isSlotSharedInFamily,userForSlot,isFamilyActive,getPersonalGroceryConsumption} from "./family.js";
import {getFamilyStoreUrgents} from "./storeMode.js";
import {changeable,shoppingDelta} from "./dayChange.js";
import {finishHint} from "./weekHints.js";
import {recipePortion} from "./homeRecipe.js";
import {groceryIdentity,remainingGroceryCredit} from "./groceryLedger.js";

export const dateOf=i=>getDateStrForWeekDay(i,appState.weekStartDate);
export const shortDate=i=>dateOf(i).split("-").reverse().join(".");
export const preferences=()=>appState.weekTools ||= {};
const equipment={oven:/духов|запека|запечь|противн/i, blender:/блендер|смуси|смузи|измельчител/i,
    microwave:/микроволн|свч/i, cooker:/мультиварк/i, grill:/грил/i};
const blocked=(r,without)=>without.some(key=>equipment[key]?.test([r.title_ru,r.short_description,
    ...(r.steps_structured||[]).map(s=>s.instruction)].join(" ")));
const keyOf=m=>m.homeRecipe?"own:"+m.dishTitle:m.recipeId;
const current=(idx,meal)=>appState.weekPlan[idx]?.meals?.includes(meal) && dateOf(idx)>=getTodayStr();
export const allowed=m=>!getPlanExclusionError(appState.user?.preferencesText) && !isHeldPlanMeal(m)
    && recipeMatchesUserConstraints({title_ru:m.dishTitle,ingredients:m.ingredients,dietary_tags_ru:m.dietaryTags,allergens_ru:m.allergens},userForSlot(m.slotKey));
const bought=r=>r&&!r.isDeferred&&!r.isChecked&&!r.purchase.covered?r.purchase.purchasedGrams:0;
const contains=(r,food)=>!food || r.ingredients.some(i=>groceryIdentity(i.name).id===groceryIdentity(food).id);

export function optionsForMeal(index,meal,{without=[],first=""}={}) {
    if(!current(index,meal)||!changeable(meal)) throw Error("Выберите незакреплённое личное блюдо, которое ещё не приготовили и не съели.");
    const error=getPlanExclusionError(appState.user?.preferencesText);
    if(error) throw Error(error);
    const day=appState.weekPlan[index];
    const inRange=getGroceryRangeInfo().days.includes(day);
    const list=inRange?previewGroceries(index):new Map();
    const skip=appState.weekTools?.avoid||[];
    const pool=excludeSameDish(filterMasterRecipesForUser(meal.slotKey,appState.user,meal.recipeId),meal)
        .filter(r=>r.ingredients?.length && !skip.some(x=>x.key===r.recipe_id && (!x.week||x.week===appState.weekStartDate)) &&
            contains(r,first) && !blocked(r,without))
        .sort((a,b)=>(a.total_time_min||Infinity)-(b.total_time_min||Infinity));
    const time=parseInt(meal.prepTime,10);
    const result={inRange, count:pool.length};
    // A new ingredient can be covered even if it is absent from the current list.
    const available=new Set([...list.keys(),...Object.keys(appState.groceryInputs||{}).map(n=>groceryIdentity(n).id)]);
    for(const id of Object.keys(appState.groceryPurchases?.["personal:"+appState.weekStartDate]||{})) available.add(id.slice(2));
    const fingerprint=JSON.stringify(day.meals);
    for(const r of pool){
        const quick=!result.fast && r.total_time_min>0 && (!time || r.total_time_min<time);
        const possible=inRange && !result.free && r.ingredients.every(i=>available.has(groceryIdentity(i.name).id));
        if(!quick&&!possible&&result.other) continue;
        const entry=scaleMasterRecipeToMeal(r,meal.name,meal.slotKey,meal.id,meal.kcal);
        entry.isExtra=Boolean(meal.isExtra);
        if(without.length && blocked({...r,steps_structured:buildDetailedCookingSteps(entry)},without)) continue;
        const meals=day.meals.map(m=>m===meal?entry:m);
        const choice={entry,index,meal,meals,fingerprint,without};
        if(!result.other) result.other=choice;
        if(quick) result.fast=choice;
        if(possible){
            const after=previewGroceries(index,meals);
            if([...after].every(([id,row])=>!row.isDeferred?bought(row)<=bought(list.get(id)):row.weight<=(list.get(id)?.weight||0))) result.free=choice;
        }
        if(result.fast && (result.free||!inRange)) break;
    }
    for(const choice of new Set([result.fast,result.free,result.other])) {
        if(choice && inRange) choice.delta=shoppingDelta(index,choice.meals);
    }
    return result;
}

export function applyOption(option,avoid=""){
    const {index,meal,entry,fingerprint,meals}=option;
    const day=appState.weekPlan[index];
    if(!current(index,meal)||!changeable(meal)||JSON.stringify(day.meals)!==fingerprint||!allowed(entry))
        throw Error("Меню или ограничения изменились. Подберите варианты заново.");
    if(option.delta && JSON.stringify(shoppingDelta(index,meals))!==JSON.stringify(option.delta))
        throw Error("Покупки изменились. Проверьте варианты ещё раз.");
    if(avoid && !meal.isCustom){
        const rules=preferences();
        rules.avoid=[...(rules.avoid||[]).filter(x=>x.key!==keyOf(meal)),{key:keyOf(meal),title:meal.dishTitle,
            week:avoid==="week"?appState.weekStartDate:null}];
    }
    day.meals=meals;
    if(meal.slotKey==="breakfast"&&!meal.isExtra&&dateOf(index-1)===getTodayStr())finishHint("breakfast");
}

export function stockAfterCooking(meal){
    const balances=new Map();
    if(isFamilyActive()||!meal.prepared)return balances;
    const consumed=getPersonalGroceryConsumption();
    const week=appState.weekStartDate;
    for(const ing of meal.ingredients){
        const {id,name}=groceryIdentity(ing.name,toRawStoreGrams(ing)!==ing.weight);
        const saved=appState.groceryInputs?.[name]||appState.groceryInputs?.[ing.name];
        const bought=appState.groceryPurchases?.["personal:"+week]?.["i:"+id];
        const stock=saved?.stockWeek===week?saved.stockGrams:0;
        if(!stock&&(!bought||bought===true))continue;
        const used=consumed.get(id)||0;
        const left=remainingGroceryCredit([stock,saved?.stockUsed],used);
        balances.set(name,left+(bought===true?0:remainingGroceryCredit(bought,used)));
    }
    return balances;
}

export function moveServing(index,meal,to){
    const from=appState.weekPlan[index], target=appState.weekPlan[to];
    if(!current(index,meal) || !meal.prepared || meal.eaten || !target || to===index || dateOf(to)<getTodayStr() ||
        isSlotSharedInFamily(meal.slotKey) || (!meal.isExtra && (meal.isPinned||appState.pinnedSlots?.[meal.name])) || !allowed(meal))
        throw Error("Выберите другую доступную дату для своей готовой порции.");
    const before=[from.meals,target.meals];
    const batch=meal.homeRecipe;
    const split=batch?.count>1;
    const last=split?recipePortion({...batch,offset:(batch.offset||0)+batch.count-1},1):{};
    const moved={...meal,...last,id:"portion_"+crypto.randomUUID(),isExtra:true,isPinned:false};
    if(split){
        const rest={...meal,...recipePortion(batch,batch.count-1)};
        from.meals=from.meals.map(m=>m===meal?rest:m);
    }else from.meals=from.meals.filter(m=>m!==meal);
    target.meals=[...target.meals,moved];
    const signature=JSON.stringify([from.meals,target.meals]);
    return ()=>{
        if(appState.weekPlan[index]!==from || appState.weekPlan[to]!==target || JSON.stringify([from.meals,target.meals])!==signature)
            throw Error("После переноса меню изменилось. Перенесите порцию из её карточки.");
        [from.meals,target.meals]=before;
    };
}

const reusable=m=>!m.isExtra&&!m.isOffPlan&&!m.foodSource&&!isSlotSharedInFamily(m.slotKey)&&m.ingredients?.length&&(!m.isCustom||m.homeRecipe);
function template(meal){
    const copy=structuredClone(meal);
    copy.eaten=copy.prepared=copy.isPinned=false;
    if(!reusable(copy)||!allowed(copy)) throw Error("Проверьте состав и ограничения перед повтором.");
    return copy;
}
export function rememberChoice(meal){
    if(meal.slotKey!=="breakfast") throw Error("Выберите завтрак.");
    preferences().breakfast=template(meal);
}
export function repeatBreakfast(index,source=preferences().breakfast){
    const day=appState.weekPlan[index];
    const original=day?.meals.find(m=>m.slotKey==="breakfast"&&!m.isExtra&&!m.isOffPlan);
    if(!original||!current(index,original)||!changeable(original)) throw Error("На эту дату нет доступного завтрака.");
    if(source?.slotKey!=="breakfast") throw Error("Выберите завтрак.");
    const meal=template(source);
    day.meals=day.meals.map(m=>m===original?{...meal,id:m.id,name:m.name}:m);
    if(dateOf(index-1)===getTodayStr())finishHint("breakfast");
}
export function repeatNextWeek(){
    if(isFamilyActive()) throw Error("Повтор доступен для личной недели.");
    const days=appState.weekPlan.map(day=>day.meals.filter(reusable).map(template));
    if(!days.some(d=>d.length)) throw Error("Нет блюд с известным составом для повтора.");
    preferences().repeat={week:dateOf(7),days};
}

export function shareText(mode,period,now=new Date()){
    const {days}=getGroceryRangeInfo(period);
    const text=["NutriX · "+getGroceryRangeLabel(period),"Составлено "+now.toLocaleString("ru-RU",{dateStyle:"short",timeStyle:"short"})+" · копия без обновлений"];
    if(mode!=="shopping"){
        text.push("","Меню");
        for(const day of days){
            const meals=day.meals.filter(m=>!m.foodSource&&!m.isOffPlan&&!isHeldPlanMeal(m));
            if(meals.length) text.push(shortDate(day.dayIndex),...meals.map(m=>m.name+" — "+m.dishTitle));
        }
    }
    if(mode!=="menu"){
        text.push("","Осталось купить");
        const items=[...previewGroceries(null,null,period).values()].filter(i=>!i.isChecked&&!i.isDeferred&&!i.purchase.covered)
            .map(i=>"• "+i.name+" — "+i.packLabel);
        if(store.groceryScope==="family"&&isFamilyActive()) for(const item of getFamilyStoreUrgents().filter(i=>!i.checked))
            items.push("• "+item.name+(item.note?" ("+item.note+")":""));
        text.push(...(items.length?items:["Нет позиций к покупке"]));
        if(days.some(d=>d.meals.some(m=>m.isCustom&&!m.homeRecipe&&!m.eaten&&!m.isOffPlan))) text.push("Блюда без состава не включены в покупки.");
    }
    return text.join("\n");
}
