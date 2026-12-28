import test from "node:test";
import assert from "node:assert/strict";

const local = new Map();
const remote = {};
globalThis.localStorage = { getItem:key=>local.get(key)??null,setItem:(key,value)=>local.set(key,value) };
globalThis.window = { Telegram:{WebApp:{
    initData:"fake-personal-purchase-transfer",initDataUnsafe:{user:{id:8181}},
    ready(){},expand(){},CloudStorage:{
        getItems(keys,cb){cb(null,Object.fromEntries(keys.map(key=>[key,remote[key]||""])));}
    }
}} };

const {appState,CloudSync}=await import("../src/storage.js");
const {getWeekStartDateStr}=await import("../src/math.js");

test("cloud purchases transfer current personal baselines, preserve legacy absent values and honor explicit reset",async()=>{
    const week=getWeekStartDateStr();
    const scope="personal:"+week;
    const personal={ "i:рис":[300,100,50], "i:пакет":true };
    const prior={ "i:рыба":[250,0,0] };
    const profile={u:{name:"Test",age:25,height:175,weight:75},ws:week,ts:12345};
    const publish=(ts,meta)=>Object.assign(remote,{
        nx_p:JSON.stringify({...profile,ts}),
        nx_w:JSON.stringify(Array.from({length:7},()=>[])),
        nx_m:JSON.stringify(meta)
    });

    appState.groceryPurchases={"personal:2010-01-04":prior,"family:fake-other-scope":{"i:рис":[999,0,0]}};
    publish(12345,{gp:personal});
    assert.equal(await CloudSync.pull(),true);
    assert.deepEqual(appState.groceryPurchases[scope],personal);
    assert.deepEqual(JSON.parse(CloudSync.packState().nx_m).gp,personal);

    publish(12346,{});
    assert.equal(await CloudSync.pull(),true);
    assert.deepEqual(appState.groceryPurchases[scope],personal,"legacy cloud data missing gp is not an instruction to reset");

    publish(12347,{gp:{}});
    assert.equal(await CloudSync.pull(),true);
    assert.deepEqual(appState.groceryPurchases[scope],{},"a confirmed cloud reset clears only its active personal scope");
    assert.deepEqual(appState.groceryPurchases["personal:2010-01-04"],prior);
    assert.deepEqual(appState.groceryPurchases["family:fake-other-scope"],{"i:рис":[999,0,0]});
});
