import test from "node:test";
import assert from "node:assert/strict";

const state = new Map();
globalThis.localStorage = { getItem:key=>state.get(key)??null,setItem:(key,value)=>state.set(key,value),removeItem:key=>state.delete(key) };
globalThis.window = { Telegram:{WebApp:{ initData:"synthetic", initDataUnsafe:{user:{id:104,first_name:"Test"}},ready(){},expand(){} }} };
const {familyStore,fetchFamilyState,leaveFamilyApi,joinFamilyApi,syncMyFamilyProfile}=await import("../src/family.js");

test("family links support the main app, previous links and typed codes without accepting other destinations",async()=>{
    const {parseFamilyInvite,familyInviteLink}=await import("../src/family.js");
    const code="ABCDEF0123456789";
    const link=familyInviteLink(code);
    assert.equal(link,"https://t.me/XioniXNutritionBot?startapp=fam_"+code);
    for(const input of [link,link.replace("?","/app?"),code.toLowerCase()," fam_"+code+" "])
        assert.equal(parseFamilyInvite(input),code);
    for(const input of [link.replace("t.me/","t.me.other/"),link.replace("XioniXNutritionBot","OtherBot"),
        link+"&startapp=fam_"+code,link.slice(0,-1),link.replace("fam_",""),"bad"])
        assert.equal(parseFamilyInvite(input),"");
});
const {appState,store}=await import("../src/storage.js");
appState.user={mealsCount:4};

const oldFamily = { id:"old",name:"Старая семья",members:[],sharedSlots:[],serverTime:100 };
const newFamily = { id:"new",name:"Новая семья",members:[],sharedSlots:[],serverTime:200 };
let remote=null, holdRead=null, releaseRead=null, holdProfile=null, releaseProfile=null;
const readBlob=family=>Response.json({family});
const callback=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return{promise,resolve};};

globalThis.fetch=async(url)=>{
    switch(new URL(url).pathname){
    case "/family/me":
        if(holdRead){
            const snapshot=structuredClone(remote);
            const awake=callback();
            releaseRead=()=>awake.resolve(readBlob(snapshot));
            const ready=holdRead;holdRead=null;ready.resolve();
            return awake.promise;
        }
        return readBlob(remote);
    case "/family/leave":
        remote=null;return readBlob(remote);
    case "/family/join":
        remote=newFamily;return readBlob(remote);
    case "/family/sync-profile":
        if(holdProfile){
            const snapshot=structuredClone(remote);
            const awake=callback();
            releaseProfile=()=>awake.resolve(readBlob(snapshot));
            const ready=holdProfile;holdProfile=null;ready.resolve();
            return awake.promise;
        }
        return readBlob(remote);
    default: assert.fail("unexpected request to "+url);
    }
};

test("late pre-leave requests cannot restore a family's private cached state",async()=>{
    remote=oldFamily;
    assert.equal(await fetchFamilyState(),true);
    assert.equal(familyStore.family.id,"old");
    store.groceryScope="family";
    const waiting=callback();
    holdRead=waiting;
    const read=fetchFamilyState(false);
    await waiting.promise;

    const writing=callback();
    holdProfile=writing;
    const update=syncMyFamilyProfile();
    await writing.promise;
    assert.equal(await leaveFamilyApi(),true);
    assert.equal(familyStore.family,null);
    assert.equal(store.groceryScope,"personal");
    releaseRead();
    assert.equal(await read,false);
    assert.equal(familyStore.family,null);
    assert.equal(localStorage.getItem("nutrix_family_cache_v1:tg:104"),null);

    assert.equal(await joinFamilyApi("FAKE"),true);
    releaseProfile();
    assert.equal(await update,false);
    assert.equal(familyStore.family.id,"new");
    assert.equal(JSON.parse(localStorage.getItem("nutrix_family_cache_v1:tg:104")).id,"new");
});

test("out-of-order or older family polls do not revert a current snapshot",async()=>{
    remote={...newFamily,name:"До обновления",serverTime:300};
    assert.equal(await fetchFamilyState(),true);
    const waiting=callback();holdRead=waiting;
    const first=fetchFamilyState();
    await waiting.promise;
    remote={...newFamily,name:"Свежая версия",serverTime:400};
    assert.equal(await fetchFamilyState(),true);
    releaseRead();
    assert.equal(await first,false);
    assert.equal(familyStore.family.name,"Свежая версия");
    remote={...newFamily,name:"Запоздавший кэш",serverTime:399};
    assert.equal(await fetchFamilyState(),false);
    assert.equal(familyStore.family.name,"Свежая версия");
});
