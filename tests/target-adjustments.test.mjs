import test from "node:test";
import assert from "node:assert/strict";
globalThis.window ||= {};
globalThis.localStorage = { getItem:()=>null,setItem(){} };
const { appState, store, getDayTypeTargets, getDayNutritionStats, ensureCurrentWeekRollover } = await import("../src/storage.js");
const { computeProAutopilotTargets } = await import("../src/planner.js");
const { previewAdjustment, commitAdjustment } = await import("../src/targetAdjustments.js");
const baseline=structuredClone(appState);
function setup(t){
    t.mock.timers.enable({apis:["Date"], now:new Date(2026,11,25,12)});
    const base={dailyKcal:2000,protein:120,fat:60,carbs:245};
    Object.assign(appState,structuredClone(baseline),{
        user:{goal:"maintain",sportTypes:["strength"],trainingDays:{0:"strength",5:"strength"}},
        targets:base,activeTargets:base,idealTargets:base,weekStartDate:"2026-12-21",
        weekPlan:Array.from({length:7},()=>({meals:[],planTarget:{...base,source:"autopilot"}})),
        checkIns:[10,14,18,24].map((day,i)=>({date:"2026-12-"+day,weight:65+i}))
    });
    store.proStatus={isPro:true};
    appState.weekPlan[4].meals=[{id:"extra",eaten:true,isExtra:true,kcal:2813}];
    appState.weekPlan[5].meals=[{id:"saved",prepared:true,kcal:500}];
}

test("four dated targets survive Monday, without a second cut or changes to past or prepared food",t=>{
    setup(t);
    const plan=previewAdjustment("rebalance");
    assert.deepEqual(plan.rows.map(r=>r.date),["2026-12-26","2026-12-27","2026-12-28","2026-12-29"]);
    assert.equal(plan.rebalance.dailyOffset,150);
    const before=structuredClone(appState.weekPlan);
    assert.ok(commitAdjustment(plan));
    assert.deepEqual(appState.weekPlan.slice(0,5),before.slice(0,5));
    assert.deepEqual(appState.weekPlan[5].meals,before[5].meals);
    assert.equal(appState.activeTargets.dailyKcal,2000);
    assert.equal(getDayNutritionStats(5).goal.kcal,plan.rows[0].target.dailyKcal);
    assert.ok(!commitAdjustment(plan));
    t.mock.timers.tick(86400000);
    const sat=getDayTypeTargets(5);
    assert.equal(computeProAutopilotTargets(sat,appState.user,{"2026-12-25":{eatenKcal:2813,goalKcal:2000}},[],true).targets.dailyKcal,sat.dailyKcal);
    t.mock.timers.tick(2*86400000);
    assert.ok(ensureCurrentWeekRollover());
    assert.equal(getDayNutritionStats(0).goal.kcal,plan.rows[2].target.dailyKcal);
    assert.equal(getDayTypeTargets(0).dailyKcal,plan.rows[2].target.dailyKcal);
    assert.equal(getDayTypeTargets(2).dailyKcal,getDayTypeTargets(2,appState.targets,null).dailyKcal);
    t.mock.timers.tick(7*86400000);
    assert.ok(ensureCurrentWeekRollover());
    assert.equal(getDayNutritionStats(0).goal.kcal,getDayTypeTargets(0,appState.targets,null).dailyKcal);
    assert.ok(!appState.rebalance);
});

test("weight change updates active, ideal, diary and regenerated goals only once per set of measurements",t=>{
    setup(t);
    const before=structuredClone(appState.weekPlan);
    const plan=previewAdjustment("weight");
    assert.ok(plan.base.dailyKcal<2000);
    assert.ok(commitAdjustment(plan));
    assert.deepEqual(appState.weekPlan.slice(0,4),before.slice(0,4));
    assert.deepEqual(appState.weekPlan[4].meals,before[4].meals);
    assert.equal(appState.idealTargets.dailyKcal,plan.base.dailyKcal);
    assert.equal(appState.activeTargets.dailyKcal,plan.base.dailyKcal);
    const stats=getDayNutritionStats(4);
    assert.equal(stats.goal.kcal,plan.rows[0].target.dailyKcal);
    const regen=computeProAutopilotTargets(getDayTypeTargets(4),appState.user,{},appState.checkIns,true);
    assert.equal(regen.targets.dailyKcal,stats.goal.kcal);
    assert.ok(!commitAdjustment(plan));
    assert.ok(!previewAdjustment("weight").rows.length);
});

test("expired preview, insufficient data and revoked PRO cannot apply a change",t=>{
    setup(t);
    const plan=previewAdjustment("rebalance");
    appState.weekPlan[4].meals[0].kcal=1000;
    assert.ok(!commitAdjustment(plan));
    const weight=previewAdjustment("weight");
    store.proStatus.isPro=false;
    assert.ok(!commitAdjustment(weight));
    store.proStatus.isPro=true;
    appState.checkIns.pop();
    assert.equal(previewAdjustment("weight").rows.length,0);
    assert.equal(appState.activeTargets.dailyKcal,2000);
});
