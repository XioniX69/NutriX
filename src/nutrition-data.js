// Reproducible calculation for a manually reviewed, state-specific ingredient database.
// Legacy records and unknown values deliberately do not acquire a verified status here.
const FIELDS = ['kcal', 'protein', 'fat', 'carbs'];
const numeric = v => typeof v === 'number' && Number.isFinite(v) && v >= 0;

export function indexIngredientNames(ingredients) {
    const index = new Map();
    for (const ingredient of ingredients) {
        for (const value of [ingredient.name, ...(ingredient.aliases || [])]) {
            const key = String(value || '').normalize('NFC').trim().toLocaleLowerCase('ru');
            if (!key) continue;
            const ids = index.get(key) || new Set();
            ids.add(ingredient.id); index.set(key, ids);
        }
    }
    return index;
}

export function resolveIngredientName(index, name) {
    const ids = index.get(String(name || '').normalize('NFC').trim().toLocaleLowerCase('ru'));
    return ids?.size === 1 ? [...ids][0] : null;
}

export function calculateReviewedRecipe(recipe, ingredientById) {
    const reasons = [];
    const total = Object.fromEntries(FIELDS.map(k => [k, 0]));
    if (!Array.isArray(recipe?.ingredients) || !recipe.ingredients.length) return { nutrition: null, reasons: ['Нет ингредиентов'] };
    for (const item of recipe.ingredients) {
        if (item.unit !== 'g' || !numeric(item.quantity) || item.quantity <= 0 || !item.state) {
            reasons.push(`Некорректная масса, единица или состояние: ${item.ingredientId || '?'}`); continue;
        }
        const ingredient = ingredientById.get(item.ingredientId);
        const c = ingredient?.composition;
        const source = c?.source;
        if (ingredient?.verification !== 'reviewed' || !c || c.state !== item.state || c.basis !== 'per_100g' ||
            !source?.name || !source?.recordId || !source?.version || !source?.date || !source?.method || !source?.license ||
            FIELDS.some(k => !numeric(c[k]))) {
            reasons.push(`Нет проверенного состава для ${item.ingredientId || '?'} в нужном состоянии`); continue;
        }
        for (const k of FIELDS) total[k] += c[k] * item.quantity / 100;
    }
    // No inference of cooking changes, added water or nutrient losses. Ingredient state must already match.
    if (reasons.length) return { nutrition: null, reasons };
    return { nutrition: total, reasons: [], status: 'calculated_from_reviewed_inputs' };
}
