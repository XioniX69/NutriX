import { fetchWithTimeout } from "./network.js";
import { withRiceSides } from "./recipeVariants.js";
import { restoreRecipe } from "./homeRecipe.js";
import { CloudSnapshotConflict, CloudSnapshotTooLarge, readCloudSnapshot, writeCloudSnapshot } from "./cloudSnapshot.js";
/* =========================================================================
   NUTRIX v10 — src/storage.js
   Состояние (appState), IndexedDB, парсеры JSON, загрузка кулинарной базы
   nutrix_cooking_guides.json, календарные логи, мульти-спорт и CloudStorage.
   ========================================================================= */

import {
    WEEK_DAYS,
    MAX_SAVED_CUSTOM_MEALS,
    DAY_TYPE_META,
    EMBEDDED_MASTER_V4,
    SUBSTITUTIONS_V4,
    formatDateYmd,
    getTodayStr,
    getTodayDayIndex,
    getWeekStartDateStr,
    getDateStrForWeekDay,
    getUserSportTypes,
    calculateTargets,
    scaleTargetsToKcal,
    computeMealWeightsFromIngredients,
    recipeMatchesUserConstraints
} from "./math.js";

// Отдельная тестовая сборка не получает идентификаторы и CloudStorage от Telegram.
export const TELEGRAM_TEST_MODE = import.meta.env?.VITE_NUTRIX_TEST_MODE === "true";
const realTelegram = globalThis.window?.Telegram?.WebApp || null;
export const tg = TELEGRAM_TEST_MODE && realTelegram ? new Proxy(realTelegram, {
    get(target, key) {
        if (key === "initData") return "";
        if (key === "initDataUnsafe") return {};
        if (key === "CloudStorage") return null;
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
    }
}) : realTelegram;
if (tg) {
    try { tg.ready(); tg.expand(); } catch (e) {}
}
export const ADMIN_TG_IDS = [1696224717];
export const DEFAULT_WORKER_URL = "https://nutrix.zaharshitov222.workers.dev";
// Старый общий ключ не содержит владельца. Нельзя отдать его первому вошедшему.
export function accountKey(key) {
    if (TELEGRAM_TEST_MODE) return key + ":test";
    const id = getCurrentTgUserId();
    return key + (id ? ":tg:" + id : ":web");
}
export const STORAGE_KEY = TELEGRAM_TEST_MODE ? "nutrix_telegram_test_state" : accountKey("nutrix_v8_state");
export const WELCOME_KEY = accountKey("nutrix_seen_welcome");
export const WORKER_STORAGE_KEY = "nutrix_worker_url";
export const IDB_NAME = TELEGRAM_TEST_MODE ? "NutriX_Test_MasterDB_v1" : "NutriX_MasterDB_v5";
export const IDB_STORE = "recipes";

export function hasFullRecipeCatalog() {
    return store.MASTER_RECIPES_DB.length > EMBEDDED_MASTER_V4.length;
}

export const store = {
    MASTER_RECIPES_DB: EMBEDDED_MASTER_V4.slice(),
    PRODUCT_CATALOG: [],
    PRODUCT_CATALOG_LOADED: false,
    DYNAMIC_SUBS_V4: [],
    COOKING_GUIDES: null,
    selectedDayIndex: getTodayDayIndex(),
    groceryPeriod: 3,
    hideCheckedGroceries: false,
    detailWeightMode: "raw", // "raw" | "cooked" | "visual"
    detailPortionMult: 1,
    detailFamilyMode: false,
    groceryScope: "personal", // "personal" | "family"
    inStoreFullscreen: false,
    storeActiveDept: "all",
    storeCartExpanded: false,
    storeDeferredExpanded: false,
    storeWakeLockActive: false,
    variationSeed: 0,
    activeDetailMealId: null,
    checkedStepsByMeal: {},
    cloudSyncStatus: "local", // "synced" | "local" | "readError" | "error" | "limit"
    lastCloudSyncTime: null,
    localSaveFailed: false
};

export const appState = {
    user: null,
    targets: null,
    activeTargets: null,
    idealTargets: null,
    adaptation: null,
    adaptiveOffsetKcal: 0,
    lastAutoAdjustDate: null,
    weekStartDate: getWeekStartDateStr(),
    dateLogs: {},
    weekPlan: [],
    meals: [],
    groceryList: {},
    groceryReusePct: 0,
    optimizeOverlap: true,
    checkedGroceries: {}, // legacy; do not infer a weight from an old checkbox
    groceryPurchases: {},
    groceryDeferrals: {},
    groceryInputs: {},
    customGroceries: [],
    pantryItems: {},
    pantryActiveList: [],
    deferredGroceries: {},
    groceryNotes: {},
    deptOrder: [],
    savedCustomMeals: [],
    pinnedSlots: {},
    waterLog: {},
    waterHistory: {},
    dailyHistory: {},
    checkIns: [],
    startedAt: getTodayStr(),
    lastUpdated: getTodayStr(),
    updatedAt: 0,
    streakDays: 0,
    bestStreakDays: 0,
    streakFreezeDates: [],
    theme: "auto",
    mascot: { seenTours: {}, muted: false, lastVisitDate: getTodayStr() }
};

const hooks = {
    scaleMasterRecipeToMeal: null,
    rebuildGroceryList: null,
    generateWeeklyPlanOptimized: null,
    rebuildUneatenMealsForWeek: null,
    balanceEditableMeals: null,
    onDbUpdated: null,
    onCloudRehydrated: null,
    onApplyTheme: null,
    onToast: null,
    onCloudStatusChanged: null,
    onLocalSaveChanged: null,
    onFamilyUpdated: null
};

export function registerStorageHooks(partial) {
    Object.assign(hooks, partial);
}

export function haptic(style = "light") {
    try { tg?.HapticFeedback?.impactOccurred?.(style); } catch (e) {}
}

export function hapticSelect() {
    try { tg?.HapticFeedback?.selectionChanged?.(); } catch (e) {}
}

export const NutriXPerf = {
    init() {
        const cores = navigator.hardwareConcurrency || 4;
        const lowMem = (navigator.deviceMemory || 4) <= 2;
        const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
        if (cores <= 4 || lowMem || reduced) {
            document.documentElement.classList.add("nx-low-power");
        }
    },
    notify(type = "success") {
        try {
            if (tg?.HapticFeedback?.notificationOccurred) tg.HapticFeedback.notificationOccurred(type);
            else haptic("medium");
        } catch (e) {}
    }
};

export function getWorkerUrl() {
    if (import.meta.env?.VITE_NUTRIX_STAGE === "test") return window.location.origin + "/api";
    if (TELEGRAM_TEST_MODE) return "";
    try { return (localStorage.getItem(WORKER_STORAGE_KEY) || DEFAULT_WORKER_URL).trim(); }
    catch (e) { return DEFAULT_WORKER_URL; }
}

export function setWorkerUrl(val) {
    if (TELEGRAM_TEST_MODE) return;
    if (val) {
        try { localStorage.setItem(WORKER_STORAGE_KEY, val.trim()); } catch (e) {}
    }
}

export function getWorkerHeaders(withJson = true) {
    const headers = { "X-Telegram-Init-Data": TELEGRAM_TEST_MODE ? "" : (tg?.initData || "") };
    if (withJson) headers["Content-Type"] = "application/json";
    return headers;
}

export async function recordOnboardingConsents(marketing = false) {
    if (!tg?.initData) throw new Error("Открой NutriX в Telegram, чтобы сохранить согласие.");
    const consents = ["offer", "pd_processing"];
    if (marketing) consents.push("marketing");
    const res = await fetchWithTimeout(`${getWorkerUrl()}/legal/consent`, {
        method: "POST", headers: getWorkerHeaders(true),
        body: JSON.stringify({ consents, document_version: "1.2", marketing_consent: marketing })
    }).catch(() => null);
    const receipt = res?.ok ? await res.json().catch(() => null) : null;
    if (res?.status === 401) throw new Error("Открой NutriX заново через Telegram и повтори попытку.");
    if (!receipt?.ok || receipt.logged !== consents.length) {
        throw new Error("Нет подтверждения от сервера. Проверь соединение и попробуй снова.");
    }
}

export function getCurrentTgUserId() {
    return TELEGRAM_TEST_MODE ? null : (tg?.initDataUnsafe?.user?.id || null);
}

export function isOwnerAdmin() {
    const uid = getCurrentTgUserId();
    return Boolean(uid && ADMIN_TG_IDS.includes(Number(uid)));
}

export function normalizeThemeId(themeId) {
    return ["auto", "obsidian", "daylight"].includes(themeId) ? themeId : "obsidian";
}

export function resolveEffectiveTheme(themeId) {
    if (themeId === "daylight") return "daylight";
    if (themeId === "obsidian") return "obsidian";
    if (themeId === "auto") {
        if (tg?.colorScheme === "light") return "daylight";
        if (tg?.colorScheme === "dark") return "obsidian";
        const prefersLight = window.matchMedia?.("(prefers-color-scheme: light)")?.matches;
        return prefersLight ? "daylight" : "obsidian";
    }
    return "obsidian";
}

export function migrateUserProfileFields(user) {
    if (!user || typeof user !== "object") return user;
    if ("muscleMass" in user) delete user.muscleMass;

    // Миграция planMode -> planModes[]
    if (!Array.isArray(user.planModes)) {
        user.planModes = user.planMode ? [user.planMode] : [];
    }
    user.planModes = Array.from(new Set(user.planModes.filter(m => ["quick", "budget", "mealprep", "diverse"].includes(m))));
    if (user.planModes.includes("mealprep") && user.planModes.includes("diverse")) {
        user.planModes = user.planModes.filter(m => m !== "diverse");
    }
    user.planMode = user.planModes[0] || null;

    // Миграция sportType -> sportTypes[]
    if (!Array.isArray(user.sportTypes) || !user.sportTypes.length) {
        user.sportTypes = [user.sportType || "none"];
    }
    const nonNone = user.sportTypes.filter(s => s && s !== "none");
    user.sportTypes = nonNone.length ? Array.from(new Set(nonNone)) : ["none"];
    user.sportType = user.sportTypes[0];

    // Миграция старого ключа дня "sport" -> "team"
    if (user.trainingDays && typeof user.trainingDays === "object") {
        Object.keys(user.trainingDays).forEach(k => {
            if (user.trainingDays[k] === "sport") user.trainingDays[k] = "team";
        });
    }
    return user;
}

/* =========================================================================
   INDEXEDDB + ДЕКОДЕРЫ БАЗЫ V4 + КУЛИНАРНАЯ БАЗА
   ========================================================================= */
function openDbIdb() {
    return new Promise((resolve) => {
        if (!window.indexedDB) return resolve(null);
        try {
            const req = indexedDB.open(IDB_NAME, 1);
            req.onupgradeneeded = (e) => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
        } catch (e) { resolve(null); }
    });
}

async function loadMasterDbFromIndexedDb() {
    try {
        const db = await openDbIdb();
        if (!db) return null;
        return await new Promise((resolve) => {
            const tx = db.transaction(IDB_STORE, "readonly");
            const req = tx.objectStore(IDB_STORE).get("master_pack_v12_5500_clean");
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => resolve(null);
        });
    } catch (e) { return null; }
}

export async function saveMasterDbToIndexedDb(recipesArr, subsArr = []) {
    try {
        const db = await openDbIdb();
        if (!db) return;
        await new Promise((resolve) => {
            const tx = db.transaction(IDB_STORE, "readwrite");
            tx.objectStore(IDB_STORE).put({ recipes: recipesArr, subs: subsArr }, "master_pack_v12_5500_clean");
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
        });
    } catch (e) {}
}

function decodeBitmask(mask, refList) {
    const out = [];
    for (let i = 0; i < refList.length; i++) {
        if (mask & (1 << i)) out.push(refList[i]);
    }
    return out;
}

function assertUniqueRecipeIds(ids) {
    if (new Set(ids).size !== ids.length) {
        throw new RangeError("В файле повторяются идентификаторы рецептов.");
    }
}

export function parseLiteMasterJson(lite) {
    if (!lite || lite.v !== "4-lite" || !Array.isArray(lite.r)) return null;
    const ids = lite.r.map((row, idx) => row[13] || `RCP-${String(idx + 1).padStart(5, "0")}`);
    assertUniqueRecipeIds(ids);
    const depts = lite.depts || [];
    const meals = lite.meals || ["Завтрак", "Обед", "Ужин", "Перекус", "Десерт"];
    const states = lite.states || ["сырой", "варёный", "запечённый", "жареный"];
    const goals = lite.goals || [];
    const diets = lite.diets || [];
    const algs = lite.algs || [];
    const ingDict = lite.ings || [];
    const stepDict = lite.steps || [];
    const familiarIds = new Set(Array.isArray(lite.fam) ? lite.fam : []);

    if (Array.isArray(lite.subs) && lite.subs.length) {
        store.DYNAMIC_SUBS_V4 = lite.subs.map(s => ({
            source: s[0], target: s[1], ratio: s[2] || 1.0,
            dKcal: s[3] || 0, dP: s[4] || 0, dF: s[5] || 0, dC: s[6] || 0,
            eq: s[7] === "high" ? "1:1 Точная" : (s[7] === "partial" ? "Близкая" : "Альтернатива"),
            note: s[8] || ""
        }));
    }

    const recipes = lite.r.map((row, idx) => {
        const nut = Array.isArray(row[9]) ? row[9] : [];
        const ingredients = (row[10] || []).map(tup => {
            const meta = ingDict[tup[0]] || ["Продукт", 3, 1.0, ""];
            return {
                name: meta[0],
                dept: depts[meta[1]] || "Бакалея и крупы",
                yieldFactor: meta[2] || 1.0,
                alt: meta[3] || "",
                amount_g: tup[1] ?? null,
                state: states[tup[2]] || "сырой"
            };
        });
        const weights = computeMealWeightsFromIngredients(ingredients);
        const stepsStructured = (row[11] || []).map((sIdx, i) => {
            const full = stepDict[sIdx] || "";
            const sp = full.indexOf(":");
            return {
                step_number: i + 1,
                stage_name: sp > 0 ? full.slice(0, sp) : `Шаг ${i + 1}`,
                duration_min: row[11]?.length === 1 ? (row[3] || 5) : 5,
                temperature_c: row[4] ?? 100,
                instruction: sp > 0 ? full.slice(sp + 1).trim() : full
            };
        });
        const totalMin = row[3] || 18;
        const prepMin = Math.max(3, Math.round(totalMin * 0.3));
        const priceTier = typeof row[14] === "number" ? row[14] : 1;
        return {
            recipe_id: ids[idx],
            title_ru: row[0],
            short_description: `Блюдо категории «${row[2] || "Сбалансированное питание"}».`,
            meal_type: meals[row[1]] || "Обед",
            primary_category_ru: row[2] || "Спортивное питание",
            cuisine: "Домашняя",
            price_tier: priceTier,
            total_time_min: totalMin,
            prep_time_min: prepMin,
            cook_time_min: Math.max(0, totalMin - prepMin),
            cooking_temperature_c: row[4] ?? 100,
            shelf_life_hours: row[5] ?? 48,
            shelfLifeEstimated: row[5] == null,
            goal_tags_ru: decodeBitmask(row[6] || 0, goals),
            dietary_tags_ru: decodeBitmask(row[7] || 0, diets),
            allergens_ru: decodeBitmask(row[8] || 0, algs),
            nutrition: {
                raw_total_weight_g: weights.rawWeightG || nut[0],
                cooked_total_weight_g: weights.cookedWeightG || nut[1],
                serving_weight_g: weights.cookedWeightG || nut[1],
                serving_kcal: nut[2],
                serving_protein_g: nut[3],
                serving_fat_g: nut[4],
                serving_carbs_g: nut[5],
                serving_fiber_g: nut[6]
            },
            ingredients,
            steps_structured: stepsStructured,
            serving_recommendation: row[12] || "",
            micro_portion: Array.isArray(row[15]) ? { omega3_g: row[15][0] || 0, iron_mg: row[15][1] || 0, calcium_mg: row[15][2] || 0, vitD_mcg: row[15][3] || 0, potassium_mg: row[15][4] || 0 } : null,
            is_familiar: familiarIds.has(row[13]),
            is_family_pot: Boolean(row[16]),
            cost_rub: Number(row[17]) || 0
        };
    });
    return withRiceSides(recipes);
}

export function parseRelationalMasterJson(json) {
    if (!json?.tables?.recipes) return null;
    assertUniqueRecipeIds(json.tables.recipes.map(row => row.recipe_id));
    const nutMap = {};
    (json.tables.nutrition || []).forEach(n => { nutMap[n.recipe_id] = n; });
    const ingCat = {};
    (json.tables.ingredients || []).forEach(i => { ingCat[i.ingredient_id] = i; });
    const ingByRcp = {};
    (json.tables.recipe_ingredients || []).forEach(ri => {
        (ingByRcp[ri.recipe_id] ||= []).push(ri);
    });
    const recipes = json.tables.recipes.map(r => {
        const n = nutMap[r.recipe_id] || {};
        const ingredients = (ingByRcp[r.recipe_id] || []).map(ri => ({
            name: ri.ingredient_name_ru,
            amount_g: ri.amount_g ?? null,
            state: ri.product_state || "сырой",
            yieldFactor: ingCat[ri.ingredient_id]?.yield_factor_when_cooked || 1.0,
            dept: "Бакалея и крупы",
            alt: ri.alternatives_ru || ""
        }));
        const weights = computeMealWeightsFromIngredients(ingredients);
        return {
            recipe_id: r.recipe_id,
            title_ru: r.title_ru,
            short_description: r.short_description || "",
            meal_type: r.meal_type || "Обед",
            primary_category_ru: r.primary_category_ru || "Спортивное питание",
            cuisine: r.cuisine || "Домашняя",
            price_tier: 1,
            prep_time_min: r.prep_time_min || 6,
            cook_time_min: r.cook_time_min || 12,
            total_time_min: r.total_time_min || 18,
            cooking_temperature_c: r.cooking_temperature_c || 100,
            shelf_life_hours: r.shelf_life_hours || 36,
            shelfLifeEstimated: !r.shelf_life_hours,
            goal_tags_ru: r.goal_tags_ru || [],
            dietary_tags_ru: r.dietary_tags_ru || [],
            allergens_ru: r.allergens_ru || [],
            serving_recommendation: r.serving_recommendation || "",
            nutrition: {
                raw_total_weight_g: weights.rawWeightG || n.raw_total_weight_g || 350,
                cooked_total_weight_g: weights.cookedWeightG || n.cooked_total_weight_g || 320,
                serving_weight_g: weights.cookedWeightG || n.serving_weight_g || 320,
                serving_kcal: n.serving_kcal ?? null,
                serving_protein_g: n.serving_protein_g ?? null,
                serving_fat_g: n.serving_fat_g ?? null,
                serving_carbs_g: n.serving_carbs_g ?? null,
                serving_fiber_g: n.serving_fiber_g ?? null
            },
            ingredients,
            steps_structured: r.steps_structured || []
        };
    });
    return withRiceSides(recipes);
}

export async function initCookingGuides() {
    if (store.COOKING_GUIDES) return true;
    try {
        const res = await fetchWithTimeout("./nutrix_cooking_guides.json");
        if (res.ok) {
            const json = await res.json();
            if (json && (Array.isArray(json.grains) || Array.isArray(json.proteins))) {
                store.COOKING_GUIDES = json;
                return true;
            }
        }
    } catch (e) {}
    return false;
}

// The last recipe id of the bundled release. A cached database without it is refreshed from the bundle.
const MASTER_RELEASE_MARKER = "RU-DAILY-0268";

export async function tryAutoFetchMasterDb(notifyUser = false, appendToCached = false) {
    const paths = ["./nutrix_db_lite_5500.json", "./nutrix_db_lite_2000.json"];
    for (const path of paths) {
        try {
            const res = await fetchWithTimeout(path);
            if (!res.ok) continue;
            const json = await res.json();
            const parsed = json?.v === "4-lite" ? parseLiteMasterJson(json) : parseRelationalMasterJson(json);
            if (parsed && parsed.length > 0) {
                if (appendToCached) {
                    const release = parsed.filter(recipe => /^RU-(?:RCP|DAILY)-/.test(recipe.recipe_id));
                    if (!release.some(recipe => recipe.recipe_id === MASTER_RELEASE_MARKER)) continue;
                    const releasedIds = new Set(release.map(recipe => recipe.recipe_id));
                    const localRecipes = store.MASTER_RECIPES_DB.filter(recipe => !releasedIds.has(recipe.recipe_id));
                    store.MASTER_RECIPES_DB = release.concat(localRecipes);
                } else {
                    store.MASTER_RECIPES_DB = parsed;
                }
                await saveMasterDbToIndexedDb(store.MASTER_RECIPES_DB, store.DYNAMIC_SUBS_V4);
                hooks.onDbUpdated?.();
                CloudSync.rehydratePendingWeek();
                if (notifyUser) hooks.onToast?.(`База обновлена: ${parsed.length} рецептов`);
                return true;
            }
        } catch (e) {}
    }
    if (notifyUser) hooks.onToast?.("Файл базы не найден");
    return false;
}

export async function initMasterDatabase() {
    initCookingGuides();
    const cached = await loadMasterDbFromIndexedDb();
    if (cached?.recipes?.length > EMBEDDED_MASTER_V4.length) {
        store.MASTER_RECIPES_DB = withRiceSides(cached.recipes);
        if (Array.isArray(cached.subs) && cached.subs.length) store.DYNAMIC_SUBS_V4 = cached.subs;
        hooks.onDbUpdated?.();
        CloudSync.rehydratePendingWeek();
        if (!store.MASTER_RECIPES_DB.some(recipe => recipe.recipe_id === MASTER_RELEASE_MARKER)) {
            await tryAutoFetchMasterDb(false, true);
        }
        return true;
    }
    hooks.onDbUpdated?.();
    return await tryAutoFetchMasterDb(false);
}

/* =========================================================================
   ТРЕНИРОВОЧНЫЕ ДНИ (ДИНАМИЧЕСКИЕ ПОД МУЛЬТИ-СПОРТ), КБЖУ ДНЯ И СЕРИЯ
   ========================================================================= */
export function getTrainingDaysMap(user = appState.user) {
    if (!user) return {};
    const sports = getUserSportTypes(user).filter(s => s !== "none");
    if (!sports.length) {
        user.trainingDays = {};
        return user.trainingDays;
    }
    if (!user.trainingDays || typeof user.trainingDays !== "object") {
        const s0 = sports[0];
        const s1 = sports[1] || sports[0];
        user.trainingDays = { 0: s0, 2: s1, 4: s0 };
    }
    // Чистим дни с видами спорта, которые пользователь убрал из профиля
    Object.keys(user.trainingDays).forEach(k => {
        let val = user.trainingDays[k];
        if (val === "sport") { val = "team"; user.trainingDays[k] = val; }
        if (val !== "rest" && !sports.includes(val)) {
            delete user.trainingDays[k];
        }
    });
    return user.trainingDays;
}

export function getDayTypeTargets(dayIdx, base = appState.activeTargets || appState.targets, correction = appState.rebalance, user = appState.user) {
    const target = weekdayTargets(dayIdx % 7, base, user);
    if (!correction?.start || !correction.end) return target;
    const date = getDateStrForWeekDay(dayIdx, appState.weekStartDate);
    const offset = Number(correction.dailyOffset);
    if (date < correction.start || date > correction.end || !(offset >= 40 && offset <= 150)) return target;
    const limit = Math.max(1300, target.dailyKcal - offset);
    const scaled = scaleTargetsToKcal(target, limit);
    // Rounding whole grams must not push the reduction beyond the agreed limit.
    if (scaled.dailyKcal < limit) { scaled.carbs++; scaled.dailyKcal += 4; }
    return { ...(scaled.dailyKcal < target.dailyKcal ? scaled : target), manualRebalance: true };
}

function weekdayTargets(dayIdx, base, user) {
    if (!base) return { dayType: "rest", dailyKcal: 2000, protein: 120, fat: 65, carbs: 230 };
    const map = getTrainingDaysMap(user);
    const trainIndices = Object.keys(map).map(Number).filter(i => map[i] && map[i] !== "rest");
    const nTrain = trainIndices.length;
    const nRest = 7 - nTrain;
    const dayType = map[dayIdx] || "rest";

    if (nTrain === 0 || nRest === 0) return Object.assign({ dayType }, base);

    const meta = DAY_TYPE_META[dayType] || DAY_TYPE_META.rest;
    const avgTrainBonusPct = trainIndices.reduce((s, idx) => {
        const m = DAY_TYPE_META[map[idx]] || DAY_TYPE_META.strength;
        return s + (m.bonusPct || 0.10);
    }, 0) / nTrain;

    const isTrain = dayType !== "rest";
    let trainBonus = Math.min(340, Math.round(base.dailyKcal * (meta.bonusPct || avgTrainBonusPct)));
    let restCut = Math.round((Math.min(340, Math.round(base.dailyKcal * avgTrainBonusPct)) * nTrain) / nRest);
    const maxCut = Math.round(base.dailyKcal * 0.12);
    if (restCut > maxCut) {
        restCut = maxCut;
        trainBonus = Math.round((restCut * nRest) / nTrain);
    }

    const p = base.protein;
    const f = Math.max(Math.round((base.dailyKcal * 0.18) / 9), base.fat + (meta.fatDelta || 0));
    const targetK = isTrain ? base.dailyKcal + trainBonus : base.dailyKcal - restCut;
    const c = Math.max(50, Math.round((targetK - p * 4 - f * 9) / 4));
    return Object.assign({}, base, { dayType, dailyKcal: (p * 4) + (f * 9) + (c * 4), protein: p, fat: f, carbs: c });
}

export function getDayNutritionStats(dayIdx) {
    const dayObj = appState.weekPlan?.[dayIdx];
    const meals = dayObj?.meals || [];
    const saved = dayObj?.planTarget;
    const hasTarget = saved && ["dailyKcal", "protein", "fat", "carbs"].every(key =>
        Number.isFinite(saved[key]) && saved[key] >= 0) && saved.dailyKcal > 0;
    const dayT = hasTarget ? saved : getDayTypeTargets(dayIdx);

    const sum = (arr) => arr.reduce((a, m) => {
        a.kcal += Number(m.kcal) || 0;
        a.protein += Number(m.protein) || 0;
        a.fat += Number(m.fat) || 0;
        a.carbs += Number(m.carbs) || 0;
        return a;
    }, { kcal: 0, protein: 0, fat: 0, carbs: 0 });

    const eatenMeals = meals.filter(m => m.eaten);
    const plannedMeals = meals.filter(m => !m.isOffPlan && !m.isExtra);
    const eaten = sum(eatenMeals);
    const planned = sum(plannedMeals);

    const goal = {
        kcal: Math.max(1, Number(dayT.dailyKcal) || 1800),
        protein: Math.max(0, Number(dayT.protein ?? 100)),
        fat: Math.max(0, Number(dayT.fat ?? 60)),
        carbs: Math.max(0, Number(dayT.carbs ?? 180))
    };

    const diffKcal = eaten.kcal - goal.kcal;
    const isOver = diffKcal > 0;
    const overKcal = isOver ? diffKcal : 0;
    const remainingKcal = isOver ? 0 : Math.abs(diffKcal);
    const percent = (eaten.kcal / goal.kcal) * 100;
    // Keep a small deficit or excess visible even when rounding to whole
    // percentages would show the day as exactly complete.
    const rawPctKcal = Math.round(percent) === 100 && diffKcal !== 0
        ? (isOver ? Math.max(100.01, Number(percent.toFixed(2))) : Math.min(99.99, Number(percent.toFixed(2))))
        : Math.round(percent);

    return {
        dayType: dayT.dayType || "rest",
        targetSource: hasTarget ? (saved.source || "saved") : "profile",
        eaten,
        planned,
        goal,
        eatenCount: eatenMeals.length,
        isOver,
        overKcal,
        remainingKcal,
        rawPctKcal,
        pctKcal: Math.min(100, rawPctKcal)
    };
}

export function syncSelectedDayMeals() {
    if (appState.weekPlan?.[store.selectedDayIndex]) {
        appState.meals = appState.weekPlan[store.selectedDayIndex].meals;
    }
}

export function syncDateLogForDay(dayIdx) {
    if (!appState.dateLogs) appState.dateLogs = {};
    const dayObj = appState.weekPlan?.[dayIdx];
    if (!dayObj) return;
    const dateStr = getDateStrForWeekDay(dayIdx, appState.weekStartDate);
    const meals = dayObj.meals || [];
    const eatenMealIds = meals.filter(m => m.eaten && !m.isOffPlan).map(m => m.id);
    const offPlanMeals = meals.filter(m => m.isOffPlan).map(m => ({
        id: m.id, dishTitle: m.dishTitle, kcal: m.kcal, protein: m.protein, fat: m.fat, carbs: m.carbs,
        rawWeightG: m.rawWeightG || 200, cookedWeightG: m.cookedWeightG || 200
    }));

    if (eatenMealIds.length || offPlanMeals.length) {
        appState.dateLogs[dateStr] = { eatenMealIds, offPlanMeals };
    } else {
        delete appState.dateLogs[dateStr];
    }

    const keys = Object.keys(appState.dateLogs).sort();
    while (keys.length > 30) delete appState.dateLogs[keys.shift()];
}

export function recordDaySnapshot(dayIdx, dateStr) {
    if (!appState.startedAt) appState.startedAt = getTodayStr();
    if (!appState.dailyHistory) appState.dailyHistory = {};
    const st = getDayNutritionStats(dayIdx);
    appState.dailyHistory[dateStr] = {
        date: dateStr,
        eatenKcal: st.eaten.kcal,
        goalKcal: st.goal.kcal,
        targetProtein: st.goal.protein,
        p: st.eaten.protein,
        f: st.eaten.fat,
        c: st.eaten.carbs,
        eatenCount: st.eatenCount,
        waterL: Number(appState.waterLog?.[dateStr] || 0)
    };
}

export function recalculateStreakDays() {
    const hist = appState.dailyHistory || {};
    const freezeSet = new Set(Array.isArray(appState.streakFreezeDates) ? appState.streakFreezeDates : []);
    const today = new Date();
    const todayStr = formatDateYmd(today);

    const isCompletedDay = (dStr) => {
        const rec = hist[dStr];
        if (!rec) return false;
        return (Number(rec.eatenCount) || 0) >= 1 || (Number(rec.eatenKcal) || 0) > 0;
    };
    const isProtectedDay = (dStr) => isCompletedDay(dStr) || freezeSet.has(dStr);

    let streak = 0;
    const cursor = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    if (isProtectedDay(todayStr)) {
        streak = 1;
        cursor.setDate(cursor.getDate() - 1);
    } else {
        cursor.setDate(cursor.getDate() - 1);
    }

    for (let i = 0; i < 365; i++) {
        const dStr = formatDateYmd(cursor);
        if (isProtectedDay(dStr)) {
            streak++;
            cursor.setDate(cursor.getDate() - 1);
        } else {
            break;
        }
    }

    appState.streakDays = streak;
    appState.bestStreakDays = Math.max(Number(appState.bestStreakDays) || 0, streak);
    return streak;
}

export function getStreakTreeState() {
    const hist = appState.dailyHistory || {};
    const freezes = Array.isArray(appState.streakFreezeDates) ? appState.streakFreezeDates : [];
    const freezeSet = new Set(freezes);
    const today = new Date();
    const todayStr = formatDateYmd(today);
    const monthPrefix = todayStr.slice(0, 7);

    const isCompletedDay = (dStr) => {
        const rec = hist[dStr];
        if (!rec) return false;
        return (Number(rec.eatenCount) || 0) >= 1 || (Number(rec.eatenKcal) || 0) > 0;
    };

    const streak = recalculateStreakDays();
    const bestStreak = Math.max(Number(appState.bestStreakDays) || 0, streak);
    const completedToday = isCompletedDay(todayStr);
    const frozenToday = !completedToday && freezeSet.has(todayStr);

    let status = "wilted";
    if (frozenToday) status = "frozen";
    else if (completedToday && streak >= 1) status = "blooming";
    else if (!completedToday && streak >= 1) status = "at_risk";

    let stage = "seed";
    if (streak >= 21) stage = "legend";
    else if (streak >= 7) stage = "bloom";
    else if (streak >= 3) stage = "sapling";
    else if (streak >= 1) stage = "sprout";

    const freezesMax = 2;
    const freezesUsedThisMonth = freezes.filter(d => String(d || "").startsWith(monthPrefix)).length;
    const freezesLeft = Math.max(0, freezesMax - freezesUsedThisMonth);

    const dayLetters = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];
    const last7Days = [];
    for (let offset = 6; offset >= 0; offset--) {
        const dt = new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset);
        const dStr = formatDateYmd(dt);
        last7Days.push({
            dateStr: dStr,
            label: dayLetters[dt.getDay()],
            done: isCompletedDay(dStr),
            frozen: freezeSet.has(dStr),
            isToday: offset === 0
        });
    }

    return {
        streak,
        bestStreak,
        completedToday,
        frozenToday,
        status,
        stage,
        freezesUsedThisMonth,
        freezesMax,
        freezesLeft,
        last7Days
    };
}

export function recordTodaySnapshot() {
    const todayIdx = getTodayDayIndex();
    const todayStr = getTodayStr();
    syncDateLogForDay(todayIdx);
    recordDaySnapshot(todayIdx, todayStr);
    recalculateStreakDays();
}

export function ensureCurrentWeekRollover() {
    const currentMonday = getWeekStartDateStr();
    if (!appState.weekStartDate) {
        appState.weekStartDate = currentMonday;
        return false;
    }
    if (appState.weekStartDate === currentMonday) return false;

    if (Array.isArray(appState.weekPlan) && appState.weekPlan.length === 7) {
        appState.weekPlan.forEach((dayObj, dIdx) => {
            const oldDateStr = getDateStrForWeekDay(dIdx, appState.weekStartDate);
            const hasActivity = (dayObj.meals || []).some(m => m.eaten || m.isOffPlan);
            if (hasActivity) {
                syncDateLogForDay(dIdx);
                recordDaySnapshot(dIdx, oldDateStr);
            }
        });

        appState.weekPlan.forEach(dayObj => {
            dayObj.meals = (dayObj.meals || [])
                .filter(m => !m.isOffPlan && !m.isExtra && !m.foodSource)
                .map(m => Object.assign({}, m, { eaten: false }, m.prepared ? {prepared:false} : {}));
        });
    }

    const repeat = appState.weekTools?.repeat;
    if (repeat?.week === currentMonday && Array.isArray(repeat.days) && Array.isArray(appState.weekPlan)) {
        for (const day of appState.weekPlan) {
            const meals=repeat.days[day.dayIndex];
            if(day.dayIndex<getTodayDayIndex() || !Array.isArray(meals)) continue;
            for (const m of meals) {
                if (!m?.ingredients?.length || appState.pinnedSlots?.[m.name] || !recipeMatchesUserConstraints({
                    title_ru:m.dishTitle, ingredients:m.ingredients, dietary_tags_ru:m.dietaryTags, allergens_ru:m.allergens
                },appState.user)) continue;
                const i=day.meals.findIndex(other=>other.name===m.name);
                if(i<0) day.meals.push(m);
                else day.meals[i]=m;
            }
        }
    }
    if (repeat) delete appState.weekTools.repeat;
    for (const pin of Object.values(appState.pinnedSlots || {})) delete pin.dateOverrides;
    const resetTargets = appState.rebalance?.end >= appState.weekStartDate ||
        appState.lastAutoAdjustDate >= appState.weekStartDate;
    appState.weekStartDate = currentMonday;
    // Archive with the old dates first. A carried menu must not carry last week's correction.
    if (resetTargets) {
        if (appState.rebalance?.end < currentMonday) appState.rebalance = null;
        appState.weekPlan?.forEach((day, i) => {
            const target = getDayTypeTargets(i);
            day.planTarget = null;
            day.dayType = target.dayType;
            if (hooks.balanceEditableMeals && day.meals?.length) {
                day.meals = hooks.balanceEditableMeals(day.meals, { ...target, kcal:target.dailyKcal });
            }
        });
    }
    appState.lastUpdated = getTodayStr();
    recalculateStreakDays();
    return true;
}

/* =========================================================================
   TELEGRAM CLOUDSTORAGE + LOCALSTORAGE
   ========================================================================= */
function setCloudStatus(status) {
    store.cloudSyncStatus = status;
    if (status === "synced") {
        store.lastCloudSyncTime = new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
    }
    hooks.onCloudStatusChanged?.();
}

function encodeNutritionProvenance(source) {
    if (source?.kind === "openfoodfacts" && /^\d{6,14}$/.test(source.barcode || "")) return `o${source.barcode}`;
    if (source?.kind === "usda" && /^\d{1,10}$/.test(source.fdcId || "")) return `u${source.fdcId}`;
    return source?.kind === "ai_photo" ? "a" : null;
}
function decodeNutritionProvenance(source) {
    if (typeof source !== "string") return null;
    if (/^o\d{6,14}$/.test(source)) return {kind:"openfoodfacts",barcode:source.slice(1)};
    if (/^u\d{1,10}$/.test(source)) return {kind:"usda",fdcId:source.slice(1)};
    return source === "a" ? {kind:"ai_photo"} : null;
}

function storedCloudBase() {
    try {
        const data = JSON.parse(localStorage.getItem(accountKey("nutrix_cloud_base_v2")) || "null");
        return typeof data?.revision === "string" ? data : null;
    } catch (_) { return null; }
}

function saveCloudBase(revision, localTs) {
    const base = { revision, localTs: localTs ?? null };
    // The disk copy must never claim a cloud revision that it did not save.
    if (store.localSaveFailed) return base;
    try { localStorage.setItem(accountKey("nutrix_cloud_base_v2"), JSON.stringify(base)); } catch (_) {}
    return base;
}

function restoreBackupsKey() {
    return accountKey("nutrix_cloud_restore_backups_v2");
}

export const CloudSync = {
    _pendingCompactWeek: null,
    _base: null,
    MAX_VALUE_BYTES: 4000,

    isSupported() {
        return Boolean(!TELEGRAM_TEST_MODE && tg?.initData && tg?.CloudStorage && typeof tg.CloudStorage.getItems === "function");
    },

    getRecoveryBackup() {
        try { return localStorage.getItem(restoreBackupsKey()); } catch (_) { return null; }
    },

    hydrateCompactWeek(cw) {
        if (!Array.isArray(cw) || cw.length !== 7) return { hydrated: false, missingIds: 0 };
        let missingIds = 0;
        const builtWeek = WEEK_DAYS.map((dm, dIdx) => ({
            dayIndex: dIdx,
            short: dm.short,
            full: dm.full,
            planTarget: this._cloudPlanTargets?.[dIdx] || null,
            ...(Number.isInteger(this._cloudPrepSlots?.[dIdx]) && this._cloudPrepSlots[dIdx] > 0 ? { mealPrepRelaxedSlots: this._cloudPrepSlots[dIdx] } : {}),
            meals: (cw[dIdx] || []).map((row, mIdx) => {
                const mealId = `day_${dIdx}_meal_${mIdx + 1}`;
                if (row[0] === 1) {
                    const weight = typeof row[10] === "number" && Number.isFinite(row[10]) && row[10] > 0 ? row[10] : null;
                    const provenance = decodeNutritionProvenance(row[11]);
                    return {
                        id: mealId,
                        name: row[1],
                        dishTitle: row[2],
                        kcal: row[3],
                        protein: row[4],
                        fat: row[5],
                        carbs: row[6],
                        eaten: Boolean(row[7]),
                        isCustom: true,
                        isOffPlan: Boolean(row[8]),
                        isExtra: Boolean(row[9]),
                        recipeId: row[8] ? "AI-ZG" : "CUSTOM",
                        slotKey: "snack",
                        prepTime: "Своё",
                        rawWeightG: weight,
                        cookedWeightG: provenance?.kind === "usda" ? null : weight,
                        nutritionProvenance: provenance,
                        ingredients: weight && provenance?.kind !== "usda" ? [{ name: row[2], weight, dept: "Собственные блюда", state: "готовый", yieldFactor: 1.0 }] : [],
                        ...(row[12] && {slotKey:row[12], ...restoreRecipe(row[13]), prepared:Boolean(row[14])}),
                        ...(row[15] && {foodSource:row[15]}),
                        stepsStructured: []
                    };
                }
                const master = store.MASTER_RECIPES_DB.find(r => r.recipe_id === row[3]);
                if (!master || !hooks.scaleMasterRecipeToMeal) {
                    missingIds++;
                    return null;
                }
                const sc = hooks.scaleMasterRecipeToMeal(master, row[1], row[2], mealId, row[4], { restore: true, savedScale: row[10] });
                if (row.length >= 10 && row.slice(7, 10).every(v => typeof v === "number" && Number.isFinite(v) && v >= 0)) {
                    sc.kcal = Number(row[4]); sc.protein = Number(row[7]); sc.fat = Number(row[8]); sc.carbs = Number(row[9]);
                }
                if (Array.isArray(row[11]) && row[11].length &&
                    row[11].every(ing => ing && typeof ing.name === "string" && Number.isFinite(ing.weight) && ing.weight > 0)) {
                    sc.ingredients = row[11];
                    Object.assign(sc, computeMealWeightsFromIngredients(sc.ingredients));
                    if (Number.isFinite(row[10]) && row[10] > 0) sc.portionScale = row[10];
                }
                sc.eaten = Boolean(row[5]);
                sc.isExtra = Boolean(row[6]);
                if (row[12]) sc.prepared=true;
                return sc;
            })
        }));

        if (missingIds > 0) return { hydrated: false, missingIds };
        return { hydrated: true, missingIds: 0, weekPlan: builtWeek };
    },

    rehydratePendingWeek() {
        if (!this._pendingCompactWeek) return false;
        const res = this.hydrateCompactWeek(this._pendingCompactWeek);
        if (!res.hydrated) return false;

        const pending = this._pendingRevision;
        this._pendingCompactWeek = null;
        this._pendingRevision = null;
        if (pending && pending.localTs !== appState.updatedAt) {
            setCloudStatus("conflict");
            return false;
        }
        appState.weekPlan = res.weekPlan;
        ensureCurrentWeekRollover();
        syncSelectedDayMeals();
        hooks.rebuildGroceryList?.();
        persistLocalDiary();
        if (pending) {
            this._base = saveCloudBase(pending.revision, pending.localTs);
            setCloudStatus("synced");
        }
        hooks.onCloudRehydrated?.();
        return true;
    },

    packState() {
        const profilePayload = {
            v: 10,
            ts: appState.updatedAt || Date.now(),
            // Новые вкусовые поля остаются на устройстве, а не в Telegram CloudStorage.
            u: (({ favoriteFoods, lessPreferredFoods, preferredCookMinutes, ...profile }) => profile)(appState.user || {}),
            t: appState.activeTargets || appState.targets,
            it: appState.idealTargets,
            ad: appState.adaptation,
            ao: appState.adaptiveOffsetKcal || 0,
            la: appState.lastAutoAdjustDate || null,
            rb: appState.rebalance?.end >= getTodayStr() ? appState.rebalance : null,
            th: normalizeThemeId(appState.theme || "auto"),
            gp: store.groceryPeriod,
            oo: appState.optimizeOverlap !== false,
            st: appState.streakDays || 0,
            sa: appState.startedAt || getTodayStr(),
            ws: appState.weekStartDate || getWeekStartDateStr(),
            lu: appState.lastUpdated,
            vs: store.variationSeed,
            mc: appState.mascot || { seenTours: {}, muted: false },
            pt: (appState.weekPlan || []).map(d => d.planTarget || null),
            mp: (appState.weekPlan || []).map(d => d.mealPrepRelaxedSlots || 0),
            ps: Object.entries(appState.pinnedSlots || {}).reduce((result, [slotName, pin]) => {
                result[slotName] = pin.isCustom
                    ? [1, (pin.dishTitle || "").slice(0, 42), pin.kcal, pin.protein, pin.fat, pin.carbs, pin.weight || 250]
                    : [0, pin.recipeId];
                if (pin.dateOverrides && Object.keys(pin.dateOverrides).length) {
                    result[slotName].push(pin.dateOverrides);
                }
                if (pin.isCustom && pin.homeRecipe) result[slotName][8] = pin.homeRecipe;
                return result;
            }, {})
        };

        const compactWeek = (appState.weekPlan || []).map(d =>
            (d.meals || []).map(m => m.isCustom
                ? [1, m.name, m.dishTitle || "", m.kcal, m.protein, m.fat, m.carbs, m.eaten ? 1 : 0, m.isOffPlan ? 1 : 0, m.isExtra ? 1 : 0,
                    Number(m.rawWeightG) > 0 ? Number(m.rawWeightG) : null,
                    encodeNutritionProvenance(m.nutritionProvenance),
                    ...(m.homeRecipe || m.foodSource || m.slotKey && m.slotKey !== "snack" ? [m.slotKey || "snack",m.homeRecipe,m.prepared ? 1 : 0,m.foodSource] : [])]
                : [0, m.name, m.slotKey || "lunch", m.recipeId, m.kcal, m.eaten ? 1 : 0, m.isExtra ? 1 : 0, m.protein, m.fat, m.carbs, m.portionScale,
                    m.ingredients?.some(ing => ing.originalSnapshot || ing.catalogSubstitution) ? m.ingredients : undefined,
                    ...(m.prepared ? [1] : [])]
            )
        );

        const buildMetaJson = () => {
            const wKeys = Object.keys(appState.waterLog || {}).sort().slice(-7);
            const recentW = {};
            wKeys.forEach(k => { recentW[k] = appState.waterLog[k]; });

            const hKeys = Object.keys(appState.dailyHistory || {}).sort().slice(-14);
            const recentH = {};
            hKeys.forEach(k => { recentH[k] = appState.dailyHistory[k]; });

            const checkedOnlyTrue = {};
            Object.entries(appState.checkedGroceries || {}).forEach(([k, v]) => {
                if (v) checkedOnlyTrue[k] = 1;
            });

            return JSON.stringify({
                w: recentW,
                wh: (appState.waterHistory?.[getTodayStr()] || []).slice(-10),
                cg: checkedOnlyTrue,
                gp: appState.groceryPurchases?.[`personal:${appState.weekStartDate || getWeekStartDateStr()}`] || {},
                cu: (appState.customGroceries || []).slice(0, 15),
                pi: Object.keys(appState.pantryItems || {}).filter(k => appState.pantryItems[k]).slice(0, 30),
                do: (appState.deptOrder || []).slice(0, 12),
                gn: appState.groceryNotes || {},
                ci: (appState.checkIns || []).slice(-12),
                dh: recentH,
                sm: (appState.savedCustomMeals || []).slice(0, MAX_SAVED_CUSTOM_MEALS).map(s => [
                    (s.title || "").slice(0, s.homeRecipe ? 80 : 42), s.kcal, s.protein, s.fat, s.carbs, s.weight || 250, encodeNutritionProvenance(s.nutritionProvenance),
                    ...(s.homeRecipe ? [s.homeRecipe] : [])
                ])
            });
        };

        return {
            nx_p: JSON.stringify(profilePayload),
            nx_w: JSON.stringify(compactWeek),
            nx_m: buildMetaJson()
        };
    },

    async push() {
        if (this._pushInFlight) {
            this._pushAgain = true;
            return this._pushInFlight;
        }
        this._pushInFlight = (async () => {
            let written;
            do {
                this._pushAgain = false;
                written = await this._pushSnapshot();
            } while (this._pushAgain);
            return written;
        })();
        try { return await this._pushInFlight; }
        finally { this._pushInFlight = null; }
    },

    async _pushSnapshot() {
        if (!this.isSupported()) {
            setCloudStatus("local");
            return false;
        }
        if (!appState.user || ["readError", "conflict", "conflictMany"].includes(store.cloudSyncStatus) || this._pendingCompactWeek) return false;
        try {
            const payload = this.packState();
            const localTs = appState.updatedAt ?? null;
            const base = this._base || storedCloudBase();
            const revision = await writeCloudSnapshot(tg.CloudStorage, payload, this.MAX_VALUE_BYTES, base?.revision);
            this._base = saveCloudBase(revision, localTs);
            setCloudStatus("synced");
            return true;
        } catch (e) {
            setCloudStatus(e instanceof CloudSnapshotConflict ? (e.multiple ? "conflictMany" : "conflict") :
                e instanceof CloudSnapshotTooLarge ? "limit" : "error");
            return false;
        }
    },

    async pull({ restore = false } = {}) {
        if (!this.isSupported()) {
            setCloudStatus("local");
            return false;
        }
        try {
            const data = await readCloudSnapshot(tg.CloudStorage);
            const base = this._base || storedCloudBase();
            const localTs = appState.updatedAt ?? null;
            if (!data.nx_p) {
                if (base && base.revision !== data.revision && appState.user) {
                    setCloudStatus("conflict");
                    return false;
                }
                this._base = saveCloudBase(data.revision, base?.localTs ?? null);
                setCloudStatus("local");
                return false;
            }
            const p = JSON.parse(data.nx_p);
            if (!p?.u || typeof p.u !== "object" || Array.isArray(p.u)) throw new Error("Invalid cloud profile");

            const sameRevision = base?.revision === data.revision;
            const sameLegacyTime = !base && p.ts === localTs && !data.revision.startsWith("v2:");
            if (appState.user && !restore) {
                if (sameRevision || sameLegacyTime) {
                    if (!base) this._base = saveCloudBase(data.revision, localTs);
                    setCloudStatus(base && localTs === base.localTs ? "synced" : "local");
                    return false;
                }
                if (!base || localTs !== base.localTs) {
                    setCloudStatus("conflict");
                    return false;
                }
            }

            {
                const m = data.nx_m ? JSON.parse(data.nx_m) : null;
                const cw = data.nx_w ? JSON.parse(data.nx_w) : null;
                if ((m != null && (typeof m !== "object" || Array.isArray(m))) || (cw != null &&
                    (!Array.isArray(cw) || ![0, 7].includes(cw.length) || !cw.every(day =>
                        Array.isArray(day) && day.every(row => Array.isArray(row) && (row[0] === 0 || row[0] === 1)))))) {
                    throw new Error("Invalid cloud diary");
                }
                let preview = null;
                const priorTargets = this._cloudPlanTargets;
                const priorPrepSlots = this._cloudPrepSlots;
                if (cw?.length) {
                    try {
                        this._cloudPlanTargets = Array.isArray(p.pt) ? p.pt : [];
                        this._cloudPrepSlots = Array.isArray(p.mp) ? p.mp : [];
                        preview = this.hydrateCompactWeek(cw);
                    } finally {
                        this._cloudPlanTargets = priorTargets;
                        this._cloudPrepSlots = priorPrepSlots;
                    }
                }
                if (restore && appState.user) {
                    if (!preview?.hydrated) throw new Error("Cloud diary is not ready to restore");
                    const old = JSON.parse(this.getRecoveryBackup() || "[]");
                    // If this write fails (quota/storage disabled), do not replace the local diary.
                    localStorage.setItem(restoreBackupsKey(), JSON.stringify([...old, { at: Date.now(), diary: appState }]));
                }

                const localTaste = appState.user ? {
                    favoriteFoods: appState.user.favoriteFoods, lessPreferredFoods: appState.user.lessPreferredFoods,
                    preferredCookMinutes: appState.user.preferredCookMinutes
                } : {};
                appState.user = migrateUserProfileFields({ ...p.u, ...localTaste });
                appState.activeTargets = p.t || calculateTargets(appState.user);
                appState.targets = appState.activeTargets;
                appState.idealTargets = p.it || appState.activeTargets;
                appState.adaptation = p.ad || null;
                appState.adaptiveOffsetKcal = p.ao || 0;
                appState.lastAutoAdjustDate = p.la || null;
                appState.rebalance = p.rb || null;
                appState.theme = normalizeThemeId(p.th || "auto");
                appState.startedAt = p.sa || getTodayStr();
                appState.weekStartDate = p.ws || getWeekStartDateStr();
                appState.lastUpdated = p.lu || getTodayStr();
                appState.updatedAt = p.ts || Date.now();
                appState.optimizeOverlap = p.oo !== false;
                store.groceryPeriod = p.gp || 3;
                store.variationSeed = p.vs || 0;
                if (p.mc && typeof p.mc === "object") appState.mascot = p.mc;

                appState.pinnedSlots = {};
                if (p.ps && typeof p.ps === "object") {
                    Object.entries(p.ps).forEach(([slotName, arr]) => {
                        if (!Array.isArray(arr)) return;
                        if (arr[0] === 1) {
                            appState.pinnedSlots[slotName] = {
                                isCustom: true, dishTitle: arr[1],
                                kcal: arr[2], protein: arr[3], fat: arr[4], carbs: arr[5], weight: arr[6] || 250, homeRecipe:restoreRecipe(arr[8]).homeRecipe
                            };
                        } else if (arr[0] === 0 && arr[1]) {
                            appState.pinnedSlots[slotName] = { isCustom: false, recipeId: arr[1] };
                        }
                        const dateOverrides = arr[arr[0] === 1 ? 7 : 2];
                        const pin = appState.pinnedSlots[slotName];
                        if (pin && dateOverrides && typeof dateOverrides === "object" && !Array.isArray(dateOverrides)) {
                            pin.dateOverrides = Object.fromEntries(Object.entries(dateOverrides)
                                .filter(([date, recipeId]) => /^\d{4}-\d{2}-\d{2}$/.test(date) && typeof recipeId === "string" && recipeId.length <= 80)
                                .slice(-7));
                        }
                    });
                }

                if (m) {
                    appState.waterLog = m.w || {};
                    appState.waterHistory = { [getTodayStr()]: m.wh || [] };
                    appState.checkedGroceries = m.cg || {};
                    const shoppingWeek = appState.weekStartDate || getWeekStartDateStr();
                    if (m.gp && typeof m.gp === "object" && !Array.isArray(m.gp)) {
                        appState.groceryPurchases = { ...appState.groceryPurchases, [`personal:${shoppingWeek}`]: m.gp };
                    }
                    appState.customGroceries = m.cu || [];
                    appState.pantryItems = {};
                    if (Array.isArray(m.pi)) m.pi.forEach(k => { appState.pantryItems[k] = true; });
                    appState.deptOrder = Array.isArray(m.do) ? m.do : [];
                    appState.groceryNotes = (m.gn && typeof m.gn === "object") ? m.gn : {};
                    appState.checkIns = m.ci || [];
                    appState.dailyHistory = m.dh || {};
                    if (Array.isArray(m.sm)) {
                        appState.savedCustomMeals = m.sm.slice(0, MAX_SAVED_CUSTOM_MEALS).map((row, idx) => ({
                            id: `scm_cloud_${idx}_${Date.now()}`,
                            title: row[0], kcal: row[1], protein: row[2], fat: row[3], carbs: row[4], weight: row[5] || 250, nutritionProvenance: decodeNutritionProvenance(row[6]),
                            homeRecipe:restoreRecipe(row[7]).homeRecipe
                        }));
                    }
                }

                let degradedWeek = false;
                this._cloudPlanTargets = Array.isArray(p.pt) ? p.pt : [];
                this._cloudPrepSlots = Array.isArray(p.mp) ? p.mp : [];
                if (cw?.length) {
                    if (preview.hydrated) {
                        appState.weekPlan = preview.weekPlan;
                        this._pendingCompactWeek = null;
                        this._pendingRevision = null;
                    } else {
                        this._pendingCompactWeek = cw;
                        this._pendingRevision = { revision: data.revision, localTs: appState.updatedAt };
                        degradedWeek = true;
                    }
                }

                ensureCurrentWeekRollover();
                recalculateStreakDays();
                syncSelectedDayMeals();
                hooks.rebuildGroceryList?.();

                if (!degradedWeek) {
                    persistLocalDiary();
                    this._base = saveCloudBase(data.revision, appState.updatedAt);
                }
                hooks.onApplyTheme?.(appState.theme, false);
                setCloudStatus(degradedWeek ? "local" : "synced");
                return true;
            }
        } catch (e) {
            setCloudStatus(e instanceof CloudSnapshotConflict ? (e.multiple ? "conflictMany" : "conflict") : (restore ? "conflict" : "readError"));
        }
        return false;
    }
};

let _cloudPushTimer = null;
export function scheduleCloudPush() {
    clearTimeout(_cloudPushTimer);
    _cloudPushTimer = setTimeout(() => CloudSync.push(), 900);
}

// Retry the current snapshot without replaying the action or advancing its timestamp.
export function persistLocalDiary() {
    let failed = false;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(appState)); }
    catch (_) { failed = true; }
    if (failed !== store.localSaveFailed) {
        store.localSaveFailed = failed;
        const base = CloudSync._base;
        if (!failed && base) saveCloudBase(base.revision, base.localTs);
        hooks.onLocalSaveChanged?.(failed);
    }
    return !failed;
}

export function saveState() {
    recordTodaySnapshot();
    appState.updatedAt = Date.now();
    persistLocalDiary();
    scheduleCloudPush();
}

// The old diary has no verified account owner. A standalone browser may keep
// it locally after an explicit restore; a Telegram session must use its cloud copy.
const LEGACY_DIARY_KEY = "nutrix_v8_state";
const LEGACY_WEB_RESTORED = "nutrix_legacy_diary_restored:web";

function readLegacyDiary() {
    if (TELEGRAM_TEST_MODE) return null;
    try {
        if (localStorage.getItem(STORAGE_KEY) || (!getCurrentTgUserId() && localStorage.getItem(LEGACY_WEB_RESTORED))) return null;
        const raw = localStorage.getItem(LEGACY_DIARY_KEY);
        const saved = JSON.parse(raw);
        return saved?.user && typeof saved.user === "object" && !Array.isArray(saved.user) && !saved.demoOnly ? raw : null;
    } catch (_) { return null; }
}

function hasTelegramLaunchContext() {
    if (tg?.initData || getCurrentTgUserId() || (tg?.platform && tg.platform !== "unknown")) return true;
    const loc = globalThis.location;
    if (!loc) return false;
    return [loc.search, loc.hash.slice(1)].some(value => {
        const params = new URLSearchParams(value);
        return params.has("tgWebAppData") || params.has("tgWebAppPlatform");
    });
}

export function legacyDiaryRecoveryMode() {
    if (!readLegacyDiary()) return null;
    return hasTelegramLaunchContext() ? "telegram" : "browser";
}

export function restoreLegacyBrowserDiary() {
    if (hasTelegramLaunchContext()) return false;
    const raw = readLegacyDiary();
    if (!raw) return false;
    try {
        localStorage.setItem(STORAGE_KEY, raw);
        // Never delete the only original backup. A deliberate reset should not offer it again.
        try { localStorage.setItem(LEGACY_WEB_RESTORED, "1"); } catch (_) {}
        return true;
    } catch (_) { return false; }
}

// Old catalog entries used a different field shape from the rest of the diary.
// Only repair the exact local entry signature; a cloud-only row may lack the source values.
function isLegacyCatalogEntry(meal) {
    return meal?.isCustom === true && meal.isOffPlan === true &&
        typeof meal.id === "string" && /^prod_\d+_[a-z0-9]*$/.test(meal.id) &&
        meal.slot === "snack" && typeof meal.title === "string" && Boolean(meal.title.trim());
}

function repairLegacyCatalogEntries() {
    let repaired = false;
    if (!Array.isArray(appState.weekPlan)) return repaired;
    appState.weekPlan.forEach((day, dayIdx) => {
        let dayChanged = false;
        for (const meal of Array.isArray(day?.meals) ? day.meals : []) {
            if (!isLegacyCatalogEntry(meal)) continue;
            const put = (object, key, value) => {
                if (object[key] !== value) {
                    object[key] = value;
                    dayChanged = true;
                }
            };
            if (!meal.dishTitle) put(meal, "dishTitle", meal.title);
            if (!meal.slotKey) put(meal, "slotKey", meal.slot);
            if (!meal.recipeId) put(meal, "recipeId", "CUSTOM");
            for (const [key, legacy] of [["protein", "p"], ["fat", "f"], ["carbs", "c"]]) {
                if (!Number.isFinite(meal[key]) && Number.isFinite(meal[legacy]) && meal[legacy] >= 0) {
                    put(meal, key, meal[legacy]);
                }
            }
            for (const ing of Array.isArray(meal.ingredients) ? meal.ingredients : []) {
                if (!ing || !Number.isFinite(ing.grams) || ing.grams <= 0) continue;
                if (!Number.isFinite(ing.weight)) put(ing, "weight", ing.grams);
                if (!ing.state) put(ing, "state", "готовый");
                if (!Number.isFinite(ing.yieldFactor) && ing.rawGrams === ing.cookedGrams && ing.rawGrams === ing.grams) {
                    put(ing, "yieldFactor", 1);
                }
            }
        }
        if (dayChanged) {
            repaired = true;
            syncDateLogForDay(dayIdx);
            recordDaySnapshot(dayIdx, getDateStrForWeekDay(dayIdx, appState.weekStartDate));
        }
    });
    return repaired;
}

export function loadState() {
    const originalState = JSON.parse(JSON.stringify(appState));
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return false;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !parsed.user || typeof parsed.user !== "object" || Array.isArray(parsed.user)) return false;
        Object.assign(appState, parsed);
        appState.user = migrateUserProfileFields(appState.user);
        appState.theme = normalizeThemeId(appState.theme || "auto");
        if (!appState.activeTargets && appState.targets) appState.activeTargets = appState.targets;
        if (!appState.idealTargets) appState.idealTargets = appState.activeTargets;
        if (!appState.startedAt) appState.startedAt = getTodayStr();
        if (!appState.weekStartDate) appState.weekStartDate = getWeekStartDateStr();
        if (!appState.dateLogs) appState.dateLogs = {};
        if (!Array.isArray(appState.savedCustomMeals)) appState.savedCustomMeals = [];
        if (!appState.pinnedSlots || typeof appState.pinnedSlots !== "object") appState.pinnedSlots = {};
        if (!appState.pantryItems || typeof appState.pantryItems !== "object") appState.pantryItems = {};
        if (!appState.deferredGroceries || typeof appState.deferredGroceries !== "object") appState.deferredGroceries = {};
        if (!appState.groceryNotes || typeof appState.groceryNotes !== "object") appState.groceryNotes = {};
        if (!Array.isArray(appState.deptOrder)) appState.deptOrder = [];
        if (!appState.mascot || typeof appState.mascot !== "object") {
            appState.mascot = { seenTours: {}, muted: false, lastVisitDate: getTodayStr() };
        }
        if (typeof appState.lastAutoAdjustDate === "undefined") appState.lastAutoAdjustDate = null;
        if (!Array.isArray(appState.checkIns) || !appState.checkIns.length) {
            appState.checkIns = [{ date: appState.startedAt, weight: appState.user.weight }];
        }

        const repairedCatalog = repairLegacyCatalogEntries();
        ensureCurrentWeekRollover();
        recalculateStreakDays();

        if (!Array.isArray(appState.weekPlan) || appState.weekPlan.length !== 7) {
            hooks.generateWeeklyPlanOptimized?.();
        }
        syncSelectedDayMeals();
        hooks.rebuildGroceryList?.();
        if (repairedCatalog) persistLocalDiary();
        return true;
    } catch (e) {
        for (const key of Object.keys(appState)) delete appState[key];
        Object.assign(appState, originalState);
        return false;
    }
}

export function applySmoothTargetTransition(newIdealTargets, reasonText = "Обновление замеров", state = appState) {
    const prevActive = state.activeTargets || state.targets;
    state.idealTargets = newIdealTargets;

    if (!prevActive) {
        const appLvl = Number(state.user?.appetiteLevel) || 3;
        const factor = (state.user?.goal !== "cut") ? (appLvl === 1 ? 0.82 : (appLvl === 2 ? 0.88 : 1.0)) : 1.0;
        const startKcal = Math.round(newIdealTargets.dailyKcal * factor);
        state.activeTargets = scaleTargetsToKcal(newIdealTargets, startKcal);
        state.targets = state.activeTargets;
        state.adaptation = factor < 1.0 ? {
            active: true, reason: "Плавная раскачка аппетита",
            startKcal, targetKcal: newIdealTargets.dailyKcal,
            stepKcal: 90, intervalDays: 4, lastStepDate: getTodayStr()
        } : null;
        return;
    }

    const diff = newIdealTargets.dailyKcal - prevActive.dailyKcal;
    const cap = Math.min(140, Math.round(prevActive.dailyKcal * 0.05));
    if (Math.abs(diff) <= cap) {
        state.activeTargets = newIdealTargets;
        state.targets = newIdealTargets;
        state.adaptation = null;
    } else {
        const nextKcal = prevActive.dailyKcal + (diff > 0 ? cap : -cap);
        state.activeTargets = scaleTargetsToKcal(newIdealTargets, nextKcal);
        state.targets = state.activeTargets;
        state.adaptation = {
            active: true, reason: reasonText,
            startKcal: prevActive.dailyKcal, targetKcal: newIdealTargets.dailyKcal,
            stepKcal: cap, intervalDays: 4, lastStepDate: getTodayStr()
        };
    }
}

export function checkAndAdvanceAdaptation() {
    const ad = appState.adaptation;
    if (!ad?.active || !appState.idealTargets || !appState.activeTargets) return;
    const daysPassed = Math.floor((new Date(getTodayStr()) - new Date(ad.lastStepDate)) / 86400000);
    if (daysPassed < (ad.intervalDays || 4)) return;

    const diff = appState.idealTargets.dailyKcal - appState.activeTargets.dailyKcal;
    const step = Math.min(Math.abs(diff), ad.stepKcal || 100) * Math.sign(diff);
    const nextKcal = appState.activeTargets.dailyKcal + step;

    appState.activeTargets = scaleTargetsToKcal(appState.idealTargets, nextKcal);
    appState.targets = appState.activeTargets;
    ad.lastStepDate = getTodayStr();

    if (Math.abs(appState.idealTargets.dailyKcal - nextKcal) <= 25) {
        appState.activeTargets = appState.idealTargets;
        appState.targets = appState.idealTargets;
        appState.adaptation = null;
    }
    hooks.rebuildUneatenMealsForWeek?.();
    saveState();
}

/* =========================================================================
   AI WORKER + OPENFOODFACTS + ТЕЛЕМЕТРИЯ (X-TELEGRAM-INIT-DATA)
   ========================================================================= */
export function fallbackEstimateFood(desc) {
    const s = (desc || "").toLowerCase();
    if (/бургер|шаурм|пицц|фри|донер|ролл/.test(s)) return { kcal: 560, protein: 24, fat: 26, carbs: 56 };
    if (/латте|капучино|раф|коктейл/.test(s)) return { kcal: 190, protein: 7, fat: 8, carbs: 22 };
    if (/сырок|шоколад|торт|пирож|печень|батончик/.test(s)) return { kcal: 240, protein: 8, fat: 12, carbs: 26 };
    if (/творог|йогурт|кефир|яйц/.test(s)) return { kcal: 220, protein: 22, fat: 8, carbs: 14 };
    return { kcal: 360, protein: 18, fat: 14, carbs: 40 };
}

export async function calculateFoodWithAI(foodDescription) {
    const url = getWorkerUrl().replace(/\/$/, "");
    let res;
    try {
        res = await fetchWithTimeout(url, { method: "POST", headers: getWorkerHeaders(true),
            body: JSON.stringify({ food_description: foodDescription }) }, 18000);
    } catch (_) { throw new Error("AI недоступен. Проверьте сеть или введите КБЖУ вручную."); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Не удалось получить оценку AI. Введите КБЖУ вручную.");
    if (!(Number(data.kcal) > 0) || ["protein", "fat", "carbs"].some(k => data[k] == null || data[k] === "" || !Number.isFinite(Number(data[k])) || Number(data[k]) < 0)) throw new Error("AI вернул некорректный результат.");
    return { kcal: Math.round(Number(data.kcal)), protein: Math.round(Number(data.protein)), fat: Math.round(Number(data.fat)), carbs: Math.round(Number(data.carbs)) };
}

// Missing label values are unknown, not zero; do not infer or rebalance them.
export function readOpenFoodFactsNutrition(n) {
    const keys = ["energy-kcal_100g", "proteins_100g", "fat_100g", "carbohydrates_100g"];
    if (!n || keys.some(k => n[k] == null || n[k] === "" || typeof n[k] === "boolean" || !Number.isFinite(Number(n[k])) || Number(n[k]) < 0)) return null;
    const [kcal, protein, fat, carbs] = keys.map(k => Number(n[k]));
    if (protein > 100 || fat > 100 || carbs > 100 || kcal > 900) return null;
    return { kcal, protein, fat, carbs };
}
export function scaleLabelNutrition(per100, grams) {
    if (!per100 || !Number.isFinite(grams) || grams <= 0 || grams > 10000) return null;
    return Object.fromEntries(Object.entries(per100).map(([key, value]) => [key, Math.round(value * grams / 100)]));
}

export async function searchOpenFoodFactsByBrand(productName, brand, weightG) {
    if (!productName || !brand) return null;
    try {
        const query = encodeURIComponent(`${productName} ${brand}`);
        const url = `https://world.openfoodfacts.org/cgi/search.pl?search_terms=${query}&search_simple=1&action=process&json=1&page_size=5&fields=code,product_name,brands,nutriments`;
        const res = await fetchWithTimeout(url, {}, 4500);
        if (!res.ok) return null;
        const data = await res.json();
        const norm = x => String(x || "").trim().toLocaleLowerCase("ru");
        const best = (data.products || []).find(p => {
            const name = norm(p.product_name), wanted = norm(productName);
            const brands = String(p.brands || "").split(",").map(norm);
            return name && wanted && (name.includes(wanted) || wanted.includes(name)) && brands.includes(norm(brand)) && readOpenFoodFactsNutrition(p.nutriments);
        });
        if (!best) return null;
        const g = weightG == null ? 100 : Number(weightG);
        const ex = scaleLabelNutrition(readOpenFoodFactsNutrition(best.nutriments), g);
        if (!ex) return null;
        return { ...ex, source: "openfoodfacts", sourceUrl: /^\d{6,14}$/.test(String(best.code || "")) ? `https://world.openfoodfacts.org/product/${best.code}` : "https://world.openfoodfacts.org/", matchedLabel: `Open Food Facts: ${best.product_name} (${best.brands}) · ${g} г. Сверьте с упаковкой.` };
    } catch (_) { return null; }
}

export async function calculateAccurateProductNutrition(productName, brand = "", weightG = null) {
    if (brand && brand.trim().length >= 2) {
        const off = await searchOpenFoodFactsByBrand(productName, brand.trim(), weightG);
        if (off) return off;
    }
    const desc = [productName, brand ? `(производитель: ${brand})` : "", weightG ? `${weightG} г` : ""].filter(Boolean).join(" ");
    const ai = await calculateFoodWithAI(desc);
    return Object.assign({ source: "ai", matchedLabel: "Оценка AI — проверь КБЖУ" }, ai);
}

export function sendTelemetryHeartbeat() {
    const uid = getCurrentTgUserId();
    const url = getWorkerUrl().replace(/\/$/, "");
    if (!appState.user || !uid || !url) return;
    fetchWithTimeout(`${url}/ping`, {
        method: "POST",
        headers: getWorkerHeaders(true),
        body: JSON.stringify({
            tg_id: uid,
            platform: tg?.platform || "web",
            db_count: store.MASTER_RECIPES_DB.length
        })
    }).catch(() => {});
}

export function getActiveSubTable() {
    return Array.isArray(store.DYNAMIC_SUBS_V4) && store.DYNAMIC_SUBS_V4.length
        ? store.DYNAMIC_SUBS_V4
        : SUBSTITUTIONS_V4;
}

export async function lookupOpenFoodFactsByBarcode(barcode, weightG = 100) {
    const clean = String(barcode || "").replace(/[^0-9]/g, "");
    if (clean.length < 6 || clean.length > 14) return null;
    try {
        const res = await fetchWithTimeout(`https://world.openfoodfacts.org/api/v2/product/${clean}.json?fields=code,product_name,product_name_ru,brands,quantity,nutriments`, {}, 5500);
        if (!res.ok) return null;
        const data = await res.json();
        const p = data?.product;
        if (data?.status !== 1 || !p || (p.code && String(p.code) !== clean)) return null;
        const per100 = readOpenFoodFactsNutrition(p.nutriments);
        const g = Number(weightG);
        const base = scaleLabelNutrition(per100, g);
        if (!base) return null;
        return { barcode: clean, title: String(p.product_name_ru || p.product_name || `Продукт ${clean}`).trim().slice(0, 72),
            brand: String(p.brands || "").split(",")[0].trim().slice(0, 40), quantity: String(p.quantity || "").slice(0, 32),
            grams: g, per100, ...base, source: "openfoodfacts" };
    } catch (_) { return null; }
}

export async function analyzeFoodPhotoWithAI(imageBase64, hint = "") {
    const url = getWorkerUrl().replace(/\/$/, "");
    if (!url) return { error: "AI Worker URL не настроен" };
    try {
        const res = await fetchWithTimeout(`${url}/ai/photo`, {
            method: "POST",
            headers: getWorkerHeaders(true),
            body: JSON.stringify({ image_base64: imageBase64, hint: String(hint || "").slice(0, 160), external_ai_confirmed: true })
        }, 20000);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return { error: data.error || `Ошибка AI (${res.status})`, code: data.code || "" };
        return data;
    } catch (e) {
        return { error: "Не удалось связаться с AI-сервером. Проверь сеть и повтори." };
    }
}

export async function fetchPushPrefs() {
    const url = getWorkerUrl().replace(/\/$/, "");
    if (!url || !tg?.initData) return null;
    try {
        const response = await fetchWithTimeout(`${url}/user/push-prefs`, { headers: getWorkerHeaders(false) }, 5500);
        const prefs = response.ok ? (await response.json()).prefs : null;
        return prefs && ["morningEnabled", "eveningEnabled", "sundayEnabled"].every(key => typeof prefs[key] === "boolean") ? prefs : null;
    } catch (_) { return null; }
}

export async function syncPushPrefsToWorker(prefs = {}) {
    const url = getWorkerUrl().replace(/\/$/, "");
    if (!url || !tg?.initData) return { ok: false, offline: true };
    try {
        const tzOffsetMin = -new Date().getTimezoneOffset();
        const res = await fetchWithTimeout(`${url}/user/push-prefs`, {
            method: "POST",
            headers: getWorkerHeaders(true),
            body: JSON.stringify({
                morningEnabled: prefs.morningEnabled !== false,
                eveningEnabled: prefs.eveningEnabled !== false,
                sundayEnabled: prefs.sundayEnabled !== false,
                tzOffsetMin,
                dailyKcal: Math.round(Number(appState.targets?.dailyKcal) || 2000),
                streakDays: Math.round(Number(appState.streakDays) || 0),
                lastDayDoneDate: String(prefs.lastDayDoneDate || "")
            })
        });
        return { ok: res.ok && (await res.json()).ok === true };
    } catch (e) {
        return { ok: false };
    }
}


export async function analyzeCafeMenuPhotoWithAI(imageBase64, remaining = {}) {
    const url = getWorkerUrl().replace(/\/$/, "");
    if (!url) return { ok: false, error: "Сервер AI не настроен" };
    try {
        const res = await fetchWithTimeout(`${url}/ai/menu-pick`, {
            method: "POST",
            headers: getWorkerHeaders(true),
            body: JSON.stringify({
                image_base64: imageBase64,
                external_ai_confirmed: true,
                remKcal: remaining.kcal ?? 650,
                remProtein: remaining.protein ?? 45,
                remFat: remaining.fat ?? 22,
                remCarbs: remaining.carbs ?? 65
            })
        }, 28000);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, error: data.error || "Ошибка анализа меню", code: data.code || "" };
        return { ok: true, picks: Array.isArray(data.picks) ? data.picks : [] };
    } catch (e) {
        return { ok: false, error: "Таймаут или ошибка сети при анализе меню" };
    }
}

let _catalogLoadingPromise = null;
export async function loadProductCatalog() {
    if (store.PRODUCT_CATALOG_LOADED && store.PRODUCT_CATALOG.length) return store.PRODUCT_CATALOG;
    if (_catalogLoadingPromise) return _catalogLoadingPromise;
    _catalogLoadingPromise = (async () => {
        try {
            const res = await fetchWithTimeout("./nutrix_catalog_6500.json");
            if (!res.ok) return [];
            const data = await res.json();
            const depts = data.depts || [];
            const types = data.types || ["retail", "cafe", "sport"];
            const items = (data.items || []).map(r => ({
                id: r[0],
                name: r[1],
                brand: r[2] || "",
                category: depts[r[3]] || "Бакалея и крупы",
                type: types[r[4]] || "retail",
                serving_g: Number.isFinite(r[5]) && r[5] > 0 ? r[5] : null,
                price_rub: r[6] || 0,
                kcal100: Number.isFinite(r[7]) && r[7] >= 0 ? r[7] : null,
                p100: Number.isFinite(r[8]) && r[8] >= 0 ? r[8] : null,
                f100: Number.isFinite(r[9]) && r[9] >= 0 ? r[9] : null,
                c100: Number.isFinite(r[10]) && r[10] >= 0 ? r[10] : null,
                fiber100: r[11] ?? null,
                _search: `${r[1]} ${r[2] || ""} ${depts[r[3]] || ""}`.toLowerCase()
            }));
            store.PRODUCT_CATALOG = items;
            store.PRODUCT_CATALOG_LOADED = true;
            return items;
        } catch (e) {
            return [];
        } finally {
            _catalogLoadingPromise = null;
        }
    })();
    return _catalogLoadingPromise;
}

/* =========================================================================
   ГЛОБАЛЬНЫЙ GPU-ИНДИКАТОР ЗАГРУЗКИ (для тяжёлых операций)
   ========================================================================= */
let _loaderDepth = 0;

export function showGlobalLoader(text = "Подбираем рацион…") {
    _loaderDepth++;
    if (typeof document === "undefined") return;
    const el = document.getElementById("nx-global-loader");
    const txt = document.getElementById("nx-loader-text");
    if (txt && text) txt.innerText = text;
    if (el) {
        el.classList.remove("hidden");
        requestAnimationFrame(() => { if (_loaderDepth > 0) el.classList.add("is-visible"); });
    }
}

export function hideGlobalLoader() {
    _loaderDepth = Math.max(0, _loaderDepth - 1);
    if (_loaderDepth > 0 || typeof document === "undefined") return;
    const el = document.getElementById("nx-global-loader");
    if (!el) return;
    el.classList.remove("is-visible");
    setTimeout(() => {
        if (_loaderDepth === 0) el.classList.add("hidden");
    }, 180);
}

export async function runWithLoader(text, taskFn, { timeoutMs = 30000 } = {}) {
    showGlobalLoader(text);
    let closed = false;
    const close = () => {
        if (!closed) { closed = true; hideGlobalLoader(); }
    };
    // Не удерживаем экран заблокированным, если задача или кадр браузера зависли.
    const safetyTimer = setTimeout(close, timeoutMs);
    try {
        await new Promise(resolve => {
            const fallback = setTimeout(resolve, 100);
            if (typeof requestAnimationFrame === "function") {
                requestAnimationFrame(() => { clearTimeout(fallback); setTimeout(resolve, 32); });
            }
        });
        return await taskFn();
    } finally {
        clearTimeout(safetyTimer);
        close();
    }
}
