// Index the existing database without asserting ingredient identity or nutritional accuracy.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const db = JSON.parse(readFileSync('public/nutrix_db_lite_5500.json', 'utf8'));
if (db.v !== '4-lite' || !Array.isArray(db.ings) || !Array.isArray(db.r)) throw Error('Unsupported recipe database');
const legacyRows = db.r.filter(row => row[13]?.startsWith('RU-RCP-'));
const lastLegacyIngredient = Math.max(...legacyRows.flatMap(row => row[10].map(([index]) => index)));
const idFor = name => 'legacy-' + createHash('sha256').update(name.normalize('NFC')).digest('hex').slice(0, 24);
const ingredients = new Map();
for (const [name] of db.ings.slice(0, lastLegacyIngredient + 1)) {
  if (typeof name !== 'string' || !name.trim()) throw Error('Missing ingredient name');
  const id = idFor(name);
  if (ingredients.has(id) && ingredients.get(id).name !== name) throw Error('Ingredient ID collision');
  ingredients.set(id, {id, name, aliases: [], provenance: null, verification: 'unverified', composition: null});
}
const seen = new Set();
const recipes = legacyRows.map(row => {
  if (!row[13] || seen.has(row[13])) throw Error('Missing or duplicate recipe ID');
  seen.add(row[13]);
  const links = (row[10] || []).map(([index, grams, state]) => {
    if (!db.ings[index] || !(Number(grams) > 0) || !db.states[state]) throw Error('Invalid ingredient link in ' + row[13]);
    return {ingredientId: idFor(db.ings[index][0]), quantity: grams, unit:'g', state:db.states[state]};
  });
  return {recipeId:row[13], ingredients:links, waterAddedG:null, cookingLossG:null, review:'unreviewed'};
});
writeFileSync('data/nutrition/legacy-ingredients.json', JSON.stringify({schemaVersion:1, source:'nutrix_db_lite_5500 v4-lite', ingredients:[...ingredients.values()]}, null, 2)+'\n');
writeFileSync('data/nutrition/legacy-recipe-links.json', JSON.stringify({schemaVersion:1, source:'nutrix_db_lite_5500 v4-lite', recipes})+'\n');
console.log(`${ingredients.size} ingredient names, ${recipes.length} recipes indexed. No external composition data imported.`);
