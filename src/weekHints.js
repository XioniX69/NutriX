import {appState,store,saveState} from "./storage.js";
import {getWeekStartDateStr,formatDateYmd} from "./math.js";
import {changeable} from "./dayChange.js";
import {isHeldPlanMeal} from "./family.js";

export const hintTitles={shopping:"Открыть покупки",stock:"Сверить запасы",breakfast:"Выбрать завтрак на завтра"};
const cycle=(key,now)=>key==="breakfast"?formatDateYmd(now):getWeekStartDateStr(now);
export function finishHint(key,action="done",now=new Date()){
    const pref=appState.weekTools?.reminders?.[key];
    if(!pref?.enabled||pref.completed===cycle(key,now))return;
    pref.completed=cycle(key,now);
    pref[action]=(pref[action]||0)+1;
}
export function stockChoices(){
    if(store.groceryScope==="family")return [];
    return Object.values(appState.groceryList||{}).flat().filter(r=>r.weight>0&&!r.isDeferred&&!r.isChecked&&
        r.purchase?.neededGrams>0&&!r.purchase.boughtGrams);
}
export function tomorrowBreakfast(now=new Date()){
    const index=(now.getDay()+6)%7+1;
    const m=appState.weekPlan?.[index]?.meals.find(m=>m.slotKey==="breakfast"&&!m.isOffPlan&&!m.isExtra);
    return m&&changeable(m)&&!isHeldPlanMeal(m)?m:null;
}
export function dueHint(now=new Date()){
    const prefs=appState.weekTools?.reminders;
    if(!prefs||appState.weekStartDate!==getWeekStartDateStr(now))return null;
    const day=(now.getDay()+6)%7;
    for(const key of Object.keys(hintTitles)){
        const pref=prefs[key];
        if(!pref?.enabled||pref.completed===cycle(key,now))continue;
        if(key==="breakfast"){
            if(now.getHours()>=Math.max(18,pref.hour)&&tomorrowBreakfast(now))return key;
        }else if(day>pref.day||day===pref.day&&now.getHours()>=pref.hour){
            if(key==="stock"){
                if(!Object.values(appState.groceryInputs||{}).some(i=>i?.stockWeek===appState.weekStartDate)&&stockChoices().length)return key;
            }else{
                const rows=Object.values(appState.groceryList||{}).flat();
                if(!rows.some(r=>r.isChecked||r.purchase?.boughtGrams)&&rows.some(r=>!r.isDeferred&&(r.purchase?.neededGrams>0||!r.weight)))return key;
            }
        }
    }
    return null;
}

let timer;
export function renderWeekHint(){
    const node=document.getElementById("nx-week-hint");
    if(!node)return;
    clearTimeout(timer);
    node.hidden=true;
    const prefs=appState.weekTools?.reminders;
    if(!prefs||document.hidden||!Object.values(prefs).some(p=>p?.enabled)||document.getElementById("tab-home")?.classList.contains("hidden"))return;
    const now=new Date();
    timer=setTimeout(renderWeekHint,3600000-now.getMinutes()*60000-now.getSeconds()*1000-now.getMilliseconds()+50);
    const key=dueHint(now);
    if(!key)return;
    const pref=prefs[key];
    if(pref.shown!==cycle(key,now)){
        pref.shown=cycle(key,now);
        pref.views=(pref.views||0)+1;
    }
    const [open,skip]=node.children;
    open.textContent=hintTitles[key];
    open.onclick=()=>{
        if(key!==dueHint())return renderWeekHint();
        if(key==="shopping")window.switchTab("nutrition","groceries");
        else window.openWeekSheet(key);
    };
    skip.onclick=()=>{
        if(key===dueHint()){
            finishHint(key,"skipped");
            saveState();
        }
        renderWeekHint();
    };
    node.hidden=false;
}
