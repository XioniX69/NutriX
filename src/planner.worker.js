import { appState, store } from "./storage.js";
import { familyStore } from "./family.js";
import { computeWeeklyPlanSteps } from "./planner.js";

self.onmessage = ({ data: { inputs, recipes, family, pro, seed } }) => {
    try {
        Object.assign(appState, inputs);
        store.MASTER_RECIPES_DB = recipes;
        store.proStatus = { isPro: pro };
        store.variationSeed = seed;
        familyStore.family = family;
        const steps = computeWeeklyPlanSteps();
        let step;
        do { step = steps.next(); } while (!step.done);
        self.postMessage({ plan: step.value });
    } catch (error) {
        self.postMessage({ error: String(error?.message || error) });
    }
};
