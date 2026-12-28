import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { toRawStoreGrams } from '../src/math.js';
import { calculateGroceryPurchase } from '../src/planner.js';

const catalog = JSON.parse(readFileSync(new URL('../public/nutrix_db_lite_5500.json', import.meta.url), 'utf8'));
const ingredients = recipe => recipe[10].map(([i, amount_g, state]) => {
    const [name, department, yieldFactor] = catalog.ings[i];
    return {name, dept: catalog.depts[department], amount_g, state: catalog.states[state], yieldFactor};
});

test('legacy ready products keep the listed purchase mass throughout the catalog', () => {
    const coverage = new Map([['Тунец в собственном соку', 0], ['Запечённое филе индейки (слайсы)', 0], ['Куриный бульон', 0]]);
    for (const row of catalog.r) for (const ingredient of ingredients(row)) {
        if (!coverage.has(ingredient.name) || !['варёный', 'запечённый'].includes(ingredient.state)) continue;
        assert.equal(toRawStoreGrams(ingredient), ingredient.amount_g, row[13]);
        coverage.set(ingredient.name, coverage.get(ingredient.name) + 1);
    }
    assert.deepEqual([...coverage.values()], [21, 31, 19]);
});

test('prepared tuna needs one 150 g can, and real cooked grains and meats still convert', () => {
    const tuna = ingredients(catalog.r.find(row => row[13] === 'RU-RCP-0403')).find(i => i.name === 'Тунец в собственном соку');
    const purchase = calculateGroceryPurchase({...tuna, rawGrams: toRawStoreGrams(tuna)}, {packGrams: 150, priceRub: 150});
    assert.deepEqual([purchase.requiredGrams, purchase.packCount, purchase.totalRub], [135, 1, 150]);
    const rows = [
        ['RU-DAILY-0012', 'Гречка ядрица', 70],
        ['RU-DAILY-0040', 'Горох колотый', 72],
        ['RU-RCP-0004', 'Куриная грудка', 196],
        ['RU-RCP-1403', 'Баклажаны-гриль', 139]
    ];
    for (const [id, name, raw] of rows) {
        const part = ingredients(catalog.r.find(row => row[13] === id)).find(i => i.name === name);
        assert.equal(toRawStoreGrams(part), raw, id + ' ' + name);
    }
});
