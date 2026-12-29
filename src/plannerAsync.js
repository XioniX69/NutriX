import { appState, store, runWithLoader, saveState, syncSelectedDayMeals } from "./storage.js";
import { familyStore } from "./family.js";
import { buildMealsForOneDay, commitWeeklyPlan, computeWeeklyPlanSteps, rebuildGroceryList } from "./planner.js";
import { getTodayStr, validateUserExclusions } from "./math.js";

const inputKeys = ["user", "targets", "activeTargets", "weekPlan", "pinnedSlots",
    "dailyHistory", "weightHistory", "weeklyBudgetRub", "optimizeOverlap", "weekStartDate",
    "rebalance", "lastAutoAdjustDate"];
const localInputs = () => Object.fromEntries(inputKeys.map(key => [key, appState[key]]));

function takeSnapshot(overrides, seed) {
    const current = localInputs();
    const recipes = store.MASTER_RECIPES_DB;
    const pro = Boolean(store.proStatus?.isPro);
    const day = getTodayStr();
    const family = familyStore.family;
    const familyPreferences = family ? { id: family.id, sharedSlots: family.sharedSlots,
        sharedExclusions: family.sharedExclusions,
        members: family.members?.map(({ role, preferencesText }) => ({ role, preferencesText })) } : null;
    return {
        recipes, pro, seed,
        inputs: JSON.parse(JSON.stringify({ ...current, ...overrides })),
        family: familyPreferences,
        unchanged: JSON.stringify([current, pro, store.variationSeed, day, familyPreferences])
    };
}

function computeInWorker({ inputs, recipes, family, pro, seed }, dayIndex) {
    if (typeof Worker !== "function") return Promise.resolve(null);
    return new Promise((resolve, reject) => {
        let worker;
        try {
            worker = new Worker(new URL("./planner.worker.js", import.meta.url), { type: "module" });
        } catch (_) { resolve(null); return; }
        let settled = false;
        const timer = setTimeout(() => finish(reject, new Error("Меню рассчитывается слишком долго. Попробуйте снова.")), 90000);
        const finish = (callback, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            worker.terminate();
            callback(value);
        };
        worker.onmessage = ({ data }) => {
            if (data.error != null) finish(reject, new Error(data.error));
            else finish(resolve, data.plan);
        };
        worker.onerror = () => finish(resolve, null);
        worker.onmessageerror = () => finish(resolve, null);
        try { worker.postMessage({ inputs, recipes, family, pro, seed, dayIndex }); }
        catch (_) { finish(resolve, null); }
    });
}

// A browser that cannot start a module worker can still yield between days.
// Only the synchronous slice observes the snapshot; live state is restored before yielding.
async function computeCooperatively(snapshot, dayIndex) {
    const steps = dayIndex == null ? computeWeeklyPlanSteps() : (function* () {
        const meals = buildMealsForOneDay(dayIndex, snapshot.seed);
        return { day: { ...appState.weekPlan[dayIndex], meals }, trainingDays: appState.user.trainingDays };
    })();
    for (;;) {
        await new Promise(resolve => setTimeout(resolve, 0));
        const before = localInputs();
        const { MASTER_RECIPES_DB, proStatus, variationSeed } = store;
        const family = familyStore.family;
        let result;
        try {
            Object.assign(appState, snapshot.inputs);
            store.MASTER_RECIPES_DB = snapshot.recipes;
            store.proStatus = { isPro: snapshot.pro };
            store.variationSeed = snapshot.seed;
            familyStore.family = snapshot.family;
            result = steps.next();
        } finally {
            Object.assign(appState, before);
            Object.assign(store, { MASTER_RECIPES_DB, proStatus, variationSeed });
            familyStore.family = family;
        }
        if (result.done) return result.value;
    }
}

let checkedExclusions;
export function getPlanExclusionError(text) {
    const value = String(text || "").trim();
    if (!value) return "";
    const recipes = store.MASTER_RECIPES_DB;
    if (checkedExclusions?.value === value && checkedExclusions.recipes === recipes) return checkedExclusions.error;
    const result = validateUserExclusions(value, recipes);
    const error = result.ok ? "" : "Не удалось однозначно распознать все исключения. Укажи конкретные продукты, например: «без яиц и сои, помидоры». Меню не изменено.";
    checkedExclusions = { value, recipes, error };
    return error;
}

let planning = false;
async function generatePlanInBackground(overrides, seed, dayIndex = null) {
    if (planning) throw new Error("Меню уже создаётся. Дождитесь результата.");
    if (dayIndex != null && (!Number.isInteger(dayIndex) || !appState.weekPlan?.[dayIndex])) return false;
    planning = true;
    try {
        for (let attempt = 0; attempt < 2; attempt++) {
            const error = getPlanExclusionError((overrides.user || appState.user)?.preferencesText);
            if (error) throw new Error(error);
            const snapshot = takeSnapshot(overrides, seed);
            const result = await computeInWorker(snapshot, dayIndex) || await computeCooperatively(snapshot, dayIndex);
            const latest = takeSnapshot(overrides, seed);
            if (latest.unchanged !== snapshot.unchanged) throw new Error("Данные изменились во время расчёта. Повторите действие.");
            if (latest.recipes !== snapshot.recipes && !attempt) continue;
            if (latest.recipes !== snapshot.recipes) throw new Error("Каталог обновился. Повторите действие.");
            Object.assign(appState, overrides);
            if (result?.trainingDays !== undefined) appState.user.trainingDays = result.trainingDays;
            store.variationSeed = seed;
            if (dayIndex == null) commitWeeklyPlan(result);
            else {
                // Rebuilding one day intentionally chooses its own dishes; a prior
                // weekly prep-relaxation notice no longer describes this day.
                const nextDay = result.day;
                delete nextDay.mealPrepRelaxedSlots;
                appState.weekPlan[dayIndex] = nextDay;
                syncSelectedDayMeals();
                rebuildGroceryList();
                saveState();
            }
            return true;
        }
    } finally {
        planning = false;
    }
}

export function generateWeeklyPlanInBackground(overrides = {}, seed = store.variationSeed) {
    return generatePlanInBackground(overrides, seed);
}

export function generateDailyPlanInBackground(dayIndex, seed = store.variationSeed) {
    return generatePlanInBackground({}, seed, dayIndex);
}

let loadingPlan = false;
async function runPlanWithLoader(text, task) {
    if (loadingPlan) throw new Error("Меню уже создаётся. Дождитесь результата.");
    loadingPlan = true;
    try {
        return await runWithLoader(text, task, { timeoutMs: 195000 });
    } finally {
        loadingPlan = false;
    }
}

export function runWeeklyPlanWithLoader(text, overrides = {}, seed = store.variationSeed) {
    return runPlanWithLoader(text, () => generateWeeklyPlanInBackground(overrides, seed));
}

export function runDailyPlanWithLoader(text, dayIndex, seed = store.variationSeed) {
    return runPlanWithLoader(text, () => generateDailyPlanInBackground(dayIndex, seed));
}
