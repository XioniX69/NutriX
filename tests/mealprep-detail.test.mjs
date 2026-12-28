import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.window ||= {};
const { appState, store } = await import('../src/storage.js');
const { getDetailCookingBatch } = await import('../src/ui.js');

test('meal prep shows the two scheduled portions from either day without changing the plan', () => {
    const pair = [343, 274].map((grams, i) => ({
        recipeId: 'soup', name: 'lunch', slotKey: 'lunch', kcal: 300 + i,
        rawWeightG: grams, cookedWeightG: grams,
        ingredients: [{ name: 'flour', weight: i ? 99 : 104 }]
    }));
    appState.user = { planModes: ['mealprep'] };
    appState.weekPlan = pair.map(meal => ({ meals: [meal] }));
    for (const [day, meal] of pair.entries()) {
        store.selectedDayIndex = day;
        store.detailPortionMult = 2;
        const batch = getDetailCookingBatch(meal);
        assert.equal(batch.rawW, 617);
        assert.equal(batch.cookedW, 617);
        assert.equal(batch.ingredients[0].rawG, 203);
        assert.equal(batch.ingredients[0].cookedG, 203);
        store.detailPortionMult = 1;
        assert.equal(getDetailCookingBatch(meal).rawW, meal.rawWeightG);
    }
    assert.deepEqual(pair.map(m => m.kcal), [300, 301]);
    appState.weekPlan[0].meals = [];
    store.selectedDayIndex = 1;
    store.detailPortionMult = 2;
    assert.equal(getDetailCookingBatch(pair[1]).rawW, 274);
});

test('family batch excludes a fully away day from either side and rejects incompatible steps', async () => {
    const { familyStore } = await import('../src/family.js');
    const { setDetailPortionMult } = await import('../src/ui.js');
    const elements = new Map();
    globalThis.document = { getElementById(id) {
        if (!elements.has(id)) elements.set(id, { classList: { add(){}, remove(){}, toggle(){} } });
        return elements.get(id);
    } };
    const pair = [210, 144].map((grams, day) => ({
        id: String(day), recipeId: 'soup', name: 'Lunch', slotKey: 'lunch', kcal: 400, protein: 24,
        rawWeightG: day ? 74 : 110, cookedWeightG: grams,
        ingredients: [{ name: 'rice', weight: day ? 70 : 100 }],
        stepsStructured: [{ instruction: 'Use rice from the ingredients.' }]
    }));
    appState.user = { planModes: ['mealprep'] };
    appState.targets = { dailyKcal: 2000 };
    appState.activeTargets = { dailyKcal: 2000 };
    appState.weekStartDate = '2026-12-14';
    appState.weekPlan = pair.map(meal => ({ meals: [meal] }));
    familyStore.family = {
        id: 'test-family', myTgId: 1, sharedSlots: ['lunch'],
        members: [{ tgId: 1, firstName: 'A', dailyKcal: 2000 }, { tgId: 2, firstName: 'B', dailyKcal: 2000 }],
        eatingOut: { '2026-12-15:lunch': [1, 2] }
    };
    store.detailFamilyMode = true;
    store.detailWeightMode = 'raw';
    for (const [day, meal] of pair.entries()) {
        store.selectedDayIndex = day;
        store.activeDetailMealId = meal.id;
        setDetailPortionMult(2);
        const batch = getDetailCookingBatch(meal);
        assert.deepEqual([batch.rawW, batch.cookedW], [220, 420]);
        assert.equal(batch.ingredients[0].rawG, 200);
        assert.match(elements.get('detail-weights').innerText, /220.*420/);
        assert.doesNotMatch(elements.get('detail-weights').innerText, /за 2 дня/);
    }
    assert.deepEqual(pair.map(meal => [meal.kcal, meal.protein]), [[400, 24], [400, 24]]);
    store.detailFamilyMode = false;
    store.selectedDayIndex = 0;
    store.activeDetailMealId = pair[0].id;
    pair[1].ingredients[0].name = 'pasta';
    setDetailPortionMult(2);
    assert.equal(getDetailCookingBatch(pair[0]).portions.length, 1);
    assert.doesNotMatch(elements.get('detail-ingredients-list').innerHTML, /pasta/);
    assert.doesNotMatch(elements.get('detail-weights').innerText, /за 2 дня/);
    assert.match(elements.get('detail-yield-hint').innerText, /не объединены/);
    pair[1].ingredients[0].name = 'rice';
    pair[1].recipeId = 'soup-with-side';
    setDetailPortionMult(2);
    assert.equal(getDetailCookingBatch(pair[0]).rawW, 110);
    assert.doesNotMatch(elements.get('detail-weights').innerText, /за 2 дня/);
    delete globalThis.document;
});
