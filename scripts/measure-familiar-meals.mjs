// Measures how often familiar dishes reach the weekly menu and how the quick swap behaves.
// Run from the repository root with the same profiles for every tree:
//   node scripts/measure-familiar-meals.mjs --out after.json                  working tree
//   node scripts/measure-familiar-meals.mjs --root DIR --out before.json      another tree, for example git archive HEAD
//   node scripts/measure-familiar-meals.mjs --compare before.json after.json  print the comparison tables
// Options: --seeds N (weeks per profile, default 3), --swap-days N (days per profile used for swaps, default 3).
// --check-familiar-80 fails below 80% of menu meals, or on missing days, inexact daily targets, or violated exclusions.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

const argv = process.argv.slice(2);
const option = (name, fallback) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback);
const mean = values => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
const round = (value, digits = 3) => (value == null ? null : Math.round(value * 10 ** digits) / 10 ** digits);
const percent = (part, total) => (total ? round(100 * part / total, 1) : null);

if (argv.includes('--compare')) {
  compare(JSON.parse(readFileSync(argv[argv.indexOf('--compare') + 1], 'utf8')), JSON.parse(readFileSync(argv[argv.indexOf('--compare') + 2], 'utf8')));
} else {
  await measure();
}

async function measure() {
  const root = resolve(option('--root', '.'));
  const seeds = Number(option('--seeds', 3));
  const swapDays = Number(option('--swap-days', 3));
  globalThis.window ||= {};
  globalThis.localStorage ||= { getItem: () => null, setItem: () => {} };
  const load = name => import(pathToFileURL(join(root, 'src', name)).href);
  const { appState, store, parseLiteMasterJson, getDayNutritionStats } = await load('storage.js');
  const { calculateTargets, recipeMatchesUserConstraints } = await load('math.js');
  const planner = await load('planner.js');

  const profiles = JSON.parse(readFileSync('data/nutrition/familiar-meals-profiles.json', 'utf8'));
  const ledger = JSON.parse(readFileSync('data/nutrition/familiar-meals-ledger.json', 'utf8'));
  const familiarIds = new Set([...ledger.existing.filter(e => e.familiar).map(e => e.id), ...ledger.added.map(e => e.id)]);
  const dbJson = JSON.parse(readFileSync(join(root, 'public/nutrix_db_lite_5500.json'), 'utf8'));
  store.MASTER_RECIPES_DB = parseLiteMasterJson(dbJson);
  store.proStatus = { isPro: false };
  const byId = new Map(store.MASTER_RECIPES_DB.map(r => [r.recipe_id, r]));
  const baseId = id => String(id || '').replace(/\+rice\d+$/i, '');
  const isFamiliar = id => familiarIds.has(baseId(id));

  // Similarity used for the measurement only. It is independent of dishesAreAlike in the planner.
  const WORD = /[^\u0430-\u044f\u0451]+/;
  const titleStems = title => new Set(String(title || '').toLowerCase().replace(/\u0451/g, '\u0435').split(WORD).filter(w => w.length >= 4).map(w => w.slice(0, 5)));
  const ingredientNames = dish => new Set((dish.ingredients || []).map(i => String(i.name || '').toLowerCase().replace(/[\d.,%]+/g, '').trim()));
  const sharedCount = (a, b) => [...a].filter(x => b.has(x)).length;
  const proteinKey = dish => planner.extractMainProteinKey(dish);
  const sameProtein = (a, b) => { const k = proteinKey(a); return k !== 'other' && k !== 'dairy' && k === proteinKey(b); };
  const alike = (a, b) => sharedCount(titleStems(a.title_ru || a.dishTitle), titleStems(b.title_ru || b.dishTitle)) >= 2
    || (sameProtein(a, b) && sharedCount(ingredientNames(a), ingredientNames(b)) >= 2);
  const master = meal => byId.get(meal.recipeId) || meal;

  function legacySwap(dayIdx, meal, usedIds) {
    const pool = planner.excludeSameDish(planner.filterMasterRecipesForUser(meal.slotKey || 'lunch', appState.user, meal.recipeId), meal)
      .sort((a, b) => {
        const aRep = usedIds.has(a.recipe_id) ? -60 : 0;
        const bRep = usedIds.has(b.recipe_id) ? -60 : 0;
        return (planner.scoreRecipeForUser(b, appState.user) + bRep) - (planner.scoreRecipeForUser(a, appState.user) + aRep);
      });
    if (!pool.length) return null;
    planner.rebalanceEditedDay(dayIdx, meal.id, pool);
    const next = appState.weekPlan[dayIdx].meals.find(m => m.id === meal.id);
    return next && next.recipeId !== meal.recipeId ? next : false;
  }
  const variants = { legacy: legacySwap };
  if (planner.replaceMealWithDifferentDish) variants.current = (dayIdx, meal, usedIds) => planner.replaceMealWithDifferentDish(dayIdx, meal.id, usedIds);

  const planMeals = () => appState.weekPlan.flatMap((day, dayIdx) => day.meals.filter(m => !m.isExtra && !m.isOffPlan && !m.isCustom).map(m => ({ meal: m, dayIdx })));
  const dayExact = dayIdx => {
    const { goal, planned } = getDayNutritionStats(dayIdx);
    const keys = ['kcal', 'protein', 'fat', 'carbs'];
    return { exact: keys.every(k => planned[k] === goal[k]), maxRel: Math.max(...keys.map(k => (goal[k] > 0 ? Math.abs(planned[k] - goal[k]) / goal[k] * 100 : 0))) };
  };

  const runs = [], swaps = [], examples = [];
  for (const profile of profiles) {
    const { id, weeklyBudgetRub, ...rest } = profile;
    const user = { preferencesText: '', sportTypes: ['none'], ...rest };
    for (let seed = 0; seed < seeds; seed++) {
      appState.user = user;
      appState.targets = appState.activeTargets = calculateTargets(user);
      appState.weekPlan = []; appState.pinnedSlots = {}; appState.weeklyBudgetRub = weeklyBudgetRub || 0;
      store.variationSeed = seed;
      const started = performance.now();
      try {
        planner.generateWeeklyPlanOptimized();
      } catch (error) {
        runs.push({ profile: id, seed, error: error.message });
        continue;
      }
      const ms = Math.round(performance.now() - started);
      const items = planMeals();
      const titles = items.map(({ meal }) => String(meal.dishTitle || '').toLowerCase());
      const days = appState.weekPlan.map((_, i) => dayExact(i));
      let sameProteinDays = 0, alikeDays = 0;
      appState.weekPlan.forEach((day, dayIdx) => {
        const list = items.filter(x => x.dayIdx === dayIdx).map(x => master(x.meal));
        let proteinHit = false, alikeHit = false;
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
          if (sameProtein(list[i], list[j])) proteinHit = true;
          if (alike(list[i], list[j])) alikeHit = true;
        }
        sameProteinDays += proteinHit ? 1 : 0;
        alikeDays += alikeHit ? 1 : 0;
      });
      let budget = null;
      try { budget = planner.estimateWeeklyMenuBudget().estimatedRub; } catch { budget = null; }
      const recipes = items.map(({ meal }) => byId.get(meal.recipeId)).filter(Boolean);
      runs.push({
        profile: id, seed, ms, meals: items.length,
        familiarMeals: items.filter(({ meal }) => isFamiliar(meal.recipeId)).length,
        distinctFamiliar: new Set(items.filter(({ meal }) => isFamiliar(meal.recipeId)).map(({ meal }) => baseId(meal.recipeId))).size,
        exactDays: days.filter(d => d.exact).length, days: days.length, maxRelPercent: round(Math.max(...days.map(d => d.maxRel)), 2),
        violations: recipes.filter(r => !recipeMatchesUserConstraints(r, user)).length,
        weeklyRepeats: titles.length - new Set(titles).size,
        sameProteinDays, alikeDays,
        avgTimeMin: round(mean(recipes.map(r => Number(r.total_time_min) || 0)), 1),
        avgPriceTier: round(mean(recipes.map(r => Number(r.price_tier) || 0)), 2),
        estimatedRub: budget
      });
      if (seed !== 0) continue;
      const snapshot = JSON.stringify(appState.weekPlan);
      const usedIds = new Set(items.map(({ meal }) => meal.recipeId));
      for (const [name, swap] of Object.entries(variants)) {
        for (const { meal: original, dayIdx } of items.filter(x => x.dayIdx < swapDays)) {
          appState.weekPlan = JSON.parse(snapshot);
          const meal = appState.weekPlan[dayIdx].meals.find(m => m.id === original.id);
          const before = master(meal);
          let next = null;
          try { next = swap(dayIdx, meal, usedIds); } catch { next = false; }
          const record = { profile: id, variant: name, day: dayIdx, slot: meal.slotKey, ok: Boolean(next) };
          if (next) {
            const after = master(next);
            const fit = dayExact(dayIdx);
            Object.assign(record, {
              familiar: isFamiliar(next.recipeId), alike: alike(before, after), sameProtein: sameProtein(before, after),
              plannerAlike: planner.dishesAreAlike ? planner.dishesAreAlike(before, after) : null,
              exact: fit.exact, errorPercent: round(fit.maxRel, 2), violation: !recipeMatchesUserConstraints(after, user),
              from: String(meal.dishTitle), to: String(next.dishTitle)
            });
          }
          swaps.push(record);
          if (id === 'maintain-female' && dayIdx === 0 && record.ok) examples.push({ variant: name, slot: meal.slotKey, from: record.from, to: record.to });
        }
      }
    }
  }
  const swapSummary = {};
  for (const name of Object.keys(variants)) {
    const list = swaps.filter(s => s.variant === name), done = list.filter(s => s.ok);
    swapSummary[name] = {
      swaps: list.length, succeeded: done.length,
      familiarPercent: percent(done.filter(s => s.familiar).length, done.length),
      alikePercent: percent(done.filter(s => s.alike).length, done.length),
      sameProteinPercent: percent(done.filter(s => s.sameProtein).length, done.length),
      plannerAlikePercent: done[0]?.plannerAlike == null ? null : percent(done.filter(s => s.plannerAlike).length, done.length),
      exactPercent: percent(done.filter(s => s.exact).length, done.length),
      meanErrorPercent: round(mean(done.map(s => s.errorPercent)), 2),
      maxErrorPercent: round(Math.max(0, ...done.map(s => s.errorPercent)), 2),
      violations: done.filter(s => s.violation).length
    };
  }
  const ok = runs.filter(r => !r.error);
  const familiarMeals = ok.reduce((sum, run) => sum + run.familiarMeals, 0);
  const summary = {
    runs: runs.length, failedRuns: runs.length - ok.length,
    meals: ok.reduce((s, r) => s + r.meals, 0),
    familiarSharePercent: percent(familiarMeals, ok.reduce((s, r) => s + r.meals, 0)),
    exactDays: ok.reduce((s, r) => s + r.exactDays, 0), days: ok.reduce((s, r) => s + r.days, 0),
    worstRelPercent: round(Math.max(...ok.map(r => r.maxRelPercent)), 2),
    violations: ok.reduce((s, r) => s + r.violations, 0),
    weeklyRepeatsPerWeek: round(mean(ok.map(r => r.weeklyRepeats)), 2),
    sameProteinDayPercent: percent(ok.reduce((s, r) => s + r.sameProteinDays, 0), ok.reduce((s, r) => s + r.days, 0)),
    alikeDayPercent: percent(ok.reduce((s, r) => s + r.alikeDays, 0), ok.reduce((s, r) => s + r.days, 0)),
    avgTimeMin: round(mean(ok.map(r => r.avgTimeMin)), 1), avgPriceTier: round(mean(ok.map(r => r.avgPriceTier)), 2),
    meanPlanMs: Math.round(mean(ok.map(r => r.ms)))
  };
  const output = {
    schemaVersion: 1, root, generatedAt: new Date().toISOString(), node: process.version,
    database: { rows: store.MASTER_RECIPES_DB.length, familiarInDatabase: store.MASTER_RECIPES_DB.filter(r => isFamiliar(r.recipe_id)).length },
    seeds, swapDays, summary, swapSummary, runs, swaps, examples: examples.slice(0, 16)
  };
  const path = option('--out', null);
  if (path) writeFileSync(path, JSON.stringify(output, null, 1) + '\n');
  console.log(JSON.stringify({ database: output.database, summary, swapSummary }, null, 1));
  if (argv.includes('--check-familiar-80')) {
    const currentSwaps = swapSummary.current;
    if (!summary.meals || familiarMeals * 5 < summary.meals * 4 || summary.failedRuns
      || summary.days !== profiles.length * seeds * 7 || summary.exactDays !== summary.days || summary.violations
      || (swapDays > 0 && (!currentSwaps || !currentSwaps.swaps ||
        currentSwaps.succeeded !== currentSwaps.swaps || currentSwaps.violations))) {
      console.error('Familiar-menu gate failed: need at least 80%, all days exactly on target, and no exclusion violations.');
      process.exitCode = 1;
    }
  }
}

function compare(before, after) {
  const row = (label, a, b) => console.log(`| ${label} | ${a ?? '-'} | ${b ?? '-'} |`);
  console.log('| Metric | Before | After |\n| --- | --- | --- |');
  row('Recipes in the database', before.database.rows, after.database.rows);
  row('Familiar recipes in the database', before.database.familiarInDatabase, after.database.familiarInDatabase);
  for (const [key, label] of [['familiarSharePercent', 'Familiar share of menu meals, %'], ['exactDays', 'Days exactly on target'], ['days', 'Days measured'],
    ['worstRelPercent', 'Worst relative error of a day, %'], ['violations', 'Meals violating exclusions'], ['weeklyRepeatsPerWeek', 'Repeated dishes per week'],
    ['sameProteinDayPercent', 'Days with the same main protein twice, %'], ['alikeDayPercent', 'Days with two alike dishes, %'],
    ['avgTimeMin', 'Mean cooking time, min'], ['avgPriceTier', 'Mean price tier'], ['meanPlanMs', 'Mean time to plan a week, ms'], ['failedRuns', 'Failed runs']]) {
    row(label, before.summary[key], after.summary[key]);
  }
  console.log('\n| Profile | Familiar share before, % | Familiar share after, % | Distinct familiar dishes per week before | after | Repeats per week before | after |\n| --- | --- | --- | --- | --- | --- | --- |');
  const profiles = [...new Set(after.runs.map(r => r.profile))];
  for (const id of profiles) {
    const pick = (data, f) => mean(data.runs.filter(r => r.profile === id && !r.error).map(f));
    const share = data => percent(data.runs.filter(r => r.profile === id && !r.error).reduce((s, r) => s + r.familiarMeals, 0), data.runs.filter(r => r.profile === id && !r.error).reduce((s, r) => s + r.meals, 0));
    console.log(`| ${id} | ${share(before)} | ${share(after)} | ${round(pick(before, r => r.distinctFamiliar), 1)} | ${round(pick(after, r => r.distinctFamiliar), 1)} | ${round(pick(before, r => r.weeklyRepeats), 1)} | ${round(pick(after, r => r.weeklyRepeats), 1)} |`);
  }
  console.log('\n| Swap metric | Before (HEAD, old logic) | After, old logic on new data | After, new logic |\n| --- | --- | --- | --- |');
  const cols = [before.swapSummary.legacy, after.swapSummary.legacy, after.swapSummary.current];
  for (const [key, label] of [['swaps', 'Swaps'], ['succeeded', 'Succeeded'], ['familiarPercent', 'New dish is familiar, %'], ['alikePercent', 'New dish alike to the old one, %'],
    ['sameProteinPercent', 'Same main protein, %'], ['plannerAlikePercent', 'Alike by the planner rule, %'], ['exactPercent', 'Day exactly on target after the swap, %'],
    ['meanErrorPercent', 'Mean worst-macro error of the day after the swap, %'], ['maxErrorPercent', 'Largest worst-macro error after the swap, %'], ['violations', 'Violations']]) {
    console.log(`| ${label} | ${cols.map(c => c?.[key] ?? '-').join(' | ')} |`);
  }
}
