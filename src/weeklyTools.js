import {appState,store,getDayNutritionStats} from "./storage.js";
import {getTodayDayIndex,getWeekStartDateStr,toRawStoreGrams,COOKING_WATER_NAME} from "./math.js";
import {isRealRecipeIngredient,getMealDistribution,filterMasterRecipesForUser,scoreRecipeForUser,scaleMasterRecipeToMeal,isSlotPinned,buildDetailedCookingSteps} from "./planner.js";
import {groceryIdentity} from "./groceryLedger.js";
import {getPlanExclusionError} from "./plannerAsync.js";
import {familyStore,userForSlot,getActiveParticipantsForSlot,computeFamilyPortionSplit,isSlotSharedInFamily,getSharedMealInfo,isMeEatingOut,isHeldPlanMeal} from "./family.js";
import {dateOf,allowed} from "./weekActions.js";

const types={breakfast:["Завтрак"],lunch:["Обед"],dinner:["Ужин"],snack:["Перекус","Десерт","Завтрак"]};
export function familyWeek(){
    const f=familyStore.family;
    const me=f?.members?.find(m=>Number(m.tgId)===Number(f.myTgId));
    if(!me||me.role==="shopper_only"||appState.weekStartDate!==getWeekStartDateStr())return [];
    const rows=[];
    for(const {dayIndex:day,meals} of appState.weekPlan){
        for(const slot of Object.keys(types)){
            if(!isSlotSharedInFamily(slot))continue;
            const shared=getSharedMealInfo(day,slot);
            if(!shared?.recipeId)continue;
            const meal=meals.find(m=>!m.isExtra&&!m.isOffPlan&&m.slotKey===slot&&m.recipeId===shared.recipeId);
            const people=getActiveParticipantsForSlot(dateOf(day),slot).length;
            const out=isMeEatingOut(dateOf(day),slot);
            const split=meal?.cookedWeightG>0&&!isHeldPlanMeal(meal)?computeFamilyPortionSplit(meal,day):null;
            rows.push({day,slot,id:shared.recipeId,name:shared.dishTitle,people,out,
                extra:f.guestPortions?.[dateOf(day)]?.[slot]||0,
                grams:people?split?.totalCookedG??null:0,mine:split?.splits.find(s=>s.isMe)?.cookedGrams});
        }
    }
    return rows;
}

export function divideDish(weights,total){
    const valid=n=>Number.isSafeInteger(n)&&n>0&&n<=100000;
    if(!weights.length||!weights.every(valid)||!valid(total))throw Error("Укажите вес в целых граммах от 1 до 100 000.");
    const sum=weights.reduce((a,b)=>a+b,0);
    let used=0,served=0;
    return weights.map(w=>{
        used+=w;
        const next=Math.round(total*used/sum),grams=next-served;
        if(!grams)throw Error("Веса не хватает на все порции. Проверьте вес блюда.");
        served=next;
        return grams;
    });
}

function splitSteps(meal,ingredients,dish){
    if(meal.isCustom&&!meal.stepsStructured?.length)return;
    for(const s of buildDetailedCookingSteps({...meal,ingredients})){
        const serving=/подач|подайт|подавай|сервир/i.test((s.stage_name||"")+" "+s.instruction);
        (serving?dish.finish:dish.steps).push(s.instruction);
    }
}

export function sharedCooking(row){
    const {day,slot,id,extra}=row;
    const latest=familyWeek().find(r=>r.day===day&&r.slot===slot);
    if(!latest||day<getTodayDayIndex()||JSON.stringify(latest)!==JSON.stringify(row))
        throw Error("Порции изменились. Откройте общую неделю заново.");
    const meal=appState.weekPlan[day].meals.find(m=>m.slotKey===slot&&!m.isExtra&&!m.isOffPlan&&m.recipeId===id);
    if(!meal?.cookedWeightG||!meal.ingredients?.length||!allowed(meal)||getPlanExclusionError(userForSlot(slot)?.preferencesText))
        throw Error("Проверьте состав и ограничения для общего блюда.");
    const split=computeFamilyPortionSplit(meal,day);
    const plates=split.splits.map((s,i)=>({name:s.isMe?"Мне":s.firstName||"Участник "+(i+1),grams:s.cookedGrams}));
    if(extra)plates.push({name:"Гостям",grams:extra});
    const factor=split.potMultiplier+extra/meal.cookedWeightG;
    const ingredients=meal.ingredients.filter(i=>i.name===COOKING_WATER_NAME||isRealRecipeIngredient(i,meal))
        .map(i=>({...i,state:"сырой",weight:Math.round(toRawStoreGrams(i)*factor)}));
    if(!ingredients.length||!ingredients.every(i=>Number.isFinite(i.weight)&&i.weight>0))
        throw Error("Для общей готовки нужен вес продуктов.");
    const dish={plates,ingredients,steps:[],finish:[]};
    splitSteps(meal,ingredients,dish);
    return dish;
}

export function guestOrder(row,grams){
    if(!Number.isInteger(grams)||grams<0||grams>10000)throw Error("Укажите целое число от 0 до 10 000 г.");
    const {day,slot,id}=row;
    const latest=familyWeek().find(r=>r.day===day&&r.slot===slot);
    if(day<getTodayDayIndex()||latest?.id!==id||latest.extra!==row.extra)throw Error("Общее блюдо изменилось. Откройте неделю заново.");
    const meal=appState.weekPlan[day].meals.find(m=>m.slotKey===slot&&!m.isExtra&&!m.isOffPlan&&m.recipeId===id);
    const body={dateStr:dateOf(day),slotKey:slot,recipeId:id,grams,items:[]};
    if(!grams)return body;
    if(!meal?.cookedWeightG||isHeldPlanMeal(meal))throw Error("Проверьте состав и выход общего блюда.");
    for(const i of meal.ingredients||[]){
        if(!isRealRecipeIngredient(i,meal))continue;
        const raw=toRawStoreGrams(i);
        const {name}=groceryIdentity(i.name,raw!==Math.round(Number(i.weight??i.amount_g)||0));
        if(raw>0&&name)body.items.push({n:name,d:i.dept||"Бакалея и крупы",g:Math.max(1,Math.round(raw*grams/meal.cookedWeightG)),w:appState.weekStartDate,u:0});
    }
    if(!body.items.length)throw Error("Нет состава для расчёта покупок.");
    return body;
}

export function eligibleDinners(){
    if(!isSlotSharedInFamily("dinner")||getPlanExclusionError(userForSlot("dinner")?.preferencesText))return [];
    return filterMasterRecipesForUser("dinner",appState.user).filter(r=>r.meal_type==="Ужин"&&r.ingredients?.length&&r.recipe_id);
}
export function pickDinnerVoteCandidates(){
    const unique=new Map(eligibleDinners().map(r=>[r.recipe_id,r]));
    const pool=[...unique.values()].sort((a,b)=>scoreRecipeForUser(b,appState.user)-scoreRecipeForUser(a,appState.user)).slice(0,24);
    const chosen=[];
    while(chosen.length<2&&pool.length){
        const [r]=pool.splice(Math.floor(Math.random()*pool.length),1);
        chosen.push({recipe_id:r.recipe_id,title_ru:r.title_ru,kcal:Math.round(r.nutrition.serving_kcal),time_min:Number(r.total_time_min)||0});
    }
    return chosen;
}
export function scores(vote){
    return vote.candidates.map(cand=>{
        const values=Object.values(vote.votes||{}).map(v=>Number(v?.[cand.recipe_id])).filter(n=>[2,1,-1].includes(n));
        return {cand,total:values.reduce((sum,n)=>sum+n,0),voters:values.length};
    });
}
export function voteLeader(vote){
    const [first,second]=scores(vote).sort((a,b)=>b.total-a.total);
    return first?.total>0&&first.total>second?.total?first.cand:null;
}

function planSlots(rules,copy){
    const error=getPlanExclusionError(appState.user?.preferencesText);
    if(error) throw Error(error);
    if(appState.weekStartDate!==getWeekStartDateStr()) throw Error("Обновите меню на эту неделю.");
    const changes=[],pools=new Map(),usual=new Set(rules.usual),used=new Map();
    const slots=getMealDistribution(appState.user.mealsCount);
    const hidden=new Set((appState.weekTools?.avoid||[]).filter(a=>!a.week||a.week===appState.weekStartDate).map(a=>a.key));
    let remaining=rules.limit,missing=0;
    for(const day of appState.weekPlan){
        const index=day.dayIndex;
        if(index<getTodayDayIndex()||rules.skip.includes(index)||(copy&&copy.day!==index)) continue;
        for(const {slot,name,share} of slots){
            if(copy&&slot!==copy.slot) continue;
            const shared=isSlotSharedInFamily(slot);
            if(rules.sharedOnly&&!shared)continue;
            if(isSlotPinned(name)||day.meals.some(m=>!m.isExtra&&(m.name===name||(slot!=="snack"&&m.slotKey===slot)))) continue;
            if(shared&&(!rules.shared||isMeEatingOut(dateOf(index),slot)))continue;
            const sharedId=shared&&getSharedMealInfo(index,slot)?.recipeId;
            if(shared&&!sharedId){if(!rules.sharedOnly)missing++;continue;}
            if(shared&&slot==="snack"&&changes.some(c=>c.day===index&&c.entry.slotKey===slot))continue;
            if(!pools.has(slot)){
                const kind=copy?"dinner":slot;
                const pool=filterMasterRecipesForUser(kind,appState.user).filter(r=>r.ingredients?.length&&types[kind].includes(r.meal_type)&&
                    !hidden.has(r.recipe_id)&&(copy||rules.sharedOnly||(r.total_time_min>0&&r.total_time_min<=rules.minutes)));
                pools.set(slot,pool.sort((a,b)=>a.total_time_min-b.total_time_min));
            }
            const pool=pools.get(slot);
            const requested=copy?.id||sharedId;
            const repeats=pool.filter(r=>usual.has(r.recipe_id)).sort((a,b)=>(used.get(a.recipe_id)||0)-(used.get(b.recipe_id)||0));
            let r=requested?pool.find(r=>r.recipe_id===requested):repeats[0];
            if(!r&&!requested&&remaining>0) r=pool.find(x=>!used.has(x.recipe_id));
            if(!r){missing++;continue;}
            const entry=scaleMasterRecipeToMeal(r,name,slot,"routine_"+crypto.randomUUID(),Math.round(getDayNutritionStats(index).goal.kcal*share));
            if(isHeldPlanMeal(entry)){missing++;continue;}
            if(!requested&&!usual.has(r.recipe_id))remaining--;
            used.set(r.recipe_id,(used.get(r.recipe_id)||0)+1);
            changes.push({day:index,entry,reason:copy?"Копия ужина":shared?"Общее блюдо":usual.has(r.recipe_id)?"Привычное":"Новое"});
        }
    }
    return {changes,missing,rules,copy,week:appState.weekStartDate};
}

export const routinePreview=rules=>planSlots(rules);
export const copySharedMenu=()=>planSlots({usual:[],skip:[],limit:0,shared:true,sharedOnly:true,minutes:Infinity});
export function copyDinner(id,day){
    if(!id||!Number.isInteger(day))throw Error("Выберите ужин и дату.");
    const slot=isSlotSharedInFamily("dinner")?"lunch":"dinner";
    const draft=planSlots({usual:[],skip:[],limit:0,shared:false},{id,day,slot});
    if(!draft.changes.length)throw Error("Место занято или рецепт не подходит по ограничениям.");
    return draft;
}
const signature=changes=>JSON.stringify(changes.map(({day,entry})=>[day,entry.name,entry.recipeId,entry.kcal,entry.ingredients]));
export function commitRoutine(draft){
    const checked=planSlots(draft.rules,draft.copy);
    if(!checked.changes.length||draft.week!==checked.week||signature(draft.changes)!==signature(checked.changes))
        throw Error("Меню или ограничения изменились. Проверьте подбор заново.");
    const inserted=checked.changes.map(({day,entry})=>({day,entry,original:JSON.stringify(entry)}));
    const order=getMealDistribution(appState.user.mealsCount).map(s=>s.name);
    for(const {day,entry} of inserted){
        const meals=appState.weekPlan[day].meals;
        const next=meals.findIndex(m=>!m.isExtra&&order.indexOf(m.name)>order.indexOf(entry.name));
        meals.splice(next<0?meals.length:next,0,entry);
    }
    return ()=>{
        if(draft.week!==appState.weekStartDate||inserted.some(({day,entry,original})=>!appState.weekPlan[day]?.meals.includes(entry)||JSON.stringify(entry)!==original))
            throw Error("Добавленные блюда уже изменились. Отмена недоступна.");
        for(const {day,entry} of inserted){
            const meals=appState.weekPlan[day].meals;
            meals.splice(meals.indexOf(entry),1);
        }
    };
}

export const gear={oven:["Духовка",/духов|запека|запечь|противн/i],pan:["Сковорода",/сковород|обжар|пожар/i],
    pot:["Кастрюля",/кастрюл|сотейник/i],blender:["Блендер",/блендер|смузи|измельчител/i],
    microwave:["Микроволновка",/микроволн|свч/i],cooker:["Мультиварка",/мультиварк/i],grill:["Гриль",/грил/i]};
export function kitchenPlan(evenings,without,today=getTodayDayIndex()){
    const dates=[...new Set(evenings)].sort((a,b)=>a-b);
    if(dates.length!==2||dates.some(n=>!Number.isInteger(n)||n<0||n>6))throw Error("Выберите два разных вечера.");
    const sessions=dates.map(day=>({day,dishes:[],grams:0,containers:0,active:0,total:0,days:new Map(),prep:new Map()}));
    const unassigned=[];
    const masters=new Map(store.MASTER_RECIPES_DB.map(r=>[r.recipe_id,r]));
    for(const {dayIndex:day,meals} of appState.weekPlan){
        if(day<today)continue;
        for(const m of meals){
            if(m.eaten||m.isOffPlan||m.foodSource||m.prepared||isHeldPlanMeal(m))continue;
            if(!m.isExtra&&isSlotSharedInFamily(m.slotKey)&&isMeEatingOut(dateOf(day),m.slotKey))continue;
            const skip=reason=>unassigned.push({day,name:m.dishTitle,reason});
            const session=sessions.filter(s=>s.day>=today&&(s.day<day||(s.day===day&&m.slotKey==="dinner"))).at(-1);
            if(!session){skip("До первой готовки");continue;}
            if(!m.ingredients?.length||!(m.cookedWeightG>0)){skip("Нет состава или выхода");continue;}
            const master=masters.get(m.recipeId);
            const hours=(day-session.day)*24;
            if(hours&&(master?.shelfLifeEstimated||!(Number(master?.shelf_life_hours)>=hours))){skip("Проверьте срок хранения");continue;}
            const steps=m.isCustom&&!m.stepsStructured?.length?[]:buildDetailedCookingSteps(m);
            if(!steps.length&&without.length){skip("Техника неизвестна");continue;}
            const text=[m.dishTitle,m.shortDescription,...steps.map(s=>s.instruction)].join(" ");
            const missing=without.find(key=>gear[key]?.[1].test(text));
            if(missing){skip("Нужна техника или посуда · "+gear[missing][0]);continue;}
            const key=JSON.stringify([m.recipeId,m.dishTitle,m.ingredients.map(i=>[i.name,i.state]),m.stepsStructured]);
            let dish=session.dishes.find(d=>d.key===key);
            if(!dish){
                dish={key,name:m.dishTitle,portions:0,grams:0,items:new Map(),steps:[],finish:[],dates:[],batch:[]};
                session.dishes.push(dish);
                const prep=master?.prep_time_min,total=master?.total_time_min;
                session.active=session.active!=null&&Number.isFinite(prep)?session.active+prep:null;
                session.total=session.total!=null&&total>0?session.total+Number(total):null;
            }
            dish.batch.push(m);
            const portions=m.homeRecipe?.count||1;
            dish.portions+=portions;dish.grams+=m.cookedWeightG;
            dish.dates.push({day,portions,grams:m.cookedWeightG});
            session.grams+=m.cookedWeightG;
            if(day>session.day)session.containers+=portions;
            session.days.set(day,(session.days.get(day)||0)+m.cookedWeightG);
            for(const i of m.ingredients){
                const grams=toRawStoreGrams(i);
                dish.items.set(i.name,(dish.items.get(i.name)||0)+grams);
                const item=session.prep.get(i.name)||{grams:0,dishes:new Set()};
                item.grams+=grams;item.dishes.add(key);session.prep.set(i.name,item);
            }
        }
    }
    for(const session of sessions)for(const dish of session.dishes){
        const [first]=dish.batch;
        const ingredients=first.ingredients.map((ing,i)=>({...ing,state:"сырой",
            weight:dish.batch.reduce((sum,m)=>sum+toRawStoreGrams(m.ingredients[i]),0)}));
        splitSteps(first,ingredients,dish);
        delete dish.batch;
    }
    return {sessions,unassigned};
}

export function cookingResult(session,active,total,grams){
    if(![active,total,grams].every(Number.isSafeInteger)||active<0||total<1||total>1440||active>total||grams<1)
        throw Error("Укажите минуты и выход в граммах. Активное время не может быть больше общего.");
    return {active,total,grams,timeDiff:session.total==null?null:total-session.total,yieldDiff:grams-session.grams};
}

const money=n=>Math.round(n*100)/100;
export function priceReport(lines,quotes){
    let covered=0,seller=0,base=0,compared=0,check=0,quoted=0;
    const differentCounts=[];
    let delta=0,changed=false;
    const rows=[];
    for(const row of lines){
        const {neededGrams,totalRub}=row.purchase;
        if(!(neededGrams>0)||row.isDeferred||row.isChecked) continue;
        const q=quotes[row.id]||{};
        const valid=Number.isFinite(q.price)&&q.price>0&&Number.isInteger(q.pack)&&q.pack>0;
        const units=valid?Math.ceil(neededGrams/q.pack):null;
        const cost=valid?money(units*q.price):null;
        if(Number.isFinite(q.after)&&q.after>=0){
            changed=true;
            delta+=valid?money(Math.ceil(q.after/q.pack)*q.price)-cost:NaN;
        }
        if(valid){seller+=cost;covered++;}
        if(valid&&q.count!=null&&units!==q.count)differentCounts.push(row.name);
        else if(valid&&Number.isFinite(totalRub)&&Number.isFinite(q.receipt)&&q.receipt>=0){
            compared++;base+=totalRub;quoted+=cost;check+=q.receipt;
        }
        rows.push({id:row.id,name:row.name,neededGrams,units,cost,base:totalRub});
    }
    return {rows,covered,seller:money(seller),complete:!!rows.length&&covered===rows.length,compared,differentCounts,
        delta:changed&&Number.isFinite(delta)?money(delta):null,
        sellerError:compared?money(Math.abs(quoted-check)):null,baseError:compared?money(Math.abs(base-check)):null};
}
