import test from 'node:test';
import assert from 'node:assert/strict';

test('grocery substitution matches aliases only in safe, visible personal plan meals', async () => {
    globalThis.window = {};
    globalThis.localStorage = { getItem: () => null, setItem: () => {} };
    const { appState, store } = await import('../src/storage.js');
    const { getDateStrForWeekDay, getTodayStr } = await import('../src/math.js');
    const { applyGrocerySubstitution, grocerySubstitutionMatches } = await import('../src/planner.js');
    const source = 'Куриное филе', alias = 'Филе куриное', target = 'Филе индейки';
    const sub = { source, target, ratio: 1.2, dKcal: 10, dP: 3, dF: -2, dC: 0 };
    store.DYNAMIC_SUBS_V4 = [sub];
    const meal = (name, extra = {}) => ({ slotKey: 'lunch', ingredients: [{ name, weight: 100, state: 'сырой' }], kcal: 400, protein: 20, fat: 10, carbs: 35, ...extra });
    const allowed = meal(alias), allowed2 = meal(source), cooked = meal(source), eaten = meal(source, { eaten: true }), manual = meal(source, { isCustom: true }), offPlan = meal(source, { isOffPlan: true });
    const outside = meal(source), past = meal(source);
    cooked.ingredients[0].state = 'варёный';
    cooked.ingredients[0].yieldFactor = 0.8;
    appState.weekStartDate = getDateStrForWeekDay(-1, getTodayStr());
    appState.user = { preferencesText: '' };
    store.groceryScope = 'personal'; store.selectedDayIndex = 1; store.groceryPeriod = 1;
    appState.weekPlan = [
        { dayIndex: 0, meals: [past] }, { dayIndex: 1, meals: [allowed, allowed2, cooked, eaten, manual, offPlan] }, { dayIndex: 2, meals: [outside] }
    ];
    assert.equal(grocerySubstitutionMatches(source, sub).length, 2);
    appState.user.preferencesText = 'индейка';
    assert.equal(applyGrocerySubstitution(source, sub), 0);
    appState.user.preferencesText = '';
    assert.equal(applyGrocerySubstitution(source, sub), 2);
    for (const row of [allowed, allowed2]) {
        assert.equal(row.ingredients[0].name, target);
        assert.equal(row.ingredients[0].weight, 120);
        assert.equal(row.kcal, 410);
        assert.equal(row.ingredients[0].originalSnapshot.dK, 10);
    }
    assert.equal(allowed.ingredients[0].originalSnapshot.name, alias);
    for (const row of [cooked, eaten, manual, offPlan, outside, past]) assert.equal(row.ingredients[0].name, source);
});
