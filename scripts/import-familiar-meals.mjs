// Appends the reviewed batch from data/nutrition/familiar-meals-batch-01.json to the 4-lite database.
// Usage: node scripts/import-familiar-meals.mjs [--check | --report]
//   no flag   rewrite public/nutrix_db_lite_5500.json
//   --check   exit with code 1 when the file differs from the generated result
//   --report  print nutrition, masks and the self-check of the previous batch
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ROOT = new URL('../', import.meta.url);
export const PATHS = {
  db: 'public/nutrix_db_lite_5500.json',
  spec: 'data/nutrition/familiar-meals-batch-01.json',
  registry: 'data/nutrition/ru-daily-sources.json',
  ledger: 'data/nutrition/familiar-meals-ledger.json'
};

const ALLERGEN_BITS = { gluten: 1, milk: 2, egg: 4, fish: 8, shellfish: 16, nuts: 32, peanut: 64, soy: 128 };
// Reference codes of data/nutrition/ru-daily-sources.json grouped by allergen.
const ALLERGEN_CODES = {
  gluten: ['br', 'wb', 'crumb', 'nd', 'mc', 'wf', 'sem', 'brl', 'bu'],
  milk: ['tv', 'yg', 'ml', 'ke', 'sm', 'sl', 'gd', 'mo', 'bc', 'ft'],
  egg: ['ei', 'eg', 'nd'],
  fish: ['cod', 'pol', 'ls', 'tr', 'mk', 'her', 'tu', 'sa'],
  shellfish: ['sh', 'sq'],
  nuts: ['wn', 'am', 'pn']
};
// The vegetarian tag means no meat, poultry, fish or seafood. Eggs, dairy and cheese are allowed.
// The first 130 recipes follow this rule only partly (see dietNotes in the self-check) and are left unchanged.
const NOT_VEGETARIAN = new Set(['bv', 'bf', 'tk', 'ck', 'ckc', 'th', 'pl', 'lv', 'cod', 'pol', 'ls', 'tr', 'mk', 'her', 'sh', 'sq', 'tu', 'sa', 'pg']);
const GOALS_MASK = 35;
const VEGETARIAN = 16;
const VEGAN = 32;
const ANIMAL_ALLERGENS = ALLERGEN_BITS.milk | ALLERGEN_BITS.egg | ALLERGEN_BITS.fish | ALLERGEN_BITS.shellfish;
const FROZEN_FIELDS = ['kcal', 'protein', 'fat', 'carbs'];

const round2 = value => Math.round(value * 100) / 100;
const readJson = path => JSON.parse(readFileSync(new URL(path, ROOT), 'utf8'));

function allergenBitsOf(code, extra) {
  let bits = 0;
  for (const [name, codes] of Object.entries(ALLERGEN_CODES)) if (codes.includes(code)) bits |= ALLERGEN_BITS[name];
  for (const name of extra.get(code) || []) bits |= ALLERGEN_BITS[name];
  return bits;
}

export function nutritionOf(items, refs) {
  const sum = { kcal: 0, protein: 0, fat: 0, carbs: 0, fiber: 0 };
  let fiberKnown = true;
  let mass = 0;
  for (const [code, grams] of items) {
    const ref = refs.get(code);
    if (!ref) throw new Error(`Unknown ingredient code ${code}`);
    mass += grams;
    for (const key of FROZEN_FIELDS) sum[key] += grams * ref.values[key] / 100;
    if (ref.values.fiber == null) fiberKnown = false;
    else sum.fiber += grams * ref.values.fiber / 100;
  }
  return [null, mass, round2(sum.kcal), round2(sum.protein), round2(sum.fat), round2(sum.carbs), fiberKnown ? round2(sum.fiber) : null];
}

export function masksOf(codes, extraAllergens) {
  let allergens = 0;
  for (const code of codes) allergens |= allergenBitsOf(code, extraAllergens);
  const vegetarian = !codes.some(code => NOT_VEGETARIAN.has(code));
  const vegan = vegetarian && !(allergens & ANIMAL_ALLERGENS) && !codes.includes('hny');
  return { allergens, diets: (vegetarian ? VEGETARIAN : 0) | (vegan ? VEGAN : 0) };
}

// Maps registry codes to the shared ingredient dictionary of the database.
function mapExistingCodes(db, registry) {
  const states = db.states;
  const rowById = new Map(db.r.map(row => [row[13], row]));
  const votes = new Map();
  for (const recipe of registry.recipes) {
    const row = rowById.get(recipe.id);
    if (!row) throw new Error(`Registry recipe ${recipe.id} is missing in the database`);
    const codes = Object.keys(recipe.ingredientGrams);
    if (codes.length !== row[10].length) throw new Error(`Ingredient count differs in ${recipe.id}`);
    codes.forEach((code, i) => {
      const [idx, grams, state] = row[10][i];
      if (grams !== recipe.ingredientGrams[code]) throw new Error(`Mass differs in ${recipe.id}/${code}`);
      if (state !== states.indexOf(registry.ingredients[code].state)) throw new Error(`State differs in ${recipe.id}/${code}`);
      const map = votes.get(code) || new Map();
      map.set(idx, (map.get(idx) || 0) + 1);
      votes.set(code, map);
    });
  }
  const mapping = new Map();
  const conflicts = [];
  for (const [code, map] of votes) {
    const ranked = [...map.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    mapping.set(code, ranked[0][0]);
    if (ranked.length > 1) conflicts.push(`${code}: ${ranked.map(([idx, n]) => `${idx}x${n}`).join(',')}`);
  }
  return { mapping, conflicts };
}

export function selfCheckPreviousBatch(db, registry, refs, extraAllergens) {
  const rowById = new Map(db.r.map(row => [row[13], row]));
  const issues = [];
  const dietNotes = [];
  let maxDelta = 0;
  for (const recipe of registry.recipes) {
    const row = rowById.get(recipe.id);
    const items = Object.entries(recipe.ingredientGrams);
    const calc = nutritionOf(items, refs);
    for (let i = 1; i < 6; i++) maxDelta = Math.max(maxDelta, Math.abs(calc[i] - row[9][i]));
    if (calc[6] !== row[9][6] && Math.abs((calc[6] ?? -1) - (row[9][6] ?? -1)) > 0.011) issues.push(`${recipe.id}: fiber ${calc[6]} vs ${row[9][6]}`);
    const masks = masksOf(items.map(([code]) => code), extraAllergens);
    if (masks.allergens !== row[8]) issues.push(`${recipe.id}: allergen mask ${masks.allergens} vs ${row[8]}`);
    if ((row[7] & VEGETARIAN) !== (masks.diets & VEGETARIAN)) dietNotes.push(`${recipe.id}: stored ${row[7] & VEGETARIAN}, rule ${masks.diets}`);
  }
  return { issues, dietNotes, maxDelta: round2(maxDelta) };
}

export function build({ dbText, spec, registry, ledger }) {
  const db = JSON.parse(dbText);
  if (JSON.stringify(db) + '\n' !== dbText) throw new Error('The database is not in canonical compact form; refusing to rewrite it');
  const base = spec.base;
  const baseRows = db.r.slice(0, base.rowCount);
  if (baseRows.length !== base.rowCount || baseRows[base.rowCount - 1][13] !== base.lastRecipeId) throw new Error('Database base rows do not match the spec');
  for (const row of db.r.slice(base.rowCount)) {
    if (!spec.recipes.some(recipe => recipe.id === row[13])) throw new Error(`Unexpected row after the base: ${row[13]}`);
  }
  db.r = baseRows;
  db.ings = db.ings.slice(0, base.ingCount);
  // Legacy templates contain fixed grams; the ingredient list is the source of scaled amounts.
  const legacyStepEdits = new Map([
    ["Распустите желатин или агар-агар в 30 мл теплой воды и слегка остудите.","Подготовьте желатин или агар-агар по инструкции на упаковке, взяв количество из состава. Слегка остудите."],
    ["Приготовьте яйца (глазунья из двух яиц) за 4–6 минут до нежного желтка.","Приготовьте глазунью из яиц, указанных в составе, за 4–6 минут до нежного желтка."],
    ["Отварите или запарьте кускус цельнозерновой (55 г) в подсоленной воде за 10–12 минут (или используйте заранее сваренную крупу).","Отварите или запарьте цельнозерновой кускус в подсоленной воде за 10–12 минут или возьмите заранее сваренную крупу."],
    ["Соедините теплую крупу с основными добавками (молоко 1.5%, 150 г и зеленое яблоко, 80 г).","Добавьте к тёплой крупе молоко и нарезанное зелёное яблоко из состава."],
  ]);
  db.steps = db.steps.slice(0, base.stepCount).map(step => legacyStepEdits.get(step) ?? step
    .replace(/\s*\(\d+(?:[.,]\d+)? г\)/gu, '')
    .replace(/, \d+(?:[.,]\d+)? г(?=[) ,.;])/gu, ''));

  const { mapping, conflicts } = mapExistingCodes(db, registry);
  const refs = new Map(Object.entries(registry.ingredients).map(([code, ref]) => [code, { name: ref.name, state: ref.state, values: ref.values }]));
  const extraAllergens = new Map();
  const codeToIdx = new Map(mapping);
  for (const ingredient of spec.newIngredients) {
    if (refs.has(ingredient.code)) throw new Error(`Code ${ingredient.code} already exists in the registry`);
    refs.set(ingredient.code, { name: ingredient.name, state: ingredient.state, values: ingredient.values });
    extraAllergens.set(ingredient.code, ingredient.allergens || []);
    const dept = db.depts.indexOf(ingredient.dept);
    if (dept < 0) throw new Error(`Unknown department ${ingredient.dept}`);
    codeToIdx.set(ingredient.code, db.ings.length);
    db.ings.push([ingredient.name, dept, ingredient.yieldFactor, ingredient.alt || '']);
  }
  const check = selfCheckPreviousBatch(db, registry, refs, extraAllergens);

  // Reclassify only source-reviewed daily recipes, not legacy templates.
  const registryRecipes = new Map(registry.recipes.map(recipe => [recipe.id, recipe]));
  for (const row of baseRows) {
    const recipe = registryRecipes.get(row[13]);
    if (!recipe) continue;
    const { diets } = masksOf(Object.keys(recipe.ingredientGrams), extraAllergens);
    row[7] = (row[7] & ~VEGAN) | (diets & VEGAN);
  }

  const stepIndex = new Map();
  const stepId = text => {
    if (!stepIndex.has(text)) { stepIndex.set(text, db.steps.length); db.steps.push(text); }
    return stepIndex.get(text);
  };
  const report = [];
  for (const recipe of spec.recipes) {
    const codes = recipe.ingredients.map(([code]) => code);
    if (new Set(codes).size !== codes.length) throw new Error(`Duplicate ingredient in ${recipe.id}`);
    for (const [code, grams] of recipe.ingredients) {
      if (!codeToIdx.has(code)) throw new Error(`${recipe.id}: ingredient ${code} has no dictionary entry`);
      if (!Number.isInteger(grams) || grams <= 0) throw new Error(`${recipe.id}: invalid mass for ${code}`);
    }
    const mealIdx = db.meals.indexOf(recipe.meal);
    if (mealIdx < 0) throw new Error(`${recipe.id}: unknown meal ${recipe.meal}`);
    const masks = masksOf(codes, extraAllergens);
    const nutrition = nutritionOf(recipe.ingredients, refs);
    const tuples = recipe.ingredients.map(([code, grams]) => [codeToIdx.get(code), grams, db.states.indexOf(refs.get(code).state)]);
    db.r.push([recipe.title, mealIdx, recipe.category, recipe.minutes, recipe.temp, 0, GOALS_MASK, masks.diets, masks.allergens,
      nutrition, tuples, recipe.steps.map(stepId), recipe.serving || '', recipe.id, recipe.tier]);
    report.push({ id: recipe.id, title: recipe.title, meal: recipe.meal, kcal: nutrition[2], protein: nutrition[3], fat: nutrition[4], carbs: nutrition[5], fiber: nutrition[6], yield: nutrition[1], allergens: masks.allergens, diets: masks.diets });
  }
  const familiar = new Set(ledger.existing.filter(entry => entry.familiar).map(entry => entry.id));
  for (const recipe of spec.recipes) familiar.add(recipe.id);
  db.fam = [...familiar].sort();
  return { db, text: JSON.stringify(db) + '\n', report, check, conflicts };
}

function loadInputs() {
  return {
    dbText: readFileSync(new URL(PATHS.db, ROOT), 'utf8'),
    spec: readJson(PATHS.spec),
    registry: readJson(PATHS.registry),
    ledger: readJson(PATHS.ledger)
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const flag = process.argv[2];
  const inputs = loadInputs();
  const result = build(inputs);
  if (flag === '--report') {
    for (const row of result.report) console.log([row.id, row.meal, row.kcal, row.protein, row.fat, row.carbs, row.fiber, row.yield, row.allergens, row.diets, row.title].join('\t'));
    console.log('self-check issues', JSON.stringify(result.check.issues), 'max delta', result.check.maxDelta);
    console.log('vegetarian tag notes', JSON.stringify(result.check.dietNotes));
    console.log('code conflicts', JSON.stringify(result.conflicts));
  } else if (flag === '--check') {
    if (result.text !== inputs.dbText) { console.error('Database differs from the generated result'); process.exit(1); }
    console.log('Database matches the batch spec');
  } else {
    if (result.check.issues.length) throw new Error(`Self-check of the previous batch failed: ${result.check.issues.join('; ')}`);
    writeFileSync(new URL(PATHS.db, ROOT), result.text);
    console.log(`Written ${result.db.r.length} rows, ${result.db.ings.length} ingredients, ${result.db.steps.length} steps, ${result.db.fam.length} familiar ids`);
  }
}
