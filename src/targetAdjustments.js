import { getDateStrForWeekDay, getTodayDayIndex, getTodayStr, computeAdaptiveTdeeAdjustment, scaleTargetsToKcal } from "./math.js";
import { appState, store, getDayTypeTargets, getDayNutritionStats, syncSelectedDayMeals } from "./storage.js";
import { computeProAutopilotTargets, computeZeroGuiltRebalance, planTargetForDay } from "./planner.js";
import { balanceEditableMeals } from "./dayChange.js";

// Full onboarding and check-ins write checkIns. Older quick-quiz profiles used weightHistory.
export function weightRecords(state=appState){
    const unique=new Map();
    const today=getTodayStr();
    for(const source of [state.weightHistory,state.checkIns]){
        for(const row of Array.isArray(source)?source:[]){
            const date=row?.date,weight=Number(row?.weight);
            if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date>today||!Number.isFinite(weight)||weight<=20)continue;
            const stamp=Date.parse(date);
            if(Number.isFinite(stamp)&&new Date(stamp).toISOString().slice(0,10)===date)unique.set(date,{date,weight});
        }
    }
    return [...unique.values()].sort((a,b)=>a.date.localeCompare(b.date));
}

function shifted(base, delta) {
    const kcal = Math.max(1250, Math.min(4800, base.dailyKcal + delta));
    const scaled = scaleTargetsToKcal(base, kcal);
    if (scaled.dailyKcal < 1250) { scaled.carbs++; scaled.dailyKcal += 4; }
    if (scaled.dailyKcal > 4800) { scaled.carbs--; scaled.dailyKcal -= 4; }
    return scaled;
}

export function previewAdjustment(kind) {
    const today = getTodayStr(), index = getTodayDayIndex();
    const current = appState.activeTargets || appState.targets;
    const dateFor = i => getDateStrForWeekDay(i, appState.weekStartDate);
    const stop = reason => ({kind, today, reason, rows:[]});
    if (!store.proStatus?.isPro || !current?.dailyKcal || !appState.weekPlan?.[index] || dateFor(index) !== today)
        return stop("Откройте актуальное меню и проверьте доступ к PRO.");
    const plan = { kind, today, current:current.dailyKcal, rows:[] };
    let first = index, last = 6;
    if (kind === "rebalance") {
        const { eaten, goal } = getDayNutritionStats(index);
        const info = computeZeroGuiltRebalance(eaten.kcal, goal.kcal, 4);
        const active = appState.rebalance;
        if (active?.end >= today) return stop(`Коррекция уже действует по ${shortDate(active.end)} включительно. Повторно снижать цель не нужно.`);
        if (!info.needed) return stop(`Сегодня съедено ${Math.round(eaten.kcal)} ккал при цели ${goal.kcal} ккал. Коррекция доступна при превышении от 180 ккал.`);
        first = index + 1;
        last = index + info.days;
        plan.surplus = info.surplus;
        plan.rebalance = { start:dateFor(first), end:dateFor(last), dailyOffset:info.dailyOffset };
    } else if (kind === "weight") {
        const records = weightRecords().filter(r => r.weight > 25);
        const info = computeAdaptiveTdeeAdjustment(records, current.dailyKcal, appState.user?.goal);
        if (!info.ready) return stop(info.reason);
        if (records.at(-1).date <= appState.lastAutoAdjustDate)
            return stop(`Замеры уже учтены. Текущая базовая цель — ${current.dailyKcal} ккал в день. Для нового расчёта нужен следующий замер.`);
        if (!info.deltaKcal) return stop("По этим замерам менять цель не нужно.");
        const offset = Number(appState.adaptiveOffsetKcal) || 0;
        plan.offset = Math.max(-350, Math.min(400, offset + info.deltaKcal));
        const delta = plan.offset - offset;
        if (!delta) return stop("Достигнут предел поправки по весу.");
        plan.rate = info.weeklyKgRate;
        plan.base = shifted(current, delta);
        plan.ideal = appState.adaptation?.active && appState.idealTargets ? shifted(appState.idealTargets, delta) : plan.base;
        if ((plan.base.dailyKcal-current.dailyKcal)*delta <= 0) return stop("Достигнут предел изменения цели.");
    } else return stop("Неизвестный вид расчёта.");

    for (let i=first; i<=last; i++) {
        const day = getDayTypeTargets(i, plan.base || current, plan.rebalance || appState.rebalance);
        const { targets } = computeProAutopilotTargets(day, appState.user, appState.dailyHistory,
            appState.weightHistory, i === index, plan.base ? today : appState.lastAutoAdjustDate);
        plan.rows.push({index:i, date:dateFor(i), target:planTargetForDay(targets,"autopilot")});
    }
    if (plan.rebalance && !plan.rows.some(r => r.target.dailyKcal < getDayTypeTargets(r.index).dailyKcal))
        return stop("Дневные цели уже на нижней границе коррекции.");
    return plan;
}

export const shortDate = date => date.slice(5).split("-").reverse().join(".");

// Recheck the same dated proposal at confirmation, including the PRO entitlement.
export function commitAdjustment(plan) {
    if (!plan?.rows.length || JSON.stringify(plan) !== JSON.stringify(previewAdjustment(plan.kind))) return false;
    const week = appState.weekPlan.slice();
    for (const {index, target} of plan.rows) {
        if (!week[index]) continue; // next week reads the dated correction during generation
        const meals = balanceEditableMeals(week[index].meals, {...target,kcal:target.dailyKcal});
        week[index] = {...week[index], meals, planTarget:target};
    }
    if (plan.rebalance) appState.rebalance = plan.rebalance;
    if (plan.base) {
        appState.targets = appState.activeTargets = plan.base;
        appState.idealTargets = plan.ideal;
        appState.lastAutoAdjustDate = plan.today;
        appState.adaptiveOffsetKcal = plan.offset;
        if (appState.adaptation?.active) appState.adaptation.targetKcal = plan.ideal.dailyKcal;
    }
    appState.weekPlan = week;
    syncSelectedDayMeals();
    return true;
}
