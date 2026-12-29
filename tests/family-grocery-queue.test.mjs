import test from "node:test";
import assert from "node:assert/strict";

const local = new Map();
const network = { onLine: true };
const timers = new Map();
const actor = 77;
const makeFamily = id => ({ id, name: id, myTgId: actor, members: [], urgentItems: [], groceryChecks: {} });
const serverFamilies = new Map([["home",makeFamily("home")],["other",makeFamily("other")]]);
let activeFamily = "home";
let failOnce = false;
const requests = [];
Object.defineProperty(globalThis, "navigator", { configurable:true, value:network });
globalThis.document = { addEventListener() {}, getElementById() { return null; } };
globalThis.window = { addEventListener(type,cb){timers.set(type,cb);}, Telegram: { WebApp: {
    initData:"synthetic", initDataUnsafe:{user:{id:actor,first_name:"Test"}}, ready(){}, expand(){}
} } };
globalThis.localStorage = { getItem:key=>local.get(key)??null, setItem:(key,value)=>local.set(key,value) };

const {familyStore}=await import("../src/family.js");
const {appState,accountKey}=await import("../src/storage.js");
const {
    getFamilyStoreUrgents, submitFamilyStoreUrgent, submitFamilyStoreUrgentCheck,
    submitFamilyStoreCheck, getPendingFamilyStoreChecks, flushStoreOfflineQueue, initStoreModeSystem,
    onFamilyUpdateInStoreMode
} = await import("../src/storeMode.js");
const scopedKey=accountKey("nutrix_store_offline_queue_v1");
function setFamily(id) {
    activeFamily=id;
    familyStore.family=structuredClone(serverFamilies.get(id));
}
const queue=()=>JSON.parse(local.get(scopedKey)||"[]");
const waitFor=async(fn,max=4000)=>{
    const until=Date.now()+max;
    while(Date.now()<until){if(fn())return;await new Promise(resolve=>setTimeout(resolve,10));}
    assert.ok(fn(),"condition timed out");
};

globalThis.fetch = async (url,opts={})=>{
    const pathname=new URL(url).pathname;
    if (pathname === "/family/me") return Response.json({family:structuredClone(serverFamilies.get(activeFamily))});
    assert.equal(pathname,"/family/grocery/sync");
    const body=JSON.parse(opts.body);
    requests.push(body);
    if (String(body.expectedFamilyId)!==activeFamily) return Response.json({code:"family_scope_changed"},{status:409});
    const family=serverFamilies.get(activeFamily);
    if(body.toggleCheck&&body.itemKey.endsWith("|999")){
        return Response.json({code:"grocery_conflict",family},{status:409});
    }
    if (body.addUrgent) {
        const id=activeFamily+":"+actor+":"+body.requestId;
        if (!family.urgentItems.some(row=>row.id===id)) family.urgentItems.push({id,name:body.name,note:body.note,checked:false,addedByTgId:actor,createdAt:Date.now()});
    }
    if (body.toggleUrgentId) {
        const item=family.urgentItems.find(row=>row.id===body.toggleUrgentId);
        if (item) item.checked=Boolean(body.checked);
    }
    if (body.toggleCheck) family.groceryChecks[body.itemKey]={checked:Boolean(body.checked)};
    if (failOnce) {
        failOnce=false;
        return Response.json({ error:"server accepted add but response failed" },{status:503});
    }
    return Response.json({ family:structuredClone(family) });
};

test("shopping queue retries online failures by stable urgent ID without personal or family duplicates",async()=>{
    setFamily("home");
    initStoreModeSystem();
    await new Promise(resolve=>setTimeout(resolve,10));
    failOnce=true;
    const personalBefore=structuredClone(appState.customGroceries);
    assert.equal(submitFamilyStoreUrgent("Соль для засолки","две пачки",true),true);
    assert.equal(queue().length,1);
    assert.equal(getFamilyStoreUrgents().length,1);
    assert.equal(getFamilyStoreUrgents()[0].note,"две пачки");
    assert.equal(getFamilyStoreUrgents()[0].checked,true);
    await waitFor(()=>requests.length>=1);
    const first=structuredClone(requests[0]);
    // A poll returns the canonical copy despite the lost POST response.
    setFamily("home");
    assert.equal(getFamilyStoreUrgents().length,1);
    await waitFor(()=>queue().length===0);
    const again=requests.filter(r=>r.requestId===first.requestId);
    assert.equal(again.length,2);
    assert.ok(again.every(x=>x.addUrgent&&!x.toggleUrgentId));
    const mark=requests.find(x=>x.toggleUrgentId===familyStore.family.urgentItems[0].id);
    assert.equal(mark.expectedVersion,0);
    assert.notEqual(mark.requestId,first.requestId);
    assert.equal(familyStore.family.urgentItems.length,1);
    assert.equal(familyStore.family.urgentItems[0].checked,true);
    assert.deepEqual(appState.customGroceries,personalBefore);
});

test("offline edits are isolated by family, merged in order, and reset keeps the urgent row",async()=>{
    network.onLine=false;
    setFamily("home");
    assert.equal(submitFamilyStoreUrgent("Рис","1 кг"),true);
    assert.equal(submitFamilyStoreCheck("nx2|week|rice|250",true),true);
    assert.equal(submitFamilyStoreCheck("nx2|week|rice|250",false),true);
    assert.equal(getPendingFamilyStoreChecks().length,1);
    assert.equal(familyStore.pendingGroceryChecks[0].checked,false);
    const count=requests.length;
    setFamily("other");
    network.onLine=true;
    onFamilyUpdateInStoreMode();
    await flushStoreOfflineQueue();
    assert.equal(requests.length,count);
    assert.equal(getFamilyStoreUrgents().length,0);
    assert.equal(getPendingFamilyStoreChecks().length,0);
    assert.equal(familyStore.pendingGroceryChecks.length,0);
    assert.ok(queue().length>0,"old family's unsent entries were kept");
    setFamily("home");
    onFamilyUpdateInStoreMode();
    await waitFor(()=>queue().length===0);
    const found=getFamilyStoreUrgents().find(item=>item.name==="Рис");
    assert.ok(found);
    assert.ok(requests.slice(count).every(request=>request.expectedFamilyId==="home"));
    assert.equal(serverFamilies.get("other").urgentItems.length,0);
    const checked=getFamilyStoreUrgents().find(item=>item.checked);
    assert.equal(submitFamilyStoreUrgentCheck(checked.id,false),true);
    await waitFor(()=>queue().length===0);
    assert.equal(getFamilyStoreUrgents().find(item=>item.id===checked.id).checked,false);
    assert.equal(getFamilyStoreUrgents().find(item=>item.id===checked.id).note,"две пачки");
    assert.ok(requests.every(request=>!request.clearChecks),"reset could not request deletion");
});

test("unavailable local storage does not acknowledge or send an unsaved urgent entry",async()=>{
    const before=requests.length;
    const original=localStorage.setItem;
    localStorage.setItem=()=>{throw Error("quota");};
    try{
        assert.equal(submitFamilyStoreUrgent("Не потерять эту строку"),false);
        assert.ok(!getFamilyStoreUrgents().some(item=>item.name==="Не потерять эту строку"));
        assert.equal(requests.length,before);
    }finally{localStorage.setItem=original;}
});

test("reconnect rechecks access and preserves another buyer's amount while merging an independent purchase",async()=>{
    setFamily("home");
    const remote=serverFamilies.get("home");
    const prefix="nx2|2026-12-21|r|рис|";
    const oil="nx2|2026-12-21|o|масло|300";
    network.onLine=false;
    submitFamilyStoreCheck(prefix+"250",true);
    submitFamilyStoreCheck(oil,true);
    remote.groceryChecks[prefix+"500"]={checked:true,actorTgId:78};
    const count=requests.length;
    network.onLine=true;
    await flushStoreOfflineQueue();
    assert.deepEqual(requests.slice(count).map(r=>r.itemKey),[oil]);
    assert.equal(queue().length,0);
    assert.equal(familyStore.family.groceryChecks[prefix+"500"].checked,true);
    network.onLine=false;
    submitFamilyStoreCheck(oil,true);
    network.onLine=true;
    await flushStoreOfflineQueue();
    assert.equal(requests.length,count+1,"already confirmed click is not repeated");
});

test("a stale write carries its original version and is not retried on conflict",async()=>{
    const prefix="nx2|2026-12-21|t|чай|";
    const home=serverFamilies.get("home");
    home.groceryVersions={[prefix]:3};
    setFamily("home");
    const count=requests.length;
    home.groceryVersions[prefix]=4;
    home.groceryChecks[prefix+"400"]={checked:true,actorTgId:78};
    submitFamilyStoreCheck(prefix+"999",true);
    await waitFor(()=>requests.length>count);
    assert.equal(requests[count].expectedVersion,3);
    assert.ok(requests[count].requestId);
    await waitFor(()=>!queue().length);
    assert.equal(familyStore.family.groceryVersions[prefix],4);
    assert.equal(familyStore.family.groceryChecks[prefix+"400"].checked,true);
});
test("revocation received by an earlier poll cancels the queued write before rejoining",async()=>{
    setFamily("home");network.onLine=false;
    submitFamilyStoreCheck("nx2|week|tea|125",true);
    familyStore.family=null;
    onFamilyUpdateInStoreMode();
    assert.equal(queue().length,0);
    setFamily("home");network.onLine=true;
    const count=requests.length;
    await flushStoreOfflineQueue();
    assert.equal(requests.length,count);
});
test("confirmed removal while offline discards queued operations without writing to the family",async()=>{
    setFamily("home");
    const count=requests.length;
    network.onLine=false;
    submitFamilyStoreCheck("nx2|week|rice|750",true);
    submitFamilyStoreUrgent("Лимон","1 шт.");
    network.onLine=true;
    activeFamily="removed";
    serverFamilies.set("removed",null);
    await flushStoreOfflineQueue();
    assert.equal(requests.length,count);
    assert.equal(familyStore.family,null);
    assert.equal(queue().length,0);
});
