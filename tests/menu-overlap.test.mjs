import assert from 'node:assert/strict';
import test from 'node:test';

test('Budget and meal prep respect the explicit overlap preference', async () => {
    globalThis.window ||= {};
    const { appState } = await import('../src/storage.js');
    const { scoreRecipeWithModeAndOverlap } = await import('../src/planner.js');
    const recipe = {
        recipe_id: 'QA-BUDGET', title_ru: 'Тестовое блюдо', ingredients: [{ name: 'Продукт' }],
        total_time_min: 15, shelf_life_hours: 48, price_tier: 0
    };
    const previous = appState.optimizeOverlap;
    try {
        for (const planModes of [['budget'], ['mealprep'], ['quick', 'budget', 'mealprep']]) {
            const score = windowIngs => scoreRecipeWithModeAndOverlap(recipe, { planModes }, new Set(windowIngs), new Set());
            appState.optimizeOverlap = false;
            assert.equal(score(['продукт']), score([]));
            appState.optimizeOverlap = true;
            assert.equal(score(['продукт']), score([]) + 16);
        }
    } finally {
        appState.optimizeOverlap = previous;
    }
});
