import test from 'node:test';
import assert from 'node:assert/strict';
import { store } from '../src/storage.js';
import { filterMasterRecipesForUser } from '../src/planner.js';

function dish(id, minutes, type = 'Обед', ingredient = 'Гречка') {
    return {
        recipe_id: id, title_ru: id, total_time_min: minutes, meal_type: type,
        ingredients: [{ name: ingredient, amount_g: 100 }],
        nutrition: { serving_kcal: 250, serving_protein_g: 12, serving_fat_g: 8, serving_carbs_g: 32 }
    };
}

test('quick mode rejects recipes above 20 min, including alternatives across meal types', () => {
    const original = store.MASTER_RECIPES_DB;
    const ids = (slot, user, excludeId) => filterMasterRecipesForUser(slot, user, excludeId).map(r => r.recipe_id);
    const user = { planModes: ['quick', 'budget'], preferencesText: 'бананы' };
    try {
        store.MASTER_RECIPES_DB = [
            dish('long lunch', 21), dish('exact lunch', 20), dish('missing time'), dish('unknown time', 0),
            dish('fast dinner', 19, 'Ужин'), dish('excluded dinner', 12, 'Ужин', 'Банан')
        ];
        assert.deepEqual(ids('lunch', user), ['exact lunch']);
        assert.deepEqual(ids('lunch', user, 'exact lunch'), ['fast dinner']);
        assert.deepEqual(ids('lunch', {...user, planModes: []}), ['long lunch','exact lunch','missing time','unknown time']);
        store.MASTER_RECIPES_DB = store.MASTER_RECIPES_DB.filter(r => !['exact lunch','fast dinner'].includes(r.recipe_id));
        assert.deepEqual(ids('lunch', user), []);
    } finally {
        store.MASTER_RECIPES_DB = original;
    }
});
