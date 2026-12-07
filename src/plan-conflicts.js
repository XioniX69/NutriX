import { recipeMatchesUserConstraints } from './math.js';

// This is a best-effort text check, never an allergen or ingredient safety check.
export function findPlanConflicts(weekPlan, pinnedSlots, recipes, user) {
    const byId = new Map((recipes || []).map(recipe => [recipe.recipe_id, recipe]));
    let eaten = 0;
    let pinned = 0;
    let unknownPins = 0;
    for (const day of weekPlan || []) {
        for (const meal of day?.meals || []) {
            if (!meal.eaten) continue;
            const source = byId.get(meal.recipeId);
            const candidate = source || { title_ru: meal.dishTitle || '', ingredients: meal.ingredients || [] };
            if (!recipeMatchesUserConstraints(candidate, user)) eaten++;
        }
    }
    for (const pin of Object.values(pinnedSlots || {})) {
        if (!pin) continue;
        const source = pin.isCustom
            ? { title_ru: pin.dishTitle || '', ingredients: [{ name: pin.dishTitle || '' }] }
            : byId.get(pin.recipeId);
        if (!source) { unknownPins++; continue; }
        if (!recipeMatchesUserConstraints(source, user)) pinned++;
    }
    return { eaten, pinned, unknownPins };
}
