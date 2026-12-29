import { groceryIdentity, groceryAmount, groceryCredit, groceryCreditKey, remainingGroceryCredit, familyGroceryPrefix, familyGroceryAmount } from "./groceryLedger.js";
import { scoreTastePreferences, favoriteMatchCount } from "./taste.js";
import { finishHint } from "./weekHintState.js";
import { restoreRecipe } from "./homeRecipe.js";
/* =========================================================================
   NUTRIX v10 — src/planner.js
   Мульти-режимы, разнообразие и ротация белков, оптимизация БЖУ,
   закрепление слотов, Милпреп, конструктор пошагового приготовления
   из nutrix_cooking_guides.json и корзина по пачкам + граммам.
   ========================================================================= */

import {
    WEEK_DAYS,
    COOKING_WATER_NAME,
    MAX_SAVED_CUSTOM_MEALS,
    getTodayDayIndex,
    getWeekStartDateStr,
    getDateStrForWeekDay,
    getTodayStr,
    inferYieldFactor,
    eggPortionStep,
    toRawStoreGrams,
    toCookedPlateGrams,
    computeMealWeightsFromIngredients,
    formatHouseholdMeasure,
    formatRetailPack,
    recipeMatchesUserConstraints,
    computeAdaptiveTdeeAdjustment,
    scaleTargetsToKcal
} from "./math.js";

import {
    store,
    appState,
    getCurrentTgUserId,
    getDayTypeTargets,
    getDayNutritionStats,
    hasFullRecipeCatalog,
    syncSelectedDayMeals,
    saveState,
    getActiveSubTable
} from "./storage.js";

import {
    familyStore,
    isFamilyActive,
    isSlotSharedInFamily,
    isMeEatingOut,
    getPersonalGroceryConsumption,
    userForSlot,
    isHeldPlanMeal
} from "./family.js";

const EXOTIC_KEYWORDS = ["амарант", "тахини", "сейтан", "артишок", "ткемали", "конопл", "су-вид", "поке", "эдамаме", "чиа", "киноа", "креветк", "кальмар", "парфе", "матча", "страчателл", "краб", "осьминог"];
const SIMPLE_KEYWORDS = ["курин", "индейк", "греч", "рис", "овсян", "яйц", "творог", "говяж", "йогурт", "банан", "хлеб", "минтай", "горбуш", "картофел"];
const BUDGET_KEYWORDS = ["курин", "яйц", "творог", "греч", "овсян", "перлов", "ячнев", "пшен", "минтай", "горбуш", "сайр", "скумбр", "капуст", "огурец", "томат", "морков", "банан", "кефир", "ряженк", "простокваш"];
const PREMIUM_KEYWORDS = ["лосос", "сёмг", "форел", "кревет", "кальмар", "тунец", "авокад", "артишок", "амарант", "тахини", "конопл", "голубик", "кешью", "фисташк", "краб", "осьминог", "гребеш", "страчателл", "муксун", "палтус", "дорадо", "сибас"];

// Familiar dishes are listed in data/nutrition/familiar-meals-ledger.json and carry is_familiar.
// The ranking bonus is smaller than the weekly repeat penalties.
const FAMILIAR_SCORE_BONUS = 36;
const FAMILIAR_MENU_TARGET = 0.8;
const FAMILIAR_MENU_BUFFER_TARGET = 0.90;
const MIN_FAMILIAR_SWAP_POOL = 3;

export function getUserPlanModes(user) {
    if (!user) return [];
    if (Array.isArray(user.planModes)) return user.planModes;
    return user.planMode ? [user.planMode] : [];
}

export function getMealDistribution(count) {
    if (count === 3) return [
        { name: "Завтрак", slot: "breakfast", share: 0.30 },
        { name: "Обед",    slot: "lunch",     share: 0.40 },
        { name: "Ужин",    slot: "dinner",    share: 0.30 }
    ];
    if (count === 5) return [
        { name: "Завтрак",        slot: "breakfast", share: 0.24 },
        { name: "Лёгкий перекус", slot: "snack",     share: 0.13 },
        { name: "Обед",           slot: "lunch",     share: 0.28 },
        { name: "Полдник",        slot: "snack",     share: 0.13 },
        { name: "Ужин",           slot: "dinner",    share: 0.22 }
    ];
    return [
        { name: "Завтрак", slot: "breakfast", share: 0.26 },
        { name: "Обед",    slot: "lunch",     share: 0.32 },
        { name: "Полдник", slot: "snack",     share: 0.16 },
        { name: "Ужин",    slot: "dinner",    share: 0.26 }
    ];
}

export function extractMainProteinKey(recipe) {
    const blob = `${recipe?.title_ru || recipe?.dishTitle || ""} ${(recipe?.ingredients || []).map(i => i.name).join(" ")}`.toLowerCase();
    if (/печен/.test(blob)) return "liver";
    if (/желуд/.test(blob)) return "gizzard";
    if (/сердеч|сердц/.test(blob)) return "heart";
    if (/курин|куриц/.test(blob)) return "chicken";
    if (/индейк/.test(blob)) return "turkey";
    if (/говяд|телят|язык/.test(blob)) return "beef";
    if (/кролик|утк|утин/.test(blob)) return "rabbit_duck";
    if (/форел|лосос|сёмг|кижуч|горбуш/.test(blob)) return "red_fish";
    if (/скумбр|сайр/.test(blob)) return "oily_canned_fish";
    if (/минта|хек|треск|судак|сибас|дорад|палтус|камбал|муксун|тунец/.test(blob)) return "white_fish";
    if (/кревет|кальмар|краб|гребеш|осьминог/.test(blob)) return "seafood";
    if (/яйц|омлет|яичн/.test(blob)) return "eggs";
    if (/творог|рикотт|скир|сыр|йогурт|кефир|ряженк|простокваш/.test(blob)) return "dairy";
    if (/тофу|нут|фасоль|чечевиц|горох/.test(blob)) return "plant";
    return "other";
}

export function hasUsableRecipeNutrition(recipe) {
    const n = recipe?.nutrition;
    return Boolean(n) && (!recipe.ingredients || (Array.isArray(recipe.ingredients) && recipe.ingredients.every(i => i?.amount_g != null && i.amount_g !== "" && Number.isFinite(Number(i.amount_g)) && Number(i.amount_g) > 0))) && ["serving_kcal", "serving_protein_g", "serving_fat_g", "serving_carbs_g"].every((key, i) => {
        const v = n[key];
        return v != null && v !== "" && typeof v !== "boolean" && Number.isFinite(Number(v)) && Number(v) >= 0 && (i !== 0 || Number(v) > 0);
    });
}

export function filterMasterRecipesForUser(slotKey, user, excludeId = null, { includeFamiliarMain = false } = {}) {
    const slotMap = {
        breakfast: ["Завтрак"],
        lunch: ["Обед"],
        dinner: ["Ужин"],
        snack: ["Перекус", "Десерт", "Завтрак"]
    };
    const allowedTypes = slotMap[slotKey] || ["Обед"];
    const effectiveUser = userForSlot(slotKey, user);
    const quick = getUserPlanModes(user).includes("quick");
    const eligible = r => (r.recipe_id !== excludeId)
        && hasUsableRecipeNutrition(r)
        && (!quick || isQuickRecipe(r))
        && recipeMatchesMenuStyle(r, user)
        && recipeMatchesUserConstraints(r, effectiveUser);

    const filtered = store.MASTER_RECIPES_DB.filter(r => {
        if (!allowedTypes.includes(r.meal_type)) {
            const otherMain = slotKey === "lunch" ? "Ужин" : slotKey === "dinner" ? "Обед" : null;
            if (!includeFamiliarMain || r.meal_type !== otherMain || !familiarFits(r, user)) return false;
        }
        return eligible(r);
    });
    // Extend across meal types only; never bypass ingredients or cooking time.
    return filtered.length ? filtered : store.MASTER_RECIPES_DB.filter(eligible);
}

const UNCOMMON_FOOD = /амарант|тахини|сейтан|артишок|ткемали|конопл|су[- ]вид|поке|эдамаме|чиа|киноа|креветк|кальмар|парфе|матча|страчателл|краб|осьминог|папай|личи|фейхоа|маракуй|кимчи|мисо|лосось терияки|нори|васаби|лемонграсс|галангал|тамаринд/u;
const UNUSUAL_DISH = /(?:^|[^а-яё])(?:хумус|фалафел|кесадиль|тако|буррито|фо бо|том ям|пад тай|рам[еэ]н|кацу|севич|ризотто|гуакомоле|гуакамоле)/u;
const BASICS = /^(?:вода|соль|перец ч[её]рный|перец молотый|масло подсолнечное|подсолнечное масло|лавровый лист)(?:$|\s|\()/iu;
const uncommonRecipes = new WeakMap();

export function isUnusualRecipe(recipe) {
    if (!recipe) return false;
    if (!uncommonRecipes.has(recipe)) {
        const title = String(recipe.title_ru || recipe.dishTitle || "").toLowerCase();
        uncommonRecipes.set(recipe, UNUSUAL_DISH.test(title) || UNCOMMON_FOOD.test(title)
            || (recipe.ingredients || []).some(i => UNCOMMON_FOOD.test(String(i.name).toLowerCase())));
    }
    return uncommonRecipes.get(recipe);
}

export function recipeMatchesMenuStyle(recipe, user) {
    if (user?.cuisineStyle !== "simple") return true;
    const minutes = Number(recipe?.total_time_min);
    const ingredients = Array.isArray(recipe?.ingredients) ? recipe.ingredients : [];
    return Number.isFinite(minutes) && minutes > 0 && minutes <= 30
        && ingredients.filter(i => !BASICS.test(String(i.name))).length <= 7
        && !isUnusualRecipe(recipe);
}

export function classifyRecipeComplexity(recipe) {
    const time = Number(recipe.total_time_min) || 20;
    const ingCount = (recipe.ingredients || []).length;
    const text = (recipe.title_ru + " " + (recipe.ingredients || []).map(i => i.name).join(" ")).toLowerCase();
    const exoticHits = EXOTIC_KEYWORDS.filter(k => text.includes(k)).length;
    const simpleHits = SIMPLE_KEYWORDS.filter(k => text.includes(k)).length;
    if (time <= 22 && ingCount <= 5 && exoticHits === 0 && simpleHits >= 1) return "simple";
    if (exoticHits >= 1 || ingCount >= 6) return "exotic";
    return "balanced";
}

export function normalizeIngRoot(name) {
    return (name || "").toLowerCase().replace(/\(.*?\)/g, "").trim().split(/\s+/).slice(0, 2).join(" ");
}

// Сохранённое блюдо хранит ID варианта, но уже не содержит sideDish.
const RICE_VARIANT = /\+rice\d+$/i;
const recipeTitles = new WeakMap();

function baseDishId(dish) {
    return dish.sideDish?.baseRecipeId || String(dish.recipe_id || dish.recipeId || "").replace(RICE_VARIANT, "");
}

function dishTitleKey(dish) {
    if (recipeTitles.has(dish)) return recipeTitles.get(dish);
    let title = (dish.title_ru || dish.dishTitle || "").trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ");
    if (dish.sideDish?.baseRecipeId || RICE_VARIANT.test(dish.recipe_id || dish.recipeId)) title = title.replace(/ и рис$/, "");
    const key = title ? "title:" + title : baseDishId(dish);
    if (dish.recipe_id) recipeTitles.set(dish, key);
    return key;
}

function markDish(seen, dish) {
    const id = baseDishId(dish);
    if (id && id !== "CUSTOM") seen.add(id);
    const title = dishTitleKey(dish);
    if (title) seen.add(title);
}

function hasDish(seen, dish) {
    return seen?.size && (seen.has(baseDishId(dish)) || seen.has(dishTitleKey(dish)));
}

export function excludeSameDish(recipes, meal) {
    const current = new Set();
    markDish(current, meal);
    return recipes.filter(recipe => !hasDish(current, recipe));
}

export function isQuickRecipe(recipe) {
    const minutes = Number(recipe?.total_time_min);
    return Number.isFinite(minutes) && minutes > 0 && minutes <= 20;
}

// A plan mode can rule a familiar dish out: a premium price tier in budget mode, a long cooking time in quick mode.
function familiarFits(recipe, user) {
    if (!recipe?.is_familiar) return false;
    const modes = getUserPlanModes(user);
    if (modes.includes("budget") && (Number(recipe.price_tier) || 0) >= 2) return false;
    if (modes.includes("quick") && !isQuickRecipe(recipe)) return false;
    return true;
}

const TITLE_STOP_WORDS = new Set(["и", "с", "со", "на", "из", "по", "в", "под", "без", "для", "к", "а", "или", "от"]);
const ADJECTIVE_ENDING = /(ый|ий|ой|ая|яя|ое|ее|ые|ие)$/;
// Names that do not say what the dish is made of. Two such dishes need one more shared word to be alike.
const GENERIC_HEADS = new Set(["суп", "салат", "каша", "рагу", "филе", "стейк", "завтр", "перек", "десер", "ролл", "боул", "бутер", "сэндв", "паста", "смузи", "напит", "запек", "блюдо"]);
const GENERIC_INGREDIENT = /^(вода|соль|сахар|перец|масло|подсолнечн|оливков|специи|зелень|петрушка|укроп|чеснок|лук|уксус|лимон|сода|мука)/;
const dishInfoCache = new WeakMap();

function dishInfo(dish) {
    let info = dishInfoCache.get(dish);
    if (info) return info;
    const words = String(dish.title_ru || dish.dishTitle || "").toLowerCase().replace(/ё/g, "е")
        .split(/[^а-я]+/).filter(word => word.length >= 3 && !TITLE_STOP_WORDS.has(word));
    const stems = words.map(word => word.slice(0, 5));
    const head = stems[Math.max(0, words.findIndex(word => word.length < 6 || !ADJECTIVE_ENDING.test(word)))] || "";
    const core = new Map();
    for (const ing of dish.ingredients || []) {
        const key = String(ing.name || "").toLowerCase().replace(/ё/g, "е").replace(/\(.*?\)/g, " ")
            .replace(/[^а-я\s]/g, " ").replace(/\s+/g, " ").trim();
        if (!key || GENERIC_INGREDIENT.test(key)) continue;
        core.set(key, (core.get(key) || 0) + (Number(ing.amount_g ?? ing.weight) || 0));
    }
    let main = "", mass = -1;
    for (const [key, grams] of core) if (grams > mass) { main = key; mass = grams; }
    info = { stems: new Set(stems), head, core, main };
    dishInfoCache.set(dish, info);
    return info;
}

// Two dishes are alike when they are the same dish, share the dish name, share two title words,
// share the main ingredient and a title word, or are made of mostly the same products.
// With composition = false only the names are compared.
export function dishesAreAlike(a, b, composition = true) {
    const idA = baseDishId(a);
    if (idA && idA === baseDishId(b)) return true;
    const titleA = dishTitleKey(a);
    if (titleA && titleA === dishTitleKey(b)) return true;
    const x = dishInfo(a), y = dishInfo(b);
    let shared = 0;
    for (const stem of x.stems) if (y.stems.has(stem)) shared++;
    if (shared >= 2) return true;
    if (x.head && x.head === y.head && !GENERIC_HEADS.has(x.head)) return true;
    if (!composition) return false;
    if (shared >= 1 && x.main && x.main === y.main) return true;
    if (x.core.size >= 3 && y.core.size >= 3) {
        let common = 0;
        for (const key of x.core.keys()) if (y.core.has(key)) common++;
        if (common / (x.core.size + y.core.size - common) >= 0.6) return true;
    }
    return false;
}

// Replacement candidates for a meal, best first. The dish must differ from the one it replaces and from
// the other dishes of the day. Familiar dishes come as a separate, shorter list when there are enough of them.
// "relaxed" drops the comparison with the other dishes of the day. "loose" also compares only the names with the
// replaced dish. Both are used only when the stricter lists cannot match the day targets.
export function swapCandidates(meal, dayMeals, user, usedIds = new Set()) {
    const source = store.MASTER_RECIPES_DB.find(r => r.recipe_id === meal.recipeId) || meal;
    const others = (dayMeals || []).filter(m => m.id !== meal.id);
    const dayProteins = new Set(others.map(m => extractMainProteinKey(m)));
    const base = excludeSameDish(filterMasterRecipesForUser(meal.slotKey || "lunch", user, meal.recipeId), meal);
    const different = base.filter(recipe => !dishesAreAlike(recipe, source));
    const varied = different.filter(recipe => !others.some(m => dishesAreAlike(recipe, m)));
    const pool = varied.length ? varied : (different.length ? different : base);
    const rank = recipes => rankRecipesOnce(recipes, recipe => {
        const protein = extractMainProteinKey(recipe);
        return scoreRecipeForUser(recipe, user)
            + (familiarFits(recipe, user) ? FAMILIAR_SCORE_BONUS : 0)
            - (usedIds.has(recipe.recipe_id) ? 60 : 0)
            - (protein !== "dairy" && protein !== "other" && dayProteins.has(protein) ? 42 : 0);
    });
    const general = rank(pool);
    const familiar = general.filter(recipe => familiarFits(recipe, user));
    const relaxedPool = different.length ? different : base;
    const loosePool = base.filter(recipe => !dishesAreAlike(recipe, source, false));
    return {
        familiar: familiar.length >= MIN_FAMILIAR_SWAP_POOL ? familiar : [],
        general,
        relaxed: relaxedPool === pool ? [] : rank(relaxedPool),
        loose: loosePool.length > relaxedPool.length ? rank(loosePool) : []
    };
}

export function scoreRecipeForUser(recipe, user) {
    let score = 10 + scoreTastePreferences(recipe, user);
    const style = user?.cuisineStyle || "balanced";
    const appetite = Number(user?.appetiteLevel) || 3;
    const complexity = classifyRecipeComplexity(recipe);

    if (style === "simple") {
        if (complexity === "simple") score += 24;
        else if (complexity === "exotic") score -= 18;
        if ((recipe.total_time_min || 20) <= 18) score += 8;
    } else if (style === "exotic") {
        if (isUnusualRecipe(recipe)) score += 48;
        else if (complexity === "simple") score -= 8;
    }

    const n = recipe.nutrition || {};
    const weight = Math.max(100, Number(n.serving_weight_g) || 320);
    const density = (Number(n.serving_kcal) || 400) / weight;
    const fiber = Number(n.serving_fiber_g) || 4;

    if (appetite <= 2) {
        if (density >= 1.30) score += 14;
        if (/коктейль|смузи|паста|орех|авокад/i.test(recipe.title_ru)) score += 12;
        if (density < 0.85) score -= 10;
    } else if (appetite >= 4) {
        if (density <= 1.15) score += 12;
        if (fiber >= 7) score += 10;
    }

    if (user?.goal === "healthy" && (fiber >= 6 || (recipe.dietary_tags_ru || []).includes("Без сахара"))) score += 8;
    return score;
}

export function scoreRecipeWithModeAndOverlap(
    recipe,
    user,
    activeWindowIngs,
    usedRecipeIdsWeek,
    prevDayRecipeIds = null,
    weekProteinCounts = null,
    todayProteins = null,
    seedHash = 0,
    weekScores = null
) {
    let base = weekScores?.get(recipe);
    if (!base) {
        base = {
            score: scoreRecipeForUser(recipe, user) + (familiarFits(recipe, user) ? FAMILIAR_SCORE_BONUS : 0),
            protein: extractMainProteinKey(recipe),
            roots: (recipe.ingredients || []).map(i => normalizeIngRoot(i.name))
        };
        weekScores?.set(recipe, base);
    }
    let score = base.score;
    const modes = getUserPlanModes(user);
    const time = Number(recipe.total_time_min) || 20;
    const pTier = typeof recipe.price_tier === "number" ? recipe.price_tier : 1;

    let matchedModes = 0;

    if (modes.includes("quick")) {
        if (time <= 15) { score += 32; matchedModes++; }
        else if (time <= 20) { score += 18; matchedModes++; }
        else score -= Math.min(35, (time - 20) * 1.3);
    }

    if (modes.includes("budget")) {
        const text = (recipe.title_ru + " " + (recipe.ingredients || []).map(i => i.name).join(" ")).toLowerCase();
        if (pTier === 0) { score += 28; matchedModes++; }
        else if (pTier === 2) score -= 34;
        score += BUDGET_KEYWORDS.filter(k => text.includes(k)).length * 4;
        score -= PREMIUM_KEYWORDS.filter(k => text.includes(k)).length * 12;
        // Условная оценка по категории цены: ориентир, не расчёт фактической стоимости.
        const weekly = Number(appState.weeklyBudgetRub);
        if (Number.isFinite(weekly) && weekly > 0) {
            const perMeal = weekly / (7 * ([3, 4, 5].includes(Number(user?.mealsCount)) ? Number(user.mealsCount) : 4));
            const tierEstimate = [80, 130, 220][Math.max(0, Math.min(2, Math.round(Number.isFinite(pTier) ? pTier : 1)))];
            score -= Math.min(60, Math.max(0, (tierEstimate - perMeal) * 0.3));
        }
    }

    if (modes.includes("mealprep")) {
        if ((recipe.shelf_life_hours || 36) >= 48) { score += 16; matchedModes++; }
    }

    // Синергетический бонус, если блюдо попадает сразу во все активные режимы
    if (modes.length >= 2 && matchedModes >= Math.min(2, modes.length)) {
        score += 18;
    }

    // Сильный анти-повтор рецептов по умолчанию (чтобы рацион не был однообразным)
    if (hasDish(prevDayRecipeIds, recipe)) {
        score -= 130;
    } else if (hasDish(usedRecipeIdsWeek, recipe)) {
        score -= modes.includes("diverse") ? 110 : 75;
    }

    // Ротация главного источника белка в рамках дня и недели
    const pKey = base.protein;
    if (todayProteins && todayProteins.has(pKey) && pKey !== "dairy" && pKey !== "other") {
        score -= 42;
    }
    if (weekProteinCounts && pKey !== "dairy" && pKey !== "other") {
        const cnt = weekProteinCounts.get(pKey) || 0;
        if (cnt >= 2) score -= (cnt - 1) * 26;
    }

    // Аккуратный бонус за общие базовые ингредиенты (не перевешивает анти-повтор!)
    const overlapOn = appState.optimizeOverlap !== false;
    if (overlapOn && activeWindowIngs && activeWindowIngs.size > 0) {
        const roots = base.roots;
        const shared = roots.filter(r => activeWindowIngs.has(r)).length;
        score += Math.round((shared / Math.max(1, roots.length)) * (modes.includes("diverse") ? 6 : 16));
    }

    // Небольшой детерминированный джиттер по seedHash, чтобы «Обновить день/неделю» реально менял блюда
    if (seedHash) {
        let h = seedHash;
        const idStr = recipe.recipe_id || recipe.title_ru || "";
        for (let i = 0; i < idStr.length; i++) h = ((h * 31) + idStr.charCodeAt(i)) % 997;
        score += (h % 19) - 9;
    }

    return score;
}

const MIN_PORTION = 0.45;
const MAX_PORTION = 2.4;

function portionScale(requested, step) {
    if (!step) return Math.max(MIN_PORTION, Math.min(MAX_PORTION, requested));
    const units = Math.max(Math.ceil(MIN_PORTION / step), Math.min(Math.floor(MAX_PORTION / step), Math.round(requested / step)));
    return units * step;
}

export function scaleMasterRecipeToMeal(master, slotName, slotKey, mealId, targetKcal, { restore = false, savedScale } = {}) {
    if (!hasUsableRecipeNutrition(master)) throw new Error("У рецепта отсутствуют данные КБЖУ; выберите другое блюдо.");
    const n = master.nutrition;
    const baseKcal = Number(n.serving_kcal);
    const step = eggPortionStep(master.ingredients);
    let scale = portionScale(targetKcal / baseKcal, step);
    // В сохранённом до изменения меню могла быть дробная порция.
    if (restore && step && Math.round(baseKcal * scale) !== targetKcal) scale = portionScale(targetKcal / baseKcal);
    // Округлённые калории не восстанавливают исходную массу с точностью до грамма.
    if (restore && Number.isFinite(savedScale) && savedScale >= MIN_PORTION && savedScale <= MAX_PORTION
        && Math.round(baseKcal * savedScale) === targetKcal) scale = savedScale;
    // Одна порция масштабируется целиком: нельзя подгонять БЖУ отдельно от состава.
    const nutrient = value => Number(value);
    const exact = {
        kcal: Math.round(baseKcal * scale),
        protein: Math.round(nutrient(n.serving_protein_g) * scale),
        fat: Math.round(nutrient(n.serving_fat_g) * scale),
        carbs: Math.round(nutrient(n.serving_carbs_g) * scale)
    };

    if ((master.ingredients || []).some(i => i.amount_g == null || i.amount_g === "" || !Number.isFinite(Number(i.amount_g)) || Number(i.amount_g) <= 0)) {
        throw new Error("У рецепта не указана масса ингредиента; выберите другое блюдо.");
    }
    const ingredients = (master.ingredients || []).map(i => ({
        name: i.name,
        state: i.state || "сырой",
        dept: i.dept || "Бакалея и крупы",
        yieldFactor: inferYieldFactor(i.name, i.state || "сырой", i.yieldFactor),
        weight: Math.max(1, Math.round(Number(i.amount_g) * scale)),
        alt: i.alt || ""
    }));

    const weights = computeMealWeightsFromIngredients(ingredients);

    return {
        id: mealId,
        name: slotName,
        slotKey,
        recipeId: master.recipe_id,
        portionScale: scale,
        ...(step ? { portionStep: step } : {}),
        dishTitle: master.title_ru,
        shortDescription: master.short_description || "",
        primaryCategory: master.primary_category_ru || "Сбалансированное питание",
        cuisine: master.cuisine || "Домашняя",
        priceTier: typeof master.price_tier === "number" ? master.price_tier : 1,
        prepTimeMin: master.prep_time_min || 6,
        cookTimeMin: master.cook_time_min || 12,
        prepTime: `${master.total_time_min || 18} мин`,
        cookingTempC: master.cooking_temperature_c ?? 100,
        dietaryTags: master.dietary_tags_ru || [],
        allergens: master.allergens_ru || [],
        rawWeightG: weights.rawWeightG || Math.round((n.raw_total_weight_g || 350) * scale),
        cookedWeightG: weights.cookedWeightG || Math.round((n.cooked_total_weight_g || 320) * scale),
        shelfLifeHours: master.shelf_life_hours ?? 36,
        stepsStructured: master.steps_structured || [],
        scienceTip: master.serving_recommendation || "",
        kcal: exact.kcal,
        protein: exact.protein,
        fat: exact.fat,
        carbs: exact.carbs,
        fiber: n.serving_fiber_g != null && n.serving_fiber_g !== "" && Number.isFinite(Number(n.serving_fiber_g)) && Number(n.serving_fiber_g) >= 0 ? Math.round(Number(n.serving_fiber_g) * scale) : null,
        eaten: false,
        isCustom: false,
        isOffPlan: false,
        isExtra: false,
        ingredients
    };
}

export function scaleMealPortions(meal, factor) {
    if (meal.eaten || meal.isPinned) return;
    const original = meal.portionScale || 1;
    const scale = portionScale(original * Math.max(0.45, Math.min(1.6, factor)), meal.portionStep);
    const f = scale / original;
    if (meal.portionScale) meal.portionScale = scale;
    const nextKcal = Math.max(0, Math.round((Number(meal.kcal) || 0) * f));
    meal.kcal = nextKcal;
    for (const key of ["protein", "fat", "carbs"]) meal[key] = Math.max(0, Math.round((Number(meal[key]) || 0) * f));
    if (meal.fiber != null) meal.fiber = Math.max(0, Math.round(meal.fiber * f));
    (meal.ingredients || []).forEach(i => { i.weight = Math.max(1, Math.round(i.weight * f)); });
    const w = computeMealWeightsFromIngredients(meal.ingredients);
    meal.rawWeightG = w.rawWeightG || Math.round((meal.rawWeightG || 300) * f);
    meal.cookedWeightG = w.cookedWeightG || Math.round((meal.cookedWeightG || 280) * f);
}

export function isSlotPinned(slotName) {
    return Boolean(slotName && appState.pinnedSlots && appState.pinnedSlots[slotName]);
}

function buildDatedPin(pinSpec, dayIdx, ...args) {
    const date = getDateStrForWeekDay(dayIdx, appState.weekStartDate);
    const recipeId = pinSpec?.dateOverrides?.[date];
    const allowedByQuick = recipeId && (!getUserPlanModes(appState.user).includes("quick")
        || isQuickRecipe(store.MASTER_RECIPES_DB.find(recipe => recipe.recipe_id === recipeId) || {}));
    const datedMeal = recipeId && allowedByQuick && buildPinnedMealForSlot({ recipeId }, ...args);
    return datedMeal ? { ...datedMeal, isPinned: false } : buildPinnedMealForSlot(pinSpec, ...args);
}

export function buildPinnedMealForSlot(pinSpec, slotName, slotKey, mealId, targetKcal) {
    if (!pinSpec) return null;
    if (pinSpec.isCustom) {
        // Пользовательское закрепление тоже проходит текстовые ограничения.
        // Одного названия недостаточно для проверки состава и аллергенов.
        const recipe = restoreRecipe(pinSpec.homeRecipe);
        if (!recipeMatchesUserConstraints({ title_ru: pinSpec.dishTitle || "", ingredients: recipe.ingredients || [{ name: pinSpec.dishTitle || "" }] }, userForSlot(slotKey))) return null;
        const w = Number(pinSpec.weight) || 250;
        return {
            id: mealId,
            name: slotName,
            slotKey: slotKey || "snack",
            recipeId: "CUSTOM",
            dishTitle: pinSpec.dishTitle,
            shortDescription: "Закреплённое блюдо на все дни недели.",
            primaryCategory: "Мои блюда",
            cuisine: "Своё блюдо",
            prepTime: "Своё",
            kcal: Number(pinSpec.kcal) || 0,
            protein: Number(pinSpec.protein) || 0,
            fat: Number(pinSpec.fat) || 0,
            carbs: Number(pinSpec.carbs) || 0,
            fiber: null,
            rawWeightG: w,
            cookedWeightG: w,
            shelfLifeHours: 24,
            eaten: false,
            isCustom: true,
            isOffPlan: false,
            isExtra: false,
            isPinned: true,
            ingredients: [{ name: pinSpec.dishTitle, weight: w, state: "готовый", dept: "Собственные блюда", yieldFactor: 1.0 }],
            ...recipe,
            stepsStructured: []
        };
    }
    const master = store.MASTER_RECIPES_DB.find(r => r.recipe_id === pinSpec.recipeId);
    if (!master || !recipeMatchesMenuStyle(master, appState.user) || !recipeMatchesUserConstraints(master, userForSlot(slotKey))) return null;
    const scaled = scaleMasterRecipeToMeal(master, slotName, slotKey, mealId, targetKcal);
    scaled.isPinned = true;
    return scaled;
}

export function evaluateDayMacroPenalty(meals, dayT) {
    const totals = meals.reduce((a, m) => {
        a.p += Number(m.protein) || 0;
        a.f += Number(m.fat) || 0;
        a.c += Number(m.carbs) || 0;
        return a;
    }, { p: 0, f: 0, c: 0 });

    const pErr = Math.abs(totals.p - dayT.protein) / Math.max(1, dayT.protein);
    const fErr = Math.abs(totals.f - dayT.fat) / Math.max(1, dayT.fat);
    const cErr = Math.abs(totals.c - dayT.carbs) / Math.max(1, dayT.carbs);

    const pExcess = Math.max(0, pErr - 0.05) * 18;
    const fExcess = Math.max(0, fErr - 0.06) * 14;
    const cExcess = Math.max(0, cErr - 0.07) * 10;
    return (pErr * 5.5) + (fErr * 4.5) + (cErr * 3.5) + pExcess + fExcess + cExcess;
}

function hasFixedPortion(meal) {
    return meal.eaten || meal.isPinned || meal.isCustom || meal.isExtra || meal.portionStep;
}

// Числовая оценка опирается на четыре показателя рецепта и фиксированные записи.
// Корректируются только порции целиком, без искусственного изменения пропорций БЖУ.
function fitPortionFactors(meals, dayT, lockedMealsMap = {}, otherMeals = [], vectorCache = null) {
    const keys = ["kcal", "protein", "fat", "carbs"];
    const goals = [dayT.dailyKcal, dayT.protein, dayT.fat, dayT.carbs].map(x => Math.max(0, Number(x) || 0));
    const normalizedGoal = goals.map(goal => goal > 0 ? 1 : 0);
    const vectors = meals.map(m => {
        const cached = vectorCache?.get(m);
        if (cached) return cached;
        const vector = keys.map((key, k) => (Number(m[key]) || 0) / Math.max(1, goals[k]));
        vectorCache?.set(m, vector);
        return vector;
    });
    const totals = keys.map((key, k) => otherMeals.reduce((sum, m) => sum + (Number(m[key]) || 0) / Math.max(1, goals[k]), 0));
    const factors = meals.map(() => 1);
    vectors.forEach(v => v.forEach((n, k) => { totals[k] += n; }));
    for (let pass = 0; pass < 25; pass++) {
        let changed = false;
        meals.forEach((m, i) => {
            if (lockedMealsMap[i] || hasFixedPortion(m)) return;
            const v = vectors[i];
            const denominator = v.reduce((sum, n) => sum + n * n, 0);
            if (!denominator) return;
            const old = factors[i];
            const gradient = v.reduce((sum, n, k) => sum + n * (totals[k] - normalizedGoal[k]), 0);
            // Ограничения на изменение относительно уже выбранной порции и на саму порцию.
            const portion = Number(m.portionScale) || 1;
            const low = Math.max(0.7, MIN_PORTION / portion);
            const high = Math.min(1.3, MAX_PORTION / portion);
            const next = Math.max(low, Math.min(high, old - gradient / denominator));
            if (Math.abs(next - old) < 0.00001) return;
            factors[i] = next;
            v.forEach((n, k) => { totals[k] += n * (next - old); });
            changed = true;
        });
        if (!changed) break;
    }
    return { factors, error: totals.reduce((sum, n, k) => sum + (n - normalizedGoal[k]) ** 2, 0) };
}

// Search actual rounded servings after the continuous fit. Moving energy between
// two portions keeps kcal fixed while allowing their nutrient mix to change.
function refineRoundedPortions(meals, factors, target, locked, otherMeals) {
    const keys = ["kcal", "protein", "fat", "carbs"];
    const goals = [target.dailyKcal, target.protein, target.fat, target.carbs];
    const totals = keys.map(key => otherMeals.reduce((sum, m) => sum + (Number(m[key]) || 0), 0));
    const portions = [];
    for (const [i, meal] of meals.entries()) {
        const adjustable = !locked[i] && !hasFixedPortion(meal) && meal.kcal > 0;
        const values = keys.map(key => Number(meal[key]) || 0);
        const factor = factors[i];
        const rounded = values.map(value => adjustable ? Math.round(value * factor) : value);
        rounded.forEach((v, k) => { totals[k] += v; });
        if (!adjustable) continue;
        const scale = meal.portionScale || 1;
        const low = Math.max(0.7, MIN_PORTION / scale);
        const high = Math.min(1.3, MAX_PORTION / scale);
        portions.push({ i, values, rounded, low, high });
    }
    const score = v => v.slice(1).reduce((sum, n, k) => sum + ((n - goals[k + 1]) / Math.max(1, goals[k + 1])) ** 2, 0);
    function option(p, kcal) {
        const f = Math.min(p.high, Math.max(p.low, kcal / p.values[0]));
        const next = p.values.map(v => Math.round(v * f));
        return next[0] === kcal ? { p, f, next } : null;
    }
    function apply({ p, f, next }) {
        next.forEach((v, k) => { totals[k] += v - p.rounded[k]; });
        p.rounded = next;
        factors[p.i] = f;
    }
    // Distribute the remaining energy first, within each portion's bounds.
    for (const p of portions) {
        const delta = Math.round(goals[0] - totals[0]);
        if (!delta) break;
        const kcal = Math.min(Math.round(p.values[0] * p.high), Math.max(Math.round(p.values[0] * p.low), p.rounded[0] + delta));
        if (kcal !== p.rounded[0]) apply(option(p, kcal));
    }
    for (let pass = 0; pass < 8; pass++) {
        let best = score(totals), move;
        for (let i = 0; i < portions.length && best > 0; i++) {
            for (const b of portions.slice(i + 1)) {
                const a = portions[i];
                for (let d = -48; d <= 48; d++) {
                    if (!d) continue;
                    const x = option(a, a.rounded[0] + d), y = option(b, b.rounded[0] - d);
                    if (!x || !y) continue;
                    const trial = totals.map((v, k) => v + x.next[k] - a.rounded[k] + y.next[k] - b.rounded[k]);
                    const error = score(trial);
                    if (error < best - 1e-12) { best = error; move = [x, y]; }
                }
            }
        }
        if (!move) break;
        move.forEach(apply);
    }
}

export function balanceDayMealPortions(meals, dayT, lockedMealsMap = {}, otherMeals = []) {
    if (!Array.isArray(meals) || !meals.length || !dayT) return meals;
    const { factors } = fitPortionFactors(meals, dayT, lockedMealsMap, otherMeals);
    refineRoundedPortions(meals, factors, dayT, lockedMealsMap, otherMeals);
    meals.forEach((meal, i) => {
        if (lockedMealsMap[i] || hasFixedPortion(meal)) return;
        const factor = factors[i];
        for (const key of ["kcal", "protein", "fat", "carbs", "fiber"]) {
            if (meal[key] != null) meal[key] = Math.max(0, Math.round((Number(meal[key]) || 0) * factor));
        }
        if (meal.portionScale) meal.portionScale *= factor;
        meal.ingredients = (meal.ingredients || []).map(ing => ({ ...ing, weight: Math.max(1, Math.round((Number(ing.weight) || 0) * factor)) }));
        const weights = computeMealWeightsFromIngredients(meal.ingredients);
        if (weights.rawWeightG) meal.rawWeightG = weights.rawWeightG;
        if (weights.cookedWeightG) meal.cookedWeightG = weights.cookedWeightG;
    });
    return meals;
}

// With energy fixed, two or three servings can be matched by their rounded
// macros. Sorting by protein lets us discard impossible combinations early.
function matchServings(meals, pools, target, otherMeals, bestError, slotKcals, usedWeek) {
    const slots = meals.map((_, i) => i).filter(i => pools[i]?.length);
    if (slots.length < 2) return;
    const cache = new Map();
    const candidates = pools.map(pool => pool.map(recipe => ({ recipe, step: eggPortionStep(recipe.ingredients) })));
    function servings(i, kcal) {
        const key = i + "/" + kcal;
        if (cache.has(key)) return cache.get(key);
        const entries = new Map();
        for (const { recipe, step } of candidates[i]) {
            const n = recipe.nutrition;
            let factor = kcal / n.serving_kcal;
            if (factor < MIN_PORTION || factor > MAX_PORTION) continue;
            if (step) {
                factor = portionScale(factor, step);
                if (Math.round(n.serving_kcal * factor) !== kcal) continue;
            }
            const p = Math.round(n.serving_protein_g * factor);
            const f = Math.round(n.serving_fat_g * factor);
            const c = Math.round(n.serving_carbs_g * factor);
            const signature = [p, f, c].join();
            if (!entries.has(signature)) entries.set(signature, { recipe, p, f, c });
        }
        const rows = [...entries.values()].sort((a, b) => a.p - b.p);
        const result = { entries, rows, min: rows[0]?.p ?? Infinity };
        cache.set(key, result);
        return result;
    }

    const groups = [];
    if (slots.length === 2) groups.push(slots);
    else for (const i of slots) for (const j of slots) for (const k of slots) {
        if (i < j && j < k) groups.push([i, j, k]);
    }
    const base = meals.slice();
    let bestRepeats = Infinity;
    // Pairs of snack slots have the widest selection in the bundled catalogue.
    const flexibility = group => group.filter(i => base[i].slotKey === "snack").length;
    groups.sort((a, b) => flexibility(b) - flexibility(a));
    const shifts = [[0, 0]];
    for (const step of [8, 16, 32, 64, 120]) {
        for (const d of [step, -step]) {
            if (slots.length > 2) shifts.push([d, d], [d, 0], [0, d]);
            shifts.push([d, -d]);
        }
    }
    // With three free slots the continuous fit can leave the main meal too
    // small for a side. Search around the requested energy shares as well.
    if (slots.length === 3) {
        const [i, j] = slots;
        const step = 16;
        const radius = Math.min(10, Math.ceil(Math.min(slotKcals[i], slotKcals[j]) * 0.2 / step));
        for (let distance = 0; distance <= radius; distance++) {
            for (let x = -distance; x <= distance; x++) {
                for (let y = -distance; y <= distance; y++) {
                    if (Math.max(Math.abs(x), Math.abs(y), Math.abs(x + y)) !== distance) continue;
                    shifts.push([slotKcals[i] - base[i].kcal + x * step, slotKcals[j] - base[j].kcal + y * step]);
                }
            }
        }
    }
    const zero = { rows: [{ p: 0, f: 0, c: 0 }], min: 0 };
    let comparisons = 0, nearComparisons = 0;
    for (const [dx, dy] of shifts) {
        for (const group of groups) {
            const [i, j, k] = group;
            const fixed = base.filter((_, n) => !group.includes(n)).concat(otherMeals);
            const left = (key, goal) => goal - fixed.reduce((sum, m) => sum + (Number(m[key]) || 0), 0);
            const protein = left("protein", target.protein);
            const fat = left("fat", target.fat);
            const carbs = left("carbs", target.carbs);
            const x = base[i].kcal + dx;
            const y = k == null ? 0 : base[j].kcal + dy;
            const z = left("kcal", target.dailyKcal) - x - y;
            if (x <= 0 || z <= 0 || (k != null && y <= 0)) continue;
            const first = servings(i, x);
            const second = k == null ? zero : servings(j, y);
            const third = servings(k ?? j, z);
            const maxProtein = protein + Math.sqrt(bestError) * Math.max(1, target.protein);
            if (first.min + second.min + third.min > maxProtein) continue;
            for (const a of first.rows) {
                if (a.p + second.min + third.min > maxProtein) break;
                for (const b of second.rows) {
                    if (a.p + b.p + third.min > maxProtein) break;
                    if (++comparisons > 600000) return;
                    const p = protein - a.p - b.p, f = fat - a.f - b.f, c = carbs - a.c - b.c;
                    const exact = third.entries.get([p, f, c].join());
                    // Near the lower protein bound only a few servings are possible.
                    // Compare those directly when an exact complement is absent.
                    const near = nearComparisons < 100000 && (p - third.min <= 3 || k == null);
                    if (!exact && !near) continue;
                    for (const last of exact ? [exact] : third.rows) {
                        if (a.p + b.p + last.p > maxProtein) break;
                        if (!exact && ++nearComparisons > 100000) break;
                        const error = ((last.p - p) / Math.max(1, target.protein)) ** 2
                            + ((last.f - f) / Math.max(1, target.fat)) ** 2
                            + ((last.c - c) / Math.max(1, target.carbs)) ** 2;
                        if (error > bestError || (error === bestError && error > 0)) continue;
                        const selected = k == null ? [[a, x], [last, z]] : [[a, x], [b, y], [last, z]];
                        const dishes = selected.map(([entry]) => entry.recipe);
                        const ids = new Set();
                        fixed.forEach(m => markDish(ids, m));
                        if (dishes.some(r => {
                            if (hasDish(ids, r)) return true;
                            markDish(ids, r);
                            return false;
                        })) continue;
                        const repeats = dishes.filter(r => hasDish(usedWeek, r)).length;
                        if (error === bestError && repeats >= bestRepeats) continue;
                        bestRepeats = repeats;
                        bestError = error;
                        // Every trial was scored against the original, unmodified slots.
                        meals.splice(0, meals.length, ...base);
                        group.forEach((idx, pos) => {
                            const m = base[idx], [entry, energy] = selected[pos];
                            meals[idx] = scaleMasterRecipeToMeal(entry.recipe, m.name, m.slotKey, m.id, energy);
                        });
                        if (!bestError && (slots.length !== 3 || !bestRepeats)) return;
                    }
                }
            }
        }
    }
}

function dayTargetError(meals, dayT) {
    const goals = { kcal: dayT.dailyKcal, protein: dayT.protein, fat: dayT.fat, carbs: dayT.carbs };
    return Object.entries(goals).reduce((sum, [key, goal]) => {
        const actual = meals.reduce((total, m) => total + (Number(m[key]) || 0), 0);
        return sum + ((actual - goal) / Math.max(1, goal)) ** 2;
    }, 0);
}

export function optimizeDayMealsForMacros(dayIdx, dist, dayT, slotCandidates, lockedMealsMap = {}, seed = 0, usedWeek = null, otherMeals = [], rankedPools = slotCandidates) {
    const fixedKcal = Object.values(lockedMealsMap).reduce((sum, m) => sum + (Number(m.kcal) || 0), 0)
        + otherMeals.reduce((sum, m) => sum + (Number(m.kcal) || 0), 0);
    const freeShare = dist.reduce((sum, slot, i) => sum + (lockedMealsMap[i] ? 0 : slot.share), 0);
    const availableKcal = Math.max(0, Number(dayT.dailyKcal) - fixedKcal);
    const slotKcals = dist.map((slot, i) => lockedMealsMap[i] ? lockedMealsMap[i].kcal
        : Math.max(150, Math.round(availableKcal * slot.share / Math.max(0.01, freeShare))));
    const choices = dist.map((slot, i) => {
        if (lockedMealsMap[i]) return [];
        return (slotCandidates[i] || []).map((recipe, rank) => {
            const meal = scaleMasterRecipeToMeal(recipe, slot.name, slot.slot, `day_${dayIdx}_meal_${i + 1}`, slotKcals[i]);
            // Keep the source precision until the final serving is known.
            if (!meal.portionStep) {
                for (const [key, source] of Object.entries({ kcal: "serving_kcal", protein: "serving_protein_g", fat: "serving_fat_g", carbs: "serving_carbs_g" })) {
                    meal[key] = Number(recipe.nutrition[source]) * meal.portionScale;
                }
            }
            return { recipe, meal, rank, title: dishTitleKey(recipe), repeated: hasDish(usedWeek, recipe) };
        });
    });
    const selected = dist.map((_, i) => {
        if (lockedMealsMap[i]) return { meal: lockedMealsMap[i], rank: 0, title: dishTitleKey(lockedMealsMap[i]) };
        if (!choices[i].length) throw new Error(appState.user?.cuisineStyle === "simple"
            ? "Не нашлось простых блюд с этими ограничениями. Попробуй стиль «Сбалансированный»: исключения сохранятся."
            : "Нет блюд, подходящих под выбранные ограничения. Измените исключения и попробуйте снова.");
        return choices[i][0];
    });
    // Кэши ограничены одним днём: данные блюд не меняются до завершения поиска.
    // В повторных стартах часто встречаются те же комбинации и векторы КБЖУ.
    const vectorCache = new WeakMap(), proteinCache = new WeakMap(), scoreCache = new Map();
    const score = selection => {
        const key = selection.map(choice => choice.rank).join(",");
        const cached = scoreCache.get(key);
        if (cached) return cached;
        const meals = selection.map(x => x.meal);
        const fit = fitPortionFactors(meals, dayT, lockedMealsMap, otherMeals, vectorCache);
        // Питательные показатели имеют приоритет; мягкий штраф сохраняет вкус и разнообразие.
        let preferenceCost = 0;
        const ids = new Set(), proteins = new Set();
        selection.forEach((choice, i) => {
            const m = choice.meal;
            if (!lockedMealsMap[i]) {
                preferenceCost += choice.rank * 0.00012;
                if (choice.repeated) preferenceCost += 0.001;
            }
            if (choice.title && ids.has(choice.title)) preferenceCost += 0.01;
            if (choice.title) ids.add(choice.title);
            let protein = proteinCache.get(m);
            if (protein === undefined) { protein = extractMainProteinKey(m); proteinCache.set(m, protein); }
            if (protein !== "other" && proteins.has(protein)) preferenceCost += 0.001;
            proteins.add(protein);
        });
        const result = { error: fit.error, preferenceCost };
        if (scoreCache.size < 4096) scoreCache.set(key, result);
        return result;
    };
    // КБЖУ важнее предпочтений: они разрешают только практически равные варианты.
    const isBetter = (a, b) => a.error < b.error - 1e-10 ||
        (Math.abs(a.error - b.error) <= 1e-10 && a.preferenceCost < b.preferenceCost - 1e-9);
    // Несколько детерминированных стартов уменьшают риск локального минимума.
    let winningSelection = selected.slice();
    let winningScore = score(winningSelection);
    // Дополнительные попытки нужны лишь для заметно неточного подбора;
    // обычные дни сохраняют прежнее время работы.
    for (let restart = 0; restart < 3 || (restart < 8 && winningScore.error > 0.0025); restart++) {
        const working = selected.map((entry, i) => {
            if (lockedMealsMap[i] || restart === 0) return entry;
            const options = choices[i];
            const index = (restart * 11 + i * 7 + dayIdx * 3 + Math.abs(seed)) % options.length;
            return options[index];
        });
        let bestScore = score(working);
        for (let pass = 0; pass < 4; pass++) {
            let changed = false;
            for (let i = 0; i < dist.length; i++) {
                if (lockedMealsMap[i]) continue;
                const previous = working[i];
                let best = previous;
                for (const candidate of choices[i]) {
                    working[i] = candidate;
                    const candidateScore = score(working);
                    if (isBetter(candidateScore, bestScore)) { best = candidate; bestScore = candidateScore; }
                }
                working[i] = best;
                if (best !== previous) changed = true;
            }
            if (!changed) break;
        }
        if (isBetter(bestScore, winningScore)) { winningScore = bestScore; winningSelection = working.slice(); }
    }
    function finish(selection) {
        const meals = selection.map((x, i) => lockedMealsMap[i] || { ...x.meal });
        balanceDayMealPortions(meals, dayT, lockedMealsMap, otherMeals);
        for (const [i, choice] of selection.entries()) {
            if (!choice.recipe) continue;
            const m = meals[i];
            meals[i] = scaleMasterRecipeToMeal(choice.recipe, m.name, m.slotKey, m.id, choice.recipe.nutrition.serving_kcal * m.portionScale);
        }
        return { meals, error: dayTargetError(meals.concat(otherMeals), dayT) };
    }
    let result = finish(winningSelection);
    // Nearby recipes can reach a rounded target even when the best continuous fit cannot.
    for (let i = 0; i < choices.length && result.error > 0; i++) {
        const alternatives = choices[i].filter(x => x !== winningSelection[i]).map(choice => {
            const trial = winningSelection.slice();
            trial[i] = choice;
            return { trial, cost: score(trial).error };
        }).sort((a, b) => a.cost - b.cost);
        for (const { trial } of alternatives.slice(0, 12)) {
            const candidate = finish(trial);
            if (candidate.error < result.error) {
                result = candidate;
                winningSelection = trial;
                if (result.error === 0) break;
            }
        }
    }
    if (result.error > 0) matchServings(result.meals, rankedPools.map((pool, i) => lockedMealsMap[i] ? [] : pool), dayT, otherMeals, result.error, slotKcals, usedWeek);
    return result.meals;
}

/* =========================================================================
   NUTRIX PRO АВТОПИЛОТ v1.0:
   1) Авто-балансировка 6 микронутриентов при генерации рациона (без ручных советов)
   2) Авто-пересчёт TDEE по тренду веса
   3) Авто-компенсация вчерашнего недобора белка / перебора калорий
   ========================================================================= */
const PRO_MICRO_RULES = [
    { key: "fiber", targetPerDay: 2.2, weight: 24, re: /овсян|гречк|чечевиц|нут|фасол|броккол|капуст|яблок|груш|авокад|ягод|отруб|цельнозерн|овощ|салат|морков|шпинат|перловк|булгур/i },
    { key: "omega3", targetPerDay: 0.7, weight: 36, re: /лосос|форел|семг|сёмг|скумбри|сельдь|сардин|тунец|чиа|льнян|грецк/i },
    { key: "iron", targetPerDay: 1.5, weight: 26, re: /говядин|печен|индейк|гречк|шпинат|чечевиц|фасол|яйц|тыквен|куриц|курин/i },
    { key: "calcium", targetPerDay: 1.6, weight: 24, re: /творог|сыр|йогурт|кефир|молок|ряженк|броккол|кунжут|миндал|сметан/i },
    { key: "vitD", targetPerDay: 0.85, weight: 32, re: /лосос|форел|семг|сёмг|скумбри|сельдь|яйц|гриб|шампиньон|печен/i },
    { key: "potassium", targetPerDay: 1.8, weight: 22, re: /картоф|банан|авокад|шпинат|лосос|фасол|томат|помидор|куриц|творог|гречк|кабач|тыкв/i }
];

function getRecipeSearchText(recipe) {
    const title = recipe?.title || recipe?.name || "";
    const ings = Array.isArray(recipe?.ingredients)
        ? recipe.ingredients.map(i => (typeof i === "string" ? i : i?.name || "")).join(" ")
        : "";
    return `${title} ${ings}`;
}

export function trackMealMicroHits(meal, microHits) {
    const txt = getRecipeSearchText(meal);
    for (const rule of PRO_MICRO_RULES) {
        if (rule.re.test(txt)) {
            microHits[rule.key] = (microHits[rule.key] || 0) + 1;
        }
    }
}

export function scoreRecipeMicronutrientBonus(recipe, microHits = {}, dayCountSoFar = 1) {
    const txt = getRecipeSearchText(recipe);
    const days = Math.max(1, dayCountSoFar);
    let bonus = 0;
    for (const rule of PRO_MICRO_RULES) {
        const currentPerDay = (microHits[rule.key] || 0) / days;
        if (currentPerDay < rule.targetPerDay && rule.re.test(txt)) {
            const deficitRatio = Math.min(1, (rule.targetPerDay - currentPerDay) / rule.targetPerDay);
            bonus += rule.weight * (0.45 + 0.55 * deficitRatio);
        }
    }
    return bonus;
}

export function computeProAutopilotTargets(dayT, user, dailyHistory = {}, weightHistory = [], isToday = false, adjustedThrough = appState.lastAutoAdjustDate) {
    if (!dayT) return { targets: dayT, notes: [] };
    let t = Object.assign({}, dayT);
    const notes = [];

    // 1. Авто-пересчёт TDEE по реальному тренду веса (безопасный шаг ±150 ккал)
    if (Array.isArray(weightHistory) && weightHistory.length >= 4 &&
        (!adjustedThrough || weightHistory.some(w => w?.date > adjustedThrough))) {
        const tdeeInfo = computeAdaptiveTdeeAdjustment(weightHistory, t.dailyKcal, user?.goal || "maintain");
        if (tdeeInfo && tdeeInfo.ready && tdeeInfo.deltaKcal !== 0) {
            const safeDelta = Math.max(-150, Math.min(150, Math.round(tdeeInfo.deltaKcal)));
            const nextKcal = Math.max(1200, Math.round(t.dailyKcal + safeDelta));
            t = typeof scaleTargetsToKcal === "function" ? Object.assign({}, t, scaleTargetsToKcal(t, nextKcal)) : Object.assign({}, t, { dailyKcal: nextKcal });
            notes.push(`Калории авто-скорректированы на ${safeDelta > 0 ? "+" : ""}${safeDelta} ккал по динамике веса`);
        }
    }

    // 2. Авто-компенсация вчерашнего недобора белка или перебора/недобора калорий (только для сегодняшнего дня)
    if (isToday && dailyHistory && typeof dailyHistory === "object") {
        const yDate = new Date(Date.now() - 86400000);
        const yStr = `${yDate.getFullYear()}-${String(yDate.getMonth() + 1).padStart(2, "0")}-${String(yDate.getDate()).padStart(2, "0")}`;
        const yRec = dailyHistory[yStr];
        if (yRec && Number(yRec.eatenKcal) >= 300) {
            const yGoalP = Number(yRec.targetProtein ?? t.protein ?? 120);
            const yEatenP = Number(yRec.eatenProtein ?? yRec.p ?? yGoalP);
            const pGap = Math.round(yGoalP - yEatenP);
            if (pGap >= 18) {
                const boostP = Math.min(20, Math.round(pGap * 0.5));
                t.protein = Math.round((t.protein || 120) + boostP);
                t.carbs = Math.max(50, Math.round((t.carbs || 180) - boostP));
                notes.push(`Добавлено +${boostP} г белка в план за вчерашний недобор`);
            }

            const yGoalK = Number(yRec.targetKcal || yRec.goalKcal || t.dailyKcal || 2000);
            const kDiff = Math.round(Number(yRec.eatenKcal) - yGoalK);
            if (kDiff >= 200 && !dayT.manualRebalance) {
                const softCut = Math.min(180, Math.round(kDiff / 3));
                const nextK = Math.max(1200, Math.round(t.dailyKcal - softCut));
                const keepP = t.protein;
                t = typeof scaleTargetsToKcal === "function" ? Object.assign({}, t, scaleTargetsToKcal(t, nextK)) : Object.assign({}, t, { dailyKcal: nextK });
                t.protein = keepP; // белок защищён
                t.carbs = Math.max(45, Math.round((nextK - keepP * 4 - t.fat * 9) / 4));
                t.dailyKcal = keepP * 4 + t.fat * 9 + t.carbs * 4;
                notes.push(`Мягко сглажено −${softCut} ккал после вчерашнего профицита`);
            } else if (kDiff <= -250) {
                const softAdd = Math.min(150, Math.round(Math.abs(kDiff) * 0.35));
                const nextK = Math.round(t.dailyKcal + softAdd);
                t = typeof scaleTargetsToKcal === "function" ? Object.assign({}, t, scaleTargetsToKcal(t, nextK)) : Object.assign({}, t, { dailyKcal: nextK });
                notes.push(`Компенсировано +${softAdd} ккал после вчерашнего недобора`);
            }
        }
    }

    t.dailyKcal = Math.round(t.protein * 4 + t.fat * 9 + t.carbs * 4);
    return { targets: t, notes };
}

export function runProAutopilotRebalance() {
    generateWeeklyPlanOptimized();
    return appState.proAutopilotLog || { updatedAt: Date.now(), notes: ["Рацион недели авто-сбалансирован по БЖУ и 6 микронутриентам"] };
}

export function rankRecipesOnce(recipes, scoreFn) {
    return recipes.map((recipe, index) => ({ recipe, index, score: scoreFn(recipe) }))
        .sort((a, b) => (b.score - a.score) || (a.index - b.index))
        .map(item => item.recipe);
}

// В пуле сохраняем лучшие по предпочтениям блюда и добавляем разнообразные
// по составу кандидаты из ближайших результатов, не обходя ограничения пользователя.
export function diversifyMacroCandidates(ranked, target) {
    // Include complete meals with sides in the continuous fit where the
    // original servings cannot cover the requested energy within size limits.
    const largePortion = target?.dailyKcal > 3000;
    const originals = largePortion ? ranked : ranked.filter(recipe => !recipe.sideDish);
    const pool = originals.length ? originals : ranked;
    const selected = pool.slice(0, 22);
    const seen = new Set(selected.map(r => r.recipe_id));
    const add = r => { if (!seen.has(r.recipe_id)) { selected.push(r); seen.add(r.recipe_id); } };
    const metrics = [
        r => Number(r.nutrition?.serving_protein_g) / Math.max(1, Number(r.nutrition?.serving_kcal)),
        r => Number(r.nutrition?.serving_fat_g) / Math.max(1, Number(r.nutrition?.serving_kcal)),
        r => Number(r.nutrition?.serving_carbs_g) / Math.max(1, Number(r.nutrition?.serving_kcal)),
        r => Number(r.nutrition?.serving_kcal) - 4 * Number(r.nutrition?.serving_protein_g) - 9 * Number(r.nutrition?.serving_fat_g) - 4 * Number(r.nutrition?.serving_carbs_g),
        r => Number(r.nutrition?.serving_kcal)
    ];
    for (const metric of metrics) {
        const sorted = pool.map((r, index) => ({ r, index, value: metric(r) }))
            .filter(x => Number.isFinite(x.value)).sort((a, b) => a.value - b.value || a.index - b.index);
        for (let q = 1; q < 12 && sorted.length; q++) add(sorted[Math.floor(sorted.length * q / 12)].r);
        sorted.slice(0, 8).forEach(x => add(x.r));
        sorted.slice(-8).reverse().forEach(x => add(x.r));
    }
    if (target) {
        const distance = r => {
            const n = r.nutrition, kcal = Number(n.serving_kcal);
            return ["protein", "fat", "carbs"].reduce((sum, k) =>
                sum + ((Number(n[`serving_${k}_g`]) * target.dailyKcal / kcal - target[k]) / Math.max(1, target[k])) ** 2, 0);
        };
        pool.map(r => ({ r, error: distance(r) })).sort((a, b) => a.error - b.error).slice(0, 20).forEach(x => add(x.r));
    }
    return selected;
}

const PLAN_REVISION = 2;

export function planTargetForDay(dayT, source) {
    const { dayType, dailyKcal, protein, fat, carbs } = dayT;
    return { dayType, dailyKcal, protein, fat, carbs, source, revision: hasFullRecipeCatalog() ? PLAN_REVISION : 0 };
}

function planFromPools(dayIdx, dist, dayT, pools, locked, seed, usedWeek, extras) {
    const seen = new Set(usedWeek);
    Object.values(locked).concat(extras).forEach(m => markDish(seen, m));
    const solve = ranked => optimizeDayMealsForMacros(dayIdx, dist, dayT,
        ranked.map(pool => diversifyMacroCandidates(pool, dayT)), locked, seed, seen, extras, ranked);
    if (!seen.size) return solve(pools);

    // Сначала ищем точное решение среди новых блюд. Если их не хватает,
    // разрешаем повторы, только когда они улучшают фактические КБЖУ.
    const fresh = pools.map(pool => {
        const unused = pool.filter(r => !hasDish(seen, r));
        return unused.length && unused.length < pool.length ? unused : pool;
    });
    const meals = solve(fresh);
    if (fresh.every((pool, i) => pool === pools[i])) return meals;
    const current = dayTargetError(meals.concat(extras), dayT);
    if (!current) return meals;
    const fallback = solve(pools);
    return dayTargetError(fallback.concat(extras), dayT) < current ? fallback : meals;
}

// True when two dishes of the day are alike or lean on the same main protein.
function hasAlikeDishes(meals) {
    const list = meals.filter(m => !m.isOffPlan && !m.isExtra);
    for (let i = 0; i < list.length; i++) {
        const protein = extractMainProteinKey(list[i]);
        for (let j = i + 1; j < list.length; j++) {
            if (dishesAreAlike(list[i], list[j])) return true;
            if (protein !== "dairy" && protein !== "other" && protein === extractMainProteinKey(list[j])) return true;
        }
    }
    return false;
}

// Prefer familiar dishes only among solutions that respect the day’s actual nutrition targets.

function planFromRankedPools(dayIdx, dist, dayT, pools, locked, seed, usedWeek, extras) {
    const plan = source => planFromPools(dayIdx, dist, dayT, source, locked, seed, usedWeek, extras);
    const seen = new Set(usedWeek);
    Object.values(locked).concat(extras).forEach(m => markDish(seen, m));
    const exotic = appState.user?.cuisineStyle === "exotic";
    const diverse = getUserPlanModes(appState.user).includes("diverse");
    const preferred = pools.map(pool => pool.filter(recipe => exotic ? isUnusualRecipe(recipe) : familiarFits(recipe, appState.user)));
    const constrained = preferred.map((pool, i) => pool.length && pool.length < pools[i].length ? i : -1).filter(i => i >= 0);
    if (!constrained.length) return plan(pools);
    const fresh = preferred.map(pool => pool.filter(recipe => !hasDish(seen, recipe)));
    const familiarIds = new Set(preferred.flat().map(recipe => baseDishId(recipe)));
    const rate = meals => ({
        meals, error: dayTargetError(meals.concat(extras), dayT),
        familiar: meals.filter((meal, i) => !locked[i] && familiarIds.has(baseDishId(meal))).length,
        favorite: appState.user?.favoriteFoods?.length ? meals.reduce((sum, meal, i) => sum + (locked[i] ? 0 : favoriteMatchCount(meal, appState.user)), 0) : 0,
        repeats: meals.filter((meal, i) => !locked[i] && hasDish(seen, meal)).length,
        alike: hasAlikeDishes(meals)
    });
    const better = (a, b) => {
        if (!b || a.error !== b.error) return !b || a.error < b.error;
        if (diverse) {
            if (a.repeats !== b.repeats) return a.repeats < b.repeats;
            if (a.alike !== b.alike) return !a.alike;
        }
        return a.familiar > b.familiar || a.familiar === b.familiar &&
            (a.favorite > b.favorite || a.favorite === b.favorite &&
                (a.repeats < b.repeats || a.repeats === b.repeats && !a.alike && b.alike));
    };
    let best = null;
    const tryPlan = source => {
        const result = rate(plan(source));
        if (better(result, best)) best = result;
        return result;
    };
    const narrow = pools.map((pool, i) => fresh[i].length ? fresh[i] : pool);
    const finish = () => {
        if (diverse && best.repeats > 0) {
            const unused = pools.map(pool => {
                const freshPool = pool.filter(recipe => !hasDish(seen, recipe));
                return freshPool.length ? freshPool : pool;
            });
            tryPlan(unused);
        }
        if (!best.error && appState.user?.favoriteFoods?.length) {
            // Search one or two automatic slots with desired ingredients. The comparator
            // still ranks exact nutrition and preserving the chosen cuisine first.
            const wishlist = pools.map((pool, i) => {
                const first = narrow[i];
                const favorites = first.filter(recipe => favoriteMatchCount(recipe, appState.user) > 0);
                return { i, favorites };
            }).filter(({ i, favorites }) => favorites.length
                && !locked[i] && !favoriteMatchCount(best.meals[i], appState.user))
                .sort((a, b) => b.favorites.length - a.favorites.length);
            for (const { i, favorites } of wishlist.slice(0, 2)) {
                const candidate = narrow.slice();
                candidate[i] = favorites;
                const trial = rate(plan(candidate));
                if (trial.repeats <= Math.max(1, best.repeats + 1) && better(trial, best)) best = trial;
            }
        }
        return best.meals;
    };
    const automaticSlots = dist.length - Object.keys(locked).length;
    const dayGoal = Math.ceil(automaticSlots * FAMILIAR_MENU_TARGET);
    // Find an exact fit with fresh familiar dishes before allowing ordinary alternatives.
    const first = tryPlan(narrow);
    if (!first.error && first.familiar >= dayGoal) return finish();
    const released = constrained.filter(i => narrow[i] !== pools[i]).sort((a, b) => preferred[a].length - preferred[b].length);
    for (const i of first.error ? released : []) {
        const mixed = narrow.slice();
        mixed[i] = pools[i];
        if (!tryPlan(mixed).error && best.familiar >= dayGoal) return finish();
    }
    const mixed = narrow.slice();
    for (const i of released.slice(0, 2)) mixed[i] = pools[i];
    if (best.error) {
        if (released.length > 2) tryPlan(mixed);
        if (best.error) tryPlan(pools);
    }
    // A small buffer makes up for days where exact portions require ordinary dishes.
    // Permit one additional weekly repeat in a day only if the familiar count is lagging.
    const softTarget = automaticSlots * (exotic ? FAMILIAR_MENU_TARGET : FAMILIAR_MENU_BUFFER_TARGET);
    const minimum = Math.ceil((dayIdx + 1) * softTarget) - Math.ceil(dayIdx * softTarget);
    if (best.familiar < minimum) {
        const shortages = preferred.map((pool, i) => ({ i, size: fresh[i].length, pool }))
            .filter(({ i, pool }) => pool.length > fresh[i].length && !locked[i] && !familiarIds.has(baseDishId(best.meals[i])))
            .sort((a, b) => a.size - b.size);
        for (const { i, pool } of shortages.slice(0, 2)) {
            const candidate = narrow.slice();
            candidate[i] = pool;
            const before = best;
            const trial = rate(plan(candidate));
            if (trial.repeats <= Math.max(1, before.repeats + 1) && better(trial, before)) best = trial;
            if (!best.error && best.familiar >= minimum) break;
        }
        // Single-slot retries cannot find a fit that needs changes to two slots.
        // Try the combined familiar pools once, keeping the repeat and nutrition guards.
        if (best.familiar < minimum && preferred.some((pool, i) => pool.length > fresh[i].length)) {
            const allFamiliar = pools.map((pool, i) => preferred[i].length ? preferred[i] : pool);
            // Keep the ordinary dish in its current slot; search coordinated
            // replacements in the other slots without relaxing the daily target.
            const ordinary = best.meals.map((meal, i) => !locked[i] && !familiarIds.has(baseDishId(meal)) ? i : -1)
                .filter(i => i >= 0 && allFamiliar[i] !== pools[i]);
            for (const i of ordinary.slice(0, 2)) {
                const candidate = allFamiliar.slice();
                candidate[i] = pools[i];
                const trial = rate(plan(candidate));
                if (trial.repeats <= Math.max(1, best.repeats + 1) && better(trial, best)) best = trial;
                if (!best.error && best.familiar >= minimum) break;
            }
        }
    }
    return finish();
}

export function buildMealsForOneDay(dayIdx, seed = 0, migrationTarget = null) {
    const user = appState.user;
    const dist = getMealDistribution(Number(user.mealsCount) || 4);
    const isPro = Boolean(store.proStatus?.isPro);
    let dayT = migrationTarget || getDayTypeTargets(dayIdx);
    if (isPro && !migrationTarget) {
        const auto = computeProAutopilotTargets(dayT, user, appState.dailyHistory, appState.weightHistory, dayIdx === getTodayDayIndex());
        dayT = auto.targets;
    }
    const usedWeek = new Set();
    const prevDayIds = new Set();
    const weekProteinCounts = new Map();
    const weekMicroHits = {};
    const anchor = new Set();

    // Собираем блюда, белки и микронутриенты соседних дней
    (appState.weekPlan || []).forEach((d, idx) => {
        if (idx === dayIdx) return;
        (d.meals || []).forEach(m => {
            markDish(usedWeek, m);
            if (Math.abs(idx - dayIdx) === 1) markDish(prevDayIds, m);
            const pk = extractMainProteinKey(m);
            weekProteinCounts.set(pk, (weekProteinCounts.get(pk) || 0) + 1);
            if (isPro) trackMealMicroHits(m, weekMicroHits);
        });
    });

    const lockedMealsMap = {};
    const todayProteins = new Set();
    const existingMeals = appState.weekPlan?.[dayIdx]?.meals || [];
    const preservedEaten = new Set();

    const rankedPools = dist.map((slotObj, mIdx) => {
        const eligibleExisting = meal => {
            if (meal.isOffPlan || meal.isExtra || preservedEaten.has(meal)) return false;
            if (migrationTarget) return meal.name === slotObj.name && isSavedChoice(meal);
            if (meal.eaten || meal.prepared) return meal.slotKey === slotObj.slot;
            if (meal.name !== slotObj.name || !(meal.isCustom || meal.ingredients?.some(ing => ing.originalSnapshot))) return false;
            const source = store.MASTER_RECIPES_DB.find(recipe => recipe.recipe_id === meal.recipeId);
            const realized = { ...source, title_ru: meal.dishTitle, ingredients: meal.ingredients || [] };
            return recipeMatchesUserConstraints(realized, userForSlot(slotObj.slot, user));
        };
        // Prefer actual consumed records over a manual choice in the same slot.
        const existing = (!migrationTarget && existingMeals.find(m => m.eaten && eligibleExisting(m)))
            || existingMeals.find(eligibleExisting);
        if (existing) {
            preservedEaten.add(existing);
            lockedMealsMap[mIdx] = existing;
            todayProteins.add(extractMainProteinKey(existing));
            return [];
        }
        const pinSpec = appState.pinnedSlots?.[slotObj.name];
        if (pinSpec) {
            const mKcal = Math.max(150, Math.round(dayT.dailyKcal * slotObj.share));
            const pinnedMeal = buildDatedPin(pinSpec, dayIdx, slotObj.name, slotObj.slot, `day_${dayIdx}_meal_${mIdx + 1}`, mKcal);
            if (pinnedMeal) {
                lockedMealsMap[mIdx] = pinnedMeal;
                markDish(usedWeek, pinnedMeal);
                todayProteins.add(extractMainProteinKey(pinnedMeal));
                (pinnedMeal.ingredients || []).forEach(i => anchor.add(normalizeIngRoot(i.name)));
                return [];
            }
        }
        return rankRecipesOnce(filterMasterRecipesForUser(slotObj.slot, user, null, { includeFamiliarMain: true }), recipe =>
            scoreRecipeWithModeAndOverlap(recipe, user, anchor, usedWeek, prevDayIds, weekProteinCounts, todayProteins, seed * 17 + dayIdx + mIdx)
            + (isPro ? scoreRecipeMicronutrientBonus(recipe, weekMicroHits, Math.max(1, (appState.weekPlan || []).length)) : 0)
        );
    });

    const extras = existingMeals.filter(m => m.isOffPlan || m.isExtra || ((m.eaten || m.prepared) && !preservedEaten.has(m)));
    const meals = planFromRankedPools(dayIdx, dist, dayT, rankedPools, lockedMealsMap, seed, usedWeek, extras.filter(m => !m.isOffPlan && !m.isExtra));
    if (!migrationTarget && appState.weekPlan?.[dayIdx]) {
        appState.weekPlan[dayIdx].planTarget = planTargetForDay(dayT, isPro ? "autopilot" : "profile");
    }
    return meals.concat(extras);
}

// A few grams from integer portion rounding do not justify losing a useful prep pair.
function hasMeaningfulPlanMiss(meals, target) {
    const goals = { kcal: target.dailyKcal, protein: target.protein, fat: target.fat, carbs: target.carbs };
    return Object.entries(goals).some(([key, goal]) => {
        const actual = meals.reduce((sum, meal) => sum + (Number(meal[key]) || 0), 0);
        return Math.abs(actual - goal) > Math.max(key === "kcal" ? 50 : 3, goal * (key === "kcal" ? 0.05 : 0.1));
    });
}

export function* computeWeeklyPlanSteps() {
    const user = appState.user;
    if (!user) return;
    const isPro = Boolean(store.proStatus?.isPro);
    const todayIdx = getTodayDayIndex();
    const modes = getUserPlanModes(user);
    const isMealPrep = modes.includes("mealprep");
    const dist = getMealDistribution(Number(user.mealsCount) || 4);
    const usedWeek = new Set();
    const weekProteinCounts = new Map();
    const weekMicroHits = {};
    const autopilotNotes = new Set();
    const windowAnchors = [new Set(), new Set()];
    const newWeek = [];
    const eligible = new Map(), weekScores = new WeakMap();

    for (let dayIdx = 0; dayIdx < 7; dayIdx++) {
        yield dayIdx;
        const winIdx = dayIdx <= 2 ? 0 : 1;
        let dayT = getDayTypeTargets(dayIdx);
        if (isPro) {
            const auto = computeProAutopilotTargets(dayT, user, appState.dailyHistory, appState.weightHistory, dayIdx === todayIdx);
            dayT = auto.targets;
            auto.notes.forEach(n => autopilotNotes.add(n));
        }
        const prevMeals = newWeek[dayIdx - 1]?.meals || [];
        const prevDayIds = new Set();
        prevMeals.forEach(m => markDish(prevDayIds, m));
        const existingMeals = appState.weekPlan?.[dayIdx]?.meals || [];
        const extraToKeep = existingMeals.filter(m => m.isOffPlan || m.isExtra);
        const preservedEaten = new Set();
        const todayProteins = new Set();

        const lockedMealsMap = {};
        const prepSlots = [];
        const rankSlot = (slotObj, mIdx) => {
            const seedHash = (store.variationSeed + 1) * 37 + dayIdx * 13 + mIdx * 7;
            if (!eligible.has(slotObj.slot)) eligible.set(slotObj.slot, filterMasterRecipesForUser(slotObj.slot, user, null, { includeFamiliarMain: true }));
            return rankRecipesOnce(eligible.get(slotObj.slot), recipe =>
                scoreRecipeWithModeAndOverlap(recipe, user, windowAnchors[winIdx], usedWeek, prevDayIds, weekProteinCounts, todayProteins, seedHash, weekScores)
                + (isPro ? scoreRecipeMicronutrientBonus(recipe, weekMicroHits, dayIdx + 1) : 0));
        };
        const rankedPools = dist.map((slotObj, mIdx) => {
            const existing = existingMeals.find(m => (m.eaten || m.prepared) && !m.isOffPlan && !m.isExtra && m.slotKey === slotObj.slot && !preservedEaten.has(m));
            if (existing) {
                preservedEaten.add(existing);
                lockedMealsMap[mIdx] = existing;
                todayProteins.add(extractMainProteinKey(existing));
                return [];
            }

            const pinSpec = appState.pinnedSlots?.[slotObj.name];
            if (pinSpec) {
                const mKcal = Math.max(150, Math.round(dayT.dailyKcal * slotObj.share));
                const pinnedMeal = buildDatedPin(pinSpec, dayIdx, slotObj.name, slotObj.slot, `day_${dayIdx}_meal_${mIdx + 1}`, mKcal);
                if (pinnedMeal) {
                    lockedMealsMap[mIdx] = pinnedMeal;
                    todayProteins.add(extractMainProteinKey(pinnedMeal));
                    return [];
                }
            }

            if (isMealPrep && dayIdx % 2 === 1 && prevMeals?.[mIdx] && !prevMeals[mIdx].isCustom && (slotObj.slot === "lunch" || slotObj.slot === "dinner")) {
                const master = store.MASTER_RECIPES_DB.find(r => r.recipe_id === prevMeals[mIdx].recipeId);
                if (master && (!modes.includes("quick") || isQuickRecipe(master))
                    && recipeMatchesMenuStyle(master, user) && recipeMatchesUserConstraints(master, userForSlot(slotObj.slot, user))) {
                    const mKcal = Math.max(150, Math.round(dayT.dailyKcal * slotObj.share));
                    lockedMealsMap[mIdx] = scaleMasterRecipeToMeal(master, slotObj.name, slotObj.slot, `day_${dayIdx}_meal_${mIdx + 1}`, mKcal);
                    prepSlots.push(mIdx);
                    todayProteins.add(extractMainProteinKey(lockedMealsMap[mIdx]));
                    return [];
                }
            }

            return rankSlot(slotObj, mIdx);
        });

        const unmatchedEaten = existingMeals.filter(m => (m.eaten || m.prepared) && !m.isOffPlan && !m.isExtra && !preservedEaten.has(m))
            .map((m, idx) => ({ ...m, id: `day_${dayIdx}_preserved_${idx}` }));
        const fixedExtra = unmatchedEaten;
        const solve = (pools, locked) => planFromRankedPools(dayIdx, dist, dayT, pools, locked, store.variationSeed, usedWeek, fixedExtra);
        let meals = solve(rankedPools, lockedMealsMap);
        let mealPrepRelaxedSlots = 0;
        if (prepSlots.length && hasMeaningfulPlanMiss(meals.concat(fixedExtra), dayT)) {
            let bestError = dayTargetError(meals.concat(fixedExtra), dayT);
            const freePools = prepSlots.map(i => rankSlot(dist[i], i));
            const options = prepSlots.map(i => [i]);
            if (prepSlots.length > 1) options.push(prepSlots);
            for (const released of options) {
                const unlocked = { ...lockedMealsMap };
                const available = rankedPools.slice();
                released.forEach(i => { delete unlocked[i]; available[i] = freePools[prepSlots.indexOf(i)]; });
                if (released.some(i => !available[i].length)) continue;
                const candidate = solve(available, unlocked);
                const error = dayTargetError(candidate.concat(fixedExtra), dayT);
                if (error < bestError) {
                    meals = candidate;
                    bestError = error;
                    mealPrepRelaxedSlots = prepSlots.filter(i => meals[i]?.recipeId !== lockedMealsMap[i].recipeId).length;
                }
                if (!bestError) break;
            }
        }
        meals.forEach(m => {
            markDish(usedWeek, m);
            const pk = extractMainProteinKey(m);
            weekProteinCounts.set(pk, (weekProteinCounts.get(pk) || 0) + 1);
            if (isPro) trackMealMicroHits(m, weekMicroHits);
            (m.ingredients || []).forEach(i => windowAnchors[winIdx].add(normalizeIngRoot(i.name)));
        });

        newWeek.push({
            dayIndex: dayIdx,
            short: WEEK_DAYS[dayIdx].short,
            full: WEEK_DAYS[dayIdx].full,
            dayType: dayT.dayType,
            planTarget: { ...planTargetForDay(dayT, isPro ? "autopilot" : "profile"),
                ...(mealPrepRelaxedSlots ? { mealPrepRelaxedSlots } : {}) },
            meals: meals.concat(extraToKeep, unmatchedEaten)
        });
    }

    let proLog = null;
    if (isPro) {
        autopilotNotes.add("Микронутриенты (Омега-3, железо, кальций, клетчатка, D, калий) учтены в рационе автоматически");
        proLog = { updatedAt: Date.now(), notes: Array.from(autopilotNotes) };
    }
    return { week: newWeek, proLog, trainingDays: user.trainingDays };
}

export function commitWeeklyPlan(plan) {
    if (!plan) return;
    appState.weekPlan = plan.week;
    if (plan.proLog) appState.proAutopilotLog = plan.proLog;
    if (!appState.weekStartDate) appState.weekStartDate = getWeekStartDateStr();
    syncSelectedDayMeals();
    rebuildGroceryList();
    saveState();
}

export function generateWeeklyPlanOptimized() {
    const steps = computeWeeklyPlanSteps();
    let step;
    do { step = steps.next(); } while (!step.done);
    commitWeeklyPlan(step.value);
}

export function rebuildUneatenMealsForWeek() {
    generateWeeklyPlanOptimized();
}

function isSavedChoice(meal) {
    return meal.eaten || meal.isCustom || meal.isPinned || isSlotPinned(meal.name)
        || meal.ingredients?.some(ingredient => ingredient.originalSnapshot);
}

// Upgrade a restored week once the full catalogue is available. Never replace
// an exact plan or a manual choice, including an edited ingredient.
export function refreshStoredPlan() {
    if (!appState.user || !hasFullRecipeCatalog() || appState.weekPlan?.length !== 7) return false;
    const slots = getMealDistribution(Number(appState.user.mealsCount) || 4);
    const upgrades = [];
    for (const [index, day] of appState.weekPlan.entries()) {
        if (!day) continue;
        const stats = getDayNutritionStats(index);
        const { planned } = stats;
        const preserveTarget = index < getTodayDayIndex() || stats.eatenCount > 0
            || stats.targetSource === "autopilot" || (stats.targetSource === "saved" && store.proStatus?.isPro);
        const source = preserveTarget ? stats.targetSource : "profile";
        const dayT = preserveTarget ? { ...stats.goal, dailyKcal: stats.goal.kcal, dayType: stats.dayType }
            : getDayTypeTargets(index);
        const target = planTargetForDay(dayT, source);
        if (day.planTarget?.revision >= PLAN_REVISION && Object.keys(target).every(key => target[key] === day.planTarget[key])) continue;
        const goal = { kcal: target.dailyKcal, protein: target.protein, fat: target.fat, carbs: target.carbs };
        const keys = Object.keys(goal);
        const error = totals => keys.reduce((sum, key) =>
            sum + ((totals[key] - goal[key]) / Math.max(1, goal[key])) ** 2, 0);
        const before = error(planned);
        const locked = (day.meals || []).filter(m => !m.isOffPlan && !m.isExtra && isSavedChoice(m));
        let meals = day.meals || [];
        if (index >= getTodayDayIndex() && before && locked.length < slots.length) {
            let next;
            try {
                next = buildMealsForOneDay(index, store.variationSeed, target);
            } catch {
                // The current exclusions may leave a slot without a safe recipe.
                // Keep the saved entries available for manual correction.
                upgrades.push({ day, target, meals });
                continue;
            }
            const totals = { kcal: 0, protein: 0, fat: 0, carbs: 0 };
            for (const meal of next) {
                if (!meal.isOffPlan && !meal.isExtra) {
                    for (const key of keys) totals[key] += Number(meal[key]) || 0;
                }
            }
            if (locked.every(m => next.includes(m)) && error(totals) < before
                && Math.abs(totals.kcal - goal.kcal) <= Math.abs(planned.kcal - goal.kcal)) meals = next;
        }
        upgrades.push({ day, target, meals });
    }
    if (!upgrades.length) return false;
    for (const { day, target, meals } of upgrades) {
        day.planTarget = target;
        day.dayType = target.dayType;
        day.meals = meals;
    }
    syncSelectedDayMeals();
    rebuildGroceryList();
    saveState();
    return true;
}

// Edits keep the day's saved target and all other dish choices. Work from
// original recipes to avoid compounding rounding errors on repeated edits.
export function rebalanceEditedDay(dayIdx, replaceId = null, alternatives = []) {
    const meals = appState.weekPlan?.[dayIdx]?.meals;
    if (!meals?.length) return;
    if (replaceId) {
        const index = meals.findIndex(m => m.id === replaceId);
        const meal = meals[index];
        if (!meal || meal.eaten || !alternatives.length) return;
        if (meal.isExtra || meal.isOffPlan) {
            meals[index] = {
                ...scaleMasterRecipeToMeal(alternatives[0], meal.name, meal.slotKey, meal.id, meal.kcal),
                isExtra: meal.isExtra, isOffPlan: meal.isOffPlan
            };
            return;
        }
    }
    const { goal, planned } = getDayNutritionStats(dayIdx);
    const target = { dailyKcal: goal.kcal, protein: goal.protein, fat: goal.fat, carbs: goal.carbs };
    const slots = [], pools = [], fixed = [], indices = [];
    meals.forEach((meal, index) => {
        if (meal.isOffPlan || meal.isExtra) return;
        const replacing = meal.id === replaceId && replaceId !== null;
        const locked = meal.eaten || meal.prepared || meal.isPinned || isSlotPinned(meal.name) || meal.isCustom
            || meal.ingredients?.some(ing => ing.originalSnapshot);
        const source = !locked && store.MASTER_RECIPES_DB.find(r => r.recipe_id === meal.recipeId);
        if (meal.eaten || (!replacing && !hasUsableRecipeNutrition(source))) {
            fixed.push(meal);
            return;
        }
        slots.push({ name: meal.name, slot: meal.slotKey, share: Math.max(1, Number(meal.kcal) || 0) });
        pools.push(replacing ? alternatives : [source]);
        indices.push(index);
    });
    if (!indices.length) return;
    const candidates = pools.map(pool => pool.length === 1 ? pool : diversifyMacroCandidates(pool, target));
    const next = optimizeDayMealsForMacros(dayIdx, slots, target, candidates, {}, store.variationSeed, null, fixed, pools);
    if (!replaceId) {
        const total = next.concat(fixed);
        const error = key => total.reduce((sum, m) => sum + Number(m[key]), 0) - goal[key];
        const before = Object.keys(goal).reduce((sum, key) => sum + ((planned[key] - goal[key]) / goal[key]) ** 2, 0);
        const after = Object.keys(goal).reduce((sum, key) => sum + (error(key) / goal[key]) ** 2, 0);
        if (after >= before || Math.abs(error("kcal")) > Math.abs(planned.kcal - goal.kcal)) return;
    }
    indices.forEach((index, i) => {
        const current = meals[index];
        meals[index] = current.id === replaceId
            ? { ...next[i], id: current.id }
            : { ...current, ...next[i], id: current.id };
    });
}

// Swaps one meal for a different dish and rebalances the day. Familiar dishes are tried first and kept
// unless the full list matches the day targets better. Returns the new meal, false when no swap was possible,
// or null when there is nothing to swap in.
export function replaceMealWithDifferentDish(dayIdx, mealId, usedIds = new Set()) {
    const meals = appState.weekPlan?.[dayIdx]?.meals;
    const meal = meals?.find(m => m.id === mealId);
    if (!meal || meal.eaten || meal.prepared) return false;
    const { familiar, general, relaxed, loose } = swapCandidates(meal, meals, appState.user, usedIds);
    if (!general.length) return null;
    const before = meals.slice();
    const dayError = () => {
        const { goal, planned } = getDayNutritionStats(dayIdx);
        return ["kcal", "protein", "fat", "carbs"].reduce((sum, key) => sum + ((planned[key] - goal[key]) / Math.max(1, goal[key])) ** 2, 0);
    };
    const attempt = pool => {
        meals.splice(0, meals.length, ...before);
        rebalanceEditedDay(dayIdx, mealId, pool);
        const next = meals.find(m => m.id === mealId);
        return next && next.recipeId !== meal.recipeId ? { error: dayError(), meals: meals.slice() } : null;
    };
    let best = null;
    for (const pool of [familiar, general, relaxed, loose]) {
        if (!pool.length) continue;
        const result = attempt(pool);
        if (result && (!best || result.error < best.error)) best = result;
        if (best && !best.error) break;
    }
    meals.splice(0, meals.length, ...(best ? best.meals : before));
    if (!best) return false;
    const replacement = meals.find(m => m.id === mealId);
    recordDatedPinReplacement(dayIdx, meal, replacement);
    return replacement;
}

export function recordDatedPinReplacement(dayIdx, meal, replacement) {
    const pin = !meal.isExtra && !meal.isOffPlan && appState.pinnedSlots?.[meal.name];
    if (!pin || !replacement?.recipeId || replacement.recipeId === meal.recipeId) return false;
    const date = getDateStrForWeekDay(dayIdx, appState.weekStartDate);
    pin.dateOverrides = { ...(pin.dateOverrides || {}), [date]: replacement.recipeId };
    return true;
}

export function getMealPrepPairInfo(dayIdx, meal) {
    const modes = getUserPlanModes(appState.user);
    if (!modes.includes("mealprep")) return null;
    if (!meal || meal.isCustom || meal.isOffPlan || !meal.recipeId) return null;

    const week = appState.weekPlan || [];
    const checkPartner = (otherIdx) => {
        const otherDay = week[otherIdx];
        if (!otherDay) return null;
        const match = (otherDay.meals || []).find(
            m => !m.isCustom && !m.isOffPlan && m.recipeId === meal.recipeId && m.name === meal.name
        );
        return match ? { otherIdx, partnerMeal: match } : null;
    };

    const preferredIdx = dayIdx % 2 === 0 ? dayIdx + 1 : dayIdx - 1;
    const hit = (preferredIdx >= 0 && preferredIdx < 7 ? checkPartner(preferredIdx) : null)
        || (dayIdx + 1 < 7 ? checkPartner(dayIdx + 1) : null)
        || (dayIdx - 1 >= 0 ? checkPartner(dayIdx - 1) : null);

    if (!hit) return null;

    const firstIdx = Math.min(dayIdx, hit.otherIdx);
    const secondIdx = Math.max(dayIdx, hit.otherIdx);
    return {
        isMealPrep: true,
        firstIdx,
        secondIdx,
        partnerIdx: hit.otherIdx,
        label: `${WEEK_DAYS[firstIdx].short} + ${WEEK_DAYS[secondIdx].short}`
    };
}

export function saveCustomMealToLibrary(entry) {
    if (!entry?.title) return;
    if (!Array.isArray(appState.savedCustomMeals)) appState.savedCustomMeals = [];
    const normTitle = entry.title.trim().toLowerCase();

    appState.savedCustomMeals = appState.savedCustomMeals.filter(
        item => (item.title || "").trim().toLowerCase() !== normTitle
    );
    appState.savedCustomMeals.unshift({
        id: `scm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        title: entry.title.trim(),
        kcal: Number(entry.kcal),
        protein: Number(entry.protein),
        fat: Number(entry.fat),
        carbs: Number(entry.carbs),
        weight: Number(entry.weight),
        nutritionProvenance: entry.nutritionProvenance || null,
        ...(entry.homeRecipe && {homeRecipe:entry.homeRecipe})
    });

    if (appState.savedCustomMeals.length > MAX_SAVED_CUSTOM_MEALS) {
        appState.savedCustomMeals = appState.savedCustomMeals.slice(0, MAX_SAVED_CUSTOM_MEALS);
    }
}

export function grocerySubstitutionMatches(source, chosen) {
    const id = groceryIdentity(source).id;
    const today = getTodayStr(), week = groceryWeek();
    if (!id || !chosen || !getActiveSubTable().includes(chosen)) return [];
    return getIncludedDaysForGrocery().flatMap(day => {
        const date = getDateStrForWeekDay(day.dayIndex, week);
        if (date < today) return [];
        return (day.meals || []).flatMap(meal => {
            if (meal.eaten || meal.prepared || meal.isOffPlan || meal.isCustom || isHeldPlanMeal(meal)
                || (isSlotSharedInFamily(meal.slotKey) && isMeEatingOut(date, meal.slotKey))
                || !canUseIngredient(chosen.target, meal.slotKey)) return [];
            return (meal.ingredients || []).flatMap(ing => {
                if (!isRealRecipeIngredient(ing, meal) || ing.originalSnapshot || ing.catalogSubstitution) return [];
                const weight = Number(ing.weight), raw = toRawStoreGrams(ing);
                if (!(weight > 0) || !raw || groceryIdentity(ing.name, raw !== Math.round(weight)).id !== id) return [];
                // The replacement tables do not specify the target's raw/cooked yield. Only apply a known equal weight basis.
                if (raw !== Math.round(weight)) return [];
                return [{ meal, ing }];
            });
        });
    });
}

export function applyGrocerySubstitution(source, chosen) {
    const changed = new Set();
    for (const { meal, ing } of grocerySubstitutionMatches(source, chosen)) {
        const snap = { name: ing.name, weight: ing.weight };
        for (const [key, delta, min] of [["kcal", "dK", 80], ["protein", "dP", 1], ["fat", "dF", 0], ["carbs", "dC", 0]]) {
            const previous = Number(meal[key]) || 0;
            meal[key] = Math.max(min, previous + Math.round((Number(chosen[delta === "dK" ? "dKcal" : delta]) || 0) * snap.weight / 100));
            snap[delta] = meal[key] - previous;
        }
        ing.originalSnapshot = snap;
        ing.name = chosen.target;
        ing.weight = Math.max(5, Math.round(ing.weight * (chosen.ratio || 1)));
        changed.add(meal);
    }
    return changed.size;
}

export function canUseIngredient(name, slotKey) {
    return Boolean(name) && (!appState.user || recipeMatchesUserConstraints({ ingredients: [{ name }] }, userForSlot(slotKey)));
}

export function findInlineSubs(ingName, fallbackAlt = "", slotKey = null) {
    // Замена из корзины затрагивает все ещё не съеденные блюда с этим продуктом.
    if (!slotKey && isFamilyActive()) {
        slotKey = (appState.weekPlan || []).flatMap(day => day.meals || []).find(m =>
            !m.eaten && isSlotSharedInFamily(m.slotKey) && m.ingredients?.some(i => i.name === ingName)
        )?.slotKey;
    }
    const table = getActiveSubTable();
    const lower = (ingName || "").toLowerCase();
    const hits = table.filter(s =>
        s.match ? s.match.test(ingName) : lower.includes((s.source || "").toLowerCase().split("(")[0].trim())
    ).filter(s => canUseIngredient(s.target, slotKey));
    if (hits.length) return hits.slice(0, 2);
    if (fallbackAlt) {
        return fallbackAlt.split(/,(?!\d)/).map(a => a.trim()).filter(name => canUseIngredient(name, slotKey)).slice(0, 2).map(target => ({
            target, ratio: 1.0, dKcal: 0, dP: 0, dF: 0, dC: 0, eq: "Аналог", note: "Рекомендация рецепта"
        }));
    }
    return [];
}

/* =========================================================================
   КОНСТРУКТОР ПОДРОБНОГО ПРИГОТОВЛЕНИЯ ИЗ NUTRIX_COOKING_GUIDES.JSON
   ========================================================================= */
function formatIngQtyForStep(ing, weightMode, mult) {
    if (weightMode === "visual") {
        const m = formatHouseholdMeasure(ing, mult);
        return m.primary;
    }
    const g = weightMode === "cooked"
        ? Math.round(toCookedPlateGrams(ing) * mult)
        : Math.round(toRawStoreGrams(ing) * mult);
    return `${g} г`;
}

export function buildDetailedCookingSteps(meal, weightMode = "raw", mult = 1) {
    // Если у встроенного рецепта (EMBEDDED_MASTER_V4) уже есть авторские шаги — оставляем их
    if (Array.isArray(meal?.stepsStructured) && meal.stepsStructured.length > 0) {
        return meal.stepsStructured;
    }

    const guides = store.COOKING_GUIDES;
    const ings = Array.isArray(meal?.ingredients) ? meal.ingredients : [];
    if (!ings.length || meal?.isCustom) {
        return [{
            step_number: 1,
            stage_name: "Подача",
            duration_min: 2,
            instruction: "Подготовь порцию и подавай к столу."
        }];
    }

    const fmt = (ing) => formatIngQtyForStep(ing, weightMode, mult);
    const matchRule = (list, name) => (list || []).find(r => new RegExp(r.match, "i").test(name || ""));

    const grainItems = [];
    const proteinItems = [];
    const cookedVegItems = [];
    const freshVegItems = [];
    const finisherItems = [];
    const dairyOrFruitBase = [];

    ings.forEach(ing => {
        const n = ing.name || "";
        const gRule = matchRule(guides?.grains, n);
        const pRule = matchRule(guides?.proteins, n);
        const vRule = matchRule(guides?.vegs, n);
        const fRule = matchRule(guides?.finishers, n);

        if (gRule) grainItems.push({ ing, rule: gRule });
        else if (pRule) proteinItems.push({ ing, rule: pRule });
        else if (vRule) {
            if (vRule.cooked) cookedVegItems.push({ ing, rule: vRule });
            else freshVegItems.push({ ing, rule: vRule });
        } else if (fRule && (proteinItems.length || grainItems.length || cookedVegItems.length || /масло|соевый соус|песто|орех|семен|семечк|отруб|урбеч|паста арахис|изюм|кураг|шоколад|какао/i.test(n))) {
            finisherItems.push({ ing, rule: fRule });
        } else {
            dairyOrFruitBase.push(ing);
        }
    });

    const steps = [];
    const pushStep = (stage, durationMin, text) => {
        steps.push({
            step_number: steps.length + 1,
            stage_name: stage,
            duration_min: durationMin,
            instruction: text
        });
    };

    const fillTemplate = (tpl, ing, rule = {}) => {
        return String(tpl || "")
            .replace(/\{name\}/g, (ing.name || "").toLowerCase())
            .replace(/\{qty\}/g, fmt(ing))
            .replace(/\{spices\}/g, rule.spices || "соль, перец, любимые специи");
    };

    const isNoCookMeal = grainItems.length === 0
        && cookedVegItems.length === 0
        && proteinItems.every(p => (p.rule.timeMin || 0) <= 3);

    if (isNoCookMeal) {
        const baseList = [...dairyOrFruitBase, ...proteinItems.map(p => p.ing)].filter(Boolean);
        if (baseList.length) {
            const desc = baseList.map(i => `${i.name.toLowerCase()} (${fmt(i)})`).join(", ");
            pushStep("Подготовь основу", 2, `Выложи в глубокую миску или на тарелку: ${desc}. Фрукты и ягоды предварительно промой и нарежь удобными кусочками.`);
        }
        if (freshVegItems.length) {
            const txt = freshVegItems.map(v => fillTemplate(v.rule.text, v.ing, v.rule)).join(" ");
            pushStep("Нарежь свежие добавки", 2, txt);
        }
        if (finisherItems.length) {
            const fins = finisherItems.map(f => `${f.ing.name.toLowerCase()} (${fmt(f.ing)})`).join(", ");
            pushStep("Добавь топпинги и перемешай", 1, `Добавь сверху ${fins}, аккуратно перемешай и сразу подавай к столу.`);
        } else {
            pushStep("Сборка и подача", 1, "Аккуратно соедини все ингредиенты, при желании добавь щепотку корицы или свежемолотого перца и подавай.");
        }
        return steps;
    }

    // 1. Сначала ставим гарнир (если варится долго)
    grainItems.forEach(({ ing, rule }) => {
        pushStep(rule.stage || "Приготовь гарнир", rule.timeMin || 15, fillTemplate(rule.text, ing, rule));
    });

    // 2. Параллельно готовим основной белок
    proteinItems.forEach(({ ing, rule }) => {
        pushStep(rule.stage || "Приготовь основу", rule.timeMin || 15, fillTemplate(rule.text, ing, rule));
    });

    // 3. Термообработанные овощи / грибы
    if (cookedVegItems.length) {
        const txt = cookedVegItems.map(v => fillTemplate(v.rule.text, v.ing, v.rule)).join(" ");
        const maxT = Math.max(...cookedVegItems.map(v => v.rule.timeMin || 6));
        pushStep("Подготовь овощной гарнир", maxT, txt);
    }

    // 4. Свежие овощи / фрукты / зелень
    if (freshVegItems.length || dairyOrFruitBase.length) {
        const parts = [];
        freshVegItems.forEach(v => parts.push(fillTemplate(v.rule.text, v.ing, v.rule)));
        if (dairyOrFruitBase.length) {
            const listStr = dairyOrFruitBase.map(i => `${i.name.toLowerCase()} (${fmt(i)})`).join(", ");
            parts.push(`Подготовь и выложи рядом: ${listStr}.`);
        }
        pushStep("Подготовь свежие ингредиенты", 3, parts.join(" "));
    }

    // 5. Финальная заправка и сборка
    if (finisherItems.length) {
        const txt = finisherItems.map(f => fillTemplate(f.rule.text, f.ing, f.rule)).join(" ");
        pushStep("Заправка и подача", 2, `${txt} Собери всё в одной тарелке и дай блюду 2 минуты, чтобы ароматы соединились.`);
    } else {
        pushStep("Сборка и подача", 2, "Выложи гарнир, основной белок и овощи на тарелку, по вкусу добавь свежую зелень и подавай тёплым.");
    }

    return steps;
}

/* =========================================================================
   УМНАЯ КОРЗИНА ПОКУПОК (ПО ПАЧКАМ + ГРАММОВКА + СКЛЕИВАНИЕ ДУБЛЕЙ)
   ========================================================================= */
export function getGroceryPeriod() {
    if (store.groceryScope === "family" && isFamilyActive()) return 7;
    const period = Number(store.groceryPeriod);
    return [1, 3, 7].includes(period) ? period : 3;
}

function groceryWeek() {
    return appState.weekStartDate || getWeekStartDateStr();
}

export function getGroceryRangeInfo(period = getGroceryPeriod()) {
    const week = groceryWeek(), today = getTodayStr();
    const byDate = new Map((appState.weekPlan || []).filter(Boolean).map(day => [getDateStrForWeekDay(day.dayIndex, week), day]));
    const selected = getDateStrForWeekDay(period === 7 ? 0 : Number(store.selectedDayIndex) || 0, week);
    const start = selected < today ? today : selected;
    const end = period === 7 ? getDateStrForWeekDay(6, week) : getDateStrForWeekDay(period - 1, start);
    const dates = [];
    for (let date = start; date <= end && dates.length < 7; date = getDateStrForWeekDay(1, date)) dates.push(date);
    const days = dates.map(date => byDate.get(date)).filter(Boolean);
    const missingDates = dates.filter(date => !byDate.get(date)?.meals?.length);
    const fmt = date => date.split("-").slice(1).reverse().join(".");
    const label = dates.length ? (start === end ? fmt(start) : `${fmt(start)}–${fmt(end)}`) : "Нет меню на этот период";
    return { days, missingDates, label, start, end };
}

export function getIncludedDaysForGrocery() {
    return getGroceryRangeInfo().days;
}

export function getGroceryRangeLabel(period) {
    const { label, missingDates } = getGroceryRangeInfo(period);
    return missingDates.length ? `${label} · нет меню на ${missingDates.map(d => d.split("-").slice(1).reverse().join(".")).join(", ")}` : label;
}

function groceryRow(name) {
    return [...Object.values(appState.groceryList || {}).flat(), ...(appState.pantryActiveList || [])].find(item => item.name === name);
}

function purchaseScope(week, family) {
    return family ? `family:${familyStore.family?.id}:${week}` : `personal:${week}`;
}

function scopedFamilyGroceryChecks() {
    const fam = familyStore.family;
    const latest = { ...(fam?.groceryChecks || {}) };
    const myId = Number(fam?.myTgId || getCurrentTgUserId());
    for (const op of familyStore.pendingGroceryChecks || []) {
        if (String(op.familyId) !== String(fam?.id) || Number(op.userId) !== myId) continue;
        if (op.checked) latest[op.itemKey] = latest[op.itemKey]?.checked ? latest[op.itemKey] : { checked: true, actorName: "Ты" };
        else delete latest[op.itemKey];
    }
    return latest;
}

export function setGroceryPurchase(name, nextAmount, { onFamilyChange, currentStock } = {}) {
    const row = groceryRow(name);
    if (!row) return false;
    const id = row.id;
    const family = store.groceryScope === "family" && isFamilyActive();
    const next = groceryAmount(nextAmount);
    const credit = groceryCredit(next, row.consumedGrams, currentStock ?? row.purchase.stockGrams);
    const week = groceryWeek();
    if (family) {
        const fam = familyStore.family;
        const checks = (fam.groceryChecks ||= {});
        const prefix = familyGroceryPrefix(week, id);
        const keep = next ? prefix + groceryCreditKey(credit) : "";
        const effective = scopedFamilyGroceryChecks();
        const prior = Object.keys(effective).filter(key => key.startsWith(prefix) && effective[key]?.checked);
        if (keep && !prior.includes(keep)) {
            if (onFamilyChange?.(keep, true) === false) return false;
            checks[keep] = { checked: true, actorTgId: Number(fam.myTgId || getCurrentTgUserId()), actorName: "Ты", updatedAt: Date.now() };
        }
        for (const key of prior) {
            if (key === keep) continue;
            if (onFamilyChange?.(key, false) === false) return false;
            delete checks[key];
        }
    } else {
        const all = (appState.groceryPurchases ||= {});
        // Bound storage while leaving pantry weights and manual rows untouched.
        for (const key of Object.keys(all)) if (key.slice(-10) < getDateStrForWeekDay(-28, week)) delete all[key];
        const entries = (all[purchaseScope(week, false)] ||= {});
        if (next) entries[`i:${id}`] = credit;
        else delete entries[`i:${id}`];
    }
    if(next) finishHint("shopping");
    return true;
}

export function clearGroceryPurchases({ onFamilyChange } = {}) {
    const week = groceryWeek();
    let complete = true;
    if (store.groceryScope === "family" && isFamilyActive()) {
        const checks = familyStore.family.groceryChecks || {};
        const effective = scopedFamilyGroceryChecks();
        for (const key of Object.keys(effective)) {
            if (!key.startsWith(`nx2|${week}|`) || !effective[key]?.checked) continue;
            if (onFamilyChange?.(key, false) === false) { complete = false; continue; }
            delete checks[key];
        }
    } else {
        if (appState.groceryPurchases) delete appState.groceryPurchases[purchaseScope(week, false)];
        appState.checkedGroceries = {};
    }
    return complete;
}

export function getGroceryPurchaseRow(name) { return groceryRow(name); }

export function setGroceryDeferred(name, value) {
    const row = groceryRow(name);
    if (!row) return;
    const scope = purchaseScope(groceryWeek(), store.groceryScope === "family" && isFamilyActive());
    const all = (appState.groceryDeferrals ||= {});
    for (const key of Object.keys(all)) if (key.slice(-10) < getDateStrForWeekDay(-28, groceryWeek())) delete all[key];
    const entries = (all[scope] ||= {});
    if (value) entries[`i:${row.id}`] = true;
    else delete entries[`i:${row.id}`];
}

function isPerishableIngredient(dept, ingName) {
    const n = (ingName || "").toLowerCase();
    return dept === "Мясо и птица"
        || dept === "Рыба и морепродукты"
        || /шпинат|руккол|зелен|голубик|клубник|малин|томат|огурец|салат|микрозелен/.test(n);
}

export function isRealRecipeIngredient(ing, meal) {
    if (!ing?.name || ing.name === COOKING_WATER_NAME) return false;
    if (meal.isCustom && !meal.homeRecipe && (ing.dept === "Собственные блюда" || ing.name === meal.dishTitle)) return false;
    return true;
}

function collectGroceries(targetDays, period, isFamilyGrocery, includeCustom, plan) {
    const today = getTodayStr(), week = groceryWeek();
    const scope = purchaseScope(week, isFamilyGrocery);
    const records = new Map();
    const shopper=isFamilyGrocery&&familyStore.family?.myRole==="shopper_only";
    const consumed = shopper?new Map():getPersonalGroceryConsumption(plan);
    let totalUses = 0, uniqueCount = 0;
    function ensure(identity, dept, alt = "", original = "") {
        const { id, name } = identity;
        if (!records.has(id)) records.set(id, {
            id, name, dept, alt, original,
            rawWeight: 0, cookedWeight: 0, manualWeight: 0, hasManual: false, planned: false,
            dishes: new Set(), waves: new Set(), isPerishable: isPerishableIngredient(dept, name)
        });
        return records.get(id);
    }
    if(!shopper)targetDays.forEach((dayObj) => {
        if (!dayObj) return;
        const date = getDateStrForWeekDay(dayObj.dayIndex, week);
        if (date < today) return;
        const wave = dayObj.dayIndex <= 2 ? 1 : 2;
        for (const meal of dayObj.meals || []) {
            if (meal.isOffPlan || meal.eaten || meal.prepared || isHeldPlanMeal(meal)) continue;
            if (isSlotSharedInFamily(meal.slotKey) && isMeEatingOut(date, meal.slotKey)) continue;
            for (const ing of meal.ingredients || []) {
                if (!isRealRecipeIngredient(ing, meal)) continue;
                const raw = toRawStoreGrams(ing);
                const weight = Math.round(Number(ing.weight ?? ing.amount_g) || 0);
                const identity = groceryIdentity(ing.name, raw !== weight);
                if (!identity.id || raw <= 0) continue;
                const rec = ensure(identity, ing.dept || "Бакалея и крупы", ing.alt, ing.name);
                if (!rec.planned) uniqueCount++;
                rec.planned = true;
                rec.rawWeight += raw;
                rec.cookedWeight += toCookedPlateGrams(ing);
                rec.dishes.add(`${dayObj.short} · ${meal.name}`);
                rec.waves.add(wave);
                totalUses++;
            }
        }
    });

    if (isFamilyGrocery && familyStore.family) {
        const myId = Number(familyStore.family.myTgId || getCurrentTgUserId());
        const f=familyStore.family;
        const others=f.otherGroceries?[{groceryContrib:f.otherGroceries}]:(f.members||[]);
        const groups=shopper?[{groceryContrib:f.groceryContrib}]:[...others,{groceryContrib:f.guestGroceries,firstName:"Гости"}];
        for (const member of groups) {
            if (Number(member.tgId) === myId || member.role === "shopper_only") continue;
            for (const c of Array.isArray(member.groceryContrib) ? member.groceryContrib : []) {
                if (!c?.n || (c.w && c.w !== week)) continue;
                const identity = groceryIdentity(c.n);
                if (!identity.id) continue;
                if (c.w === week && Number(c.u) > 0) consumed.set(identity.id, (consumed.get(identity.id) || 0) + groceryAmount(c.u));
                if (!Number.isFinite(Number(c.g)) || Number(c.g) <= 0) continue;
                const rec = ensure(identity, c.d || "Бакалея и крупы", "", c.n);
                if (!rec.planned) uniqueCount++;
                rec.planned = true;
                const grams = Math.round(Number(c.g));
                rec.rawWeight += grams;
                rec.cookedWeight += grams;
                rec.dishes.add(member.firstName || "Семья");
                rec.waves.add(1);
                totalUses++;
            }
        }
    }

    if (includeCustom && !isFamilyGrocery && Array.isArray(appState.customGroceries)) {
        for (const ci of appState.customGroceries) {
            const identity = groceryIdentity(ci?.name);
            if (!identity.id) continue;
            const rec = ensure(identity, "Добавлено вручную", "", ci.name);
            rec.hasManual = true;
            const legacyWeight = appState.groceryInputs?.[ci.name]?.requiredGrams;
            // Migrated rows with explicitly recorded weights are separate quantities, never silently discarded.
            rec.manualWeight += Math.max(0, Number(ci.weight || legacyWeight) || 0);
            rec.dishes.add("Добавлено вручную");
        }
    }

    const groups = new Map(), pantryActive = [];
    const familyChecks = isFamilyGrocery ? scopedFamilyGroceryChecks() : null;
    for (const info of records.values()) {
        const { id, name, dept } = info;
        const localAmount = appState.groceryPurchases?.[scope]?.[`i:${id}`];
        const consumedGrams = consumed.get(id) || 0;
        const remote = isFamilyGrocery ? familyGroceryAmount(familyChecks, familyGroceryPrefix(week, id), consumedGrams) : null;
        const bought = includeCustom ? remote?.amount ?? remainingGroceryCredit(localAmount, consumedGrams) : 0;
        const rawW = Math.round(info.rawWeight + info.manualWeight);
        const inputs = shopper?{}:appState.groceryInputs?.[name] || appState.groceryInputs?.[info.original] || {};
        const stockGrams = inputs.stockWeek === week ? remainingGroceryCredit([inputs.stockGrams, inputs.stockUsed], consumedGrams) : 0;
        const purchase = calculateGroceryPurchase({ name, dept, rawGrams: rawW, boughtGrams: bought === true ? 0 : bought }, { ...inputs, stockGrams });
        const isChecked = rawW > 0 ? purchase.fullyBought : bought === true;
        const item = {
            id, name, dept, weight: rawW, cookedWeight: Math.round(info.cookedWeight), purchase,
            plannedWeight: Math.round(info.rawWeight), manualWeight: Math.round(info.manualWeight), hasManual: info.hasManual,
            boughtAmount: bought, consumedGrams,
            packLabel: isChecked ? "Куплено" : purchase.packLabel, gramsSub: purchase.gramsSub, checkHome: purchase.checkHome,
            dishes: Array.from(info.dishes).slice(0, 4).join(" · "),
            isPerishableWave: period === 7 && info.isPerishable,
            waveLabel: (period === 7 && info.isPerishable)
                ? (info.waves.size === 2 ? "Скоропорт · Пн + Чт" : (info.waves.has(1) ? "Скоропорт · Пн–Ср" : "Скоропорт · Чт–Вс")) : "",
            alt: info.alt, isCustom: !info.planned, note: String(appState.groceryNotes?.[name] || appState.groceryNotes?.[info.original] || "").trim(),
            isDeferred: Boolean(appState.groceryDeferrals?.[scope]?.[`i:${id}`]), checkedBy: remote?.by || "", isChecked
        };
        if (purchase.covered) pantryActive.push(item);
        else {
            if (!groups.has(dept)) groups.set(dept, []);
            groups.get(dept).push(item);
        }
    }
    const list = Object.fromEntries(sortDepartmentKeys(Array.from(groups.keys())).map(dept => [dept, groups.get(dept)]));
    const reusePct = totalUses > 0 ? Math.max(0, Math.round((1 - uniqueCount / totalUses) * 100)) : 0;
    return { list, pantryActive, reusePct };
}

export function estimateWeeklyMenuBudget() {
    // Независимый расчёт личного меню. Не меняет период, отметки и семейную корзину.
    const { list, pantryActive } = collectGroceries(appState.weekPlan || [], 7, false, false);
    return estimateGroceryBudgetAndSavings([...Object.values(list).flat(), ...pantryActive]);
}

export function previewGroceries(index, meals, period = getGroceryPeriod()) {
    const plan = appState.weekPlan.slice();
    if (meals) plan[index] = {...plan[index], meals};
    const days = getGroceryRangeInfo(period).days.map(day => plan[day.dayIndex]);
    const family = store.groceryScope === "family" && isFamilyActive();
    const {list,pantryActive} = collectGroceries(days, period, family, true, plan);
    return new Map(Object.values(list).flat().concat(pantryActive).map(i => [i.id,i]));
}

export function rebuildGroceryList() {
    const family = store.groceryScope === "family" && isFamilyActive();
    const { list, pantryActive, reusePct } = collectGroceries(getIncludedDaysForGrocery(), getGroceryPeriod(), family, true);

    appState.groceryList = list;
    appState.pantryActiveList = pantryActive;
    appState.groceryReusePct = reusePct;
}

export const DEFAULT_DEPT_ORDER = [
    "Овощи, фрукты и зелень",
    "Мясо и птица",
    "Рыба и морепродукты",
    "Молочные продукты и яйца",
    "Бакалея и крупы",
    "Орехи, масла и соусы",
    "Растительные и спорт-продукты",
    "Добавлено вручную"
];

export function sortDepartmentKeys(keys) {
    const custom = Array.isArray(appState.deptOrder) && appState.deptOrder.length
        ? appState.deptOrder
        : DEFAULT_DEPT_ORDER;
    return keys.slice().sort((a, b) => {
        const ia = custom.indexOf(a);
        const ib = custom.indexOf(b);
        if (ia === -1 && ib === -1) return a.localeCompare(b, "ru");
        if (ia === -1) return 1;
        if (ib === -1) return -1;
        return ia - ib;
    });
}

export function getAllManagedDepartments() {
    const set = new Set(DEFAULT_DEPT_ORDER);
    Object.keys(appState.groceryList || {}).forEach(k => set.add(k));
    (appState.deptOrder || []).forEach(k => set.add(k));
    return sortDepartmentKeys(Array.from(set));
}

/* =========================================================================
   NUTRIX v15 — «ЧТО ЕСТЬ В ХОЛОДИЛЬНИКЕ», ZERO-GUILT РЕБАЛАНС И БЮДЖЕТ РФ
   ========================================================================= */
export function rankRecipesByFridge(recipes = [], fridgeItems = [], limit = 12) {
    const inv = (Array.isArray(fridgeItems) ? fridgeItems : [])
        .map(x => normalizeIngRoot(typeof x === "string" ? x : (x?.name || "")))
        .filter(Boolean);
    if (!inv.length || !Array.isArray(recipes) || !recipes.length) return [];

    const scored = [];
    for (const r of recipes) {
        const ings = Array.isArray(r.ingredients) ? r.ingredients : [];
        if (!ings.length) continue;
        let matched = 0;
        const missingNames = [];
        for (const ing of ings) {
            const root = normalizeIngRoot(ing?.name || "");
            if (!root) continue;
            const hit = inv.some(f => root.includes(f) || f.includes(root));
            if (hit) matched++;
            else missingNames.push(ing.name);
        }
        if (matched === 0) continue;
        const matchPct = Math.round((matched / ings.length) * 100);
        scored.push({
            recipe: r,
            matchPct,
            matchedCount: matched,
            totalCount: ings.length,
            missingCount: missingNames.length,
            missingNames: missingNames.slice(0, 4)
        });
    }

    scored.sort((a, b) => (b.matchPct - a.matchPct) || (a.missingCount - b.missingCount) || (b.matchedCount - a.matchedCount));
    return scored.slice(0, Math.max(1, limit));
}

export function computeZeroGuiltRebalance(eatenKcal, targetKcal, spreadDays = 4) {
    const surplus = Math.round(Number(eatenKcal || 0) - Number(targetKcal || 2000));
    if (surplus < 180) {
        return { needed: false, surplus: Math.max(0, surplus), dailyOffset: 0, days: 0, message: "" };
    }
    const days = Math.max(2, Math.min(6, Number(spreadDays) || 4));
    const dailyOffset = Math.min(150, Math.max(40, Math.round(surplus / days)));
    const newDailyKcal = Math.max(1300, Math.round(Number(targetKcal) - dailyOffset));
    return {
        needed: true,
        surplus,
        dailyOffset,
        days,
        newDailyKcal,
        message: `Сегодня сверх цели ${surplus} ккал. На следующие ${days} дн. можно снизить дневную цель максимум на ${dailyOffset} ккал.`
    };
}

const RF_PRICE_PER_KG = {
    "Мясо и птица": 460,
    "Рыба и морепродукты": 680,
    "Молочные продукты и яйца": 250,
    "Молочное и яйца": 250,
    "Овощи, фрукты и зелень": 190,
    "Овощи и фрукты": 190,
    "Крупы, макароны и хлеб": 140,
    "Бакалея и крупы": 150,
    "Орехи, масла и соусы": 620
};

function roundRub(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function formatGroceryRub(value, approximate = false) {
    if (!Number.isFinite(value)) return "Нет данных";
    const amount = approximate && value >= 1 ? Math.round(value) : value;
    return `${approximate && value > 0 ? "≈" : ""}${amount.toLocaleString("ru-RU", { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 })} ₽`;
}

export function groceryBudgetNote(budget) {
    const notes = [];
    if (budget.unknownCount) notes.push(`Вне суммы — ${budget.unknownCount} поз. без цены или веса.`);
    if (budget.approximateCount) notes.push("Часть фасовок и цен взята из примерных данных по отделам.");
    if (budget.pricedCount) notes.push("Цены и наличие в магазинах не проверяем.");
    return notes.join(" ");
}

export function groceryPriceLabel(row) {
    if (!row?.requiredGrams) return "Без расчёта";
    if (row.totalRub == null) return "Цена неизвестна";
    return formatGroceryRub(row.totalRub, row.priceSource === "department" || row.approximatePack);
}

export function calculateGroceryPurchase(item, input = item) {
    const grams = Number(item.rawGrams ?? item.grams ?? item.weight);
    const requiredGrams = Number.isFinite(grams) ? Math.max(0, Math.round(grams)) : 0;
    const stock = Number(input.stockGrams);
    const stockGrams = Number.isFinite(stock) ? Math.max(0, Math.round(stock)) : 0;
    const boughtGrams = Math.max(0, Math.round(Number(item.boughtGrams) || 0));
    const withoutPurchases = item.inFridge ? 0 : Math.max(0, requiredGrams - stockGrams);
    const neededGrams = Math.max(0, withoutPurchases - boughtGrams);
    const covered = Boolean(item.inFridge || (requiredGrams && !withoutPurchases));
    const fullyBought = Boolean(withoutPurchases > 0 && neededGrams === 0);
    const pack = formatRetailPack(item.name, neededGrams, input.packGrams);
    const leftoverGrams = item.inFridge || !requiredGrams ? null : stockGrams + boughtGrams + pack.purchasedGrams - requiredGrams;

    // Введённая цена относится к одной упаковке или к килограмму развесного продукта.
    const price = Number(input.priceRub);
    const manual = Number.isFinite(price) && price > 0;
    const rate = manual ? price : RF_PRICE_PER_KG[item.dept];
    const unitGrams = manual && pack.packGrams ? pack.packGrams : 1000;
    const priceSource = manual ? "manual" : Number.isFinite(rate) ? "department" : "unknown";
    const cost = g => roundRub(g * rate / unitGrams);
    const priced = requiredGrams > 0 && priceSource !== "unknown";
    const totalRub = covered ? 0 : priced ? cost(pack.purchasedGrams) : null;
    const usedRub = covered ? 0 : priced ? cost(neededGrams) : null;
    const remainderWithoutStock = Math.max(0, requiredGrams - boughtGrams);
    const withoutStock = pack.packGrams ? Math.ceil(remainderWithoutStock / pack.packGrams) * pack.packGrams : remainderWithoutStock;
    const savedRub = priced ? roundRub(cost(withoutStock) - totalRub) : null;

    const details = [];
    if (boughtGrams) details.push(`нужно ${requiredGrams} г`, `куплено ${boughtGrams} г`);
    if (stockGrams && (neededGrams || boughtGrams)) details.push(`дома ${stockGrams} г`);
    if ((stockGrams || boughtGrams) && neededGrams) details.push(`не хватает ${neededGrams} г`);
    else if (!stockGrams && !boughtGrams && pack.gramsSub) details.push(pack.gramsSub);
    if (leftoverGrams > 0) details.push(`останется ${leftoverGrams} г`);
    return {
        ...pack, requiredGrams, stockGrams, boughtGrams, neededGrams, covered, fullyBought, leftoverGrams,
        // An approximate store pack is not proof of the quantity purchased.
        onCheckGrams: boughtGrams + (pack.approximatePack ? neededGrams : pack.purchasedGrams),
        packLabel: covered ? "Есть дома" : fullyBought ? "Куплено" : pack.packLabel,
        gramsSub: details.join(" · "), checkHome: !stockGrams && !boughtGrams && pack.checkHome,
        priceSource, pricePerKgRub: priced ? roundRub(rate * 1000 / unitGrams) : null,
        totalRub, usedRub, savedRub, menuRub: priced ? cost(requiredGrams) : null
    };
}

export function estimateGroceryBudgetAndSavings(groceryItems = [], fridgeItems = []) {
    const list = Array.isArray(groceryItems) ? groceryItems : [];
    // Для вычета запасов совпадение по части названия недостаточно.
    const key = name => String(name || "").trim().toLowerCase().replace(/ё/g, "е");
    const fridge = new Map();
    for (const entry of Array.isArray(fridgeItems) ? fridgeItems : []) {
        const name = key(typeof entry === "string" ? entry : entry?.name);
        if (name) fridge.set(name, typeof entry === "string" ? true : entry.stockGrams ?? entry.grams ?? true);
    }

    let totalRub = 0, savedRub = 0, usedRub = 0;
    let unknownCount = 0, approximateCount = 0, pricedCount = 0;
    for (const item of list) {
        const stock = fridge.get(key(item.name));
        const row = item.purchase || calculateGroceryPurchase({
            ...item,
            inFridge: item.inFridge || stock === true,
            stockGrams: item.stockGrams ?? stock
        });
        if (row.totalRub == null) unknownCount++;
        else if (!row.covered) {
            pricedCount++;
            if (row.priceSource === "department" || row.approximatePack) approximateCount++;
        }
        totalRub += row.totalRub || 0;
        usedRub += row.usedRub || 0;
        savedRub += row.savedRub || 0;
    }
    return {
        estimatedRub: unknownCount && !pricedCount ? null : roundRub(totalRub),
        usedRub: unknownCount && !pricedCount ? null : roundRub(usedRub),
        savedRub: roundRub(savedRub), itemsCount: list.length,
        pricedCount, unknownCount, approximateCount
    };
}
