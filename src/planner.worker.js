import { appState, store } from "./storage.js";
import { familyStore } from "./family.js";
import { buildMealsForOneDay, computeWeeklyPlanSteps } from "./planner.js";

self.onmessage = ({ data: { inputs, recipes, family, pro, seed, dayIndex } }) => {
    try {
        Object.assign(appState, inputs);
        store.MASTER_RECIPES_DB = recipes;
        store.proStatus = { isPro: pro };
        store.variationSeed = seed;
        familyStore.family = family;
        if (dayIndex != null) {
            const meals = buildMealsForOneDay(dayIndex, seed);
            self.postMessage({ plan: { day: { ...appState.weekPlan[dayIndex], meals }, trainingDays: appState.user.trainingDays } });
            return;
        }
        const steps = computeWeeklyPlanSteps();
        let step;
        do { step = steps.next(); } while (!step.done);
        self.postMessage({ plan: step.value });
    } catch (error) {
        self.postMessage({ error: String(error?.message || error) });
    }
};
