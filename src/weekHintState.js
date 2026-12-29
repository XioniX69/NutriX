import {appState} from "./storage.js";
import {getWeekStartDateStr,formatDateYmd} from "./math.js";

// The planner records purchases without loading reminder views or meal-selection rules.
export const hintCycle=(key,now)=>key==="breakfast"?formatDateYmd(now):getWeekStartDateStr(now);
export function finishHint(key,action="done",now=new Date()){
    const pref=appState.weekTools?.reminders?.[key];
    if(!pref?.enabled||pref.completed===hintCycle(key,now))return;
    pref.completed=hintCycle(key,now);
    pref[action]=(pref[action]||0)+1;
}
