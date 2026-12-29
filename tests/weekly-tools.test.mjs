import test from "node:test";
import assert from "node:assert/strict";
globalThis.window ||= {};
globalThis.localStorage ||= {getItem:()=>null,setItem(){}};
const {appState,store}=await import("../src/storage.js");
const {familyStore,computeFamilyPortionSplit}=await import("../src/family.js");
const {getWeekStartDateStr,getTodayDayIndex}=await import("../src/math.js");
const {routinePreview,commitRoutine,kitchenPlan,priceReport,copyDinner,familyWeek}=await import("../src/weeklyTools.js");
const today=getTodayDayIndex();
const rice={recipe_id:"rice",meal_type:"Ужин",title_ru:"Рис с овощами",total_time_min:18,prep_time_min:6,shelf_life_hours:48,
 nutrition:{serving_kcal:400,serving_protein_g:10,serving_fat_g:5,serving_carbs_g:70},
 ingredients:[{name:"Рис",amount_g:100,state:"сырой",dept:"Бакалея и крупы"}]};
const meal={id:"a",slotKey:"dinner",name:"Ужин",dishTitle:rice.title_ru,recipeId:"rice",kcal:400,cookedWeightG:250,rawWeightG:100,
 ingredients:[{name:"Рис",weight:100,state:"сырой"}],stepsStructured:[{instruction:"Сварите рис в кастрюле."},{stage_name:"Подача",instruction:"Подайте на тарелке."}]};
function seed(){
 familyStore.family=null;
 Object.assign(appState,{user:{mealsCount:3},weekStartDate:getWeekStartDateStr(),pinnedSlots:{},weekTools:{},weekPlan:Array.from({length:7},(_,dayIndex)=>({dayIndex,meals:[],planTarget:{dailyKcal:2000,protein:110,fat:70,carbs:230}}))});
 store.MASTER_RECIPES_DB=[rice,{...rice,recipe_id:"other",title_ru:"Щи",total_time_min:65}];
}
const rules={skip:[],minutes:20,usual:["rice"],limit:0,shared:false};
test("hints are opt-in, respect the local hour, stop on action and return in the next cycle",async()=>{
 seed();
 const {dueHint,finishHint}=await import("../src/weekHints.js");
 const now=new Date(2026,11,21,19,0),week=getWeekStartDateStr(now);
 appState.weekStartDate=week;
 store.groceryScope="personal";
 appState.groceryList={a:[{name:"Рис",weight:600,purchase:{neededGrams:600}}]};
 appState.groceryInputs={};
 assert.equal(dueHint(now),null);
 const hints=appState.weekTools.reminders={shopping:{enabled:true,day:0,hour:20},stock:{enabled:true,day:1,hour:7}};
 assert.equal(dueHint(now),null);
 now.setHours(20);
 assert.equal(dueHint(now),"shopping");
 finishHint("shopping","done",now);
 assert.equal(dueHint(now),null);
 now.setDate(22);
 assert.equal(dueHint(now),"stock");
 appState.groceryInputs={"Рис":{stockWeek:week,stockGrams:100}};
 assert.equal(dueHint(now),null);
 now.setDate(28);
 assert.equal(dueHint(now),null);
 appState.weekStartDate=getWeekStartDateStr(now);
 assert.equal(dueHint(now),"shopping");
 hints.shopping.enabled=false;
 assert.equal(dueHint(now),null);
 hints.breakfast={enabled:true,hour:19};
 appState.weekPlan[1].meals=[{...meal,slotKey:"breakfast",name:"Завтрак"}];
 assert.equal(dueHint(now),"breakfast");
 finishHint("breakfast","skipped",now);
 assert.equal(dueHint(now),null);
});
test("shared cooking scales raw food once, splits measured yield and rejects stale portions",async()=>{
 seed();
 const {sharedCooking,divideDish}=await import("../src/weeklyTools.js");
 appState.weekPlan[today].meals=[meal];
 const f=familyStore.family={id:"test",myTgId:1,sharedSlots:["dinner"],
   members:[{tgId:1,portionWeight:0.5},{tgId:2,portionWeight:0.4},{tgId:3,role:"shopper_only"}],
   sharedMeals:{[today+":dinner"]:{recipeId:"rice",dishTitle:meal.dishTitle}}};
 const row=familyWeek()[0],batch=sharedCooking(row);
 assert.deepEqual(batch.plates.map(p=>p.grams),[250,200]);
 assert.equal(batch.ingredients[0].weight,180);
 assert.deepEqual(divideDish([100,80],451),[251,200]);
 assert.throws(()=>divideDish([100,0],451));
 assert.equal(meal.ingredients[0].weight,100);
 f.members[1].portionWeight=.5;
 assert.throws(()=>sharedCooking(row));
 f.members[0].role="shopper_only";
 assert.throws(()=>sharedCooking(row));
});
test("family plates add up to cooked weight and use the original portion when the cook eats out",()=>{
 seed();
 const key=getWeekStartDateStr()+":dinner";
 const f=familyStore.family={id:"test",myTgId:1,sharedSlots:["dinner"],
   members:[{tgId:1,portionWeight:0.4},{tgId:2,portionWeight:0.3},{tgId:3,portionWeight:0.3}]};
 const all=computeFamilyPortionSplit(meal,0);
 assert.equal(all.totalCookedG,625);
 assert.equal(all.splits.reduce((sum,s)=>sum+s.cookedGrams,0),all.totalCookedG);
 assert.equal(all.splits.reduce((sum,s)=>sum+s.sharePct,0),100);
 f.eatingOut={[key]:[1]};
 assert.equal(computeFamilyPortionSplit(meal,0).totalCookedG,375);
 f.eatingOut[key]=[1,2];
 assert.equal(computeFamilyPortionSplit(meal,0).totalCookedG,188);
 f.eatingOut[key]=[1,2,3];
 assert.equal(computeFamilyPortionSplit(meal,0).totalCookedG,0);
});
test("fill only missing slots, preserve entered meals, respect time, skipped days and stale edits",()=>{
 seed();
 const fixed={...meal,slotKey:"breakfast",name:"Завтрак",eaten:true};
 appState.weekPlan[today].meals=[fixed];
 assert.equal(routinePreview({...rules,skip:[today]}).changes.some(x=>x.day===today),false);
 assert.equal(routinePreview({...rules,minutes:10}).changes.length,0);
 const draft=routinePreview(rules);
 assert.equal(draft.changes.length,7-today);
 assert.equal(appState.weekPlan[today].meals.length,1);
 const undo=commitRoutine(draft);
 assert.equal(appState.weekPlan[today].meals[0],fixed);
 assert.equal(appState.weekPlan[today].meals[1].recipeId,"rice");
 undo();
 assert.deepEqual(appState.weekPlan[today].meals,[fixed]);
 appState.weekPlan[today].meals.push(meal);
 assert.throws(()=>commitRoutine(draft));
});
test("gap fill keeps meal order and undo preserves unrelated edits",()=>{
 seed();
 const day=appState.weekPlan[today];
 day.meals=[structuredClone(meal)];
 store.MASTER_RECIPES_DB.push({...rice,recipe_id:"morning",meal_type:"Завтрак"});
 const draft=routinePreview({...rules,usual:["morning"]});
 const undo=commitRoutine(draft);
 assert.deepEqual(day.meals.map(m=>m.slotKey),["breakfast","dinner"]);
 day.meals[1].eaten=true;
 undo();
 assert.equal(day.meals[0].eaten,true);
});
test("no new dish over the weekly allowance, no bypass of exclusions or shared slot",()=>{
 seed();
 assert.equal(routinePreview({...rules,usual:[]}).changes.length,0);
 assert.equal(routinePreview({...rules,usual:[],limit:1}).changes.length,1);
 appState.user.preferencesText="рис";
 assert.equal(routinePreview(rules).changes.length,0);
 appState.user.preferencesText="";
 familyStore.family={id:"test",sharedSlots:["dinner"],members:[],sharedMeals:{[today+":dinner"]:{recipeId:"rice"}}};
 assert.equal(routinePreview(rules).changes.length,0);
 assert.equal(routinePreview({...rules,shared:true}).changes.length,1);
});
test("copy a voted dinner only into a free personal slot with matching ingredients",()=>{
 seed();appState.user.preferencesText="рис";
 assert.throws(()=>copyDinner("rice",today));
 appState.user.preferencesText="";
 const draft=copyDinner("rice",today);
 commitRoutine(draft);
 assert.throws(()=>copyDinner("rice",today));
});
test("copy an agreed menu by date, never copy a private slot or overwrite a changed agreement",async()=>{
 seed();
 const {copySharedMenu}=await import("../src/weeklyTools.js");
 familyStore.family={id:"test",myTgId:1,members:[{tgId:1}],sharedSlots:["dinner"],
   sharedMeals:{[today+":dinner"]:{recipeId:"rice",dishTitle:"Рис"}}};
 const draft=copySharedMenu();
 assert.equal(draft.changes.length,1);
 assert.equal(draft.changes[0].entry.slotKey,"dinner");
 familyStore.family.sharedMeals[today+":dinner"].recipeId="other";
 assert.throws(()=>commitRoutine(draft));
 appState.user.preferencesText="рис";
 assert.equal(copySharedMenu().changes.length,0);
});
test("two kitchen sessions split portions and serving steps, leave unavailable equipment unresolved",()=>{
 seed();
 appState.weekPlan[0].meals=[meal];
 appState.weekPlan[1].meals=[{...meal,id:"b"}];
 appState.weekPlan[3].meals=[{...meal,id:"c",prepared:true}];
 appState.weekPlan[6].meals=[{...meal,id:"d"}];
 const plan=kitchenPlan([0,3],[],0);
 assert.equal(plan.sessions[0].grams,500);
 assert.equal(plan.sessions[0].containers,1);
 assert.equal(plan.sessions[0].dishes.length,1);
 assert.equal(plan.sessions[0].dishes[0].finish.length,1);
 assert.equal(plan.sessions[0].active,6);
 assert.equal(plan.sessions[0].total,18);
 assert.equal(plan.unassigned.length,1);
 store.MASTER_RECIPES_DB=[{...rice,shelfLifeEstimated:true}];
 assert.equal(kitchenPlan([0,3],[],0).sessions[0].grams,250);
 assert.equal(kitchenPlan([0,3],["pot"],0).sessions[0].dishes.length,0);
 assert.throws(()=>kitchenPlan([2,2],[],0));
});
test("cooking observations require active time within elapsed time and a positive yield",async()=>{
 const {cookingResult}=await import("../src/weeklyTools.js");
 const session={grams:720,total:60};
 assert.deepEqual(cookingResult(session,23,54,705),{active:23,total:54,grams:705,timeDiff:-6,yieldDiff:-15});
 assert.throws(()=>cookingResult(session,60,30,705));
 assert.throws(()=>cookingResult(session,30,60,0));
 assert.equal(cookingResult({...session,total:null},23,54,705).timeDiff,null);
});
test("family overview shares only agreed dishes and attendance for that date, not profiles",()=>{
 seed();
 const key=appState.weekStartDate+":dinner";
 familyStore.family={id:"test",myTgId:1,sharedSlots:["dinner"],sharedMeals:{"0:dinner":{recipeId:"rice",dishTitle:"Рис"},"1:dinner":{recipeId:"rice",dishTitle:"Рис"}},
    members:[{tgId:1,dailyKcal:2000},{tgId:2,dailyKcal:2000,firstName:"private"},{tgId:3,role:"shopper_only"}],eatingOut:{[key]:[2]}};
 appState.weekPlan[0].meals=[meal,{...meal,name:"Личное",isExtra:true}];appState.weekPlan[1].meals=[meal];
 const rows=familyWeek();
 assert.deepEqual(rows.map(x=>x.people),[1,2]);
 assert.deepEqual(rows.map(x=>x.grams),[250,500]);
 assert.doesNotMatch(JSON.stringify(rows),/private|Личное|tgId|dailyKcal/);
 familyStore.family.members[1].preferencesText="private";
 assert.equal(familyWeek()[0].grams,null);
 familyStore.family.myTgId=3;
 assert.deepEqual(familyWeek(),[]);
});
test("dinner vote requires two distinct choices and a unique positive leader",async()=>{
 seed();
 const {pickDinnerVoteCandidates,voteLeader}=await import("../src/weeklyTools.js");
 familyStore.family={id:"test",myTgId:1,sharedSlots:["dinner"],members:[{tgId:1}]};
 store.MASTER_RECIPES_DB.push(rice,{...rice,recipe_id:"third"});
 const candidates=pickDinnerVoteCandidates();
 assert.equal(new Set(candidates.map(x=>x.recipe_id)).size,2);
 assert.equal(candidates.length,2);
 const [a,b]=candidates.map(x=>x.recipe_id);
 const vote={candidates,votes:{}};
 assert.equal(voteLeader(vote),null);
 vote.votes={1:{[a]:1},2:{[b]:1}};
 assert.equal(voteLeader(vote),null);
 vote.votes[1][a]=2;
 assert.equal(voteLeader(vote).recipe_id,a);
 vote.votes={1:{[a]:-1}};
 assert.equal(voteLeader(vote),null);
 store.MASTER_RECIPES_DB=[rice,rice,rice];
 assert.equal(pickDinnerVoteCandidates().length,1);
});
test("twenty synthetic receipt lines and a replacement across a pack boundary",()=>{
 const lines=Array.from({length:20},(_,i)=>({id:String(i),name:"Товар "+i,purchase:{neededGrams:501,totalRub:210}}));
 const quotes=Object.fromEntries(lines.map(r=>[r.id,{price:100,pack:500,receipt:199}]));
 const result=priceReport(lines,quotes);
 assert.equal(result.covered,20);
 assert.equal(result.seller,4000);
 assert.equal(result.sellerError,20);
 assert.equal(result.baseError,220);
 quotes["0"].after=500;quotes["1"].after=999;
 assert.equal(priceReport(lines,quotes).delta,-100);
 quotes["2"].after=0;
 assert.equal(priceReport(lines,quotes).delta,-300);
 delete quotes["2"].price;
 assert.equal(priceReport(lines,quotes).delta,null);
});
test("guest grams add raw ingredients to shared groceries only, stale dishes rejected",async()=>{
 seed();
 const {previewGroceries}=await import("../src/planner.js");
 const {guestOrder}=await import("../src/weeklyTools.js");
 const f=familyStore.family={id:"test",myTgId:1,members:[{tgId:1}],sharedSlots:["dinner"],
   sharedMeals:{[today+":dinner"]:{recipeId:"rice",dishTitle:"Рис"}}};
 appState.weekPlan[today].meals=[meal];
 const row=familyWeek()[0];
 const draft=guestOrder(row,125);
 assert.equal(draft.items[0].g,50);
 f.guestGroceries=draft.items;
 store.groceryScope="family";
 assert.equal([...previewGroceries(null,null,7).values()][0].weight,150);
 store.groceryScope="personal";
 assert.equal([...previewGroceries(null,null,7).values()][0].weight,100);
 assert.throws(()=>guestOrder(row,10001));
 f.sharedMeals[today+":dinner"].recipeId="changed";
 assert.throws(()=>guestOrder(row,125));
});
test("a shopping invitation shows only aggregate products, never mixes in my meals or pantry",async()=>{
 seed();
 const {previewGroceries}=await import("../src/planner.js");
 appState.weekPlan[today].meals=[meal];
 const f={id:"test",myRole:"shopper_only",groceryChecks:{},groceryContrib:[{n:"Огурцы",d:"Овощи",g:333,w:appState.weekStartDate,u:0}]};
 familyStore.family=f;
 store.groceryScope="family";
 const rows=[...previewGroceries(null,null,7).values()];
 assert.deepEqual(rows.map(x=>[x.name,x.weight]),[["Огурцы",333]]);
 store.groceryScope="personal";
});
test("receipt compares full packs on identical lines only and flags missing quotes",()=>{
 const rows=[{id:"rice",name:"Рис",purchase:{neededGrams:501,totalRub:135}},{id:"tea",name:"Чай",purchase:{neededGrams:100,totalRub:null}}];
 const r=priceReport(rows,{rice:{pack:500,price:90,receipt:175}});
 const different=priceReport(rows,{rice:{pack:500,price:90,receipt:90,count:1}});
 assert.equal(different.compared,0);
 assert.equal(different.differentCounts.length,1);
 assert.equal(r.seller,180);
 assert.equal(r.covered,1);
 assert.equal(r.rows[0].units,2);
 assert.equal(r.sellerError,5);
 assert.equal(r.baseError,40);
 assert.equal(r.complete,false);
 assert.equal(priceReport(rows,{}).sellerError,null);
 assert.equal(priceReport(rows,{rice:{pack:500,price:-2}}).covered,0);
});
