// Local, reproducible arithmetic audit. This does not establish provenance or correctness.
import { readFileSync } from 'node:fs';
globalThis.window ||= {};
const { parseLiteMasterJson } = await import('../src/storage.js');
const path = process.argv[2] || 'public/nutrix_db_lite_5500.json';
const recipes = parseLiteMasterJson(JSON.parse(readFileSync(path, 'utf8')));
const count = { recipes: recipes.length, missingOrInvalidNutrition: 0, energyDifferenceOver10Percent: 0, emptyIngredients: 0, invalidIngredientAmounts: 0, duplicateIds: 0 };
const ids = new Set();
for (const recipe of recipes) {
  if (!recipe.recipe_id || ids.has(recipe.recipe_id)) count.duplicateIds++;
  ids.add(recipe.recipe_id);
  const n = recipe.nutrition || {};
  const vals = ['serving_kcal','serving_protein_g','serving_fat_g','serving_carbs_g'].map(k => n[k]);
  if (vals.some((v, i) => v == null || v === '' || !Number.isFinite(Number(v)) || Number(v) < 0 || (i === 0 && Number(v) === 0))) count.missingOrInvalidNutrition++;
  else {
    const [k,p,f,c] = vals.map(Number);
    if (Math.abs(4*p + 9*f + 4*c - k) / k > 0.1) count.energyDifferenceOver10Percent++;
  }
  if (!Array.isArray(recipe.ingredients) || !recipe.ingredients.length) count.emptyIngredients++;
  if ((recipe.ingredients || []).some(i => !i.name || !Number.isFinite(Number(i.amount_g)) || Number(i.amount_g) <= 0)) count.invalidIngredientAmounts++;
}
console.log(JSON.stringify(count, null, 2));
console.log('Energy comparison is a screening heuristic, not proof of error or accuracy; fibre, alcohol, rounding and labelling conventions can affect it. Ingredient nutrients and provenance are not verified.');
