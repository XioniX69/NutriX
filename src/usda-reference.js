import data from './usda-reference.json' with { type: 'json' };

export const USDA_REFERENCE = data;
export function scaleUsdaReference(fdcId, weightG) {
    const food = data.records.find(item => item.fdcId === String(fdcId));
    if (!food || !Number.isFinite(weightG) || weightG <= 0 || weightG > 10000) return null;
    const result = {};
    for (const key of ['kcal','protein','fat','carbs']) {
        const n = food.nutrients[key]?.value;
        if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return null;
        result[key] = Math.round(n * weightG / 100);
    }
    return {food, weightG, ...result};
}
