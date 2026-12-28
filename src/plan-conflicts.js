import { recipeMatchesUserConstraints, validateUserExclusions } from './math.js';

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
            const candidate = { ...source, title_ru: meal.dishTitle || source?.title_ru, ingredients: meal.ingredients?.length ? meal.ingredients : source?.ingredients || [] };
            if (!recipeMatchesUserConstraints(candidate, user)) eaten++;
        }
    }
    for (const pin of Object.values(pinnedSlots || {})) {
        if (!pin) continue;
        const source = pin.isCustom
            ? { title_ru: pin.dishTitle || '', ingredients: pin.homeRecipe?.items?.map(([name])=>({name})) || [{ name: pin.dishTitle || '' }] }
            : byId.get(pin.recipeId);
        if (!source) { unknownPins++; continue; }
        if (!recipeMatchesUserConstraints(source, user)) pinned++;
    }
    return { eaten, pinned, unknownPins };
}

const holdCatalogs = new WeakMap();
export function isHeldMealForProfile(meal, profile, recipes) {
    if (!meal || meal.eaten || (meal.isExtra && !meal.homeRecipe) || meal.isOffPlan || !profile) return false;
    const preferences = String(profile.preferencesText || "").trim();
    if (!profile.isVegan && !preferences) return false;
    let catalog = holdCatalogs.get(recipes);
    if (!catalog) {
        catalog = { byId: new Map(recipes.map(recipe => [recipe.recipe_id, recipe])), checked: new Map() };
        holdCatalogs.set(recipes, catalog);
    }
    if (preferences && !catalog.checked.has(preferences)) {
        if (catalog.checked.size >= 32) catalog.checked.clear();
        catalog.checked.set(preferences, validateUserExclusions(preferences, recipes).ok);
    }
    if (preferences && !catalog.checked.get(preferences)) return true;
    const source = catalog.byId.get(meal.recipeId);
    const ingredients = meal.ingredients?.length ? meal.ingredients : source?.ingredients;
    if (!ingredients?.length && !meal.isCustom) return true;
    return !recipeMatchesUserConstraints({ ...source, title_ru: meal.dishTitle || source?.title_ru, ingredients: ingredients || [] }, profile);
}
