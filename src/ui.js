import { groceryIdentity } from "./groceryLedger.js";
import { setGroceryPurchase, getGroceryPurchaseRow } from "./planner.js";
import { USDA_REFERENCE, scaleUsdaReference } from "./usda-reference.js";
import { findPlanConflicts } from "./plan-conflicts.js";
import { parseTasteList, favoriteMatchCount, getUnresolvedFavoriteFoods } from "./taste.js";
import { fetchWithTimeout } from "./network.js";
/* =========================================================================
   NUTRIX v10 — src/ui.js
   Темы (auto/obsidian/daylight), 5-шаговый онбординг (мульти-спорт),
   адаптивное приветствие, режим «Без весов», пошаговое приготовление из
   кулинарной базы, «Совет от NutriX», мульти-режимы, добавление/удаление
   приёма пищи, корзина по пачкам + граммам и понятная карточка облака.
   ========================================================================= */

import { renderIcon } from "./icons.js";
import {
    startNikoOnboardingTour, maybeShowNikoHint, showNikoMoment, recordFirstMeal,
    updateHomeNiko, updateRecipeNiko, showNikoReaction, clearNikoReaction
} from "./mascot.js";
import { renderHomeStreakTreeCard } from "./streak.js";
import { fetchProStatus } from "./pro.js";

import {
    WEEK_DAYS,
    MAX_SAVED_CUSTOM_MEALS,
    NUTRIX_THEMES,
    ACTIVITY_LEVEL_TIERS,
    SPORT_PROFILES,
    DAY_TYPE_META,
    GOALS_V4,
    APPETITE_LEVELS,
    escapeHtml,
    escapeInlineJsString,
    pluralRu,
    formatCountRu,
    getTodayStr,
    getTodayDayIndex,
    getWeekStartDateStr,
    getDateStrForWeekDay,
    getUserSportTypes,
    getAvailableDayTypesForUser,
    formatUserSportsShort,
    activityScoreToPal,
    palToActivityScore,
    computePrecisionScore,
    calculateTargets,
    scaleTargetsToKcal,
    toRawStoreGrams,
    toCookedPlateGrams,
    formatHouseholdMeasure,
    generateNutriXAdvice,
    recipeMatchesUserConstraints,
    computeSmoothedWeightTrend,
    evaluatePlanAdherence
} from "./math.js";

import {
    tg,
    store,
    appState,
    STORAGE_KEY, WELCOME_KEY,
    haptic,
    hapticSelect,
    NutriXPerf,
    getWorkerUrl,
    setWorkerUrl,
    getWorkerHeaders,
    getCurrentTgUserId,
    isOwnerAdmin,
    normalizeThemeId,
    resolveEffectiveTheme,
    parseLiteMasterJson,
    parseRelationalMasterJson,
    saveMasterDbToIndexedDb,
    tryAutoFetchMasterDb,
    getTrainingDaysMap,
    getDayNutritionStats,
    recordOnboardingConsents,
    syncSelectedDayMeals,
    syncDateLogForDay,
    recordDaySnapshot,
    recordTodaySnapshot,
    CloudSync,
    runWithLoader,
    saveState,
    applySmoothTargetTransition,
    calculateAccurateProductNutrition,
    loadProductCatalog,
    getActiveSubTable
} from "./storage.js";

import {
    getUserPlanModes,
    getMealDistribution,
    filterMasterRecipesForUser,
    scoreRecipeForUser,
    scaleMasterRecipeToMeal,
    rebalanceEditedDay,
    replaceMealWithDifferentDish,
    buildPinnedMealForSlot,
    rebuildUneatenMealsForWeek,
    getMealPrepPairInfo,
    isQuickRecipe,
    recordDatedPinReplacement,
    saveCustomMealToLibrary,
    findInlineSubs,
    applyGrocerySubstitution,
    grocerySubstitutionMatches,
    canUseIngredient,
    buildDetailedCookingSteps,
    getGroceryPeriod,
    getGroceryRangeLabel,
    getGroceryRangeInfo,
    estimateGroceryBudgetAndSavings,
    formatGroceryRub,
    groceryBudgetNote,
    groceryPriceLabel,
    clearGroceryPurchases,
    rebuildGroceryList
} from "./planner.js";
import { getPlanExclusionError, runWeeklyPlanWithLoader, runDailyPlanWithLoader } from "./plannerAsync.js";
import { getFamilyStoreUrgents, submitFamilyStoreUrgent, submitFamilyStoreUrgentCheck, submitFamilyStoreCheck } from "./storeMode.js";

import {
    FAMILY_SLOT_LABELS,
    familyStore,
    isFamilyActive,
    getMyFamilyMember,
    isFamilyOwner,
    isSlotSharedInFamily,
    userForSlot,
    isHeldPlanMeal,
    isMeEatingOut,
    getActiveParticipantsForSlot,
    getSharedMealInfo,
    getFamilyInviteLink,
    computeFamilyPortionSplit,
    fetchFamilyState,
    createFamilyApi,
    joinFamilyApi,
    leaveFamilyApi,
    removeFamilyMemberApi,
    updateFamilySettingsApi,
    scheduleFamilyProfileSync,
    syncSharedMealToFamily,
    toggleEatingOutApi,
    startDinnerVoteApi,
    castDinnerVoteApi,
    applyDinnerVoteApi,
    syncFamilyGroceryCheckApi,
    toggleFamilyInStoreApi,
    notifyFamilyDinnerReadyApi,
    notifyFamilyAchievementApi,
    startFamilyGroceryPolling,
    stopFamilyGroceryPolling,
    clearPendingFamilyInvite
} from "./family.js";

/* =========================================================================
   ТОСТ, КРУГОВОЙ ЗАГРУЗЧИК И 60 FPS АНИМАЦИИ
   ========================================================================= */
let _toastTimer = null;
// В базовом оформлении, в том числе при сбое загрузки темы, остаётся системный диалог.
function askForConfirmation(message, action, destructive = false) {
    if (document.documentElement.classList.contains("dt-preview")) {
        return import("./design/states.js").then(({ confirmSheet }) => confirmSheet(message, action, destructive));
    }
    return window.confirm(message);
}

function afterConfirmation(message, action, apply, destructive = false) {
    const result = askForConfirmation(message, action, destructive);
    if (typeof result === "boolean") {
        if (result) apply();
    } else result.then(accepted => { if (accepted) apply(); });
}

export function showToast(text) {
    const el = document.getElementById("nx-toast");
    if (!el) return;
    el.innerText = String(text ?? "");
    el.classList.add("show");
    clearTimeout(_toastTimer);
    _toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
}

export const NutriXMotion = {
    _tweens: new WeakMap(),

    allowsMotion() {
        return !document.documentElement.classList.contains("nx-low-power")
            && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    },
    tweenNumber(el, target, suffix = "", duration = 360) {
        if (!el) return;
        const prev = Number(el.dataset.val ?? (parseFloat(el.innerText.replace(/\s+/g, "")) || 0));
        const end = Math.round(Number(target) || 0);
        el.dataset.val = String(end);
        if (prev === end) { el.innerText = end.toLocaleString("ru-RU") + suffix; return; }

        const oldRaf = this._tweens.get(el);
        if (oldRaf) cancelAnimationFrame(oldRaf);
        const t0 = performance.now();

        const step = (now) => {
            const p = Math.min(1, (now - t0) / duration);
            const val = Math.round(prev + (end - prev) * (1 - Math.pow(1 - p, 3)));
            el.innerText = val.toLocaleString("ru-RU") + suffix;
            if (p < 1) this._tweens.set(el, requestAnimationFrame(step));
        };
        this._tweens.set(el, requestAnimationFrame(step));
    },

    triggerWave() {
        const wave = document.getElementById("nx-zg-wave");
        if (!wave) return;
        wave.classList.remove("active");
        void wave.offsetWidth;
        wave.classList.add("active");
        setTimeout(() => wave.classList.remove("active"), 780);
    },

    // Animate the visible header once. Scrolling long lists doesn't trigger animations.
    enterScreen(screen) {
        if (!this.allowsMotion()) return;
        const heading = screen?.querySelector(".nx-screen-head");
        heading?.animate?.([
            { opacity: .68, transform: "translateY(4px)" },
            { opacity: 1, transform: "translateY(0)" }
        ], { duration: 160, easing: "ease-out" });
    },

    attachSwipe(cardEl, mealId) {
        let startX = 0, startY = 0, dx = 0, tracking = false, locked = false;
        cardEl.addEventListener("touchstart", (e) => {
            if (e.touches.length !== 1 || e.target.closest("button, a, input")) return;
            startX = e.touches[0].clientX;
            startY = e.touches[0].clientY;
            dx = 0; tracking = true; locked = false;
        }, { passive: true });

        cardEl.addEventListener("touchmove", (e) => {
            if (!tracking) return;
            const curX = e.touches[0].clientX - startX;
            const curY = e.touches[0].clientY - startY;
            if (!locked) {
                if (Math.abs(curY) > Math.abs(curX) && Math.abs(curY) > 10) { tracking = false; return; }
                if (Math.abs(curX) > 14 && Math.abs(curX) > Math.abs(curY) * 1.35) locked = true;
            }
            if (locked) {
                dx = curX;
                const intent = dx >= 40 ? "eat" : dx <= -40 ? "swap" : "";
                if (cardEl.dataset.swipeIntent !== intent) cardEl.dataset.swipeIntent = intent;
            }
        }, { passive: true });

        const finish = event => {
            if (!tracking) return;
            tracking = false;
            delete cardEl.dataset.swipeIntent;
            if (event.type === "touchend" && locked) {
                if (dx >= 68) toggleMealEaten(mealId);
                else if (dx <= -68) swapSingleMeal(mealId);
            }
            dx = 0;
        };
        cardEl.addEventListener("touchend", finish, { passive: true });
        cardEl.addEventListener("touchcancel", finish, { passive: true });
    }
};

/* =========================================================================
   ТЕМЫ ОФОРМЛЕНИЯ (AUTO / OBSIDIAN / DAYLIGHT)
   ========================================================================= */
export function applyTheme(themeId, persist = true) {
    const modeId = normalizeThemeId(themeId);
    const effective = resolveEffectiveTheme(modeId);
    document.documentElement.setAttribute("data-theme", effective);
    const bgHex = getComputedStyle(document.documentElement).getPropertyValue("--nx-bg").trim();
    try { localStorage.setItem("nutrix_theme", modeId); } catch (e) {}

    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute("content", bgHex);

    if (tg) {
        try {
            tg.setHeaderColor?.(bgHex);
            tg.setBackgroundColor?.(bgHex);
            tg.setBottomBarColor?.(bgHex);
        } catch (e) {}
    }

    if (persist && appState) {
        appState.theme = modeId;
        saveState();
    }
    renderThemePicker();
}

export function renderThemePicker() {
    const grid = document.getElementById("theme-picker-grid");
    if (!grid) return;
    const current = normalizeThemeId(appState.theme || localStorage.getItem("nutrix_theme") || "auto");
    grid.innerHTML = NUTRIX_THEMES.map(t => {
        const isLight = t.id === "daylight";
        const isAuto = t.id === "auto";
        const cardBg = isAuto ? "linear-gradient(135deg, #0D131D 50%, #F1F5F9 50%)" : t.bg;
        const innerCard = isLight ? "rgba(15,23,42,0.08)" : "rgba(255,255,255,0.08)";
        return `
        <button type="button" class="theme-card ${t.id === current ? "active" : ""}" onclick="applyTheme('${t.id}', true); hapticSelect();">
            <div class="theme-preview" style="background:${cardBg};">
                <div class="theme-preview-ring" style="border-color:${t.accent};"></div>
                <div class="theme-preview-bars">
                    <span style="background:${t.accent};width:70%;"></span>
                    <span style="background:${innerCard};width:92%;"></span>
                </div>
            </div>
            <div class="theme-card-meta">
                <span class="theme-card-name">${escapeHtml(t.name)}</span>
                <span class="theme-card-sub">${escapeHtml(t.sub)}</span>
            </div>
            <span class="theme-card-check" aria-hidden="true"></span>
        </button>`;
    }).join("");
}

/* =========================================================================
   ПРИВЕТСТВЕННОЕ ОКНО И 5-ШАГОВАЯ АНКЕТА
   ========================================================================= */
export function showWelcomeScreen() {
    document.getElementById("onboarding-view")?.classList.add("hidden");
    document.getElementById("main-view")?.classList.add("hidden");
    document.getElementById("bottom-nav")?.classList.add("hidden");
    document.getElementById("welcome-view")?.classList.remove("hidden");
}

export function startFromWelcome() {
    try { localStorage.setItem(WELCOME_KEY, "1"); } catch (e) {}
    document.getElementById("welcome-view")?.classList.add("hidden");
    if (appState.user) {
        document.getElementById("main-view")?.classList.remove("hidden");
        document.getElementById("bottom-nav")?.classList.remove("hidden");
        switchTab("home");
    } else {
        showOnboarding(false);
    }
    haptic("medium");
}

export function openWelcomeReplay() {
    showWelcomeScreen();
    haptic("light");
}

const WIZARD_STEPS = [
    "biometrics",
    "activityLevel",
    "sportType",
    "goal",
    "mealsAndPrefs"
];

let wizardStepIdx = 0;
let wizardDraft = {};
let wizardSingleEditField = null;

function createDefaultDraft() {
    const u = appState.user || {};
    const score = u.activityScore ?? palToActivityScore(u.activityLevel || 1.50);
    const sportTypes = getUserSportTypes(u);
    const planModes = getUserPlanModes(u);
    return {
        gender: u.gender || "male",
        age: u.age || 20,
        height: u.height || 178,
        weight: u.weight || 70,
        targetWeight: u.targetWeight || "",
        activityScore: score,
        activityLevel: u.activityLevel || activityScoreToPal(score),
        sportTypes: sportTypes.slice(),
        sportType: sportTypes[0] || "none",
        goal: u.goal || "healthy",
        mealsCount: u.mealsCount || 4,
        appetiteLevel: u.appetiteLevel || 3,
        preferencesText: u.preferencesText || "",
        cuisineStyle: u.cuisineStyle || "balanced",
        planModes: planModes.slice(),
        planMode: planModes[0] || null,
        trainingDays: u.trainingDays ? Object.assign({}, u.trainingDays) : null,
        bodyFatPct: u.bodyFatPct || "",
        leanBodyMass: u.leanBodyMass || "",
        waistCm: u.waistCm || ""
    };
}

export function toggleDraftSport(sportKey) {
    let list = Array.isArray(wizardDraft.sportTypes) ? wizardDraft.sportTypes.slice() : ["none"];
    if (sportKey === "none") {
        list = ["none"];
    } else {
        list = list.filter(s => s !== "none");
        const idx = list.indexOf(sportKey);
        if (idx >= 0) list.splice(idx, 1);
        else list.push(sportKey);
        if (!list.length) list = ["none"];
    }
    wizardDraft.sportTypes = list;
    wizardDraft.sportType = list[0];
    renderWizardStep();
    hapticSelect();
}

export function showOnboarding(canCancel = false) {
    wizardSingleEditField = null;
    wizardStepIdx = 0;
    wizardDraft = createDefaultDraft();

    document.getElementById("welcome-view").classList.add("hidden");
    document.getElementById("main-view").classList.add("hidden");
    document.getElementById("bottom-nav").classList.add("hidden");
    document.getElementById("onboarding-view").classList.remove("hidden");
    document.getElementById("cancel-onboarding-btn").classList.toggle("hidden", !canCancel);
    renderWizardStep();
}

export function openSingleStepEditor(fieldKey) {
    wizardSingleEditField = fieldKey;
    wizardStepIdx = 0;
    wizardDraft = createDefaultDraft();

    document.getElementById("main-view").classList.add("hidden");
    document.getElementById("bottom-nav").classList.add("hidden");
    document.getElementById("onboarding-view").classList.remove("hidden");
    document.getElementById("cancel-onboarding-btn").classList.remove("hidden");
    renderWizardStep();
    haptic("light");
}

export function cancelOnboarding() {
    document.getElementById("onboarding-view").classList.add("hidden");
    document.getElementById("main-view").classList.remove("hidden");
    document.getElementById("bottom-nav").classList.remove("hidden");
    haptic("light");
}

export function setDraftVal(key, val, autoAdvance = false) {
    wizardDraft[key] = val;
    hapticSelect();
    if (autoAdvance && !wizardSingleEditField) {
        renderWizardStep();
        setTimeout(() => wizardNextStep(), 150);
    } else {
        renderWizardStep();
    }
}

export function stepDraftNum(key, delta, min, max, isFloat = false) {
    const cur = parseFloat(wizardDraft[key]) || min;
    let next = cur + delta;
    next = Math.max(min, Math.min(max, next));
    wizardDraft[key] = isFloat ? Number(next.toFixed(1)) : Math.round(next);
    const inp = document.getElementById("wizard-num-input");
    if (inp) inp.value = wizardDraft[key];
    updateWizardPrecisionBadge();
    hapticSelect();
}

export function setDraftNum(key, rawVal) {
    const v = parseFloat(rawVal);
    wizardDraft[key] = isNaN(v) ? "" : v;
    updateWizardPrecisionBadge();
}

export function setDraftPrefs(rawVal) {
    wizardDraft.preferencesText = String(rawVal || "");
    updateWizardPrecisionBadge();
}

export function togglePrefChip(label) {
    const cur = (wizardDraft.preferencesText || "").trim();
    const parts = cur ? cur.split(",").map(s => s.trim()).filter(Boolean) : [];
    const idx = parts.findIndex(p => p.toLowerCase() === label.toLowerCase());
    if (idx >= 0) parts.splice(idx, 1);
    else parts.push(label);
    wizardDraft.preferencesText = parts.join(", ");
    renderWizardStep();
    hapticSelect();
}

export function handleDynamicActivityInput(valStr) {
    const score = Number(valStr);
    const pal = activityScoreToPal(score);
    wizardDraft.activityScore = score;
    wizardDraft.activityLevel = pal;

    const pct = ((score - 1) / 9) * 100;
    const range = document.getElementById("wizard-act-range");
    if (range) range.style.setProperty("--fill-pct", `${pct.toFixed(1)}%`);

    const tier = ACTIVITY_LEVEL_TIERS[Math.round(score)] || ACTIVITY_LEVEL_TIERS[5];
    const scoreEl = document.getElementById("act-score-big");
    const titleEl = document.getElementById("act-tier-title");
    const descEl = document.getElementById("act-tier-desc");
    const palEl = document.getElementById("act-pal-pill");
    const halo = document.getElementById("act-halo");

    if (scoreEl) scoreEl.innerText = Number.isInteger(score) ? String(score) : score.toFixed(1);
    if (titleEl) titleEl.innerText = tier.title;
    if (descEl) descEl.innerText = tier.desc;
    if (palEl) palEl.innerText = `Коэффициент расхода: PAL ×${pal.toFixed(2)}`;
    if (halo) {
        halo.style.setProperty("--act-scale", (0.85 + (score / 10) * 0.55).toFixed(2));
        halo.style.setProperty("--act-opacity", (0.28 + (score / 10) * 0.52).toFixed(2));
    }
    document.querySelectorAll(".nx-tick-num").forEach(t => {
        t.classList.toggle("active", Number(t.dataset.tick) === Math.round(score));
    });
    hapticSelect();
}

export function setActivityScoreExact(n) {
    const range = document.getElementById("wizard-act-range");
    if (range) range.value = String(n);
    handleDynamicActivityInput(String(n));
}

export function updateWizardPrecisionBadge() {
    const el = document.getElementById("wizard-precision-pill");
    if (el) el.innerText = `Точность: ${computePrecisionScore(wizardDraft)}%`;
}

export function renderWizardStep() {
    const isSingle = Boolean(wizardSingleEditField);
    const key = isSingle ? wizardSingleEditField : WIZARD_STEPS[wizardStepIdx];
    if (document.documentElement.classList.contains("dt-preview")) document.getElementById("onboarding-view").classList.toggle("dt-single", isSingle);
    const total = WIZARD_STEPS.length;

    document.getElementById("wizard-step-counter").innerText = isSingle
        ? "Редактирование параметра"
        : `Шаг ${wizardStepIdx + 1} из ${total}`;
    document.getElementById("wizard-progress-fill").style.width = `${isSingle ? 100 : Math.round(((wizardStepIdx + 1) / total) * 100)}%`;
    document.getElementById("wizard-back-btn").style.visibility = (!isSingle && wizardStepIdx === 0) ? "hidden" : "visible";
    updateWizardPrecisionBadge();

    let bodyHtml = "";
    const isOptionalSingle = isSingle && ["preferencesText", "bodyFatPct", "leanBodyMass", "waistCm"].includes(key);

    if (key === "biometrics") {
        bodyHtml = `
            <div>
                <span class="wizard-badge">Базовая биометрия</span>
                <h2 class="wizard-q-title">Ваши параметры</h2>
                <p class="wizard-q-desc">Нужны для точного расчёта базового обмена (BMR), нормы белка и воды.</p>
                <div class="form-label">Пол</div>
                <div class="wizard-gender-row">
                    <button type="button" class="wizard-gender-btn ${wizardDraft.gender === "male" ? "active" : ""}" onclick="setDraftVal('gender','male',false)">Мужской</button>
                    <button type="button" class="wizard-gender-btn ${wizardDraft.gender === "female" ? "active" : ""}" onclick="setDraftVal('gender','female',false)">Женский</button>
                </div>
                <div class="wizard-bio-grid">
                    <div class="wizard-bio-cell">
                        <label for="wb-age">Возраст</label>
                        <input id="wb-age" type="number" min="14" max="90" value="${Number(wizardDraft.age) || 20}" oninput="setDraftNum('age', this.value)">
                        <div class="wb-unit">лет</div>
                    </div>
                    <div class="wizard-bio-cell">
                        <label for="wb-height">Рост</label>
                        <input id="wb-height" type="number" min="130" max="225" value="${Number(wizardDraft.height) || 178}" oninput="setDraftNum('height', this.value)">
                        <div class="wb-unit">см</div>
                    </div>
                    <div class="wizard-bio-cell">
                        <label for="wb-weight">Вес</label>
                        <input id="wb-weight" type="number" step="0.1" min="35" max="220" value="${Number(wizardDraft.weight) || 70}" oninput="setDraftNum('weight', this.value)">
                        <div class="wb-unit">кг</div>
                    </div>
                    <div class="wizard-bio-cell">
                        <label for="wb-target-weight">Цель (опц.)</label>
                        <input id="wb-target-weight" type="number" step="0.1" min="35" max="220" placeholder="—" value="${wizardDraft.targetWeight ? Number(wizardDraft.targetWeight) : ""}" oninput="setDraftNum('targetWeight', this.value)">
                        <div class="wb-unit">кг</div>
                    </div>
                </div>
            </div>`;
    } else if (key === "gender") {
        bodyHtml = `
            <div>
                <span class="wizard-badge">Базовый обмен</span>
                <h2 class="wizard-q-title">Укажи свой пол</h2>
                <p class="wizard-q-desc">Используется в формулах расчёта базового расхода энергии.</p>
                <div class="choice-stack">
                    <div class="choice-card ${wizardDraft.gender === "male" ? "active" : ""}" onclick="setDraftVal('gender','male',false)">
                        <div><div class="choice-title">Мужской</div><div class="choice-sub">Мужские коэффициенты BMR</div></div>
                        <div class="choice-check">${wizardDraft.gender === "male" ? renderIcon("check", { size: 13, strokeWidth: 2.2 }) : ""}</div>
                    </div>
                    <div class="choice-card ${wizardDraft.gender === "female" ? "active" : ""}" onclick="setDraftVal('gender','female',false)">
                        <div><div class="choice-title">Женский</div><div class="choice-sub">Женские коэффициенты BMR</div></div>
                        <div class="choice-check">${wizardDraft.gender === "female" ? renderIcon("check", { size: 13, strokeWidth: 2.2 }) : ""}</div>
                    </div>
                </div>
            </div>`;
    } else if (key === "age") {
        bodyHtml = `
            <div>
                <span class="wizard-badge">Биометрия</span>
                <h2 class="wizard-q-title">Сколько тебе лет?</h2>
                <p class="wizard-q-desc">Возраст корректирует скорость базового метаболизма.</p>
                <div class="big-num-box">
                    <button class="stepper-btn" onclick="stepDraftNum('age',-1,14,90)">−</button>
                    <div class="big-num-input-wrap">
                        <input type="number" id="wizard-num-input" class="big-num-input" value="${Number(wizardDraft.age) || 20}" oninput="setDraftNum('age',this.value)">
                        <span class="big-num-unit">лет</span>
                    </div>
                    <button class="stepper-btn" onclick="stepDraftNum('age',1,14,90)">+</button>
                </div>
            </div>`;
    } else if (key === "height") {
        bodyHtml = `
            <div>
                <span class="wizard-badge">Биометрия</span>
                <h2 class="wizard-q-title">Твой рост?</h2>
                <p class="wizard-q-desc">Используется в расчёте обмена веществ и индекса талия/рост.</p>
                <div class="big-num-box">
                    <button class="stepper-btn" onclick="stepDraftNum('height',-1,130,225)">−</button>
                    <div class="big-num-input-wrap">
                        <input type="number" id="wizard-num-input" class="big-num-input" value="${Number(wizardDraft.height) || 178}" oninput="setDraftNum('height',this.value)">
                        <span class="big-num-unit">см</span>
                    </div>
                    <button class="stepper-btn" onclick="stepDraftNum('height',1,130,225)">+</button>
                </div>
            </div>`;
    } else if (key === "weight") {
        bodyHtml = `
            <div>
                <span class="wizard-badge">Биометрия</span>
                <h2 class="wizard-q-title">Текущий вес?</h2>
                <p class="wizard-q-desc">От веса считаются нормы белка, воды и стартовая точка прогресса.</p>
                <div class="big-num-box">
                    <button class="stepper-btn" onclick="stepDraftNum('weight',-0.5,35,220,true)">−</button>
                    <div class="big-num-input-wrap">
                        <input type="number" step="0.1" id="wizard-num-input" class="big-num-input" value="${Number(wizardDraft.weight) || 70}" oninput="setDraftNum('weight',this.value)">
                        <span class="big-num-unit">кг</span>
                    </div>
                    <button class="stepper-btn" onclick="stepDraftNum('weight',0.5,35,220,true)">+</button>
                </div>
            </div>`;
    } else if (key === "targetWeight") {
        const curW = Number(wizardDraft.weight) || Number(appState.user?.weight) || 70;
        const curTw = wizardDraft.targetWeight ? Number(wizardDraft.targetWeight) : curW;
        const diff = Number((curTw - curW).toFixed(1));
        const diffHint = Math.abs(diff) < 0.2
            ? "Удержание текущего веса"
            : (diff < 0 ? `Снижение на ${Math.abs(diff)} кг от текущего (${curW} кг)` : `Набор +${diff} кг от текущего (${curW} кг)`);
        bodyHtml = `
            <div>
                <span class="wizard-badge">Цель по весу</span>
                <h2 class="wizard-q-title">Какой целевой вес?</h2>
                <p class="wizard-q-desc">${escapeHtml(diffHint)}. Используется на графике прогресса и в прогнозе даты цели.</p>
                <div class="big-num-box">
                    <button class="stepper-btn" onclick="stepDraftNum('targetWeight',-0.5,35,220,true)">−</button>
                    <div class="big-num-input-wrap">
                        <input type="number" step="0.1" id="wizard-num-input" class="big-num-input" value="${curTw}" oninput="setDraftNum('targetWeight',this.value)">
                        <span class="big-num-unit">кг</span>
                    </div>
                    <button class="stepper-btn" onclick="stepDraftNum('targetWeight',0.5,35,220,true)">+</button>
                </div>
                <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:12px;">
                    <button type="button" class="btn-small" onclick="setDraftVal('targetWeight', ${Math.max(35, Number((curW - 5).toFixed(1)))}, true)">−5 кг</button>
                    <button type="button" class="btn-small" onclick="setDraftVal('targetWeight', ${Math.max(35, Number((curW - 3).toFixed(1)))}, true)">−3 кг</button>
                    <button type="button" class="btn-small" onclick="setDraftVal('targetWeight', ${Number((curW + 3).toFixed(1))}, true)">+3 кг</button>
                    <button type="button" class="btn-small" onclick="setDraftVal('targetWeight', ${Number((curW + 5).toFixed(1))}, true)">+5 кг</button>
                    <button type="button" class="btn-small" onclick="setDraftVal('targetWeight', '', true)">Сбросить</button>
                </div>
            </div>`;
    } else if (key === "activityLevel") {
        const sc = Number(wizardDraft.activityScore) || 5;
        const pal = activityScoreToPal(sc);
        const tier = ACTIVITY_LEVEL_TIERS[Math.round(sc)] || ACTIVITY_LEVEL_TIERS[5];
        const fillPct = (((sc - 1) / 9) * 100).toFixed(1);
        bodyHtml = `
            <div>
                <span class="wizard-badge">Дневной расход</span>
                <h2 class="wizard-q-title">Уровень активности</h2>
                <p class="wizard-q-desc">Выбери общую подвижность за неделю (шаги + тренировки) от 1 до 10.</p>
                <div class="nx-act-hero">
                    <div id="act-halo" class="nx-act-halo" style="--act-scale:${(0.85 + (sc / 10) * 0.55).toFixed(2)}; --act-opacity:${(0.28 + (sc / 10) * 0.52).toFixed(2)};"></div>
                    <div id="act-score-big" class="nx-act-score-big">${Number.isInteger(sc) ? sc : sc.toFixed(1)}</div>
                    <div id="act-tier-title" class="nx-act-tier-title">${escapeHtml(tier.title)}</div>
                    <div id="act-tier-desc" class="nx-act-tier-desc">${escapeHtml(tier.desc)}</div>
                    <div id="act-pal-pill" class="nx-act-pal-pill">Коэффициент расхода: PAL ×${pal.toFixed(2)}</div>
                </div>
                <input id="wizard-act-range" type="range" min="1" max="10" step="0.5" value="${sc}"
                       class="nx-range-dynamic" style="--fill-pct:${fillPct}%;"
                       oninput="handleDynamicActivityInput(this.value)">
                <div class="nx-slider-ticks">
                    ${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => `<span class="nx-tick-num ${Math.round(sc) === n ? "active" : ""}" data-tick="${n}" onclick="setActivityScoreExact(${n})">${n}</span>`).join("")}
                </div>
                <div class="nx-slider-anchors"><span>1 · Минимум</span><span>5 · Фитнес</span><span>10 · Максимум</span></div>
            </div>`;
    } else if (key === "sportType") {
        const curList = Array.isArray(wizardDraft.sportTypes) && wizardDraft.sportTypes.length
            ? wizardDraft.sportTypes
            : [wizardDraft.sportType || "none"];
        bodyHtml = `
            <div>
                <span class="wizard-badge">Профиль нагрузок</span>
                <h2 class="wizard-q-title">Каким спортом занимаешься?</h2>
                <p class="wizard-q-desc">Можно выбрать сразу несколько вариантов — под них подстроятся типы тренировочных дней и норма БЖУ.</p>
                <div class="choice-stack">
                    ${Object.entries(SPORT_PROFILES).map(([k, sp]) => {
                        const active = curList.includes(k);
                        return `
                        <div class="choice-card ${active ? "active" : ""}" onclick="toggleDraftSport('${k}')">
                            <div><div class="choice-title">${escapeHtml(sp.title)}</div><div class="choice-sub">${escapeHtml(sp.sub)}</div></div>
                            <div class="choice-check">${active ? renderIcon("check", { size: 13, strokeWidth: 2.2 }) : ""}</div>
                        </div>`;
                    }).join("")}
                </div>
            </div>`;
    } else if (key === "goal") {
        const cur = wizardDraft.goal || "healthy";
        bodyHtml = `
            <div>
                <span class="wizard-badge">Цель питания</span>
                <h2 class="wizard-q-title">Какая у тебя главная цель?</h2>
                <p class="wizard-q-desc">Определяет дефицит, баланс или контролируемый профицит калорий.</p>
                <div class="choice-stack">
                    ${GOALS_V4.map(g => `
                        <div class="choice-card ${cur === g.val ? "active" : ""}" onclick="setDraftVal('goal','${g.val}',true)">
                            <div><div class="choice-title">${escapeHtml(g.title)}</div><div class="choice-sub">${escapeHtml(g.sub)}</div></div>
                            <div class="choice-check">${cur === g.val ? renderIcon("check", { size: 13, strokeWidth: 2.2 }) : ""}</div>
                        </div>`).join("")}
                </div>
            </div>`;
    } else if (key === "mealsAndPrefs") {
        const curMeals = Number(wizardDraft.mealsCount) || 4;
        const chips = ["Без лактозы", "Без глютена", "Без рыбы", "Без морепродуктов", "Без орехов", "Вегетарианское"];
        const low = (wizardDraft.preferencesText || "").toLowerCase();
        bodyHtml = `
            <div>
                <span class="wizard-badge">Финальный шаг</span>
                <h2 class="wizard-q-title">Режим и ограничения</h2>
                <p class="wizard-q-desc">Выбери число приёмов пищи и, если нужно, укажи продукты, которые не ешь.</p>
                <div class="form-label">Приёмов пищи в день</div>
                <div class="meals-pill-row">
                    ${[3, 4, 5].map(n => `
                        <button type="button" class="meals-pill-btn ${curMeals === n ? "active" : ""}" onclick="setDraftVal('mealsCount', ${n}, false)">${formatCountRu(n, 'раз', 'раза', 'раз')}</button>
                    `).join("")}
                </div>
                <div class="form-label">Исключения и аллергены (необязательно)</div>
                <div class="quick-chips-row">
                    ${chips.map(c => `<button type="button" class="q-chip ${low.includes(c.toLowerCase()) ? "active" : ""}" onclick="togglePrefChip('${c}')">${escapeHtml(c)}</button>`).join("")}
                </div>
                <textarea id="wizard-prefs-input" class="form-textarea" placeholder="Например: без лактозы, не люблю грибы и творог…" oninput="setDraftPrefs(this.value)">${escapeHtml(wizardDraft.preferencesText || "")}</textarea>
            </div>`;
    } else if (key === "mealsCount") {
        const cur = Number(wizardDraft.mealsCount) || 4;
        bodyHtml = `
            <div>
                <span class="wizard-badge">Режим дня</span>
                <h2 class="wizard-q-title">Сколько приёмов пищи в день?</h2>
                <p class="wizard-q-desc">Выбери ритм, который удобно соблюдать каждый день.</p>
                <div class="choice-stack">
                    ${[
                        { n: 3, t: "3 приёма пищи", s: "Завтрак, Обед, Ужин — плотные и простые порции" },
                        { n: 4, t: "4 приёма пищи", s: "Завтрак, Обед, Полдник, Ужин — золотой стандарт" },
                        { n: 5, t: "5 приёмов пищи", s: "Дробное питание — удобно при большом калораже" }
                    ].map(m => `
                        <div class="choice-card ${cur === m.n ? "active" : ""}" onclick="setDraftVal('mealsCount',${m.n},false)">
                            <div><div class="choice-title">${m.t}</div><div class="choice-sub">${m.s}</div></div>
                            <div class="choice-check">${cur === m.n ? renderIcon("check", { size: 13, strokeWidth: 2.2 }) : ""}</div>
                        </div>`).join("")}
                </div>
            </div>`;
    } else if (key === "appetiteLevel") {
        const cur = Number(wizardDraft.appetiteLevel) || 3;
        bodyHtml = `
            <div>
                <span class="wizard-badge">Комфорт рациона</span>
                <h2 class="wizard-q-title">Как оценишь свой аппетит?</h2>
                <p class="wizard-q-desc">Влияет на плотность порций и плавную раскачку калорий.</p>
                <div class="choice-stack">
                    ${Object.entries(APPETITE_LEVELS).map(([lvl, info]) => `
                        <div class="choice-card ${cur === Number(lvl) ? "active" : ""}" onclick="setDraftVal('appetiteLevel',${lvl},false)">
                            <div><div class="choice-title">${lvl} / 5 · ${escapeHtml(info.title)}</div><div class="choice-sub">${escapeHtml(info.sub)}</div></div>
                            <div class="choice-check">${cur === Number(lvl) ? renderIcon("check", { size: 13, strokeWidth: 2.2 }) : ""}</div>
                        </div>`).join("")}
                </div>
            </div>`;
    } else if (key === "preferencesText") {
        const chips = ["Без лактозы", "Без глютена", "Без рыбы", "Без морепродуктов", "Без орехов", "Вегетарианское"];
        const low = (wizardDraft.preferencesText || "").toLowerCase();
        bodyHtml = `
            <div>
                <span class="wizard-badge optional">Ограничения</span>
                <h2 class="wizard-q-title">Ограничения и вкусы</h2>
                <p class="wizard-q-desc">Укажи непереносимости или продукты через запятую — исключим их из меню и каталога.</p>
                <div class="quick-chips-row">
                    ${chips.map(c => `<button type="button" class="q-chip ${low.includes(c.toLowerCase()) ? "active" : ""}" onclick="togglePrefChip('${c}')">${escapeHtml(c)}</button>`).join("")}
                </div>
                <textarea id="wizard-prefs-input" class="form-textarea" placeholder="Например: без лактозы, не люблю рыбу…" oninput="setDraftPrefs(this.value)">${escapeHtml(wizardDraft.preferencesText || "")}</textarea>
            </div>`;
    } else if (key === "bodyFatPct") {
        bodyHtml = `
            <div>
                <span class="wizard-badge optional">Точный расчёт (Pro)</span>
                <h2 class="wizard-q-title">Процент жира (BF%)</h2>
                <p class="wizard-q-desc">Позволяет перевести расчёт BMR и белка на сухую массу тела.</p>
                <div class="big-num-box">
                    <button class="stepper-btn" onclick="stepDraftNum('bodyFatPct',-1,5,55,true)">−</button>
                    <div class="big-num-input-wrap">
                        <input type="number" step="0.5" id="wizard-num-input" class="big-num-input" placeholder="--" value="${wizardDraft.bodyFatPct}" oninput="setDraftNum('bodyFatPct',this.value)">
                        <span class="big-num-unit">%</span>
                    </div>
                    <button class="stepper-btn" onclick="stepDraftNum('bodyFatPct',1,5,55,true)">+</button>
                </div>
                <div class="hint-ref-box">Ориентир: атлетичное телосложение — 10–14% (муж.) / 18–22% (жен.); норма — 15–20% / 23–28%.</div>
            </div>`;
    } else if (key === "leanBodyMass") {
        bodyHtml = `
            <div>
                <span class="wizard-badge optional">Точный расчёт (Pro)</span>
                <h2 class="wizard-q-title">Безжировая масса (LBM)</h2>
                <p class="wizard-q-desc">Вес тела без жира для расчёта по формулам Katch-McArdle / Cunningham.</p>
                <div class="big-num-box">
                    <button class="stepper-btn" onclick="stepDraftNum('leanBodyMass',-0.5,30,130,true)">−</button>
                    <div class="big-num-input-wrap">
                        <input type="number" step="0.1" id="wizard-num-input" class="big-num-input" placeholder="--" value="${wizardDraft.leanBodyMass}" oninput="setDraftNum('leanBodyMass',this.value)">
                        <span class="big-num-unit">кг</span>
                    </div>
                    <button class="stepper-btn" onclick="stepDraftNum('leanBodyMass',0.5,30,130,true)">+</button>
                </div>
            </div>`;
    } else if (key === "waistCm") {
        bodyHtml = `
            <div>
                <span class="wizard-badge optional">Точный расчёт (Pro)</span>
                <h2 class="wizard-q-title">Обхват талии</h2>
                <p class="wizard-q-desc">Уточняет безопасный темп профицита на наборе массы (индекс талия/рост).</p>
                <div class="big-num-box">
                    <button class="stepper-btn" onclick="stepDraftNum('waistCm',-1,45,170,true)">−</button>
                    <div class="big-num-input-wrap">
                        <input type="number" step="0.5" id="wizard-num-input" class="big-num-input" placeholder="--" value="${wizardDraft.waistCm}" oninput="setDraftNum('waistCm',this.value)">
                        <span class="big-num-unit">см</span>
                    </div>
                    <button class="stepper-btn" onclick="stepDraftNum('waistCm',1,45,170,true)">+</button>
                </div>
            </div>`;
    }

    const nextLabel = isSingle
        ? "Сохранить изменение"
        : (wizardStepIdx === total - 1 ? "Создать мой рацион" : "Далее");

    if (!appState.user && wizardStepIdx === total - 1) {
        bodyHtml += `<div class="nx-consent-box">
            <label class="nx-consent-row"><input type="checkbox" id="wizard-agreement"><span>Принимаю <a href="./legal.html#offer" target="_blank" rel="noopener">пользовательское соглашение</a></span></label>
            <label class="nx-consent-row"><input type="checkbox" id="wizard-consent"><span>Даю <a href="./legal.html#pd-consent" target="_blank" rel="noopener">согласие на обработку данных</a> по <a href="./legal.html#privacy" target="_blank" rel="noopener">политике конфиденциальности</a></span></label>
            <div role="status" id="wizard-consent-status"></div></div>`;
    }

    const footerHtml = `
        <div style="margin-top:16px;">
            <button class="nx-cta-pill" onclick="wizardNextStep()">${nextLabel}</button>
            ${isOptionalSingle ? `<button class="nx-btn-ghost" onclick="wizardSkipStep()">Очистить значение</button>` : ""}
        </div>`;

    document.getElementById("wizard-card-container").innerHTML = bodyHtml + footerHtml;
}

export function wizardPrevStep() {
    if (wizardSingleEditField) { cancelOnboarding(); return; }
    if (wizardStepIdx > 0) {
        wizardStepIdx--;
        renderWizardStep();
        haptic("light");
    }
}

export function wizardSkipStep() {
    const key = wizardSingleEditField || WIZARD_STEPS[wizardStepIdx];
    wizardDraft[key] = "";
    wizardNextStep();
}

const measurementLimits = {
    age: [14, 90, "Возраст, лет"],
    height: [130, 225, "Рост, см"],
    weight: [35, 220, "Вес, кг"],
    targetWeight: [35, 220, "Целевой вес, кг"],
    bodyFatPct: [5, 55, "Доля жира, %"],
    leanBodyMass: [30, 130, "Безжировая масса, кг"],
    waistCm: [45, 170, "Обхват талии, см"]
};

function validMeasurement(key, value) {
    const [min, max, label] = measurementLimits[key];
    if (value === "" || value == null) {
        if (!["age", "height", "weight"].includes(key)) return true;
    } else if (Number(value) >= min && Number(value) <= max && (key !== "age" || Number.isInteger(Number(value)))) {
        return true;
    }
    showToast(`${label} — от ${min} до ${max}`);
    return false;
}

export function wizardNextStep() {
    if (wizardSingleEditField && measurementLimits[wizardSingleEditField]) {
        if (!validMeasurement(wizardSingleEditField, wizardDraft[wizardSingleEditField])) return;
    } else if (!wizardSingleEditField && WIZARD_STEPS[wizardStepIdx] === "biometrics") {
        if (!["age", "height", "weight", "targetWeight"].every(key => validMeasurement(key, wizardDraft[key]))) return;
    }
    haptic("light");
    if (wizardSingleEditField || wizardStepIdx >= WIZARD_STEPS.length - 1) {
        finishOnboardingWizard();
        return;
    }
    wizardStepIdx++;
    renderWizardStep();
}

export async function finishOnboardingWizard() {
    const wasExistingUser = Boolean(appState.user);
    const isSingle = Boolean(wizardSingleEditField);

    const submit = document.querySelector("#wizard-card-container .nx-cta-pill");
    if (submit?.disabled) return;
    if (!wasExistingUser) {
        const status = document.getElementById("wizard-consent-status");
        if (!document.getElementById("wizard-agreement")?.checked || !document.getElementById("wizard-consent")?.checked) {
            if (status) status.textContent = "Для создания профиля нужны обе отметки.";
            return;
        }
        if (submit) submit.disabled = true;
        try {
            await recordOnboardingConsents();
        } catch (error) {
            status.textContent = error.message;
            if (submit) submit.disabled = false;
            return;
        }
    }
    if (submit) submit.disabled = true;

    const cleanUser = {
        ...(appState.user || {}),
        isVegan: Boolean(appState.user?.isVegan),
        gender: wizardDraft.gender || "male",
        age: Math.max(14, Math.min(95, Number(wizardDraft.age) || 20)),
        height: Math.max(120, Math.min(230, Number(wizardDraft.height) || 178)),
        weight: Math.max(35, Math.min(240, Number(wizardDraft.weight) || 70)),
        targetWeight: (wizardDraft.targetWeight && Number(wizardDraft.targetWeight) >= 35 && Number(wizardDraft.targetWeight) <= 240) ? Number(Number(wizardDraft.targetWeight).toFixed(1)) : null,
        activityScore: Number(wizardDraft.activityScore) || 5,
        activityLevel: activityScoreToPal(Number(wizardDraft.activityScore) || 5),
        sportTypes: (Array.isArray(wizardDraft.sportTypes) && wizardDraft.sportTypes.length) ? wizardDraft.sportTypes.slice() : [wizardDraft.sportType || "none"],
        sportType: (Array.isArray(wizardDraft.sportTypes) && wizardDraft.sportTypes[0]) || wizardDraft.sportType || "none",
        goal: wizardDraft.goal || "healthy",
        mealsCount: Number(wizardDraft.mealsCount) || 4,
        appetiteLevel: Number(wizardDraft.appetiteLevel) || 3,
        preferencesText: (wizardDraft.preferencesText || "").trim(),
        cuisineStyle: wizardDraft.cuisineStyle || "balanced",
        planModes: Array.isArray(wizardDraft.planModes) ? wizardDraft.planModes.slice() : (wizardDraft.planMode ? [wizardDraft.planMode] : []),
        planMode: (Array.isArray(wizardDraft.planModes) && wizardDraft.planModes[0]) || wizardDraft.planMode || null,
        trainingDays: wizardDraft.trainingDays || null,
        bodyFatPct: Number(wizardDraft.bodyFatPct) || null,
        leanBodyMass: Number(wizardDraft.leanBodyMass) || null,
        waistCm: Number(wizardDraft.waistCm) || null
    };

    const applyWizardResult = async () => {
        const validationError = getPlanExclusionError(cleanUser.preferencesText);
        if (validationError) throw new Error(validationError);
        const goalChanged = appState.user?.goal !== cleanUser.goal;
        const freshIdeal = calculateTargets(cleanUser);
        const next = { user: cleanUser, targets: appState.targets, activeTargets: appState.activeTargets };

        if (!wasExistingUser) {
            next.startedAt = getTodayStr();
            next.weekStartDate = getWeekStartDateStr();
            next.activeTargets = null;
            next.checkIns = [{ date: next.startedAt, weight: cleanUser.weight, waist: cleanUser.waistCm, bf: cleanUser.bodyFatPct }];
            applySmoothTargetTransition(freshIdeal, "Новый профиль", next);
        } else {
            const adjusted = scaleTargetsToKcal(freshIdeal, freshIdeal.dailyKcal + (appState.adaptiveOffsetKcal || 0));
            applySmoothTargetTransition(adjusted, "Настройки изменены после правки профиля", next);
        }
        await runWeeklyPlanWithLoader("Собираю рацион на 7 дней:", next, store.variationSeed + (wasExistingUser && !isSingle ? 1 : 0));

        document.getElementById("onboarding-view").classList.add("hidden");
        document.getElementById("main-view").classList.remove("hidden");
        document.getElementById("bottom-nav").classList.remove("hidden");

        saveState();
        renderApp();
        switchTab(isSingle ? "profile" : "home");
        if (wasExistingUser && goalChanged) showNikoReaction("set-goal");
        if (isSingle) showToast("Параметр обновлён");
        if (isFamilyActive()) {
            scheduleFamilyProfileSync(false);
        } else if (familyStore.pendingInviteCode) {
            setTimeout(() => showPendingFamilyInvitePrompt(), 350);
        } else if (!isSingle) {
            setTimeout(() => startNikoOnboardingTour(false, !wasExistingUser), 420);
        }
        NutriXPerf.notify("success");
    };

    try {
        await applyWizardResult();
    } catch (error) {
        const status = document.getElementById("wizard-consent-status");
        if (status && !wasExistingUser) status.textContent = error.message;
        else showToast(error.message || "Не удалось сохранить профиль.");
    } finally {
        if (submit) submit.disabled = false;
    }
}

/* =========================================================================
   НАВИГАЦИЯ И ОБЩИЙ РЕНДЕР
   ========================================================================= */
let currentTab = "home";
let currentNutritionSubtab = "diary";
let activeProgressMode = "week";
let activeCatalogFilter = "all";
let catalogSearchQuery = "";
let previousTabBeforeDetail = "nutrition";
let pendingCatalogRecipeId = null;

export function closeModal(id) {
    const modal = document.getElementById(id);
    modal?.close?.();
    modal?.classList.add("hidden");
    haptic("light");
}

let _tgBackBound = false;
function handleTelegramBackButton() {
    const editor = document.getElementById("nx-meal-editor");
    if (editor?.open) editor.close();
    else if (document.getElementById("water-modal")?.open) {
        closeModal("water-modal");
    } else if (store.activeDetailMealId) {
        const sheet = document.querySelector("#edit-meal-modal:not(.hidden), #substitution-modal:not(.hidden)");
        if (sheet) closeModal(sheet.id);
        else closeMealDetail();
    }
}

export function syncTelegramBackButton(show) {
    const bb = tg?.BackButton;
    if (!bb) return;
    try {
        if (show) {
            if (!_tgBackBound) {
                bb.onClick(handleTelegramBackButton);
                _tgBackBound = true;
            }
            bb.show();
        } else {
            bb.hide();
            if (_tgBackBound) {
                bb.offClick?.(handleTelegramBackButton);
                _tgBackBound = false;
            }
        }
    } catch (e) {}
}

export function switchTab(tabName, nutritionSubtab = currentNutritionSubtab) {
    clearNikoReaction();
    currentTab = tabName;
    syncTelegramBackButton(false);
    ["home", "nutrition", "meal-settings", "progress", "profile"].forEach(t => {
        document.getElementById(`tab-${t}`)?.classList.toggle("hidden", t !== tabName);
        const nav = document.getElementById(`nav-${t}`);
        nav?.classList.toggle("active", t === tabName);
        if (t === tabName) nav?.setAttribute("aria-current", "page");
        else nav?.removeAttribute("aria-current");
    });
    document.getElementById("tab-meal-detail")?.classList.add("hidden");

    if (tabName === "home") renderHomeOverview();
    else if (tabName === "meal-settings") syncMenuSettingsSheetState();
    else if (tabName === "nutrition") renderNutritionSubtab(nutritionSubtab);
    else if (tabName === "progress") renderProgressTab();
    else if (tabName === "profile") renderProfileTab();

    syncFamilyGroceryLivePolling();
    window.scrollTo(0, 0);
    NutriXMotion.enterScreen(document.getElementById(`tab-${tabName}`));
    hapticSelect();
}

function renderNutritionSubtab(sub) {
    currentNutritionSubtab = sub;
    ["diary", "groceries", "recipes"].forEach(s => {
        document.getElementById(`subtab-${s}`)?.classList.toggle("hidden", s !== sub);
        const button = document.getElementById(`nut-sub-${s}`);
        button.classList.toggle("active", s === sub);
        button.setAttribute("aria-pressed", String(s === sub));
    });
    if (sub === "diary") renderNutritionDiary();
    else if (sub === "groceries") {
        rebuildGroceryList();
        renderGroceriesList();
    }
    else renderRecipesCatalog();
}

export function switchNutritionSubtab(sub) {
    clearNikoReaction();
    renderNutritionSubtab(sub);
    syncFamilyGroceryLivePolling();
    hapticSelect();
}

function syncFamilyGroceryLivePolling() {
    const activeFamilyGroceries = currentTab === "nutrition"
        && currentNutritionSubtab === "groceries"
        && store.groceryScope === "family"
        && isFamilyActive();
    if (activeFamilyGroceries) startFamilyGroceryPolling();
    else stopFamilyGroceryPolling();
}

export function renderApp() {
    if (!appState.user) return;
    syncSelectedDayMeals();
    renderHomeOverview();
    renderNutritionDiary();
    renderGroceriesList();
    renderProgressTab();
    renderProfileTab();
    if (currentTab === "meal-settings") syncMenuSettingsSheetState(false);
}

/* =========================================================================
   КАРТОЧКИ ПРИЁМОВ ПИЩИ, ЗАКРЕПЛЕНИЕ И СВАЙПЫ
   ========================================================================= */
function getMealSlotVisual(meal) {
    if (meal.isOffPlan) {
        return {
            cls: "offplan", time: "Вне плана",
            svg: renderIcon("bolt", { size: 19, active: true })
        };
    }
    const k = meal.slotKey || "";
    if (k === "breakfast" || /завтрак/i.test(meal.name)) {
        return {
            cls: "breakfast", time: "Утро",
            svg: renderIcon("sunrise", { size: 19, active: Boolean(meal.eaten) })
        };
    }
    if (k === "lunch" || /обед/i.test(meal.name)) {
        return {
            cls: "lunch", time: "День",
            svg: renderIcon("sun", { size: 19, active: Boolean(meal.eaten) })
        };
    }
    if (k === "dinner" || /ужин/i.test(meal.name)) {
        return {
            cls: "dinner", time: "Вечер",
            svg: renderIcon("moon", { size: 19, active: Boolean(meal.eaten) })
        };
    }
    return {
        cls: "snack", time: meal.isExtra ? "Доп. приём" : "Полдник",
        svg: renderIcon("leaf", { size: 19, active: Boolean(meal.eaten) })
    };
}

export function createMealRowElement(meal, isHomePreview = false) {
    const shell = document.createElement("div");
    shell.className = "nx-swipe-shell";
    const vis = getMealSlotVisual(meal);
    const dayIdx = isHomePreview ? getTodayDayIndex() : store.selectedDayIndex;
    const pinned = isPinnedMeal(meal);
    const mpInfo = getMealPrepPairInfo(dayIdx, meal);
    const canDelete = Boolean(meal.isExtra || meal.isOffPlan);

    let familyBadgeHtml = "";
    if (!meal.isOffPlan && !meal.isExtra && isSlotSharedInFamily(meal.slotKey)) {
        const dStr = getDateStrForWeekDay(dayIdx, appState.weekStartDate);
        if (isMeEatingOut(dStr, meal.slotKey)) {
            familyBadgeHtml = `<span class="family-out-badge">${renderIcon("logOut", { size: 12 })}<span>Ем вне дома</span></span>`;
        } else {
            const activeP = getActiveParticipantsForSlot(dStr, meal.slotKey);
            const sharedInfo = getSharedMealInfo(dayIdx, meal.slotKey);
            const cookSuffix = sharedInfo?.cookName ? ` · готовит ${escapeHtml(sharedInfo.cookName)}` : "";
            const label = activeP.length >= 2 ? `Семья ×${activeP.length}${cookSuffix}` : `Общий слот${cookSuffix}`;
            familyBadgeHtml = `<span class="family-shared-badge">${renderIcon("users", { size: 12, active: true })}<span>${label}</span></span>`;
        }
    }

    const badgesHtml = (pinned || mpInfo || familyBadgeHtml) ? `
        <div class="mc-badges-row">
            ${familyBadgeHtml}
            ${pinned ? `<span class="pin-badge">${renderIcon("pin", { size: 12, active: true })}<span>Закреплено на неделю</span></span>` : ""}
            ${mpInfo ? `<span class="mealprep-badge">${renderIcon("layers", { size: 12, active: true })}<span>На 2 дня (${escapeHtml(mpInfo.label)})</span></span>` : ""}
        </div>` : "";

    const slotMeta = vis.time && vis.time.toLowerCase() !== String(meal.name || "").toLowerCase()
        ? `${escapeHtml(meal.name)} · ${escapeHtml(vis.time)}`
        : escapeHtml(meal.name);

    const card = document.createElement("div");
    card.className = "nx-meal-card-lg" + (meal.eaten ? " eaten" : "");
    card.innerHTML = `
        <div class="mc-top">
            <div class="meal-slot-icon ${vis.cls}">${vis.svg}</div>
            <div class="mc-header-info">
                <div class="mc-slot-line">
                    <span class="mc-slot-label">${slotMeta}</span>
                    <span class="mc-kcal-pill">${Number(meal.kcal) || 0} ккал</span>
                </div>
                <div class="mc-dish-title">${escapeHtml(meal.dishTitle || meal.name)}</div>
            </div>
        </div>
        ${badgesHtml}
        <div class="mc-macros-row">
            <div class="mc-macro-pills">
                <span class="mc-mpill p"><b>Б</b> ${Number(meal.protein) || 0} г</span>
                <span class="mc-mpill f"><b>Ж</b> ${Number(meal.fat) || 0} г</span>
                <span class="mc-mpill c"><b>У</b> ${Number(meal.carbs) || 0} г</span>
            </div>
            <div class="mc-meta-right">${meal.cookedWeightG ? `${Number(meal.cookedWeightG)} г · ` : ""}${escapeHtml(meal.prepTime || "15 мин")}</div>
        </div>
        <div class="mc-actions-bar">
            <button type="button" class="mc-eat-toggle ${meal.eaten ? "active-eat" : ""}" data-act="eat">
                <span class="mc-eat-check-dot">${meal.eaten ? renderIcon("check", { size: 11, strokeWidth: 2.4 }) : ""}</span>
                <span>${meal.eaten ? "Съедено" : "Отметить"}</span>
            </button>
            <div class="mc-icon-actions">
                <button type="button" class="mc-icon-btn" data-act="swap" title="Подобрать другое блюдо" aria-label="Подобрать другое блюдо">${renderIcon("refresh", { size: 16 })}</button>
                ${isHomePreview ? "" : (canDelete
                    ? `<button type="button" class="mc-icon-btn" data-act="edit" title="Изменить" aria-label="Изменить">${renderIcon("edit", { size: 16 })}</button>
                       <button type="button" class="mc-icon-btn danger-act" data-act="delete" title="Удалить приём пищи" aria-label="Удалить">${renderIcon("trash", { size: 16 })}</button>`
                    : `<button type="button" class="mc-icon-btn ${pinned ? "active-pin" : ""}" data-act="pin" title="${pinned ? "Открепить" : "Закрепить на всю неделю"}" aria-label="${pinned ? "Открепить" : "Закрепить"}">${renderIcon("pin", { size: 16, active: pinned })}</button>`)}
                <button type="button" class="mc-icon-btn" data-act="detail" title="Открыть рецепт" aria-label="Открыть рецепт">${renderIcon("chevronRight", { size: 17 })}</button>
            </div>
        </div>
    `;

    card.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-act]");
        if (btn) {
            e.stopPropagation();
            if (isHomePreview) {
                store.selectedDayIndex = getTodayDayIndex();
                syncSelectedDayMeals();
            }
            const act = btn.dataset.act;
            if (act === "eat") {
                const animateMark = isHomePreview && !meal.eaten;
                const restoreFocus = isHomePreview && btn.matches(":focus-visible");
                toggleMealEaten(meal.id);
                if (animateMark || restoreFocus) {
                    const preview = document.getElementById("home-meals-preview");
                    const nextButton = preview?.querySelector(".mc-eat-toggle, .nx-cta-pill");
                    if (restoreFocus) nextButton?.focus({ preventScroll: true });
                    if (animateMark && NutriXMotion.allowsMotion()) {
                        preview?.firstElementChild?.animate?.(
                            [{ opacity: 0.68, transform: "translateY(4px)" }, { opacity: 1, transform: "translateY(0)" }],
                            { duration: 180, easing: "ease-out" }
                        );
                        document.getElementById("home-next-count")?.animate?.(
                            [{ transform: "scale(1)" }, { transform: "scale(1.06)", color: "var(--nx-mint)" }, { transform: "scale(1)" }],
                            { duration: 230, easing: "ease-out" }
                        );
                    }
                }
            }
            else if (act === "swap") swapSingleMeal(meal.id);
            else if (act === "pin") togglePinMealForWeek(meal.id);
            else if (act === "delete") deleteExtraMeal(meal.id);
            else if (act === "edit") openEditMealModal(meal.id);
            else openMealDetail(meal.id);
            return;
        }
        if (isHomePreview) store.selectedDayIndex = getTodayDayIndex();
        syncSelectedDayMeals();
        openMealDetail(meal.id);
    });

    if (!isHomePreview) {
        const bg = document.createElement("div");
        bg.className = "nx-swipe-bg";
        bg.innerHTML = `<span class="nx-swipe-left-hint">${renderIcon("check", { size: 15, strokeWidth: 2 })}<span>${meal.eaten ? "Снять" : "Съедено"}</span></span><span class="nx-swipe-right-hint">${renderIcon("refresh", { size: 15 })}<span>Заменить</span></span>`;
        shell.appendChild(bg);
        NutriXMotion.attachSwipe(card, meal.id);
    }

    shell.appendChild(card);
    return shell;
}

function saveDiaryDay(dayIdx = store.selectedDayIndex) {
    if (dayIdx !== getTodayDayIndex()) {
        syncDateLogForDay(dayIdx);
        recordDaySnapshot(dayIdx, getDateStrForWeekDay(dayIdx, appState.weekStartDate));
    }
    saveState();
}

export function deleteExtraMeal(mealId) {
    syncSelectedDayMeals();
    const dayObj = appState.weekPlan?.[store.selectedDayIndex];
    if (!dayObj) return;
    const before = dayObj.meals.length;
    dayObj.meals = dayObj.meals.filter(m => m.id !== mealId);
    if (dayObj.meals.length === before) return;
    syncSelectedDayMeals();
    rebuildGroceryList();
    saveDiaryDay();
    renderApp();
    showToast("Приём пищи удалён");
    haptic("light");
}

function maybeNotifyFamilyMilestones(justCompletedWholeDay = false) {
    if (!isFamilyActive()) return;
    const todayMeals = appState.weekPlan?.[getTodayDayIndex()]?.meals || [];
    const allDoneToday = todayMeals.length > 0 && todayMeals.every(m => m.eaten);
    scheduleFamilyProfileSync(allDoneToday);

    const s = Number(appState.streakDays) || 0;
    if ([3, 7, 14, 30, 60, 100].includes(s)) {
        notifyFamilyAchievementApi("streak", { days: s });
    } else if (justCompletedWholeDay && allDoneToday) {
        notifyFamilyAchievementApi("day_done");
    }
}

const heldPlanMessage = "Часть сохранённого меню не соответствует текущим ограничениям. Пересобери его в настройках.";

export function toggleMealEaten(mealId) {
    syncSelectedDayMeals();
    const meal = appState.meals.find(m => m.id === mealId);
    if (!meal) return;
    if (isHeldPlanMeal(meal)) { showToast(heldPlanMessage); return; }
    const firstMeal = !meal.eaten && recordFirstMeal();
    clearNikoReaction();
    meal.eaten = !meal.eaten;
    rebuildGroceryList();
    saveDiaryDay();
    maybeNotifyFamilyMilestones(false);
    renderHomeOverview();
    renderNutritionDiary();
    renderGroceriesList();
    if (store.activeDetailMealId === mealId) openMealDetail(mealId);
    if (meal.eaten) pulseHeroRing();
    if (firstMeal) showNikoReaction("first-meal");
    haptic("medium");
}

export function pulseHeroRing() {
    if (currentTab !== "home" || !NutriXMotion.allowsMotion()) return;
    document.querySelector("#home-ring-wrap .nx-ring-center")?.animate?.(
        [{ transform: "scale(.92)" }, { transform: "scale(1)" }],
        { duration: 190, easing: "ease-out" }
    );
}

export function toggleHeroRingView() {
    store.heroRingMode = store.heroRingMode === "pct" ? "rem" : "pct";
    pulseHeroRing();
    renderHomeOverview();
    haptic("light");
}

export function swapSingleMeal(mealId) {
    const exclusionError = getPlanExclusionError(appState.user?.preferencesText);
    if (exclusionError) { showToast(exclusionError); return; }
    syncSelectedDayMeals();
    const idx = appState.meals.findIndex(m => m.id === mealId);
    if (idx === -1) return;
    const cur = appState.meals[idx];
    if (cur.prepared) { showToast("Сначала отмените приготовление в карточке блюда."); return; }
    if (cur.eaten) { showToast("Сначала снимите отметку о приёме пищи, чтобы заменить блюдо."); return; }
    const keepsWeeklyPin = Boolean(!cur.isExtra && !cur.isOffPlan && appState.pinnedSlots?.[cur.name]);
    const apply = () => swapChosenMeal(cur, idx, keepsWeeklyPin);
    if (keepsWeeklyPin) return afterConfirmation("Заменить блюдо только на выбранную дату? Закрепление для остальных дней сохранится.", "Заменить", apply);
    apply();
}

function swapChosenMeal(cur, idx, keepsWeeklyPin) {
    const mealId = cur.id;
    const usedIds = new Set();
    (appState.weekPlan || []).forEach(d => (d.meals || []).forEach(m => { if (m.recipeId) usedIds.add(m.recipeId); }));

    const swapped = replaceMealWithDifferentDish(store.selectedDayIndex, cur.id, usedIds);
    if (swapped === null) { showToast("Нет подходящей замены. Измените ограничения и попробуйте снова."); return; }
    const replaced = appState.meals[idx];
    if (!swapped || !replaced || replaced.recipeId === cur.recipeId) {
        showToast("Не удалось заменить блюдо. Попробуйте выбрать рецепт вручную.");
        return;
    }

    rebuildGroceryList();
    saveState();
    if (!replaced.isCustom && isSlotSharedInFamily(replaced.slotKey)) {
        syncSharedMealToFamily(store.selectedDayIndex, replaced.slotKey, replaced.recipeId, replaced.dishTitle, { silent: true });
    }
    scheduleFamilyProfileSync(false);
    renderHomeOverview();
    renderNutritionDiary();
    if (store.activeDetailMealId === mealId) openMealDetail(mealId);
    showToast(keepsWeeklyPin ? `Только на выбранную дату: ${replaced.dishTitle}` : `Заменено: ${replaced.dishTitle}`);
    haptic("medium");
}

function isPinnedMeal(meal) {
    if (meal.isOffPlan || meal.isExtra) return false;
    const pin = appState.pinnedSlots?.[meal.name];
    if (!pin) return false;
    return pin.isCustom
        ? meal.isCustom && pin.dishTitle === meal.dishTitle
        : pin.recipeId === meal.recipeId;
}

export function togglePinMealForWeek(mealId) {
    syncSelectedDayMeals();
    const meal = appState.meals.find(m => m.id === mealId);
    if (!meal || meal.isOffPlan) return;

    if (!appState.pinnedSlots) appState.pinnedSlots = {};
    const slotName = meal.name;

    if (isPinnedMeal(meal)) {
        delete appState.pinnedSlots[slotName];
        (appState.weekPlan || []).forEach(dayObj => {
            (dayObj.meals || []).forEach(m => {
                if (m.name === slotName) m.isPinned = false;
            });
        });
        saveState();
        renderApp();
        if (store.activeDetailMealId === mealId) openMealDetail(mealId);
        showToast(`Закрепление снято со слота «${slotName}»`);
        haptic("light");
        return;
    }

    const pinSpec = meal.isCustom
        ? {
            isCustom: true,
            dishTitle: meal.dishTitle,
            kcal: meal.kcal,
            protein: meal.protein,
            fat: meal.fat,
            carbs: meal.carbs,
            homeRecipe: meal.homeRecipe,
            weight: meal.cookedWeightG || meal.rawWeightG || 250
        }
        : { isCustom: false, recipeId: meal.recipeId };

    appState.pinnedSlots[slotName] = pinSpec;

    const dist = getMealDistribution(Number(appState.user?.mealsCount) || 4);
    (appState.weekPlan || []).forEach((dayObj, dIdx) => {
        const { goal } = getDayNutritionStats(dIdx);
        const slotIdx = (dayObj.meals || []).findIndex(m => !m.isOffPlan && m.name === slotName);
        if (slotIdx === -1) return;
        const targetMeal = dayObj.meals[slotIdx];
        if (targetMeal.eaten || targetMeal.prepared) {
            targetMeal.isPinned = isPinnedMeal(targetMeal);
            return;
        }
        const slotShare = dist[slotIdx]?.share || 0.25;
        const slotKcal = targetMeal.kcal || Math.max(150, Math.round(goal.kcal * slotShare));
        const built = buildPinnedMealForSlot(pinSpec, slotName, targetMeal.slotKey || dist[slotIdx]?.slot || "lunch", targetMeal.id, slotKcal);
        if (built) {
            dayObj.meals[slotIdx] = built;
            rebalanceEditedDay(dIdx);
        }
    });

    syncSelectedDayMeals();
    rebuildGroceryList();
    saveState();
    renderApp();
    if (store.activeDetailMealId === mealId) openMealDetail(mealId);
    showToast(`«${meal.dishTitle.slice(0, 30)}» закреплено на всю неделю`);
    haptic("medium");
}

/* =========================================================================
   ВКЛАДКА «ГЛАВНАЯ»
   ========================================================================= */
function getDaysSinceLastCheckIn() {
    const last = appState.checkIns?.[appState.checkIns.length - 1]?.date || appState.startedAt || getTodayStr();
    return Math.max(0, Math.floor((new Date(getTodayStr()) - new Date(last)) / 86400000));
}

function updateHomeBanners() {
    const daysSince = getDaysSinceLastCheckIn();
    const ciBanner = document.getElementById("home-checkin-banner");
    if (ciBanner) {
        const needCheckIn = daysSince >= 7;
        ciBanner.classList.toggle("hidden", !needCheckIn);
        if (needCheckIn) {
            const needTape = daysSince >= 14;
            document.getElementById("checkin-banner-title").innerText = needTape ? "Контрольный замер (вес + талия)" : "Недельный замер веса";
            document.getElementById("checkin-banner-sub").innerText = `Прошло ${daysSince} дн. — внеси замер для точной адаптации рациона`;
        }
    }

    const ad = appState.adaptation;
    const adBanner = document.getElementById("home-adapt-banner");
    if (adBanner) {
        const showAd = Boolean(ad?.active && appState.idealTargets && appState.activeTargets);
        adBanner.classList.toggle("hidden", !showAd);
        if (showAd) {
            const cur = appState.activeTargets.dailyKcal;
            const target = appState.idealTargets.dailyKcal;
            const span = Math.max(1, Math.abs(target - ad.startKcal));
            const pct = Math.min(95, Math.max(12, Math.round((Math.abs(cur - ad.startKcal) / span) * 100)));
            const passed = Math.floor((new Date(getTodayStr()) - new Date(ad.lastStepDate)) / 86400000);
            const daysLeft = Math.max(1, (ad.intervalDays || 4) - passed);

            document.getElementById("adapt-banner-title").innerText = ad.reason || "Плавная адаптация";
            document.getElementById("adapt-banner-nums").innerText = `${cur} → ${target} ккал`;
            document.getElementById("adapt-banner-bar").style.width = `${pct}%`;
            document.getElementById("adapt-banner-desc").innerText = `Следующий шаг (${cur < target ? "+" : "−"}${ad.stepKcal} ккал) через ${daysLeft} дн.`;
        }
    }
}

function updateCompleteDayButton() {
    const btn = document.getElementById("home-complete-day-btn");
    if (!btn) return;
    const todayMeals = appState.weekPlan?.[getTodayDayIndex()]?.meals || [];
    const doneCount = todayMeals.filter(m => m.eaten).length;
    const allDone = todayMeals.length > 0 && doneCount === todayMeals.length;

    btn.classList.toggle("done", allDone);
    document.getElementById("home-complete-day-label").innerText =
        allDone ? "Все блюда отмечены (снять отметки)" : "Отметить все блюда";
    document.getElementById("home-complete-day-meta").innerText = `${doneCount} / ${todayMeals.length}`;
}

export function toggleCompleteWholeDay(dayIdx) {
    const dayObj = appState.weekPlan?.[dayIdx];
    if (!dayObj?.meals?.length) return;
    if (dayObj.meals.some(isHeldPlanMeal)) { showToast(heldPlanMessage); return; }
    const allDone = dayObj.meals.every(m => m.eaten);
    clearNikoReaction();
    if (!allDone) recordFirstMeal();
    dayObj.meals.forEach(m => { m.eaten = !allDone; });
    rebuildGroceryList();
    saveDiaryDay(dayIdx);
    maybeNotifyFamilyMilestones(!allDone);
    renderApp();
    showToast(allDone ? "Отметки о блюдах сняты" : "Все блюда отмечены как съеденные");
    NutriXPerf.notify("success");
    if (!allDone && dayIdx === getTodayDayIndex()) {
        setTimeout(() => showNikoMoment("day_done"), 260);
    }
}

function formatPlanTargetSummary({ planned, goal }, meals) {
    if (!meals?.some(meal => !meal.isOffPlan && !meal.isExtra)) return "Меню на этот день ещё не составлено.";
    const units = { kcal: "ккал", protein: "г белка", fat: "г жиров", carbs: "г углеводов" };
    const differences = Object.entries(units).filter(([key]) => planned[key] !== goal[key])
        .map(([key, unit]) => {
            const delta = planned[key] - goal[key];
            return `${delta > 0 ? "+" : ""}${delta} ${unit}`;
        });
    const kcal = planned.kcal.toLocaleString("ru-RU");
    const menu = `В меню ${kcal} ккал · Б ${planned.protein} / Ж ${planned.fat} / У ${planned.carbs} г.`;
    return menu + (differences.length ? " Разница с целью "+differences.join(", ")+"." : " Совпадает с целью дня.");
}

export function renderHomeOverview() {
    if (!appState.user) return;
    const todayIdx = getTodayDayIndex();
    const stats = getDayNutritionStats(todayIdx);

    const firstName = tg?.initDataUnsafe?.user?.first_name?.trim();
    const greeting = document.getElementById("home-greeting");
    greeting.textContent = firstName ? `Привет, ${firstName}!` : "";
    greeting.classList.toggle("hidden", !firstName);

    const dateStr = new Date().toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long" });
    document.getElementById("home-date-label").innerText = dateStr;
    renderHomeStreakTreeCard();

    const dayMeta = DAY_TYPE_META[stats.dayType] || DAY_TYPE_META.rest;
    const dayTitleEl = document.getElementById("home-day-type-title");
    if (dayTitleEl) {
        dayTitleEl.innerHTML = stats.dayType !== "rest"
            ? `<span>Баланс ·</span>${renderIcon(dayMeta.iconKey, { size: 15, active: true })}<span>${escapeHtml(dayMeta.label)}</span>`
            : "Баланс калорий";
    }

    const ringArc = document.getElementById("home-ring-arc");
    const ringSub = document.querySelector(".nx-ring-sub");
    const pctLabel = document.getElementById("home-goal-pct");
    const remEl = document.getElementById("home-kcal-rem");
    const setMetric = (el, value, suffix = "") => {
        if (!el) return;
        el.dataset.val = String(value);
        el.innerText = Number(value).toLocaleString("ru-RU") + suffix;
    };

    if (stats.isOver) {
        const overRatio = stats.overKcal / Math.max(1, stats.goal.kcal);
        const overColor = overRatio > 0.15 ? "var(--nx-danger)" : "var(--nx-warning)";
        ringArc.style.stroke = overColor;
        ringArc.style.strokeDashoffset = "0";
        if (ringSub) {
            ringSub.innerText = "ккал сверх цели";
            ringSub.style.color = overColor;
        }
        if (pctLabel) {
            pctLabel.innerText = `+${stats.overKcal} ккал (${stats.rawPctKcal.toLocaleString("ru-RU")}%)`;
            pctLabel.style.color = overColor;
        }
        if (remEl) {
            remEl.dataset.val = String(stats.overKcal);
            remEl.innerText = `+${stats.overKcal.toLocaleString("ru-RU")}`;
        }
    } else {
        ringArc.style.stroke = "var(--nx-mint)";
        ringArc.style.strokeDashoffset = (515.22 * (1 - stats.pctKcal / 100)).toFixed(2);
        const ringMode = store.heroRingMode || "rem";
        if (ringMode === "pct") {
            if (ringSub) {
                ringSub.innerText = "выполнено сегодня";
                ringSub.style.color = "var(--nx-mint)";
            }
            if (remEl) {
                setMetric(remEl, stats.pctKcal, "%");
            }
        } else {
            if (ringSub) {
                ringSub.innerText = "ккал осталось";
                ringSub.style.color = "var(--nx-text-muted)";
            }
            setMetric(remEl, stats.remainingKcal);
        }
        if (pctLabel) {
            pctLabel.innerText = `${stats.pctKcal.toLocaleString("ru-RU")}% от цели`;
            pctLabel.style.color = stats.pctKcal >= 85 ? "var(--nx-mint)" : "var(--nx-text-muted)";
        }
    }

    setMetric(document.getElementById("home-kcal-eaten"), stats.eaten.kcal);
    document.getElementById("home-kcal-goal").innerText = stats.goal.kcal.toLocaleString("ru-RU");

    const setMacro = (key, cur, goal) => {
        document.getElementById(`home-${key}-val`).innerText = `${cur} г`;
        document.getElementById(`home-${key}-of`).innerText = `из ${goal} г`;
        document.getElementById(`home-${key}-bar`).style.width = `${Math.min(100, (cur / Math.max(1, goal)) * 100)}%`;
    };
    setMacro("p", stats.eaten.protein, stats.goal.protein);
    setMacro("f", stats.eaten.fat, stats.goal.fat);
    setMacro("c", stats.eaten.carbs, stats.goal.carbs);

    updateHomeBanners();
    updateCompleteDayButton();

    const scheduled = appState.weekPlan?.[todayIdx]?.meals || [];
    const todayMeals = scheduled.filter(meal => !isHeldPlanMeal(meal));
    const held = scheduled.length !== todayMeals.length;
    const nextMeal = todayMeals.find(m => !m.eaten);
    updateHomeNiko(todayMeals.length > 0 && !nextMeal);
    const nextTitle = document.getElementById("home-next-title");
    nextTitle.textContent = held ? "Проверь меню по ограничениям" : nextMeal ? "Ближайший приём пищи" : todayMeals.length ? "Дневник за сегодня заполнен" : "Меню на сегодня";
    document.getElementById("home-next-count").textContent = todayMeals.length
        ? `Отмечено ${todayMeals.filter(m => m.eaten).length} из ${todayMeals.length}` : "";
    const previewBox = document.getElementById("home-meals-preview");
    previewBox.innerHTML = "";
    if (nextMeal) previewBox.appendChild(createMealRowElement(nextMeal, true));
    else {
        const link = document.createElement("button");
        link.type = "button";
        link.className = "nx-cta-pill";
        link.textContent = "Открыть меню";
        link.addEventListener("click", () => {
            switchTab("nutrition", "diary");
            selectDay(todayIdx);
        });
        previewBox.appendChild(link);
    }

    const goalMl = computeDailyWaterGoalMl();
    const curL = Number(appState.waterLog?.[getTodayStr()] || 0);
    const waterPct = Math.min(100, Math.round(((curL * 1000) / Math.max(1, goalMl)) * 100));
    document.getElementById("home-water-cur").innerText = curL.toFixed(2);
    document.getElementById("home-water-goal").innerText = `/ ${(goalMl / 1000).toFixed(1)} л`;
    document.getElementById("home-water-bg").style.setProperty("--water-pct", `${waterPct}%`);
    document.getElementById("home-water-meter").style.width = `${waterPct}%`;

    const actScore = appState.user.activityScore ?? palToActivityScore(appState.user.activityLevel);
    const tier = ACTIVITY_LEVEL_TIERS[Math.round(actScore)] || ACTIVITY_LEVEL_TIERS[5];
    document.getElementById("home-act-score").innerText = Number.isInteger(actScore) ? String(actScore) : actScore.toFixed(1);
    document.getElementById("home-act-meter").style.width = `${Math.max(0, Math.min(100, actScore * 10))}%`;
    document.getElementById("home-act-pal").innerText = `PAL ×${Number(appState.user.activityLevel || 1.5).toFixed(2)} · ${tier.title.split(" ")[0]}`;
}

/* =========================================================================
   ВКЛАДКА «ПИТАНИЕ» + ШТОРКА НАСТРОЕК МЕНЮ
   ========================================================================= */
export function openMenuSettingsModal() {
    switchTab("meal-settings");
}

function syncMenuSettingsSheetState(resetForm = true) {
    if (!appState.user) return;
    if (resetForm) {
    const u = appState.user;
    const setValue = (id, value) => { const el = document.getElementById(id); if (el) el.value = value; };
    setValue("pref-favorites", parseTasteList(u.favoriteFoods).join(", "));
    setValue("pref-less", parseTasteList(u.lessPreferredFoods).join(", "));
    setValue("pref-exclusions", u.preferencesText || "");
    setValue("pref-cook-time", String(u.preferredCookMinutes || 0));
    setValue("pref-meal-count", String([3, 4, 5].includes(Number(u.mealsCount)) ? Number(u.mealsCount) : 4));
    const vegan = document.getElementById("pref-vegan");
    if (vegan) vegan.checked = Boolean(u.isVegan);
    const error = document.getElementById("meal-pref-error");
    if (error) error.textContent = "";
    }
    const curStyle = appState.user.cuisineStyle || "balanced";
    document.querySelectorAll("#cuisine-style-pills .sheet-style-btn").forEach(b => {
        b.classList.toggle("active", b.dataset.style === curStyle);
        b.setAttribute("aria-pressed", String(b.dataset.style === curStyle));
    });
    const modes = getUserPlanModes(appState.user);
    document.querySelectorAll("#plan-mode-grid .plan-mode-card").forEach(c => {
        c.classList.toggle("active", modes.includes(c.dataset.mode));
        c.setAttribute("aria-pressed", String(modes.includes(c.dataset.mode)));
    });
    document.getElementById("plan-mode-reset-btn")?.classList.toggle("hidden", modes.length === 0);
    const cntEl = document.getElementById("plan-modes-counter");
    if (cntEl) cntEl.innerText = modes.length ? `(выбрано: ${modes.length})` : "(можно несколько)";

    const overlapBadge = document.getElementById("overlap-toggle-badge");
    if (overlapBadge) overlapBadge.innerText = appState.optimizeOverlap !== false ? "ВКЛ" : "ВЫКЛ";
    const notice = document.getElementById("menu-plan-notice");
    if (notice) {
        const relaxed = (appState.weekPlan || []).filter(day => (day.mealPrepRelaxedSlots ?? day.planTarget?.mealPrepRelaxedSlots) > 0).length;
        const invalidExclusions = getPlanExclusionError(appState.user.preferencesText);
        notice.textContent = invalidExclusions ? "Уточни сохранённые исключения перед пересборкой меню."
            : relaxed && modes.includes("mealprep")
                ? "Часть блюд запланирована отдельно: общая готовка слишком сильно отклоняла рацион от целей КБЖУ." : "";
        notice.classList.toggle("hidden", !notice.textContent);
    }
}

export async function saveMealPreferences() {
    if (!appState.user) return;
    const value = id => String(document.getElementById(id)?.value || "").trim();
    const button = document.getElementById("meal-pref-save");
    const error = document.getElementById("meal-pref-error");
    if (button) button.disabled = true;
    if (error) error.textContent = "";
    const previousUser = appState.user;
    const previousWeek = appState.weekPlan;
    const count = Number(value("pref-meal-count"));
    const minutes = Number(value("pref-cook-time"));
    const next = {
        ...previousUser,
        favoriteFoods: parseTasteList(value("pref-favorites")),
        lessPreferredFoods: parseTasteList(value("pref-less")),
        preferencesText: value("pref-exclusions").slice(0, 500),
        preferredCookMinutes: [0, 15, 30, 45, 60].includes(minutes) ? minutes : 0,
        mealsCount: [3, 4, 5].includes(count) ? count : 4,
        isVegan: Boolean(document.getElementById("pref-vegan")?.checked)
    };
    const validationError = getPlanExclusionError(next.preferencesText);
    if (validationError) {
        if (error) error.textContent = validationError;
        if (button) button.disabled = false;
        return;
    }
    const conflicts = findPlanConflicts(previousWeek, appState.pinnedSlots, store.MASTER_RECIPES_DB, next);
    if (conflicts.eaten || conflicts.pinned || conflicts.unknownPins) {
        const messages = [];
        if (conflicts.eaten) messages.push(`Съеденных блюд с возможным конфликтом: ${conflicts.eaten}. Они останутся в истории.`);
        if (conflicts.pinned) messages.push(`Закреплений с возможным конфликтом: ${conflicts.pinned}. Они не будут применяться, пока противоречат настройкам; само закрепление сохранится.`);
        if (conflicts.unknownPins) messages.push(`Закреплений без доступного рецепта: ${conflicts.unknownPins}. Проверить их состав не удалось.`);
        messages.push("Текстовая проверка не гарантирует безопасность при аллергиях. Продолжить?");
        if (!await askForConfirmation(messages.join("\n\n"), "Продолжить")) {
            if (button) button.disabled = false;
            return;
        }
    }
    try {
        await runWeeklyPlanWithLoader("Пересобираю меню с учётом твоих вкусов:", { user: next });
        renderApp();
        syncMenuSettingsSheetState();
        const note = document.getElementById("meal-pref-note");
        if (note) {
            const resolved = getUnresolvedFavoriteFoods(store.MASTER_RECIPES_DB, next.favoriteFoods);
            const newMeals = appState.weekPlan.flatMap(day => (day.meals || []).filter(meal => !meal.eaten && !meal.isOffPlan && !meal.isExtra));
            const matches = newMeals.filter(meal => favoriteMatchCount(meal, next) > 0).length;
            const summary = next.favoriteFoods.length
                ? `Блюд с любимыми продуктами: ${matches} из ${newMeals.length}.` : "";
            const missing = resolved.length ? `Не нашлись в каталоге: ${resolved.join(", ")}.` : "";
            note.textContent = [summary, missing].filter(Boolean).join(" ");
            note.classList.toggle("hidden", !note.textContent);
        }
        showToast("Предпочтения сохранены, меню обновлено");
        haptic("medium");
    } catch (e) {
        if (error) error.textContent = e.message || "Не удалось обновить меню. Измените настройки и повторите.";
    } finally {
        if (button) button.disabled = false;
    }
}

function getActiveMenuBadgeHtml() {
    const modes = getUserPlanModes(appState.user);
    const style = appState.user?.cuisineStyle || "balanced";
    const modeMeta = {
        quick:    { icon: "clock",    label: "Быстро" },
        budget:   { icon: "wallet",   label: "Экономно" },
        mealprep: { icon: "layers",   label: "На 2 дня" },
        diverse:  { icon: "sparkles", label: "Разнообразие" }
    };
    if (modes.length === 1 && modeMeta[modes[0]]) {
        const m = modeMeta[modes[0]];
        return `${renderIcon(m.icon, { size: 12, active: true })}<span>${m.label}</span>`;
    }
    if (modes.length >= 2) {
        const icons = modes.slice(0, 3).map(k => renderIcon(modeMeta[k]?.icon || "sliders", { size: 11 })).join("");
        return `${icons}<span>${formatCountRu(modes.length, "режим", "режима", "режимов")}</span>`;
    }
    if (style === "simple") return `${renderIcon("bolt", { size: 12, active: true })}<span>Простые</span>`;
    if (style === "exotic") return `${renderIcon("sparkles", { size: 12, active: true })}<span>Необычные</span>`;
    return "";
}

function renderWeekStrip() {
    const container = document.getElementById("week-strip-container");
    if (!container) return;
    const todayIdx = getTodayDayIndex();
    const map = getTrainingDaysMap();
    const availTypes = getAvailableDayTypesForUser(appState.user);
    const hasSports = availTypes.length > 0;
    const now = new Date();
    const mondayOffset = now.getDay() === 0 ? -6 : 1 - now.getDay();

    container.innerHTML = WEEK_DAYS.map((d, idx) => {
        const dt = new Date(now);
        dt.setDate(now.getDate() + mondayOffset + idx);
        const tType = map[idx] || "rest";
        const meta = DAY_TYPE_META[tType] || DAY_TYPE_META.rest;
        const badge = hasSports
            ? (tType !== "rest"
                ? renderIcon(meta.iconKey, { size: 11, strokeWidth: 1.7 })
                : `<span class="nx-day-dot"></span>`)
            : "";
        return `
            <button type="button" class="nx-day-oval ${idx === todayIdx ? "today" : ""} ${idx === store.selectedDayIndex ? "active" : ""}" aria-pressed="${idx === store.selectedDayIndex}" aria-label="${d.full}, ${dt.getDate()}${idx === todayIdx ? ", сегодня" : ""}${hasSports ? ", " + meta.label : ""}" onclick="selectDay(${idx})">
                <span class="d-let">${d.short}</span>
                <span class="d-num">${dt.getDate()}</span>
                ${hasSports ? `<span class="nx-day-train-badge">${badge}</span>` : ""}
            </button>`;
    }).join("");
}

export function selectDay(dayIdx) {
    if (dayIdx === store.selectedDayIndex) return;
    const restoreFocus = document.activeElement?.matches(".nx-day-oval:focus-visible");
    store.selectedDayIndex = dayIdx;
    syncSelectedDayMeals();
    renderNutritionDiary();
    if (restoreFocus) document.querySelector(".nx-day-oval.active")?.focus({ preventScroll: true });
    hapticSelect();
}

export function openDayTypeModal() {
    const avail = getAvailableDayTypesForUser(appState.user);
    if (!avail.length) return;
    const cur = getTrainingDaysMap()[store.selectedDayIndex] || "rest";
    const dayName = WEEK_DAYS[store.selectedDayIndex]?.full || "День";
    const titleEl = document.getElementById("day-type-modal-title");
    if (titleEl) titleEl.innerText = `${dayName} · тип дня`;

    const listEl = document.getElementById("day-type-options-list");
    if (listEl) {
        listEl.innerHTML = avail.map(k => {
            const m = DAY_TYPE_META[k] || DAY_TYPE_META.rest;
            const active = cur === k;
            return `
                <div class="choice-card ${active ? "active" : ""}" onclick="setDayTrainingType('${k}'); closeModal('day-type-modal');">
                    <div>
                        <div class="choice-title">${renderIcon(m.iconKey, { size: 16, active })}<span>${escapeHtml(m.label)}</span></div>
                        <div class="choice-sub">${escapeHtml(m.toast)}</div>
                    </div>
                    <div class="choice-check">${active ? renderIcon("check", { size: 13, strokeWidth: 2.2 }) : ""}</div>
                </div>`;
        }).join("");
    }
    document.getElementById("day-type-modal")?.classList.remove("hidden");
    haptic("light");
}

export function cycleSelectedDayTrainingType() {
    const order = getAvailableDayTypesForUser(appState.user);
    if (!order.length) return;
    if (order.length >= 4) {
        openDayTypeModal();
        return;
    }
    const cur = getTrainingDaysMap()[store.selectedDayIndex] || "rest";
    const idx = order.indexOf(cur);
    const next = order[(idx + 1) % order.length];
    setDayTrainingType(next);
}

async function applyMenuChange(overrides, seed = store.variationSeed) {
    try {
        await runWeeklyPlanWithLoader("Обновляю рацион:", overrides, seed);
        syncMenuSettingsSheetState(false);
        renderApp();
        return true;
    } catch (error) {
        showToast(error.message || "Не удалось обновить меню. Попробуйте снова.");
        return false;
    }
}

export async function setDayTrainingType(type) {
    if (!appState.user) return;
    const map = { ...getTrainingDaysMap() };
    if (type === "rest") delete map[store.selectedDayIndex];
    else map[store.selectedDayIndex] = type;

    if (!await applyMenuChange({ user: { ...appState.user, trainingDays: map } })) return;

    const meta = DAY_TYPE_META[type] || DAY_TYPE_META.rest;
    showToast(meta.toast || "Тип дня обновлён");
    haptic("medium");
}

export async function setCuisineStyle(style) {
    if (!appState.user) return;
    const labels = { simple: "Простые блюда", balanced: "Сбалансированное меню", exotic: "Необычные блюда" };

    if (!await applyMenuChange({ user: { ...appState.user, cuisineStyle: style } })) return;
    showToast(`Стиль: ${labels[style]}`);
    haptic("medium");
}

export async function togglePlanMode(mode) {
    if (!appState.user) return;
    let modes = getUserPlanModes(appState.user).slice();
    let conflictMsg = "";

    if (modes.includes(mode)) {
        modes = modes.filter(m => m !== mode);
    } else {
        if (mode === "mealprep" && modes.includes("diverse")) {
            modes = modes.filter(m => m !== "diverse");
            conflictMsg = "Включён режим «На 2 дня» — «Разнообразие» снято";
        } else if (mode === "diverse" && modes.includes("mealprep")) {
            modes = modes.filter(m => m !== "mealprep");
            conflictMsg = "Включено «Разнообразие» — «На 2 дня» снято";
        }
        modes.push(mode);
    }

    const changes = { user: { ...appState.user, planModes: modes, planMode: modes[0] || null } };
    if (!await applyMenuChange(changes)) return;
    if (conflictMsg) {
        showToast(conflictMsg);
    } else if (modes.length) {
        showToast(`Активно: ${formatCountRu(modes.length, "режим", "режима", "режимов")}`);
    } else {
        showToast("Все режимы сброшены");
    }
    haptic("medium");
}

export async function clearAllPlanModes() {
    if (!appState.user) return;
    if (!await applyMenuChange({ user: { ...appState.user, planModes: [], planMode: null } })) return;
    showToast("Режимы меню сброшены");
    haptic("light");
}

export function setPlanMode(mode) {
    if (mode === null) clearAllPlanModes();
    else togglePlanMode(mode);
}

function renderFamilyDiaryBar() {
    const bar = document.getElementById("family-diary-bar");
    if (!bar) return;
    if (!isFamilyActive()) {
        bar.classList.add("hidden");
        return;
    }
    const fam = familyStore.family;
    bar.classList.remove("hidden");
    const nameEl = document.getElementById("family-diary-name");
    const subEl = document.getElementById("family-diary-sub");
    const voteBtn = document.getElementById("family-vote-trigger-btn");
    const voteLbl = document.getElementById("family-vote-btn-label");

    const cnt = fam.members?.length || 1;
    const slotsText = (fam.sharedSlots || ["dinner"]).map(k => FAMILY_SLOT_LABELS[k] || k).join(", ");
    if (nameEl) nameEl.innerText = `${fam.name} · ${cnt} уч.`;
    if (subEl) subEl.innerText = `Общее: ${slotsText || "корзина"} · Co-op ${fam.coopStreak || 0} дн.`;

    const hasOpenVote = Boolean(fam.activeVote && fam.activeVote.status === "open");
    if (voteBtn) voteBtn.classList.toggle("active-eat", hasOpenVote);
    if (voteLbl) voteLbl.innerText = hasOpenVote ? "Голосуем" : "Ужин";
}

export function renderNutritionDiary() {
    if (!appState.user) return;
    syncSelectedDayMeals();
    renderFamilyDiaryBar();
    renderWeekStrip();
    // Refresh mode badges without replacing unsaved preference fields.
    syncMenuSettingsSheetState(false);

    const chipEl = document.getElementById("nut-active-mode-chip");
    if (chipEl) {
        const chipHtml = getActiveMenuBadgeHtml();
        chipEl.innerHTML = chipHtml;
        chipEl.classList.toggle("hidden", !chipHtml);
        chipEl.onclick = openMenuSettingsModal;
    }

    const availTypes = getAvailableDayTypesForUser(appState.user);
    const dayType = getTrainingDaysMap()[store.selectedDayIndex] || "rest";
    const cycleBtn = document.getElementById("day-type-cycle-btn");
    if (cycleBtn) {
        if (!availTypes.length) {
            cycleBtn.classList.add("hidden");
        } else {
            cycleBtn.classList.remove("hidden");
            const meta = DAY_TYPE_META[dayType] || DAY_TYPE_META.rest;
            const iconHtml = dayType !== "rest" ? renderIcon(meta.iconKey, { size: 13, active: true }) : "";
            const tailIcon = renderIcon(availTypes.length >= 4 ? "chevronDown" : "refresh", { size: 12 });
            cycleBtn.innerHTML = `${iconHtml}<span>${escapeHtml(meta.label)}</span>${tailIcon}`;
            cycleBtn.classList.toggle("train", dayType !== "rest");
        }
    }

    const stats = getDayNutritionStats(store.selectedDayIndex);
    const dayName = WEEK_DAYS[store.selectedDayIndex]?.full || "День";
    const nutLeftEl = document.getElementById("nut-kcal-left");
    const nutBarEl = document.getElementById("nut-kcal-bar");

    if (stats.isOver) {
        const overColor = (stats.overKcal / Math.max(1, stats.goal.kcal)) > 0.15 ? "var(--nx-danger)" : "var(--nx-warning)";
        nutLeftEl.innerText = `+${stats.overKcal} ккал сверх цели`;
        nutLeftEl.style.color = overColor;
        nutBarEl.style.width = "100%";
        nutBarEl.style.background = overColor;
    } else {
        nutLeftEl.innerText = `${stats.remainingKcal} осталось`;
        nutLeftEl.style.color = "var(--nx-mint)";
        nutBarEl.style.width = `${stats.pctKcal}%`;
        nutBarEl.style.background = "var(--nx-protein)";
    }

    document.getElementById("nut-kcal-eaten").innerText = stats.eaten.kcal.toLocaleString("ru-RU");
    document.getElementById("nut-kcal-goal").innerText = `/ ${stats.goal.kcal.toLocaleString("ru-RU")} ккал`;
    document.getElementById("nut-p-val").innerText = `${stats.eaten.protein} / ${stats.goal.protein} г`;
    document.getElementById("nut-f-val").innerText = `${stats.eaten.fat} / ${stats.goal.fat} г`;
    document.getElementById("nut-c-val").innerText = `${stats.eaten.carbs} / ${stats.goal.carbs} г`;
    const planSummary = document.getElementById("nut-plan-summary");
    const visibleMeals = (appState.meals || []).filter(meal => !isHeldPlanMeal(meal));
    const held = visibleMeals.length !== (appState.meals || []).length;
    if (planSummary) {
        const day = appState.weekPlan?.[store.selectedDayIndex];
        const separated = (day?.mealPrepRelaxedSlots ?? day?.planTarget?.mealPrepRelaxedSlots) > 0;
        planSummary.textContent = [
            held ? heldPlanMessage : formatPlanTargetSummary(stats, visibleMeals),
            separated ? "Часть блюд готовится отдельно, чтобы лучше попасть в цели КБЖУ." : ""
        ].filter(Boolean).join(" ");
    }
    document.getElementById("meals-section-title").innerText = dayName;

    const box = document.getElementById("meals-container");
    box.innerHTML = "";
    visibleMeals.forEach(meal => box.appendChild(createMealRowElement(meal, false)));
}

export async function regenerateCurrentDay() {
    const dayIndex = store.selectedDayIndex;
    try {
        if (!await runDailyPlanWithLoader("Обновляю меню дня:", dayIndex, store.variationSeed + 1)) return;
        renderApp();
        showToast(`${WEEK_DAYS[dayIndex].full}: план обновлён`);
        haptic("medium");
    } catch (error) {
        showToast(error.message || "Не удалось обновить меню. Попробуй снова.");
    }
}

export async function regenerateFullWeek() {
    try {
        await runWeeklyPlanWithLoader("Пересобираю неделю для тебя:", {}, store.variationSeed + 1);
        renderApp();
        showToast("Недельный план обновлен");
        haptic("medium");
    } catch (error) { showToast(error.message || "Не удалось обновить меню. Попробуй снова."); }
}

/* =========================================================================
   ПАСПОРТ БЛЮДА, СЫРОЙ/ГОТОВЫЙ ВЕС, МИЛПРЕП ×2 И 1-CLICK ЗАМЕНЫ
   ========================================================================= */
export function setDetailWeightMode(mode) {
    store.detailWeightMode = ["raw", "cooked", "visual"].includes(mode) ? mode : "raw";
    document.getElementById("wm-raw-btn")?.classList.toggle("active", store.detailWeightMode === "raw");
    document.getElementById("wm-cooked-btn")?.classList.toggle("active", store.detailWeightMode === "cooked");
    document.getElementById("wm-visual-btn")?.classList.toggle("active", store.detailWeightMode === "visual");
    if (store.activeDetailMealId) {
        syncSelectedDayMeals();
        const meal = appState.meals.find(m => m.id === store.activeDetailMealId);
        if (meal) updateDetailWeightsAndIngredients(meal);
    }
    hapticSelect();
}

export function setDetailPortionMult(mult) {
    store.detailPortionMult = mult === 2 ? 2 : 1;
    document.getElementById("pm-x1-btn")?.classList.toggle("active", store.detailPortionMult === 1);
    document.getElementById("pm-x2-btn")?.classList.toggle("active", store.detailPortionMult === 2);
    if (store.activeDetailMealId) {
        syncSelectedDayMeals();
        const meal = appState.meals.find(m => m.id === store.activeDetailMealId);
        if (meal) updateDetailWeightsAndIngredients(meal);
    }
    hapticSelect();
}

export function toggleDetailStepDone(mealId, stepIdx) {
    syncSelectedDayMeals();
    const meal = appState.meals.find(m => m.id === mealId);
    if (!meal) return;
    const steps = cookingStepState(meal);
    steps[stepIdx] = !steps[stepIdx];
    renderDetailCookingSteps(meal);
    hapticSelect();
}

function getDetailCookingPortions(meal, includePair = store.detailPortionMult === 2, family = store.detailFamilyMode) {
    const dayIdx = store.selectedDayIndex;
    const pair = includePair && getMealPrepPairInfo(dayIdx, meal);
    const partner = pair && appState.weekPlan?.[pair.partnerIdx]?.meals?.find(
        m => !m.isCustom && !m.isOffPlan && m.recipeId === meal.recipeId && m.name === meal.name
    );
    const portions = [{ meal, dayIdx }];
    if (partner && sameCookingInstructions(meal, partner)) portions.push({ meal: partner, dayIdx: pair.partnerIdx });
    return portions.map(portion => {
        const split = family && isSlotSharedInFamily(portion.meal.slotKey)
            ? computeFamilyPortionSplit(portion.meal, portion.dayIdx) : null;
        return { ...portion, split, mult: split?.participants.length === 0 ? 0 : split?.canScalePot ? split.potMultiplier : 1 };
    });
}

function sameCookingInstructions(meal, partner) {
    const signature = m => JSON.stringify([
        (m.ingredients || []).map(i => JSON.stringify([i.name, i.state])).sort(),
        (m.stepsStructured || []).map(step => [step.instruction, step.duration_min, step.temperature_c])
    ]);
    return signature(meal) === signature(partner);
}

export function getDetailCookingBatch(meal) {
    const portions = getDetailCookingPortions(meal);
    const sums = new Map();
    for (const { meal: portion, mult } of portions) {
        if (!mult) continue;
        for (const ing of portion.ingredients || []) {
            const key = portions.length === 1 ? sums.size : JSON.stringify([ing.name, ing.state]);
            const row = sums.get(key) || { ...ing, rawG: 0, cookedG: 0 };
            row.rawG += Math.round(toRawStoreGrams(ing) * mult);
            row.cookedG += Math.round(toCookedPlateGrams(ing) * mult);
            sums.set(key, row);
        }
    }
    const total = key => portions.every(p => !p.mult || Number(p.meal[key]) > 0)
        ? portions.reduce((sum, p) => sum + Math.round(p.meal[key] * p.mult), 0) : null;
    return { portions, ingredients: [...sums.values()], rawW: total("rawWeightG"), cookedW: total("cookedWeightG") };
}

function renderDetailFamilyPlates(meal) {
    const box = document.getElementById("detail-family-plates-box");
    if (!box) return;
    if (!store.detailFamilyMode || !meal || !isSlotSharedInFamily(meal.slotKey)) {
        box.classList.add("hidden");
        return;
    }
    const split = computeFamilyPortionSplit(meal, store.selectedDayIndex);
    const portions = getDetailCookingPortions(meal);
    if (!portions.some(p => p.split && p.mult > 0)) {
        box.classList.add("hidden");
        return;
    }
    const totalCooked = portions.reduce((sum, p) => sum + (p.mult ? p.split?.totalCookedG ?? Number(p.meal.cookedWeightG) : 0), 0);
    const isVisual = store.detailWeightMode === "visual";
    const plates = new Map();
    for (const p of portions) {
        for (const sp of p.split?.splits || []) {
            const previous = plates.get(sp.tgId);
            plates.set(sp.tgId, { ...sp, cookedGrams: (previous?.cookedGrams || 0) + sp.cookedGrams });
        }
    }
    const rowsHtml = [...plates.values()].map(sp => {
        const g = sp.cookedGrams;
        const share = portions.length > 1 ? Math.round(100 * g / totalCooked) : sp.sharePct;
        const primary = isVisual && portions.length === 1 ? sp.visualFraction : `~${g} г готового`;
        const secondary = isVisual && portions.length === 1 ? `${share}% (~${g} г)` : `${share}% кастрюли`;
        return `
            <div class="family-plate-row">
                <div><strong>${escapeHtml(sp.firstName)}${sp.isMe ? " (ты)" : ""}</strong></div>
                <div class="family-plate-val">
                    <div>${escapeHtml(primary)}</div>
                    <div class="family-plate-sub">${escapeHtml(secondary)}</div>
                </div>
            </div>`;
    }).join("");

    const outNote = split.eatingOutMembers?.length
        ? `<div class="family-plate-sub" style="margin-top:6px;">Не едят дома: ${split.eatingOutMembers.map(m => escapeHtml(m.firstName)).join(", ")}</div>`
        : "";

    box.innerHTML = `
        <div class="family-plates-head">
            <span class="family-plates-title">${renderIcon("utensils", { size: 13, active: true })}<span>Как разложить по тарелкам</span></span>
            <span class="section-meta tabular">Кастрюля ~${totalCooked} г</span>
        </div>
        ${rowsHtml}
        ${outNote}`;
    box.classList.remove("hidden");
}

function renderDetailFamilyBar(meal) {
    const bar = document.getElementById("detail-family-bar");
    if (!bar) return;
    if (!meal || meal.isOffPlan || meal.isExtra || !isSlotSharedInFamily(meal.slotKey)) {
        store.detailFamilyMode = false;
        bar.classList.add("hidden");
        return;
    }

    bar.classList.remove("hidden");
    const split = computeFamilyPortionSplit(meal, store.selectedDayIndex);
    const dateStr = getDateStrForWeekDay(store.selectedDayIndex, appState.weekStartDate);
    const meOut = isMeEatingOut(dateStr, meal.slotKey);
    const sharedInfo = getSharedMealInfo(store.selectedDayIndex, meal.slotKey);
    const myId = Number(familyStore.family?.myTgId || getCurrentTgUserId());
    const iAmCook = Boolean(sharedInfo?.cookTgId && Number(sharedInfo.cookTgId) === myId);

    const pCount = split?.participants?.length ?? 1;
    const titleEl = document.getElementById("detail-family-title");
    const subEl = document.getElementById("detail-family-sub");
    if (titleEl) {
        titleEl.innerText = pCount >= 2
            ? `Общая кастрюля · ${formatCountRu(pCount, "порция", "порции", "порций")}`
            : pCount === 0 ? "Сегодня никто не ест дома" : "Общий слот семьи (сегодня 1 порция)";
    }
    if (subEl) {
        const cookText = sharedInfo?.cookName ? `Готовит: ${sharedInfo.cookName}` : "Переключи масштаб для всей семьи";
        subEl.innerText = meOut ? "Ты отметил(а) «Ем вне дома» — твоя порция вычтена" : cookText;
    }

    const canScale = getDetailCookingPortions(meal, true, true).some(p => p.split?.canScalePot || p.split?.participants.length === 0);
    const sw = document.getElementById("detail-family-pot-switch");
    if (sw) sw.classList.toggle("hidden", !canScale);
    if (!canScale) store.detailFamilyMode = false;

    document.getElementById("fp-self-btn")?.classList.toggle("active", !store.detailFamilyMode);
    document.getElementById("fp-family-btn")?.classList.toggle("active", Boolean(store.detailFamilyMode));

    const outBtn = document.getElementById("detail-eatout-btn");
    if (outBtn) {
        outBtn.classList.toggle("active-pin", meOut);
        outBtn.innerHTML = `${renderIcon("logOut", { size: 14 })}<span>${meOut ? "Вернуться" : "Вне дома"}</span>`;
    }

    const cookBtn = document.getElementById("detail-cook-btn");
    if (cookBtn) {
        cookBtn.classList.toggle("active-eat", iAmCook);
        cookBtn.innerHTML = `${renderIcon("utensils", { size: 14, active: iAmCook })}<span>${iAmCook ? "Я готовлю" : "Готовлю я"}</span>`;
    }
}

function cookingStepState(meal) {
    const key = meal.recipeId || meal.dishTitle;
    if (store.checkedStepsByMeal[meal.id]?.recipe !== key) {
        store.checkedStepsByMeal[meal.id] = { recipe: key };
    }
    return store.checkedStepsByMeal[meal.id];
}

function renderDetailCookingSteps(meal) {
    const stepsEl = document.getElementById("detail-steps-list");
    if (!stepsEl) return;
    const { ingredients, portions } = getDetailCookingBatch(meal);
    const cooked = store.detailWeightMode === "cooked";
    const ingredientsForSteps = ingredients.map(ing => ({
        ...ing, weight: cooked ? ing.cookedG : ing.rawG, state: cooked ? "готовый" : "сырой", yieldFactor: 1
    }));
    const steps = portions.every(p => p.mult === 0) ? [] : portions.length === 1
        ? buildDetailedCookingSteps(meal, store.detailWeightMode, portions[0].mult)
        : buildDetailedCookingSteps({ ...meal, ingredients: ingredientsForSteps }, store.detailWeightMode);
    const doneMap = cookingStepState(meal);

    if (portions.every(p => p.mult === 0)) {
        stepsEl.textContent = "На этот день готовить не нужно: вся семья ест вне дома.";
        return;
    }
    stepsEl.innerHTML = steps.length ? steps.map((st, i) => {
        const isDone = Boolean(doneMap[i]);
        const durBadge = st.duration_min
            ? `<span class="step-duration-pill">${renderIcon("clock", { size: 11 })}<span>${Number(st.duration_min)} мин</span></span>`
            : "";
        return `
        <div class="step-item ${isDone ? "done" : ""}" onclick="toggleDetailStepDone('${escapeInlineJsString(meal.id)}', ${i})">
            <div class="step-num">${isDone ? renderIcon("check", { size: 13, strokeWidth: 2.3 }) : (Number(st.step_number) || i + 1)}</div>
            <div class="nx-flex-1">
                <div class="step-stage-header">
                    <span>${escapeHtml(st.stage_name || `Шаг ${i + 1}`)}</span>
                    ${durBadge}
                </div>
                <div class="step-text">${escapeHtml(st.instruction)}</div>
            </div>
        </div>`;
    }).join("") : `<div class="hint-ref-box">${meal.isCustom ? "Этапы приготовления не указаны." : "Соедини ингредиенты согласно порциям и подавай к столу."}</div>`;
}

function updateDetailWeightsAndIngredients(meal) {
    const { rawW, cookedW, portions } = getDetailCookingBatch(meal);
    const combined = portions.filter(p => p.mult > 0).length > 1;
    const suffixParts = [];
    if (store.detailFamilyMode && isSlotSharedInFamily(meal.slotKey)) suffixParts.push("семья");
    if (combined) suffixParts.push("за 2 дня");
    const suffix = suffixParts.length ? ` (${suffixParts.join(", ")})` : "";
    document.getElementById("detail-weights").innerText = meal.nutritionProvenance?.kind === "usda"
        ? `${rawW ?? "?"} г сырого продукта; готовый вес неизвестен${suffix}`
        : `${rawW == null ? "?" : rawW} г → ${cookedW == null ? "?" : cookedW} г${suffix}`;

    const hint = document.getElementById("detail-yield-hint");
    if (hint) {
        const baseText = store.detailWeightMode === "visual"
            ? "Режим «Без весов»: ориентируйся на ложки, штуки, пачки и размер ладони (ориентир в граммах указан снизу)."
            : (store.detailWeightMode === "raw"
                ? "Показан сырой вес для взвешивания до готовки."
                : "Показан готовый вес ингредиентов на тарелке.");
        if (meal.homeRecipe) {
            hint.innerText = `Порций · ${meal.homeRecipe.count} из ${meal.homeRecipe.portions}. Выход ${cookedW} г. Вес продуктов указан до готовки.`;
        } else if (store.detailPortionMult === 2 && portions.length === 1) {
            hint.innerText = "Две порции не объединены: подходящая пара отсутствует или состав и шаги отличаются.";
        } else if (portions.some(p => p.mult === 0)) {
            hint.innerText = "Дни, когда вся семья ест вне дома, не входят в расчёт.";
        } else if (meal.nutritionProvenance?.kind === "usda") {
            hint.innerText = "Это вес сырого продукта. Готовый вес и потери при приготовлении неизвестны; масло и соусы не включены.";
        } else if (store.detailFamilyMode && isSlotSharedInFamily(meal.slotKey)) {
            hint.innerText = `${baseText} Граммовки пересчитаны на общую кастрюлю семьи — раскладка по тарелкам ниже.`;
        } else {
            hint.innerText = combined
                ? `${baseText} Показана сумма порций по меню за оба дня.`
                : `${baseText} Нажми на замену под продуктом, чтобы пересчитать КБЖУ.`;
        }
    }
    renderDetailIngredientsWithOneClickSubs(meal);
    renderDetailFamilyPlates(meal);
    renderDetailCookingSteps(meal);
}

export function openMealDetail(mealId) {
    syncSelectedDayMeals();
    const meal = appState.meals.find(m => m.id === mealId);
    if (!meal) return;

    if (store.activeDetailMealId !== mealId) {
        store.detailPortionMult = 1;
        store.detailFamilyMode = false;
    }
    store.activeDetailMealId = mealId;
    previousTabBeforeDetail = currentTab;

    ["home", "nutrition", "progress", "profile"].forEach(t => document.getElementById(`tab-${t}`)?.classList.add("hidden"));
    document.getElementById("tab-meal-detail").classList.remove("hidden");
    syncTelegramBackButton(true);

    document.getElementById("detail-slot-badge").innerText = meal.name;
    document.getElementById("detail-category-tag").innerText = meal.primaryCategory || "Сбалансированное";
    document.getElementById("detail-cuisine-tag").innerText = meal.cuisine || "Домашняя";
    const priceTag = document.getElementById("detail-price-tag");
    if (priceTag) {
        const pt = typeof meal.priceTier === "number" ? meal.priceTier : 1;
        priceTag.innerText = pt === 0 ? "₽ Бюджет" : (pt === 2 ? "₽₽₽ Премиум" : "₽₽ Средний");
    }
    document.getElementById("detail-status-tag").innerText = meal.eaten ? "Съедено" : meal.prepared ? "Приготовлено" : "По плану";
    document.getElementById("detail-dish-title").innerText = meal.dishTitle;
    document.getElementById("detail-short-desc").innerText = meal.shortDescription || "";

    document.getElementById("detail-kcal").innerText = meal.kcal;
    document.getElementById("detail-p").innerText = `${meal.protein} г`;
    document.getElementById("detail-f").innerText = `${meal.fat} г`;
    document.getElementById("detail-c").innerText = `${meal.carbs} г`;
    document.getElementById("detail-fiber").innerText = meal.fiber != null && Number.isFinite(Number(meal.fiber)) ? `${meal.fiber} г` : "Нет данных";

    document.getElementById("detail-time-breakdown").innerText = meal.prepTime || "15 мин";
    document.getElementById("detail-temp").innerText = meal.cookingTempC && meal.cookingTempC > 30 ? `${meal.cookingTempC} °C` : "Без нагрева";
    document.getElementById("detail-shelf-life").innerText = meal.shelfLifeHours === 0
        ? "Подать сразу"
        : `до ${meal.shelfLifeHours || 36} ч (+4 °C)`;

    const eatBtn = document.getElementById("detail-eat-btn");
    const prepare = document.getElementById("nx-prepare");
    prepare.classList.toggle("hidden",!meal.homeRecipe || meal.eaten || isSlotSharedInFamily(meal.slotKey));
    if (meal.homeRecipe) {
        priceTag?.replaceChildren("Свой рецепт");
        for (const id of ["detail-time-breakdown","detail-temp","detail-shelf-life"]) document.getElementById(id).innerText="Нет данных";
        prepare.textContent = meal.prepared ? "Отменить приготовление" : "Приготовлено · "+meal.cookedWeightG+" г";
        prepare.onclick=()=>{
            if (meal.eaten || isHeldPlanMeal(meal) || !appState.meals.includes(meal)) return;
            meal.prepared = !meal.prepared;
            rebuildGroceryList();
            saveDiaryDay();
            renderApp();
            openMealDetail(meal.id);
        };
    }
    eatBtn.innerHTML = `${renderIcon(meal.eaten ? "checkCircle" : "check", { size: 15, active: Boolean(meal.eaten) })}<span>${meal.eaten ? "Съедено" : "Отметить"}</span>`;
    eatBtn.classList.toggle("active-eat", Boolean(meal.eaten));

    const pinBtn = document.getElementById("detail-pin-btn");
    if (pinBtn) {
        const pinned = isPinnedMeal(meal);
        pinBtn.disabled = Boolean(meal.isOffPlan || meal.isExtra);
        pinBtn.innerHTML = `${renderIcon("pin", { size: 15, active: pinned })}<span>${pinned ? "Закреплено" : "На всю неделю"}</span>`;
        pinBtn.classList.toggle("active-pin", pinned);
    }

    document.getElementById("wm-raw-btn")?.classList.toggle("active", store.detailWeightMode === "raw");
    document.getElementById("wm-cooked-btn")?.classList.toggle("active", store.detailWeightMode === "cooked");
    document.getElementById("wm-visual-btn")?.classList.toggle("active", store.detailWeightMode === "visual");

    renderDetailFamilyBar(meal);
    const mpInfo = getMealPrepPairInfo(store.selectedDayIndex, meal);
    const mpBar = document.getElementById("detail-mealprep-bar");
    if (mpBar) {
        if (mpInfo) {
            mpBar.classList.remove("hidden");
            document.getElementById("detail-mealprep-title").innerText = `Заготовка на 2 дня (${mpInfo.label})`;
            document.getElementById("detail-mealprep-sub").innerText = `Готовь один раз — раздели на ${mpInfo.label}`;
            document.getElementById("pm-x1-btn")?.classList.toggle("active", store.detailPortionMult === 1);
            document.getElementById("pm-x2-btn")?.classList.toggle("active", store.detailPortionMult === 2);
        } else {
            store.detailPortionMult = 1;
            mpBar.classList.add("hidden");
        }
    }

    updateDetailWeightsAndIngredients(meal);

    const tagsEl = document.getElementById("detail-tags-list");
    const dTags = (meal.dietaryTags || []).map(t => `<span class="chip-item dietary">${escapeHtml(t)}</span>`);
    const aTags = (meal.allergens || []).length
        ? meal.allergens.map(a => `<span class="chip-item allergen">${renderIcon("alertTriangle", { size: 12 })}<span>${escapeHtml(a)}</span></span>`)
        : [`<span class="chip-item allergen">Аллергены не подтверждены — проверьте состав</span>`];
    tagsEl.innerHTML = [...dTags, ...aTags].join("");
    const sourceEl = document.getElementById("detail-nutrition-source");
    if (sourceEl) {
        const provenance = meal.nutritionProvenance;
        if (provenance?.kind === "openfoodfacts" && /^\d{6,14}$/.test(provenance.barcode || "")) {
            sourceEl.innerHTML = `КБЖУ: <a href="https://world.openfoodfacts.org/product/${provenance.barcode}" target="_blank" rel="noopener noreferrer">Open Food Facts</a> · <a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noopener noreferrer">ODbL</a>. Данные могут быть устаревшими; сверьте с упаковкой.`;
        } else if (provenance?.kind === "usda" && /^\d{1,10}$/.test(provenance.fdcId || "")) {
            sourceEl.innerHTML = `Расчёт по сырому продукту: <a href="https://fdc.nal.usda.gov/food-details/${provenance.fdcId}/nutrients" target="_blank" rel="noopener noreferrer">USDA FoodData Central</a>, Foundation Foods, апрель 2026 · CC0. Это справочная оценка, не этикетка и не готовый вес.`;
        } else {
            sourceEl.textContent = provenance?.kind === "ai_photo" ? "КБЖУ: оценка AI по фото, проверьте значения." : meal.isCustom ? "КБЖУ: пользовательский ввод или оценка; источник не подтверждён." : "КБЖУ: текущая база рецептов; состав и источник пока не подтверждены.";
        }
    }

    const dayStats = getDayNutritionStats(store.selectedDayIndex);
    document.getElementById("detail-science-tip").innerText = generateNutriXAdvice(meal, dayStats, appState.user, mpInfo);

    window.scrollTo(0, 0);
    maybeShowNikoHint("detail");
    haptic("light");
}

function renderDetailIngredientsWithOneClickSubs(meal) {
    const container = document.getElementById("detail-ingredients-list");
    if (!container) return;
    const { ingredients, portions } = getDetailCookingBatch(meal);
    const canSubstitute = !meal.homeRecipe && !meal.eaten && !meal.prepared && portions.length === 1;

    container.innerHTML = ingredients.map((ing, idx) => {
        let qtyHtml = "";
        let stateLbl = "";
        if (store.detailWeightMode === "visual") {
            const hm = formatHouseholdMeasure({ ...ing, weight: ing.rawG, state: "сырой" });
            qtyHtml = `<div class="ing-qty-col"><div class="ing-qty-main">${escapeHtml(hm.primary)}</div><div class="ing-qty-sub">${escapeHtml(hm.sub)}</div></div>`;
            stateLbl = "на глаз";
        } else {
            const raw = meal.homeRecipe || store.detailWeightMode === "raw";
            const displayG = raw ? ing.rawG : ing.cookedG;
            qtyHtml = `<div class="ing-qty-col"><div class="ing-qty-main tabular">${displayG} г</div></div>`;
            stateLbl = raw ? "сырой (весы)" : "готовый (тарелка)";
        }

        const subs = canSubstitute ? findInlineSubs(ing.name, ing.alt, meal.slotKey) : [];

        const subChips = subs.map((s, sIdx) => {
            const dK = Math.round((s.dKcal || 0) * ((Number(ing.weight) || 100) / 100));
            const dStr = dK !== 0 ? ` (${dK > 0 ? "+" : ""}${dK} ккал)` : "";
            return `<button type="button" class="inline-sub-chip" onclick="applyInlineDetailSub('${escapeInlineJsString(meal.id)}', ${idx}, ${sIdx})">${renderIcon("swap", { size: 12 })}<span>${escapeHtml(s.target.split("(")[0].trim())}${dStr}</span></button>`;
        }).join("");

        const revertBtn = canSubstitute && canUseIngredient(ing.originalSnapshot?.name, meal.slotKey)
            ? `<button type="button" class="inline-sub-chip revert" onclick="revertInlineDetailSub('${escapeInlineJsString(meal.id)}', ${idx})">${renderIcon("undo", { size: 12 })}<span>Вернуть «${escapeHtml(ing.originalSnapshot.name.split("(")[0].trim())}»</span></button>`
            : "";

        return `
            <div class="ing-row">
                <div class="nx-flex-1">
                    <div class="ing-name">${escapeHtml(ing.name)}</div>
                    <div class="ing-meta">${stateLbl}${ing.dept ? ` · ${escapeHtml(ing.dept)}` : ""}${store.detailFamilyMode && isSlotSharedInFamily(meal.slotKey) ? " · на семью" : ""}${portions.filter(p => p.mult > 0).length > 1 ? " · за 2 дня" : ""}</div>
                    ${(subChips || revertBtn) ? `<div class="inline-sub-strip">${revertBtn || subChips}</div>` : ""}
                </div>
                ${qtyHtml}
            </div>`;
    }).join("");
}

export function applyInlineDetailSub(mealId, ingIdx, subIdx) {
    syncSelectedDayMeals();
    const meal = appState.meals.find(m => m.id === mealId);
    const ing = meal?.ingredients?.[ingIdx];
    if (!ing || meal.eaten) return;

    const chosen = findInlineSubs(ing.name, ing.alt, meal.slotKey)[subIdx];
    if (!chosen) return;

    const scale100 = (Number(ing.weight) || 100) / 100;
    const dK = Math.round((chosen.dKcal || 0) * scale100);
    const dP = Math.round((chosen.dP || 0) * scale100);
    const dF = Math.round((chosen.dF || 0) * scale100);
    const dC = Math.round((chosen.dC || 0) * scale100);

    if (!ing.originalSnapshot) {
        ing.originalSnapshot = { name: ing.name, weight: ing.weight, dK, dP, dF, dC };
    }
    ing.name = chosen.target;
    ing.weight = Math.max(5, Math.round(ing.weight * (chosen.ratio || 1.0)));
    meal.kcal = Math.max(60, meal.kcal + dK);
    meal.protein = Math.max(1, meal.protein + dP);
    meal.fat = Math.max(0, meal.fat + dF);
    meal.carbs = Math.max(0, meal.carbs + dC);

    rebuildGroceryList();
    saveState();
    openMealDetail(mealId);
    ["detail-kcal", "detail-p", "detail-f", "detail-c"].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.classList.remove("macro-flash");
        void el.offsetWidth;
        el.classList.add("macro-flash");
    });
    showToast(`Заменено: ${chosen.target.split("(")[0].trim()} (${dK >= 0 ? "+" : ""}${dK} ккал)`);
    haptic("medium");
}

export function revertInlineDetailSub(mealId, ingIdx) {
    syncSelectedDayMeals();
    const meal = appState.meals.find(m => m.id === mealId);
    const ing = meal?.ingredients?.[ingIdx];
    if (!ing?.originalSnapshot || meal.eaten || !canUseIngredient(ing.originalSnapshot.name, meal.slotKey)) return;

    const snap = ing.originalSnapshot;
    ing.name = snap.name;
    ing.weight = snap.weight;
    meal.kcal = Math.max(60, meal.kcal - snap.dK);
    meal.protein = Math.max(1, meal.protein - snap.dP);
    meal.fat = Math.max(0, meal.fat - snap.dF);
    meal.carbs = Math.max(0, meal.carbs - snap.dC);
    delete ing.originalSnapshot;

    rebuildGroceryList();
    saveState();
    openMealDetail(mealId);
    showToast("Исходный продукт возвращён");
    haptic("light");
}

export function closeMealDetail() {
    store.activeDetailMealId = null;
    store.detailPortionMult = 1;
    syncTelegramBackButton(false);
    switchTab(previousTabBeforeDetail || "nutrition");
}

export function toggleMealFromDetail() { if (store.activeDetailMealId) toggleMealEaten(store.activeDetailMealId); }
export function swapMealFromDetail() { if (store.activeDetailMealId) swapSingleMeal(store.activeDetailMealId); }
export function openEditFromDetail() { if (store.activeDetailMealId) openEditMealModal(store.activeDetailMealId); }
export function togglePinMealFromDetail() { if (store.activeDetailMealId) togglePinMealForWeek(store.activeDetailMealId); }

/* =========================================================================
   КАТАЛОГ РЕЦЕПТОВ («ДЛЯ ТЕБЯ» С ФИЛЬТРАЦИЕЙ ОГРАНИЧЕНИЙ И СКОРИНГОМ)
   ========================================================================= */

let _catSearchTimer = null;
const _recipeSearchCache = new WeakMap();
const catalogPageSize = 35;
let catalogVisible = catalogPageSize;

function normalizeCatalogSearch(value) {
    return String(value ?? "").toLowerCase().replace(/ё/g, "е").trim().replace(/\s+/g, " ");
}

function recipeSearchText(recipe) {
    if (!_recipeSearchCache.has(recipe)) {
        _recipeSearchCache.set(recipe, normalizeCatalogSearch([
            recipe.title_ru, recipe.primary_category_ru,
            ...(recipe.ingredients || []).map(i => i.name)
        ].join(" ")));
    }
    return _recipeSearchCache.get(recipe);
}

function matchesCatalogQuery(text, query) {
    return !query || query.split(" ").every(word => text.includes(word));
}

export function debouncedCatalogSearch(val) {
    catalogSearchQuery = normalizeCatalogSearch(val);
    catalogVisible = catalogPageSize;
    clearTimeout(_catSearchTimer);
    _catSearchTimer = setTimeout(renderRecipesCatalog, 160);
}

export function setCatalogFilter(filter, btnEl) {
    activeCatalogFilter = filter;
    catalogVisible = catalogPageSize;
    document.querySelectorAll("#catalog-filter-chips .q-chip").forEach(c => c.classList.remove("active"));
    if (btnEl) btnEl.classList.add("active");
    renderRecipesCatalog();
    hapticSelect();
}

function findRecipeMatches(query, limit) {
    const hits = [];
    const normalized = normalizeCatalogSearch(query);
    for (const recipe of store.MASTER_RECIPES_DB) {
        if (matchesCatalogQuery(recipeSearchText(recipe), normalized)) hits.push(recipe);
        if (hits.length >= limit) break;
    }
    return hits;
}

function catalogNumber(value, multiplier = 1) {
    return Number.isFinite(value) && value >= 0 && Number.isFinite(multiplier) ? Math.round(value * multiplier) : "—";
}
function catalogNutrition(values, multiplier = 1) {
    const [k, p, f, c] = values.map(n => catalogNumber(n, multiplier));
    return `<strong class="nx-text-accent"><span>${k}</span> ккал</strong> <span class="nx-cat-bju">(Б ${p} / Ж ${f} / У ${c})</span>`;
}
const catalogTypeLabels = { retail: "Продукт РФ", cafe: "Кафе / доставка", sport: "Спортпит" };
const recipeNutritionValues = n => [n?.serving_kcal, n?.serving_protein_g, n?.serving_fat_g, n?.serving_carbs_g];
const productNutritionValues = p => [p.kcal100, p.p100, p.f100, p.c100];
const productServingRatio = p => Number.isFinite(p.serving_g) && p.serving_g > 0 ? p.serving_g / 100 : NaN;

function catalogRow({ id, title, meta, nutrition, product = false, supplement = false }) {
    return `<button type="button" class="nx-cat-row" data-item-id="${escapeHtml(id)}"
        onclick="${product ? "addCatalogProductToSelectedDay" : "assignCatalogRecipeToSelectedDay"}(this.dataset.itemId)">
        <span class="nx-flex-1">
            <span class="nx-cat-title">${escapeHtml(title)}</span>
            ${supplement ? '<span class="nx-bad-badge">БАД. Не является лекарственным средством</span>' : ""}
            <span class="nx-cat-meta"><span class="nx-cat-info">${meta}</span><span class="nx-cat-separator"> · </span>${nutrition}</span>
        </span>
        <span class="nx-plus-circle" aria-hidden="true">${renderIcon("chevronRight", { size: 16 })}</span>
    </button>`;
}

export function renderRecipesCatalog(focusNext = false) {
    const box = document.getElementById("recipes-catalog-list");
    if (!box) return;
    const isProdTab = Object.hasOwn(catalogTypeLabels, activeCatalogFilter);
    if ((isProdTab || catalogSearchQuery.length >= 2) && !store.PRODUCT_CATALOG_LOADED) {
        const filter = activeCatalogFilter;
        if (isProdTab) box.innerHTML = '<div class="hint-ref-box">Загружаем каталог продуктов…</div>';
        loadProductCatalog().then(() => {
            if (store.PRODUCT_CATALOG_LOADED) renderRecipesCatalog();
            else if (isProdTab && activeCatalogFilter === filter) box.innerHTML =
                '<div class="hint-ref-box">Не удалось загрузить продукты. <button type="button" onclick="renderRecipesCatalog()">Повторить</button></div>';
        });
        if (isProdTab) { updateRecipeNiko(false); return; }
    }

    let recipes = isProdTab ? [] : store.MASTER_RECIPES_DB.filter(r => {
        if (appState.user && !recipeMatchesUserConstraints(r, appState.user)) return false;
        if (activeCatalogFilter === "high_protein" && !(r.nutrition?.serving_protein_g >= 35)) return false;
        if (activeCatalogFilter === "quick" && !(r.total_time_min > 0 && r.total_time_min <= 15)) return false;
        const meals = { breakfast: "Завтрак", dinner: "Ужин", snack: "Перекус", dessert: "Десерт" };
        return (!meals[activeCatalogFilter] || r.meal_type === meals[activeCatalogFilter])
            && matchesCatalogQuery(recipeSearchText(r), catalogSearchQuery);
    });
    if (catalogSearchQuery || (activeCatalogFilter === "all" && appState.user)) {
        const personal = activeCatalogFilter === "all" && appState.user;
        const scores = new Map(recipes.map(r => {
            const title = normalizeCatalogSearch(r.title_ru);
            const category = normalizeCatalogSearch(r.primary_category_ru);
            const match = catalogSearchQuery ? title === catalogSearchQuery ? 3
                : matchesCatalogQuery(title, catalogSearchQuery) ? 2
                : matchesCatalogQuery(category, catalogSearchQuery) ? 1 : 0 : 0;
            return [r, { match, personal: personal ? scoreRecipeForUser(r, appState.user) : 0 }];
        }));
        recipes.sort((a, b) => scores.get(b).match - scores.get(a).match
            || scores.get(b).personal - scores.get(a).personal);
    }
    const products = (isProdTab || catalogSearchQuery.length >= 2) ? (store.PRODUCT_CATALOG || []).filter(p =>
        (!isProdTab || p.type === activeCatalogFilter)
        && matchesCatalogQuery(normalizeCatalogSearch(p._search || `${p.name} ${p.category || ""}`), catalogSearchQuery)
    ) : [];
    updateRecipeNiko(recipes.length > 0);
    const count = recipes.length + products.length;
    if (!count) {
        box.innerHTML = '<p class="hint-ref-box">Ничего не найдено по запросу или с учётом ограничений.</p>';
        return;
    }

    const recipeRows = recipes.slice(0, catalogVisible).map(r => catalogRow({ id: r.recipe_id, title: r.title_ru,
        meta: `${escapeHtml(r.meal_type || "")} · ${r.total_time_min > 0 ? `${catalogNumber(r.total_time_min)} мин` : "время неизвестно"}`,
        nutrition: catalogNutrition(recipeNutritionValues(r.nutrition)) }));
    const productRows = products.slice(0, catalogVisible).map(p => catalogRow({ id: p.id, title: p.name, product: true,
        supplement: p.type === "sport" || /протеин|креатин|омега|витамин|коллаген|bcaa|бад/i.test(p.name),
        meta: `${escapeHtml(catalogTypeLabels[p.type] || p.category || "")} · ${catalogNumber(p.serving_g)} г${p.price_rub > 0 ? ` · ~${catalogNumber(p.price_rub)} ₽` : ""}`,
        nutrition: catalogNutrition(productNutritionValues(p), productServingRatio(p)) }));
    const countRow = (name, rows, total) => total ? `<section aria-label="${name}"><p class="nx-cat-count">${name}: ${rows.length} из ${total}</p>${rows.join("")}</section>` : "";
    box.innerHTML = countRow("Рецепты", recipeRows, recipes.length) + countRow("Продукты", productRows, products.length)
        + (catalogVisible < Math.max(recipes.length, products.length)
            ? '<button type="button" class="mesh-btn" id="catalog-show-more">Показать ещё</button>' : "");
    box.querySelector?.("#catalog-show-more")?.addEventListener("click", () => {
        catalogVisible += catalogPageSize;
        renderRecipesCatalog(true);
    });
    if (focusNext) {
        const lists = box.querySelectorAll("section");
        for (const list of lists) {
            const next = list.querySelectorAll(".nx-cat-row")[catalogVisible - catalogPageSize];
            if (next) { next.focus(); break; }
        }
    }
}

function showCatalogPreview(title, details, actionLabel, onConfirm) {
    document.getElementById("catalog-item-preview")?.remove();
    const returnTo = document.activeElement;
    const dialog = document.createElement("dialog");
    dialog.id = "catalog-item-preview";
    dialog.className = "modal-overlay nx-cat-preview";
    dialog.setAttribute("aria-labelledby", "catalog-preview-title");
    dialog.innerHTML = `<div class="modal-sheet">
        <h2 id="catalog-preview-title">${escapeHtml(title)}</h2>${details}
        <button type="button" class="btn-submit" data-catalog-confirm>${escapeHtml(actionLabel)}</button>
        <button type="button" class="mesh-btn" data-catalog-close autofocus>Закрыть</button>
    </div>`;
    const close = () => dialog.close();
    dialog.addEventListener("close", () => {
        dialog.remove();
        if (!dialog.dataset.confirmed) returnTo?.focus?.();
    }, { once: true });
    dialog.querySelector("[data-catalog-close]").onclick = close;
    dialog.querySelector("[data-catalog-confirm]").onclick = () => {
        dialog.dataset.confirmed = "true";
        close();
        onConfirm();
    };
    dialog.addEventListener("click", event => { if (event.target === dialog) close(); });
    document.body.append(dialog);
    dialog.showModal();
}

export function addCatalogProductToSelectedDay(prodId) {
    const p = (store.PRODUCT_CATALOG || []).find(item => item.id === prodId);
    if (!p) return;
    const date = getDateStrForWeekDay(store.selectedDayIndex, appState.weekStartDate);
    const notes = appState.user && !recipeMatchesUserConstraints({ ingredients: [{ name: p.name }] }, appState.user)
        ? '<p class="hint-ref-box">Продукт может не подходить под ваши ограничения. Перед употреблением проверьте состав.</p>' : "";
    showCatalogPreview(p.name, `<p>Порция: ${catalogNumber(p.serving_g)} г</p><p>${catalogNutrition(productNutritionValues(p), productServingRatio(p))}</p>${notes}<p>Будет записан как съеденный за ${escapeHtml(date)}.</p>`,
        "Записать как съеденное", () => recordCatalogProduct(prodId));
}

function recordCatalogProduct(prodId) {
    const p = (store.PRODUCT_CATALOG || []).find(x => x.id === prodId);
    if (!p) return;
    const dayObj = appState.weekPlan?.[store.selectedDayIndex];
    if (!dayObj || !Array.isArray(dayObj.meals)) return;
    const weight = Number(p.serving_g);
    if (!(weight > 0) || !Number.isFinite(weight) ||
        ![p.kcal100, p.p100, p.f100, p.c100].every(n => Number.isFinite(n) && n >= 0)) {
        showToast("Не удалось добавить продукт: в каталоге не хватает данных о порции.");
        return;
    }
    const [kcal, protein, fat, carbs] = [p.kcal100, p.p100, p.f100, p.c100].map(n => Math.round(n * weight / 100));
    dayObj.meals.push({
        id: `prod_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: p.type === "cafe" ? "Кафе" : (p.type === "sport" ? "Спортпит" : "Перекус"),
        slotKey: "snack",
        recipeId: "CUSTOM",
        dishTitle: `${p.name} (${weight} г)`,
        kcal, protein, fat, carbs,
        rawWeightG: weight,
        cookedWeightG: weight,
        eaten: true,
        isCustom: true,
        isOffPlan: true,
        ingredients: [{ name: p.name, weight, state: "готовый", yieldFactor: 1, dept: p.category }],
        stepsStructured: []
    });
    syncSelectedDayMeals();
    saveDiaryDay();
    renderApp();
    haptic("medium");
    showToast(`Добавлено: ${p.name} (${kcal} ккал)`);
}

export function assignCatalogRecipeToSelectedDay(recipeId) {
    const recipe = store.MASTER_RECIPES_DB.find(r => r.recipe_id === recipeId);
    if (!recipe) return;
    const ingredients = (recipe.ingredients || []).map(ing =>
        `<li>${escapeHtml(ing.name)}: ${catalogNumber(ing.amount_g)} г</li>`).join("");
    const steps = (recipe.steps_structured || []).map(step => `<li>${escapeHtml(step.instruction)}</li>`).join("");
    showCatalogPreview(recipe.title_ru,
        `<p>На исходную порцию: ${catalogNutrition(recipeNutritionValues(recipe.nutrition))}</p>
        <h3>Ингредиенты</h3>${ingredients ? `<ul>${ingredients}</ul>` : '<p>Состав не указан.</p>'}
        <h3>Приготовление</h3>${steps ? `<ol>${steps}</ol>` : '<p>Шаги не указаны.</p>'}`,
        "Выбрать приём пищи", () => {
            pendingCatalogRecipeId = recipeId;
            openChooseMealSheet(true);
        });
}

/* =========================================================================
   ВКЛАДКА «ПРОГРЕСС» И «ПРОФИЛЬ»
   ========================================================================= */
export function setProgressMode(mode) {
    activeProgressMode = mode;
    document.getElementById("prog-mode-week")?.classList.toggle("active", mode === "week");
    document.getElementById("prog-mode-month")?.classList.toggle("active", mode === "month");
    renderProgressTab();
    hapticSelect();
}

export function renderProgressTab() {
    const u = appState.user;
    const t = appState.activeTargets || appState.targets;
    if (!u || !t) return;

    recordTodaySnapshot();
    const historyMap = appState.dailyHistory || {};
    const isMonth = activeProgressMode === "month";
    const spanDays = isMonth ? 30 : 7;
    const todayDate = new Date(getTodayStr() + "T12:00:00");
    const calendarDays = [];
    for (let i = spanDays - 1; i >= 0; i--) {
        const dObj = new Date(todayDate);
        dObj.setDate(todayDate.getDate() - i);
        const iso = dObj.toISOString().slice(0, 10);
        const rec = historyMap[iso];
        calendarDays.push({
            date: iso,
            eatenKcal: rec ? (Number(rec.eatenKcal) || 0) : 0,
            hasData: Boolean(rec && (Number(rec.eatenKcal) || 0) > 0)
        });
    }

    const loggedDays = calendarDays.filter(d => d.hasData);
    const startDate = appState.startedAt || getTodayStr();
    const daysSinceStart = Math.max(1, Math.floor((new Date(getTodayStr()) - new Date(startDate)) / 86400000) + 1);
    const periodText = isMonth ? "За 30 дней" : "За 7 дней";
    document.getElementById("prog-period-label").innerText = `${periodText} · День ${daysSinceStart}`;

    const avg = loggedDays.length ? Math.round(loggedDays.reduce((s, d) => s + d.eatenKcal, 0) / loggedDays.length) : 0;
    document.getElementById("prog-avg-kcal").innerText = avg.toLocaleString("ru-RU");
    document.getElementById("prog-status-badge").innerText = avg > 0
        ? (Math.abs(avg - t.dailyKcal) <= 180 ? "В коридоре" : (avg < t.dailyKcal ? "Ниже плана" : "Выше плана"))
        : "День старта";

    const maxVal = Math.max(...calendarDays.map(d => d.eatenKcal), t.dailyKcal, 1);
    const chartEl = document.getElementById("prog-bar-chart");
    chartEl.classList.toggle("is-month", isMonth);
    chartEl.style.gridTemplateColumns = `repeat(${calendarDays.length}, 1fr)`;
    chartEl.innerHTML = calendarDays.map((d, idx) => {
        const isLast = idx === calendarDays.length - 1;
        const hPct = d.hasData ? Math.max(14, Math.round((d.eatenKcal / maxVal) * 100)) : 8;
        const dObj = new Date(d.date + "T12:00:00");
        const showLabel = !isMonth || idx === 0 || idx === 14 || isLast;
        const shortDt = showLabel
            ? dObj.toLocaleDateString("ru-RU", isMonth ? { day: "numeric", month: "numeric" } : { weekday: "short" })
            : "";
        return `
            <div class="nx-bar-col ${isLast ? "active" : ""} ${d.hasData ? "" : "is-empty"}">
                ${isLast ? `<div class="nx-bar-tooltip">${d.eatenKcal}</div>` : ""}
                <div class="nx-bar-capsule" style="height:${hPct}%"></div>
                <div class="nx-bar-x">${escapeHtml(shortDt)}</div>
            </div>`;
    }).join("");

    const checkIns = (appState.checkIns?.length) ? appState.checkIns : [{ date: startDate, weight: u.weight }];
    document.getElementById("prog-weight-val").innerText = Number(u.weight).toFixed(1);
    const deltaW = Number((u.weight - checkIns[0].weight).toFixed(1));
    const targetW = Number(u.targetWeight || 0);
    const deltaEl = document.getElementById("prog-weight-delta");
    if (deltaEl) {
        let deltaText;
        if (targetW > 0) {
            const rem = Number((targetW - u.weight).toFixed(1));
            deltaText = Math.abs(rem) < 0.2
                ? `Цель ${targetW} кг достигнута · Внести замер`
                : `Цель ${targetW} кг (${rem > 0 ? "+" : ""}${rem} кг) · Внести замер`;
        } else {
            deltaText = checkIns.length > 1
                ? `${deltaW > 0 ? "+" : ""}${deltaW} кг со старта · Внести замер`
                : "Стартовая точка · Внести замер";
        }
        deltaEl.innerHTML = `<span>${escapeHtml(deltaText)}</span>${renderIcon("chevronRight", { size: 14 })}`;
    }

    const svg = document.getElementById("prog-weight-svg");
    if (checkIns.length === 1) {
        const targetLine = targetW > 0
            ? `<line x1="12" y1="${targetW < u.weight ? 46 : 14}" x2="132" y2="${targetW < u.weight ? 46 : 14}" stroke="#a78bfa" stroke-dasharray="3 3" stroke-width="1.4" opacity="0.85"/>`
            : "";
        svg.innerHTML = `${targetLine}<line x1="12" y1="30" x2="132" y2="30" stroke="var(--nx-border-strong)" stroke-dasharray="3 4" stroke-width="1.5"/><circle cx="72" cy="30" r="4" fill="var(--nx-mint)"/>`;
    } else {
        const ws = checkIns.map(c => c.weight);
        if (targetW > 0 && Math.abs(targetW - u.weight) <= 15) ws.push(targetW);
        const minW = Math.min(...ws) - 0.5, maxW = Math.max(...ws) + 0.5;
        const pts = checkIns.map((c, i) => {
            const x = 10 + (i / (checkIns.length - 1)) * 124;
            const y = 48 - ((c.weight - minW) / Math.max(0.5, maxW - minW)) * 36;
            return `${x.toFixed(1)},${y.toFixed(1)}`;
        });
        const firstX = pts[0].split(",")[0];
        const lastPt = pts[pts.length - 1].split(",");
        const areaPts = `${firstX},56 ${pts.join(" ")} ${lastPt[0]},56`;
        let targetLine = "";
        if (targetW > 0) {
            const tyRaw = 48 - ((targetW - minW) / Math.max(0.5, maxW - minW)) * 36;
            const ty = Math.max(8, Math.min(52, tyRaw)).toFixed(1);
            targetLine = `<line x1="10" y1="${ty}" x2="134" y2="${ty}" stroke="#a78bfa" stroke-dasharray="3 3" stroke-width="1.4" opacity="0.85"/>`;
        }
        svg.innerHTML = `<defs><linearGradient id="nx-w-grad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="var(--nx-mint)" stop-opacity="0.22"/><stop offset="100%" stop-color="var(--nx-mint)" stop-opacity="0"/></linearGradient></defs>${targetLine}<polygon fill="url(#nx-w-grad)" points="${areaPts}"/><polyline fill="none" stroke="var(--nx-mint)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${pts.join(" ")}"/><circle cx="${lastPt[0]}" cy="${lastPt[1]}" r="3.8" fill="var(--nx-mint)"/>`;
    }

    const pK = t.protein * 4, fK = t.fat * 9, cK = t.carbs * 4;
    const tot = Math.max(1, pK + fK + cK);
    const pP = Math.round((pK / tot) * 100), fP = Math.round((fK / tot) * 100), cP = Math.max(0, 100 - pP - fP);
    document.getElementById("prog-seg-p").style.width = `${pP}%`;
    document.getElementById("prog-seg-f").style.width = `${fP}%`;
    document.getElementById("prog-seg-c").style.width = `${cP}%`;
    document.getElementById("prog-pct-p").innerText = `${pP}%`;
    document.getElementById("prog-pct-f").innerText = `${fP}%`;
    document.getElementById("prog-pct-c").innerText = `${cP}%`;
}

export function renderCloudStatusCard() {
    const card = document.getElementById("cloud-status-card");
    const iconEl = document.getElementById("cloud-status-icon");
    const titleEl = document.getElementById("cloud-sync-title");
    const subEl = document.getElementById("cloud-sync-sub");
    const btn = document.getElementById("cloud-retry-btn");
    if (!card || !titleEl || !subEl) return;

    let backupButton = document.getElementById("cloud-local-backup-btn");
    if (!backupButton) {
        backupButton = document.createElement("button");
        backupButton.id = "cloud-local-backup-btn";
        backupButton.type = "button";
        backupButton.className = "btn-small hidden";
        backupButton.textContent = "Скачать дневник до восстановления";
        backupButton.addEventListener("click", () => {
            const text = CloudSync.getRecoveryBackup();
            if (!text) return;
            const link = document.createElement("a");
            const href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
            link.href = href;
            link.download = "nutrix-local-diary-backup.json";
            document.body.append(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(href), 1000);
        });
        card.after(backupButton);
    }
    backupButton.classList.toggle("hidden", !CloudSync.getRecoveryBackup());
    const supported = CloudSync.isSupported();
    const st = store.cloudSyncStatus;
    card.classList.toggle("error", ["readError", "error", "limit", "conflict", "conflictMany"].includes(st));
    if (btn) btn.textContent = st === "conflict" ? "Восстановить" : "Повторить";

    if (!supported) {
        if (iconEl) iconEl.innerHTML = renderIcon("hardDrive", { size: 18, active: true });
        titleEl.innerText = "Сохранено на этом устройстве";
        subEl.innerText = "Открой NutriX через бота в Telegram, чтобы включить автоматический перенос профиля между телефоном и ПК.";
        btn?.classList.add("hidden");
    } else if (st === "conflict" || st === "conflictMany") {
        if (iconEl) iconEl.innerHTML = renderIcon("alertTriangle", { size: 18, active: true });
        titleEl.innerText = st === "conflictMany" ? "В Telegram несколько версий дневника" : "Дневник изменён на другом устройстве";
        subEl.innerText = st === "conflictMany"
            ? "Локальный дневник не изменён. NutriX не выбрал копию автоматически; если повтор не поможет, обратись в поддержку."
            : "Местные записи не перезаписали облако. Можно открыть облачную версию: текущая сохранится отдельной копией на устройстве.";
        btn?.classList.remove("hidden");
    } else if (st === "readError") {
        if (iconEl) iconEl.innerHTML = renderIcon("cloudOff", { size: 18 });
        titleEl.innerText = "Не удалось загрузить данные из Telegram";
        subEl.innerText = "Проверь соединение и нажми «Повторить».";
        btn?.classList.remove("hidden");
    } else if (st === "local") {
        if (iconEl) iconEl.innerHTML = renderIcon("hardDrive", { size: 18 });
        titleEl.innerText = "Данные на этом устройстве";
        subEl.innerText = "Синхронизация с Telegram пока не подтверждена.";
        btn?.classList.remove("hidden");
    } else if (st === "error") {
        if (iconEl) iconEl.innerHTML = renderIcon("cloudOff", { size: 18 });
        titleEl.innerText = "Не удалось сохранить в облако";
        subEl.innerText = "Локальная копия в порядке — нажми «Повторить», когда вернётся стабильная сеть.";
        btn?.classList.remove("hidden");
    } else if (st === "limit") {
        if (iconEl) iconEl.innerHTML = renderIcon("alertTriangle", { size: 18, active: true });
        titleEl.innerText = "Облако переполнено";
        subEl.innerText = "Слишком много сохранённых записей — почисти лишние «Мои блюда» и повтори сохранение.";
        btn?.classList.remove("hidden");
    } else {
        if (iconEl) iconEl.innerHTML = renderIcon("cloudCheck", { size: 18, active: true });
        titleEl.innerText = "Данные синхронизированы";
        const timeNote = store.lastCloudSyncTime ? ` · обновлено в ${store.lastCloudSyncTime}` : "";
        subEl.innerText = `Облако Telegram${timeNote}`;
        btn?.classList.add("hidden");
    }
}

export function renderProfileTab() {
    const u = appState.user;
    const t = appState.activeTargets || appState.targets;
    if (!u || !t) return;

    const goalObj = GOALS_V4.find(g => g.val === u.goal) || GOALS_V4[0];
    const sportsLabel = formatUserSportsShort(u);
    const appObj = APPETITE_LEVELS[Number(u.appetiteLevel) || 3] || APPETITE_LEVELS[3];
    const actScore = u.activityScore ?? palToActivityScore(u.activityLevel);

    document.getElementById("prof-goal-title").innerText = goalObj.title;
    document.getElementById("prof-formula-sub").innerText = `Формула: ${t.formulaName}`;
    document.getElementById("prof-precision-pct").innerText = `${t.precisionScore || 75}%`;
    document.getElementById("prof-precision-bar").style.width = `${t.precisionScore || 75}%`;
    document.getElementById("prof-precision-hint").innerText = t.derivedLbm
        ? `Расчёт идёт по сухой массе тела (${t.derivedLbm} кг) с учётом профиля «${sportsLabel}».`
        : "Добавь % жира или сухую массу ниже — расчёт станет ещё точнее.";

    document.getElementById("prof-gender").innerText = u.gender === "female" ? "Женский" : "Мужской";
    document.getElementById("prof-age").innerText = formatCountRu(u.age, "год", "года", "лет");
    document.getElementById("prof-height").innerText = `${u.height} см`;
    document.getElementById("prof-weight").innerText = `${u.weight} кг`;
    const twEl = document.getElementById("prof-target-weight");
    if (twEl) twEl.innerText = u.targetWeight ? `${u.targetWeight} кг` : "Задать";
    document.getElementById("prof-pal").innerText = `${Number.isInteger(actScore) ? actScore : actScore.toFixed(1)} / 10`;
    document.getElementById("prof-sport").innerText = sportsLabel;
    document.getElementById("prof-goal-short").innerText = goalObj.title.split(" ").slice(0, 2).join(" ");
    document.getElementById("prof-meals-count").innerText = `${formatCountRu(u.mealsCount, "приём", "приёма", "приёмов")} в день`;
    document.getElementById("prof-appetite").innerText = `${u.appetiteLevel || 3} / 5 · ${appObj.title.split(" ")[0]}`;
    document.getElementById("prof-prefs-short").innerText = u.preferencesText ? u.preferencesText.slice(0, 18) : "Без ограничений";
    const vegEl = document.getElementById("prof-vegan");
    if (vegEl) vegEl.innerText = u.isVegan ? "Вкл · веган" : "Выкл";

    const setOpt = (id, val, unit) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.innerHTML = val ? `${escapeHtml(val)} ${escapeHtml(unit)}` : `<span class="bio-empty-tag">+ Добавить</span>`;
    };
    setOpt("prof-bf", u.bodyFatPct || t.derivedBf, "%");
    setOpt("prof-lbm", u.leanBodyMass || t.derivedLbm, "кг");
    setOpt("prof-waist", u.waistCm, "см");

    document.getElementById("prof-formula-name").innerText = t.formulaName;
    document.getElementById("prof-bmr").innerText = `${t.bmr} ккал`;
    document.getElementById("prof-tdee").innerText = `${t.tdee} ккал`;
    const todayGoal = getDayNutritionStats(getTodayDayIndex()).goal;
    document.getElementById("prof-target-kcal").innerText = `${todayGoal.kcal.toLocaleString("ru-RU")} ккал`;
    document.getElementById("prof-macro-ratios").innerText = `Б ${t.proteinPerKg} · Ж ${t.fatPerKg} · У ${t.carbsPerKg}`;

    renderThemePicker();
    renderProfileFamilyCard();
    renderCloudStatusCard();
}

/* =========================================================================
   КОРЗИНА ПОКУПОК, ЗАМЕНЫ, КОПИРОВАНИЕ И ШЕРИНГ
   ========================================================================= */
export function setGroceryPeriod(days) {
    if (store.groceryScope === "family" && isFamilyActive()) return;
    store.groceryPeriod = days;
    rebuildGroceryList();
    saveState();
    renderGroceriesList();
    hapticSelect();
}

export async function toggleOverlapOptimization() {
    if (!await applyMenuChange({ optimizeOverlap: appState.optimizeOverlap === false })) return;
    showToast(appState.optimizeOverlap ? "Оптимизация остатков включена" : "Оптимизация остатков выключена");
    haptic("light");
}

export function toggleHideCheckedGroceries() {
    store.hideCheckedGroceries = !store.hideCheckedGroceries;
    const hideBtn = document.getElementById("btn-hide-checked");
    if (hideBtn) {
        hideBtn.classList.toggle("active-eat", store.hideCheckedGroceries);
        hideBtn.innerHTML = `${renderIcon(store.hideCheckedGroceries ? "eyeOff" : "eye", { size: 15 })}<span>${store.hideCheckedGroceries ? "Показать купленное" : "Скрыть купленное"}</span>`;
    }
    renderGroceriesList();
    hapticSelect();
}

export function toggleGroceryItem(encodedName) {
    const name = decodeURIComponent(encodedName);
    const item = getGroceryPurchaseRow(name);
    if (!item) return;
    const isFam = store.groceryScope === "family" && isFamilyActive();
    const nextVal = !item.isChecked;
    const amount = nextVal ? (item.weight > 0 ? item.purchase.onCheckGrams : true) : 0;
    if (!setGroceryPurchase(name, amount, { onFamilyChange: submitFamilyStoreCheck })) return;

    rebuildGroceryList();
    saveState();
    renderGroceriesList();
    if (nextVal) showNikoReaction("grocery-check");
    else clearNikoReaction();

    if (isFam && nextVal) {
        let total = 0, done = 0;
        Object.values(appState.groceryList || {}).forEach(arr => arr.forEach(i => { total++; if (i.isChecked) done++; }));
        if (total >= 2 && done === total) {
            notifyFamilyAchievementApi("grocery_done", { periodLabel: "неделю" });
            showToast("Семейная закупка завершена");
        }
    }
    hapticSelect();
}

export function addCustomGroceryItem() {
    const inp = document.getElementById("custom-grocery-input");
    const val = (inp?.value || "").trim();
    if (!val) return;
    if (store.groceryScope === "family" && isFamilyActive()) {
        if (!submitFamilyStoreUrgent(val)) return;
        inp.value = "";
        renderGroceriesList();
        showToast("Добавлено в семейный список");
        haptic("light");
        return;
    }
    inp.value = "";

    if (!Array.isArray(appState.customGroceries)) appState.customGroceries = [];
    if (!appState.customGroceries.some(item => groceryIdentity(item.name).id === groceryIdentity(val).id)) {
        appState.customGroceries.push({ name: val.slice(0, 100), weight: 0, isCustom: true });
    }
    rebuildGroceryList();
    saveState();
    renderGroceriesList();
    showToast(`Добавлено: ${val}`);
    haptic("light");
}

export function removeManualGroceryItem(encodedName) {
    const name = decodeURIComponent(encodedName);
    const row = getGroceryPurchaseRow(name);
    if (!row?.hasManual) return;
    if (!row.plannedWeight) setGroceryPurchase(name, 0);
    appState.customGroceries = (appState.customGroceries || []).filter(item => groceryIdentity(item.name).id !== row.id);
    rebuildGroceryList();
    saveState();
    renderGroceriesList();
    haptic("light");
}

export function clearGroceryChecks() {
    const isFamily = store.groceryScope === "family";
    if (isFamily && !isFamilyActive()) {
        showToast("Семейный список сейчас недоступен. Отметки не изменены.");
        return;
    }
    let complete = clearGroceryPurchases({ onFamilyChange: submitFamilyStoreCheck }) !== false;
    if (isFamily) {
        for (const item of getFamilyStoreUrgents()) {
            if (item.checked && !submitFamilyStoreUrgentCheck(item.id, false)) complete = false;
        }
    }
    rebuildGroceryList();
    saveState();
    renderGroceriesList();
    showToast(complete
        ? "Отметки о покупках сброшены. Добавленные товары остались в списке."
        : "Не все отметки удалось сбросить. Добавленные товары остались в списке.");
    haptic("light");
}

function renderFamilyGroceryChrome() {
    const scopeBar = document.getElementById("family-grocery-scope-bar");
    const banner = document.getElementById("family-instore-banner");
    const urgentBox = document.getElementById("family-urgent-container");

    if (!isFamilyActive()) {
        scopeBar?.classList.add("hidden");
        banner?.classList.add("hidden");
        urgentBox?.classList.add("hidden");
        return;
    }

    const fam = familyStore.family;
    const isFamScope = store.groceryScope === "family";
    scopeBar?.classList.remove("hidden");
    document.getElementById("gscope-personal-btn")?.classList.toggle("active", !isFamScope);
    const famBtn = document.getElementById("gscope-family-btn");
    if (famBtn) {
        famBtn.classList.toggle("active", isFamScope);
        famBtn.innerText = `Семья (${fam.members?.length || 1})`;
    }

    const me = getMyFamilyMember();
    const myInStore = Boolean(me?.inStore);
    const storeBtn = document.getElementById("btn-family-instore");
    const storeLbl = document.getElementById("btn-family-instore-label");
    if (storeBtn) storeBtn.classList.toggle("active-eat", myInStore);
    if (storeLbl) storeLbl.innerText = myInStore ? "В магазине" : "Я в магазине";

    const myId = Number(fam.myTgId || getCurrentTgUserId());
    const otherShoppers = (fam.members || []).filter(m => Number(m.tgId) !== myId && m.inStore);
    if (banner) {
        if (otherShoppers.length) {
            const names = otherShoppers.map(m => m.firstName).join(", ");
            const txt = document.getElementById("family-instore-text");
            if (txt) txt.innerText = `${names} сейчас в магазине — можно докинуть товар`;
            banner.classList.remove("hidden");
        } else {
            banner.classList.add("hidden");
        }
    }

    if (urgentBox) {
        const urgents = isFamScope ? getFamilyStoreUrgents() : [];
        const visibleUrgents = store.hideCheckedGroceries ? urgents.filter(u => !u.checked) : urgents;
        if (!visibleUrgents.length) {
            urgentBox.classList.add("hidden");
            urgentBox.innerHTML = "";
        } else {
            urgentBox.classList.remove("hidden");
            urgentBox.innerHTML = `
                <div class="family-urgent-card">
                    <div class="family-urgent-head">
                        <span>Срочный дозаказ семьи</span>
                        <span>${visibleUrgents.length}</span>
                    </div>
                    ${visibleUrgents.map(u => `
                        <div class="grocery-row ${u.checked ? "checked" : ""}" onclick="toggleFamilyUrgentItem('${escapeInlineJsString(u.id)}', ${u.checked ? "false" : "true"})">
                            <div class="g-left">
                                <div class="custom-checkbox">${u.checked ? renderIcon("check", { size: 12, strokeWidth: 2.4 }) : ""}</div>
                                <div class="nx-minw0">
                                    <div class="g-title">${escapeHtml(u.name)}</div>
                                    <div class="g-meta-dishes">Добавил(а) ${escapeHtml(u.addedByName || "Семья")}${u.note ? ` · ${escapeHtml(u.note)}` : ""}${u.syncPending ? " · ждёт отправки" : ""}</div>
                                </div>
                            </div>
                        </div>`).join("")}
                </div>`;
        }
    }
}

export function renderGroceriesList() {
    const container = document.getElementById("groceries-container");
    if (!container) return;
    renderFamilyGroceryChrome();

    const period = getGroceryPeriod();
    const family = store.groceryScope === "family" && isFamilyActive();
    const titleEl = document.getElementById("grocery-range-title");
    if (titleEl) titleEl.innerText = getGroceryRangeLabel();
    [1, 3, 7].forEach(d => {
        const button = document.getElementById(`btn-days-${d}`);
        button?.classList.toggle("active", d === period);
        button?.setAttribute("aria-pressed",String(d===period));
        button?.classList.toggle("hidden", family && d !== 7);
    });

    const overlapOn = appState.optimizeOverlap !== false;
    const badge = document.getElementById("overlap-toggle-badge");
    if (badge) badge.innerText = overlapOn ? "ВКЛ" : "ВЫКЛ";

    const list = appState.groceryList || {};
    let totalItems = 0, checkedItems = 0;

    Object.values(list).forEach(items => {
        items.forEach(i => {
            totalItems++;
            if (i.isChecked) checkedItems++;
        });
    });

    if (store.groceryScope === "family" && isFamilyActive()) {
        const urgents = getFamilyStoreUrgents();
        totalItems += urgents.length;
        checkedItems += urgents.filter(item => item.checked).length;
    }
    const pct = totalItems ? Math.round((checkedItems / totalItems) * 100) : 0;
    const progTxt = document.getElementById("grocery-progress-text");
    if (progTxt) progTxt.innerText = `Куплено ${checkedItems} из ${totalItems}`;
    const progBar = document.getElementById("grocery-progress-bar");
    if (progBar) progBar.style.width = `${pct}%`;

    const hasResettable = Object.values(list).flat().some(item => item.boughtAmount) || checkedItems > 0;
    document.getElementById("btn-reset-grocery-checks")?.classList.toggle("hidden", !hasResettable);

    const covered = new Map((appState.pantryActiveList || []).filter(it => !appState.pantryItems?.[it.name]).map(it => [it.name, it.purchase]));
    const pantryNames = [...covered.keys(), ...Object.keys(appState.pantryItems || {}).filter(k => appState.pantryItems[k])];
    const pantryTotal = pantryNames.length;
    const pantryBar = document.getElementById("grocery-pantry-bar");
    if (pantryBar) {
        pantryBar.classList.toggle("hidden", pantryTotal === 0);
        const cntEl = document.getElementById("grocery-pantry-count");
        if (cntEl) cntEl.innerText = String(pantryTotal);
    }

    const pending = Object.values(list).flat().filter(item => !item.isChecked && !item.isDeferred);
    const budget = estimateGroceryBudgetAndSavings(pending);
    const range = getGroceryRangeInfo();
    const unknown = range.days.flatMap(d=>d.meals || []).filter(m=>m.isCustom && !m.eaten && !m.prepared && !m.isOffPlan && !m.homeRecipe &&
        !m.ingredients?.some(i=>i.name!==m.dishTitle && i.dept!=="Собственные блюда"));
    const all = [...Object.values(list).flat(),...(appState.pantryActiveList||[])];
    const menu = all.filter(i=>i.plannedWeight);
    const cost = menu.every(i=>i.purchase.menuRub!=null) ? menu.reduce((s,i)=>s+i.purchase.menuRub*i.plannedWeight/i.weight,0) : null;
    let html = all.length ? `
        <section id="grocery-budget" aria-label="Осталось купить">
            <div class="nx-budget-strip">
                <div><span>К покупке · ${pending.length} поз.</span><strong>${formatGroceryRub(budget.estimatedRub, budget.approximateCount)}</strong></div>
                <div><span>${menu.length?"Порции меню":"По нужному весу"}</span><strong>${menu.length?formatGroceryRub(cost,menu.some(i=>i.purchase.priceSource==="department")):formatGroceryRub(budget.usedRub,budget.approximateCount)}</strong></div>
            </div>
            <div class="nx-smart-sub">К покупке входят целые пачки и товары на вес с учётом запасов. Недостающий вес без округления до пачек · ${formatGroceryRub(budget.usedRub,budget.approximateCount)}. ${groceryBudgetNote(budget)}</div>
        </section>` : "";
    if (unknown.length) html += `<div class="nx-smart-sub">Без состава, продукты не включены · ${escapeHtml([...new Set(unknown.map(m=>m.dishTitle))].join(", "))}</div>`;
    Object.entries(list).forEach(([group, items]) => {
        const visible = store.hideCheckedGroceries ? items.filter(i => !i.isChecked) : items;
        if (!visible.length) return;
        html += `<div class="dept-header">${escapeHtml(group)}</div><div class="grocery-dept-card">`;

        visible.forEach(item => {
            const encName = encodeURIComponent(item.name).replace(/'/g, "%27");
            const encAlt = encodeURIComponent(item.alt || "").replace(/'/g, "%27");
            const packMain = item.packLabel || (item.weight > 0 ? `${item.weight} г` : "по вкусу");
            const partial = item.purchase?.neededGrams && (item.purchase.stockGrams || item.purchase.boughtGrams);
            const packSub = item.gramsSub ? `<div class="g-pack-sub ${item.checkHome ? "home-hint" : ""}">${escapeHtml(item.gramsSub).replaceAll(" · ", "<br>")}</div>` : "";
            const hasSubs = findInlineSubs(item.name, item.alt).length > 0;
            const waveHtml = item.waveLabel
                ? `<span class="wave-badge">${renderIcon("leaf", { size: 11 })}<span>${escapeHtml(item.waveLabel)}</span></span>`
                : "";

            html += `
                <div class="grocery-row ${item.isChecked ? "checked" : ""}" onclick="toggleGroceryItem('${encName}')">
                    <div class="g-left">
                        <button type="button" class="custom-checkbox" aria-label="${escapeHtml(item.name)}: ${item.isChecked ? "снять отметку" : "отметить купленным"}" aria-pressed="${item.isChecked}" onclick="event.stopPropagation(); toggleGroceryItem('${encName}')">${item.isChecked ? renderIcon("check", { size: 12, strokeWidth: 2.4 }) : ""}</button>
                        <div class="nx-minw0">
                            <div class="g-title">${escapeHtml(item.name)}${waveHtml}</div>
                            ${partial ? `<div class="g-missing" hidden>не хватает ${escapeHtml(String(item.purchase.neededGrams))} г</div>` : ""}
                            ${item.note ? `<div class="store-item-note">${escapeHtml(item.note)}</div>` : ""}
                            <div class="g-meta-dishes">${escapeHtml(item.dishes || "")}${item.isDeferred ? " · отложено" : ""}${item.isChecked && item.checkedBy ? ` · взял(а) ${escapeHtml(item.checkedBy)}` : ""}</div>
                            <div class="g-inline-actions">
                                <button type="button" class="sub-trigger-btn sub-trigger-btn--pantry" onclick="event.stopPropagation(); markGroceryAsPantry('${encName}')">${renderIcon("fridge", { size: 12 })}<span>Есть дома</span></button>
                                ${hasSubs ? `<button type="button" class="sub-trigger-btn" onclick="event.stopPropagation(); openSubstitutionModal('${encName}', '${encAlt}')">${renderIcon("swap", { size: 12 })}<span>Заменить</span></button>` : ""}
                                ${item.hasManual ? `<button type="button" class="sub-trigger-btn" onclick="event.stopPropagation(); removeManualGroceryItem('${encName}')">Убрать ручную запись</button>` : ""}
                            </div>
                        </div>
                    </div>
                    <div class="g-weight-col">
                        <div class="g-pack-main">${escapeHtml(packMain)}</div>
                        ${packSub}
                        <div class="g-pack-price">${groceryPriceLabel(item.purchase)}</div>
                        <button type="button" class="grocery-edit text-btn" onclick="event.stopPropagation(); openGroceryInputs('${encName}')">Цена и запас</button>
                    </div>
                </div>`;
        });
        html += `</div>`;
    });

    if (pantryNames.length) {
        html += `<div class="grocery-group grocery-group--pantry">
            <div class="grocery-group-head">
                <span>Уже есть дома</span>
                <span class="grocery-group-cnt">${pantryNames.length}</span>
            </div>`;
        pantryNames.forEach(pName => {
            const pEnc = encodeURIComponent(pName).replace(/'/g, "%27");
            const stock = covered.get(pName);
            html += `
                <div class="grocery-row grocery-row--pantry">
                    <div class="g-left">
                        <div class="custom-checkbox" style="border-color:var(--nx-mint); background:var(--nx-mint-dim, rgba(94,194,138,0.15));">${renderIcon("check", { size: 12, strokeWidth: 2.4 })}</div>
                        <div class="nx-minw0">
                            <div class="g-title">${escapeHtml(pName)}</div>
                            <div class="g-meta-dishes">${stock ? `Дома ${stock.stockGrams} г · нужно ${stock.requiredGrams} г · останется ${stock.leftoverGrams} г` : "Старая отметка · количество не указано"}</div>
                        </div>
                    </div>
                    ${stock
                        ? `<button type="button" class="grocery-edit text-btn" onclick="openGroceryInputs('${pEnc}')">Цена и запас</button>`
                        : `<button type="button" class="sub-trigger-btn" onclick="unmarkGroceryFromPantry('${pEnc}')">Убрать отметку</button>`}
                </div>`;
        });
        html += `</div>`;
    }

    container.innerHTML = html || `<div class="hint-ref-box nx-text-center">Все покупки отмечены</div>`;
    if (range.missingDates.length && !all.length && !unknown.length) container.textContent="Нет покупок по заполненным дням.";
    const gaps=family?[]:range.days.filter(d=>!d.meals?.length);
    const missing=document.createElement("details");
    if(gaps.length>1){
        const summary=document.createElement("summary");
        summary.textContent="Заполнить пропуски в меню";
        missing.className="nx-missing-days";
        missing.append(summary);
        container.append(missing);
    }
    for (const day of gaps) {
        const fill = document.createElement("button");
        fill.className="nx-v15-pill";
        fill.textContent="Составить меню · "+day.short;
        fill.onclick=async()=>{
            if (appState.weekPlan[day.dayIndex]!==day || day.meals?.length) return;
            try {
                if (await runDailyPlanWithLoader("Составляю меню",day.dayIndex)) renderApp();
            } catch(e) {showToast(e.message);}
        };
        if(gaps.length>1) missing.append(fill);
        else container.append(fill);
    }
}

let activeSubSourceName = null;
let activeSubOptions = [];



export function unmarkGroceryFromPantry(encName) {
    const name = decodeURIComponent(encName || "").trim();
    if (!name) return;
    if (appState.pantryItems) delete appState.pantryItems[name];
    if (appState.groceryInputs?.[name]) delete appState.groceryInputs[name].stockGrams;
    rebuildGroceryList();
    saveState();
    hapticSelect();
    renderGroceriesList();
    showToast(`«${name}» возвращено в список покупок`);
}

export function markGroceryAsPantry(encName) {
    window.openGroceryInputs?.(encName, "stock");
}

export function openSubstitutionModal(encName, encAlt = "") {
    activeSubSourceName = decodeURIComponent(encName);
    activeSubOptions = findInlineSubs(activeSubSourceName, decodeURIComponent(encAlt || ""));
    const countDishes = o => new Set(grocerySubstitutionMatches(activeSubSourceName, o).map(({ meal }) => meal)).size;
    const opts = activeSubOptions.map((o, idx) => ({ ...o, idx, count: countDishes(o) })).filter(o => o.count);

    document.getElementById("sub-modal-source-label").innerText = `Заменить «${activeSubSourceName}» в моём меню: ${getGroceryRangeLabel()}. Вернуть продукт можно в карточке блюда.`;
    const box = document.getElementById("sub-options-container");
    box.innerHTML = opts.length ? opts.map(o => `
        <button type="button" class="sub-option-card nx-w-full" onclick="applyIngredientSubstitution(${o.idx})" aria-label="Заменить на ${escapeHtml(o.target)}, блюд: ${o.count}">
            <div class="nx-row-between">
                <strong class="choice-title">${escapeHtml(o.target)}</strong>
                <span class="precision-pill">${escapeHtml(o.eq || "Аналог")}</span>
            </div>
            <div class="choice-sub">${escapeHtml(o.note || "Равноценная замена из справочника")} · Блюд: ${o.count}</div>
            ${(o.dKcal !== 0 || o.dP !== 0) ? `
            <div class="sub-delta-row">
                <span class="nx-text-accent">${o.dKcal > 0 ? "+" : ""}${o.dKcal} ккал/100 г</span>
                <span>Б: ${o.dP > 0 ? "+" : ""}${o.dP} г</span>
                <span>Ж: ${o.dF > 0 ? "+" : ""}${o.dF} г</span>
            </div>` : ""}
        </button>`).join("") : `<div class="hint-ref-box">Нет подходящих замен в выбранном периоде.</div>`;

    document.getElementById("substitution-modal").classList.remove("hidden");
    haptic("light");
}

export function applyIngredientSubstitution(optIdx) {
    if (!activeSubSourceName) return;
    const chosen = activeSubOptions[optIdx];
    if (!chosen) return;

    const replacedCount = applyGrocerySubstitution(activeSubSourceName, chosen);
    if (!replacedCount) { showToast("Нет подходящих блюд в выбранном периоде."); return; }

    rebuildGroceryList();
    saveState();
    renderApp();
    closeModal("substitution-modal");
    if (store.inStoreFullscreen && typeof window.renderStoreModeView === "function") {
        window.renderStoreModeView();
    }
    showToast(`Заменено на «${chosen.target.split("(")[0].trim()}» (${formatCountRu(replacedCount, "блюдо", "блюда", "блюд")})`);
    haptic("medium");
}

function buildPlainGroceryText() {
    const lines = [`NutriX · Список покупок · ${getGroceryRangeLabel()}`];
    Object.entries(appState.groceryList || {}).forEach(([group, items]) => {
        const pending = items.filter(i => !i.isChecked && !i.isDeferred);
        if (!pending.length) return;
        lines.push(`\n${group}:`);
        pending.forEach(i => {
            const pack = i.packLabel ? ` — ${i.packLabel}` : "";
            const sub = i.gramsSub ? ` (${i.gramsSub})` : "";
            lines.push(`• ${i.name}${pack}${sub}`);
        });
    });
    if (store.groceryScope === "family" && isFamilyActive()) {
        const pending = getFamilyStoreUrgents().filter(item => !item.checked);
        if (pending.length) {
            lines.push("\nСемейные дозаказы:");
            for (const item of pending) lines.push(`• ${item.name}${item.note ? " (" + item.note + ")" : ""}`);
        }
    }
    return lines.join("\n");
}

export function copyGroceriesToClipboard() {
    const text = buildPlainGroceryText();
    const fallbackCopy = () => {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        try { document.execCommand("copy"); showToast("Список покупок скопирован"); }
        catch (e) { showToast("Не удалось скопировать"); }
        document.body.removeChild(ta);
    };
    if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text).then(() => showToast("Список покупок скопирован")).catch(fallbackCopy);
    } else {
        fallbackCopy();
    }
    haptic("medium");
}

export function shareGroceriesToTelegram() {
    return window.openWeekSheet("share");
}

/* =========================================================================
   УПРОЩЁННЫЙ ТРЕКЕР ВОДЫ (БЕЗ ПСЕВДОНАУЧНЫХ КОЭФФИЦИЕНТОВ)
   ========================================================================= */
export function computeDailyWaterGoalMl() {
    const u = appState.user;
    if (!u) return 2500;
    const base = Number(u.weight) * 35;
    const actScore = u.activityScore ?? palToActivityScore(u.activityLevel);
    const bonus = Math.max(0, (actScore - 1) * 75);
    return Math.round((base + bonus) / 50) * 50;
}

export function quickAddWater250() {
    logWaterIntake(250, true);
}

export function openWaterModal() {
    renderWaterModal();
    const modal = document.getElementById("water-modal");
    modal.classList.remove("hidden");
    modal.onkeydown = event => {
        if (event.key !== "Tab") return;
        const first = modal.querySelector(".water-glass-btn");
        const last = modal.querySelector(".btn-submit");
        if (event.target === (event.shiftKey ? first : last)) {
            event.preventDefault();
            (event.shiftKey ? last : first).focus();
        }
    };
    modal.oncancel = event => {
        event.preventDefault();
        closeModal("water-modal");
    };
    modal.onclose = () => syncTelegramBackButton(Boolean(store.activeDetailMealId));
    modal.showModal();
    syncTelegramBackButton(true);
    haptic("light");
}

export function logWaterIntake(ml, isGlass = false) {
    const amount = Number(ml);
    if (!Number.isFinite(amount) || amount <= 0) return;
    const amountMl = Math.max(50, Math.round(amount));
    const today = getTodayStr();
    if (!appState.waterLog) appState.waterLog = {};
    if (!appState.waterHistory) appState.waterHistory = {};
    if (!Array.isArray(appState.waterHistory[today])) appState.waterHistory[today] = [];

    const time = new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
    appState.waterHistory[today].push({ time, ml: amountMl, ...(isGlass ? { glass: true } : {}) });
    appState.waterLog[today] = Number((Number(appState.waterLog[today] || 0) + amountMl / 1000).toFixed(3));

    saveState();
    renderHomeOverview();
    renderWaterModal();
    showToast(isGlass ? "+ стакан воды (≈250 мл)" : `+${amountMl} мл воды`);
    haptic("medium");
}

export function undoLastWater() {
    const today = getTodayStr();
    const hist = appState.waterHistory?.[today];
    if (!hist?.length) return;
    const last = hist.pop();
    const deltaMl = Number(last.ml ?? last.effMl) || 0;
    appState.waterLog[today] = Math.max(0, Number((Number(appState.waterLog?.[today] || 0) - deltaMl / 1000).toFixed(3)));
    saveState();
    renderHomeOverview();
    renderWaterModal();
    showToast(`Отменено: −${deltaMl} мл`);
    haptic("light");
}

export function renderWaterModal() {
    const goalMl = computeDailyWaterGoalMl();
    const today = getTodayStr();
    const curMl = Math.round(Number(appState.waterLog?.[today] || 0) * 1000);
    const pct = Math.min(100, Math.round((curMl / Math.max(1, goalMl)) * 100));
    const remMl = Math.max(0, goalMl - curMl);

    const u = appState.user || { weight: 70 };
    const baseMl = Math.round(u.weight * 35);
    const bonusMl = Math.max(0, goalMl - baseMl);

    document.getElementById("wm-pct-badge").innerText = `${pct}%`;
    document.getElementById("wm-norm-breakdown").innerText = `База ${baseMl} мл (${u.weight} кг) + активность +${bonusMl} мл`;
    document.getElementById("wm-cur-l").innerText = (curMl / 1000).toFixed(2);
    document.getElementById("wm-goal-l").innerText = (goalMl / 1000).toFixed(2);
    document.getElementById("wm-rem-text").innerText = remMl > 0 ? `До цели осталось ${remMl} мл` : "Суточная норма воды выполнена";

    const hist = (appState.waterHistory?.[today] || []).slice().reverse();
    document.getElementById("wm-undo").disabled = !hist.length;
    document.getElementById("wm-history-list").innerHTML = hist.length
        ? hist.map(h => {
            const val = Number(h.ml ?? h.effMl) || 0;
            return `<div class="science-row"><span style="color:var(--nx-text-muted);">${escapeHtml(h.time || "")}</span><strong>${h.glass ? `+ стакан (≈${val} мл)` : `+${val} мл`}</strong></div>`;
        }).join("")
        : `<div style="font-size:12px; color:var(--nx-text-muted); text-align:center; padding:8px 0;">Записей за сегодня пока нет</div>`;
}

/* =========================================================================
   УМНЫЙ CHECK-IN (EMA + ПРОВЕРКА СОБЛЮДЕНИЯ ПЛАНА >= 70% И <= 15%)
   ========================================================================= */
export function openCheckInModal() {
    document.getElementById("ci-weight-input").value = appState.user?.weight || 70;
    document.getElementById("ci-waist-input").value = appState.user?.waistCm || "";
    document.getElementById("ci-bf-input").value = appState.user?.bodyFatPct || "";
    document.getElementById("checkin-modal").classList.remove("hidden");
    haptic("light");
}

export function submitCheckIn() {
    const newWeight = parseFloat(document.getElementById("ci-weight-input").value);
    if (isNaN(newWeight) || newWeight < 35 || newWeight > 250) {
        showToast("Введите корректный вес (35–250 кг)");
        return;
    }

    const newWaist = parseFloat(document.getElementById("ci-waist-input").value) || null;
    const newBf = parseFloat(document.getElementById("ci-bf-input").value) || null;
    if (!validMeasurement("waistCm", document.getElementById("ci-waist-input").value)
        || !validMeasurement("bodyFatPct", document.getElementById("ci-bf-input").value)) return;
    if (!Array.isArray(appState.checkIns)) appState.checkIns = [];

    const today = getTodayStr();
    const sameDayIdx = appState.checkIns.findIndex(c => c.date === today);
    const record = { date: today, weight: newWeight, waist: newWaist, bf: newBf };
    if (sameDayIdx >= 0) appState.checkIns[sameDayIdx] = record;
    else appState.checkIns.push(record);

    appState.user.weight = newWeight;
    if (newWaist) appState.user.waistCm = newWaist;
    if (newBf) appState.user.bodyFatPct = newBf;

    const trend = computeSmoothedWeightTrend(appState.checkIns, today, appState.lastAutoAdjustDate);
    let msg = "Замер сохранён";
    let shouldAdjustCalories = false;
    let deltaKcal = 0;

    if (!trend.ready) {
        msg = "Замер сохранён · копим тренд веса (нужно 7–14 дней наблюдений)";
    } else if (appState.user.goal === "healthy") {
        msg = "Замер сохранён · режим здорового питания без коррекции веса";
    } else {
        const adherence = evaluatePlanAdherence(
            appState.dailyHistory,
            trend.refDate,
            trend.latestDate,
            appState.activeTargets?.dailyKcal || 2000
        );
        if (!adherence.isReliable) {
            msg = "Недостаточно данных по соблюдению плана для автокоррекции — просто продолжаем держать текущую норму";
        } else {
            const ratePct = trend.weeklyRatePct;
            const goal = appState.user.goal;
            shouldAdjustCalories = true;

            if (goal === "cut") {
                if (ratePct > -0.30) {
                    deltaKcal = -120;
                    msg = `Тренд EMA ${ratePct > 0 ? "+" : ""}${ratePct}%/нед — мягко убираем 120 ккал`;
                } else if (ratePct < -1.15) {
                    deltaKcal = +120;
                    msg = `Слишком быстрый спад (${ratePct}%/нед) — добавляем +120 ккал для мышц`;
                } else {
                    msg = `Отличный темп похудения по тренду EMA (${ratePct}%/нед)`;
                }
            } else if (goal === "bulk") {
                if (ratePct < 0.15) {
                    deltaKcal = +120;
                    msg = `Тренд EMA замедлился (${ratePct}%/нед) — добавляем +120 ккал`;
                } else if (ratePct > 0.70) {
                    deltaKcal = -100;
                    msg = `Набор быстрее нормы (+${ratePct}%/нед) — убираем 100 ккал`;
                } else {
                    msg = `Оптимальный набор массы (+${ratePct}%/нед по EMA)`;
                }
            } else if (goal === "maintain") {
                if (ratePct > 0.35) {
                    deltaKcal = -100;
                    msg = `Тренд вверх (+${ratePct}%/нед) — корректируем −100 ккал`;
                } else if (ratePct < -0.35) {
                    deltaKcal = +100;
                    msg = `Тренд вниз (${ratePct}%/нед) — возвращаем +100 ккал`;
                } else {
                    msg = "Средний вес почти не изменился";
                }
            }
        }
    }

    if (shouldAdjustCalories && deltaKcal !== 0) {
        appState.adaptiveOffsetKcal = Math.max(-350, Math.min(400, (appState.adaptiveOffsetKcal || 0) + deltaKcal));
        appState.lastAutoAdjustDate = today;
        const freshIdeal = calculateTargets(appState.user);
        const adjusted = scaleTargetsToKcal(freshIdeal, freshIdeal.dailyKcal + appState.adaptiveOffsetKcal);
        applySmoothTargetTransition(adjusted, "Коррекция по тренду веса (EMA)");
        rebuildUneatenMealsForWeek();
    } else if (shouldAdjustCalories) {
        appState.lastAutoAdjustDate = today;
    }

    saveState();
    renderApp();
    closeModal("checkin-modal");
    showToast(msg);
    NutriXPerf.notify("success");
}

/* =========================================================================
   МОДАЛКИ ЗАМЕНЫ БЛЮДА, «МОИ БЛЮДА» И ZERO GUILT AI
   ========================================================================= */
function catalogSlotIsPinned(meal) {
    return !meal.isExtra && !meal.isOffPlan && Boolean(appState.pinnedSlots?.[meal.name]);
}

function catalogSlotBlockReason(meal, master) {
    if (meal.prepared) return "Приготовлено. Сначала отмените приготовление в карточке.";
    if (meal.eaten) return "Уже съедено: сначала снимите отметку в дневнике.";
    if (!recipeMatchesUserConstraints(master, userForSlot(meal.slotKey))) return "Не подходит под ограничения этого приёма.";
    if (catalogSlotIsPinned(meal) && getUserPlanModes(appState.user).includes("quick") && !isQuickRecipe(master)) {
        return "Для замены закреплённого блюда в режиме «Быстро» нужен рецепт до 20 минут.";
    }
    return "";
}

export function openChooseMealSheet(fromCatalog = false) {
    if (!fromCatalog) pendingCatalogRecipeId = null;
    syncSelectedDayMeals();
    const master = fromCatalog && store.MASTER_RECIPES_DB.find(r => r.recipe_id === pendingCatalogRecipeId);
    const listEl = document.getElementById("choose-meal-list");
    const rows = (appState.meals || []).map(m => {
        const blocked = master ? catalogSlotBlockReason(m, master) : "";
        const note = blocked || (master && catalogSlotIsPinned(m) ? "Замена только на выбранную дату. Закрепление сохранится." : "");
        return `<button type="button" class="choice-card nx-cat-slot" ${blocked ? "disabled" : ""} onclick="handleMealChoiceClick('${escapeInlineJsString(m.id)}')">
            <span class="nx-minw0">
                <span class="choice-title">${escapeHtml(m.name)} · ${Number(m.kcal) || 0} ккал</span>
                <span class="choice-sub">${escapeHtml(m.dishTitle)}</span>
                ${note ? `<span class="choice-sub">${escapeHtml(note)}</span>` : ""}
            </span>
            ${renderIcon("chevronRight", { size: 17, className: "nx-text-accent" })}
        </button>`;
    }).join("");
    const date = getDateStrForWeekDay(store.selectedDayIndex, appState.weekStartDate);
    listEl.innerHTML = (master ? `<p class="modal-sub">Замена на ${escapeHtml(date)}</p>` : "") + (rows ||
        '<p class="hint-ref-box">На этот день ещё нет приёмов пищи. Соберите меню, затем вернитесь к рецепту.</p><button type="button" class="btn-submit" onclick="closeModal(&quot;choose-meal-modal&quot;); switchTab(&quot;meal-settings&quot;)">К настройкам меню</button>');
    document.getElementById("choose-meal-modal").classList.remove("hidden");
    listEl.querySelector?.("button:not(:disabled)")?.focus();
    haptic("light");
}

export function handleMealChoiceClick(mealId) {
    if (pendingCatalogRecipeId) {
        const master = store.MASTER_RECIPES_DB.find(r => r.recipe_id === pendingCatalogRecipeId);
        if (master) {
            applyMasterRecipeToMealSlot(mealId, master);
            return;
        }
        pendingCatalogRecipeId = null;
    }
    closeModal("choose-meal-modal");
    openEditMealModal(mealId);
}

function applyMasterRecipeToMealSlot(mealId, master) {
    syncSelectedDayMeals();
    const idx = appState.meals.findIndex(m => m.id === mealId);
    if (idx === -1) return;
    const cur = appState.meals[idx];
    const blocked = catalogSlotBlockReason(cur, master);
    if (blocked) { showToast(blocked); openChooseMealSheet(true); return; }
    if (cur.recipeId === master.recipe_id) { showToast("Этот рецепт уже выбран."); return; }
    const keepsWeeklyPin = catalogSlotIsPinned(cur);
    const date = getDateStrForWeekDay(store.selectedDayIndex, appState.weekStartDate);
    const apply = () => applyChosenRecipe(master, idx, cur, keepsWeeklyPin, date);
    if (keepsWeeklyPin) return afterConfirmation(`Заменить блюдо только на ${date}? Закрепление на остальные дни сохранится.`, "Заменить", apply);
    apply();
}

function applyChosenRecipe(master, idx, cur, keepsWeeklyPin, date) {
    const mealId = cur.id;
    rebalanceEditedDay(store.selectedDayIndex, cur.id, [master]);
    const updatedMeal = appState.meals[idx];
    if (updatedMeal?.recipeId !== master.recipe_id) { showToast("Не удалось применить рецепт к этому приёму."); return; }
    recordDatedPinReplacement(store.selectedDayIndex, cur, updatedMeal);
    pendingCatalogRecipeId = null;
    closeModal("choose-meal-modal");
    rebuildGroceryList();
    saveState();
    if (isSlotSharedInFamily(updatedMeal.slotKey)) {
        syncSharedMealToFamily(store.selectedDayIndex, updatedMeal.slotKey, updatedMeal.recipeId, updatedMeal.dishTitle, { silent: true });
    }
    scheduleFamilyProfileSync(false);
    renderApp();
    if (store.activeDetailMealId === mealId) openMealDetail(mealId);
    showToast(keepsWeeklyPin ? `Только на ${date}: ${updatedMeal.dishTitle}` : `Выбран рецепт: ${master.title_ru}`);
    haptic("medium");
}

function renderSavedCustomMealsInModal() {
    const section = document.getElementById("saved-custom-meals-section");
    const listEl = document.getElementById("saved-custom-meals-list");
    const countEl = document.getElementById("saved-meals-count");
    if (!section || !listEl) return;

    const list = Array.isArray(appState.savedCustomMeals) ? appState.savedCustomMeals : [];
    section.classList.toggle("hidden", list.length === 0);
    if (countEl) countEl.innerText = `${list.length} / ${MAX_SAVED_CUSTOM_MEALS}`;

    listEl.innerHTML = list.map(item => `
        <div class="saved-meal-row" onclick="applySavedCustomMealToSlot('${escapeInlineJsString(item.id)}')">
            <div class="nx-flex-1">
                <div class="cloud-sync-title">${escapeHtml(item.title)}</div>
                <div class="ing-meta">
                    <strong class="nx-text-accent">${Number(item.kcal) || 0} ккал</strong>
                    · Б ${Number(item.protein) || 0} / Ж ${Number(item.fat) || 0} / У ${Number(item.carbs) || 0} · ${Number(item.weight) || 250} г
                </div>
            </div>
            <button type="button" class="saved-meal-del" title="Удалить из Моих блюд" aria-label="Удалить" onclick="event.stopPropagation(); deleteSavedCustomMeal('${escapeInlineJsString(item.id)}')">${renderIcon("close", { size: 14 })}</button>
        </div>
    `).join("");
}

export function applySavedCustomMealToSlot(savedId) {
    const mealId = document.getElementById("edit-meal-id").value;
    const saved = (appState.savedCustomMeals || []).find(item => item.id === savedId);
    if (!mealId || !saved) return;
    if (saved.homeRecipe) return openPersonalEditor("recipe", saved, mealId);

    syncSelectedDayMeals();
    const meal = appState.meals.find(m => m.id === mealId);
    if (!meal) return;

    delete meal.homeRecipe;
    delete meal.prepared;
    meal.dishTitle = saved.title;
    meal.kcal = saved.kcal;
    meal.protein = saved.protein;
    meal.fat = saved.fat;
    meal.carbs = saved.carbs;
    meal.isCustom = true;
    meal.nutritionProvenance = saved.nutritionProvenance || null;
    meal.recipeId = "CUSTOM";
    meal.cookedWeightG = saved.nutritionProvenance?.kind === "usda" ? null : (saved.weight || 250);
    meal.rawWeightG = saved.weight || 250;
    meal.ingredients = saved.nutritionProvenance?.kind === "usda" ? [] : [{ name: saved.title, weight: saved.weight || 250, state: "готовый", dept: "Собственные блюда", yieldFactor: 1.0 }];
    meal.stepsStructured = [];

    if (!meal.isOffPlan && !meal.isExtra) rebalanceEditedDay(store.selectedDayIndex);
    rebuildGroceryList();
    saveDiaryDay();
    renderApp();
    closeModal("edit-meal-modal");
    if (store.activeDetailMealId === mealId) openMealDetail(mealId);
    showToast(`Вставлено из «Моих блюд»: ${saved.title.slice(0, 30)}`);
    haptic("medium");
}

export function deleteSavedCustomMeal(savedId) {
    appState.savedCustomMeals = (appState.savedCustomMeals || []).filter(item => item.id !== savedId);
    saveState();
    renderSavedCustomMealsInModal();
    showToast("Удалено из «Моих блюд»");
    haptic("light");
}

export function openEditMealModal(mealId) {
    syncSelectedDayMeals();
    const meal = appState.meals.find(m => m.id === mealId);
    if (!meal) return;
    if (meal.prepared) { showToast("Сначала отмените приготовление в карточке блюда."); return; }

    document.getElementById("edit-meal-id").value = mealId;
    document.getElementById("db-recipe-search-input").value = "";
    document.getElementById("db-recipe-search-results").classList.add("hidden");
    document.getElementById("edit-meal-input").value = "";
    document.getElementById("edit-meal-brand").value = "";
    document.getElementById("edit-meal-weight").value = Number(meal.cookedWeightG) > 0 ? meal.cookedWeightG : "";
    document.getElementById("edit-source-badge").classList.add("hidden");
    document.getElementById("manual-kcal").value = meal.kcal;
    document.getElementById("manual-p").value = meal.protein;
    document.getElementById("manual-f").value = meal.fat;
    document.getElementById("manual-c").value = meal.carbs;
    const cb = document.getElementById("save-to-my-meals-cb");
    if (cb) cb.checked = true;

    renderSavedCustomMealsInModal();
    const recipe = document.getElementById("edit-home-recipe");
    recipe.textContent = meal.homeRecipe ? "Изменить рецепт и порции" : "Свой рецепт";
    recipe.hidden = Boolean(meal.eaten || meal.isOffPlan);
    recipe.onclick = () => openPersonalEditor("recipe", meal, mealId);
    document.getElementById("edit-meal-modal").classList.remove("hidden");
    haptic("light");
}

export function quickSwapFromModal() {
    const mealId = document.getElementById("edit-meal-id").value;
    closeModal("edit-meal-modal");
    if (mealId) swapSingleMeal(mealId);
}

let _editSearchTimer;
export function searchMasterRecipesInModal(query) {
    clearTimeout(_editSearchTimer);
    _editSearchTimer = setTimeout(() => renderMasterRecipeSearch(query), 180);
}

function renderMasterRecipeSearch(query) {
    const box = document.getElementById("db-recipe-search-results");
    const q = (query || "").trim().toLowerCase();
    if (!box) return;
    if (q.length < 2) { box.classList.add("hidden"); return; }

    const hits = findRecipeMatches(q, 12);

    if (!hits.length) {
        box.innerHTML = `<div style="padding:10px; font-size:12px; color:var(--nx-text-muted); text-align:center;">Рецепты не найдены</div>`;
    } else {
        box.innerHTML = hits.map(r => `
            <div class="db-search-item" onclick="selectMasterRecipeInModal('${escapeInlineJsString(r.recipe_id)}')">
                <div style="font-size:13px; font-weight:700;">${escapeHtml(r.title_ru)}</div>
                <span style="font-size:11px; color:var(--nx-mint); white-space:nowrap;">${Math.round(r.nutrition?.serving_kcal || 400)} ккал</span>
            </div>`).join("");
    }
    box.classList.remove("hidden");
}

export function selectMasterRecipeInModal(recipeId) {
    const mealId = document.getElementById("edit-meal-id").value;
    const master = store.MASTER_RECIPES_DB.find(r => r.recipe_id === recipeId);
    closeModal("edit-meal-modal");
    if (mealId && master) applyMasterRecipeToMealSlot(mealId, master);
}

export async function runAccurateProductLookup() {
    const name = document.getElementById("edit-meal-input").value.trim();
    const brand = document.getElementById("edit-meal-brand").value.trim();
    const weight = Number(document.getElementById("edit-meal-weight").value);
    if (!Number.isFinite(weight) || weight <= 0 || weight > 10000) { showToast("Укажите вес порции в граммах"); return; }
    if (!name) { showToast("Введите название продукта"); return; }

    const btn = document.getElementById("ai-estimate-btn");
    const badge = document.getElementById("edit-source-badge");
    btn.disabled = true;
    btn.innerText = brand ? `Ищем «${brand}»…` : "Оценка КБЖУ…";

    let res;
    try { res = await calculateAccurateProductNutrition(name, brand, weight); }
    catch (e) { btn.disabled = false; btn.innerText = "Пересчитать КБЖУ"; showToast(e.message); return; }
    document.getElementById("manual-kcal").value = res.kcal;
    document.getElementById("manual-p").value = res.protein;
    document.getElementById("manual-f").value = res.fat;
    document.getElementById("manual-c").value = res.carbs;

    if (badge) {
        badge.classList.remove("hidden");
        badge.innerHTML = `${renderIcon("sparkles", { size: 13 })}<span>${escapeHtml(res.matchedLabel)}</span>${res.sourceUrl ? ` <a href="${escapeHtml(res.sourceUrl)}" target="_blank" rel="noopener noreferrer">Источник</a> · <a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noopener noreferrer">ODbL</a>` : ""}`;
    }
    btn.disabled = false;
    btn.innerHTML = `${renderIcon("sparkles", { size: 16, active: true })}<span>Пересчитать КБЖУ</span>`;
    haptic("medium");
}

function readManualMealValues(weightId, macroIds) {
    const weightText = document.getElementById(weightId)?.value.trim() || "";
    const weight = Number(weightText);
    if (!weightText || !Number.isFinite(weight) || weight <= 0 || weight > 10000) {
        showToast("Укажите вес порции в граммах: от 0 до 10 000 г, не включая ноль"); return null;
    }
    const values = macroIds.map(id => document.getElementById(id)?.value.trim() || "");
    if (values.some(v => !v || !Number.isFinite(Number(v)) || Number(v) < 0)) {
        showToast("Укажите все четыре значения КБЖУ; для нулевого значения введите 0"); return null;
    }
    const [kcal, protein, fat, carbs] = values.map(Number);
    if (kcal > weight * 9 || protein + fat + carbs > weight * 1.05) {
        showToast("КБЖУ превышают возможные значения для указанного веса. Проверьте порцию и единицы."); return null;
    }
    return {weight, kcal, protein, fat, carbs};
}

export async function submitEditMeal() {
    const mealId = document.getElementById("edit-meal-id").value;
    const name = document.getElementById("edit-meal-input").value.trim();
    const brand = document.getElementById("edit-meal-brand").value.trim();
    const input = readManualMealValues("edit-meal-weight", ["manual-kcal", "manual-p", "manual-f", "manual-c"]);
    if (!input) return;
    const {weight, kcal, protein: p, fat: f, carbs: c} = input;
    const shouldSaveToLibrary = Boolean(document.getElementById("save-to-my-meals-cb")?.checked);

    syncSelectedDayMeals();
    const meal = appState.meals.find(m => m.id === mealId);
    if (!meal) return;

    const title = name ? (brand ? `${name} (${brand})` : name) : meal.dishTitle;
    meal.dishTitle = title;
    delete meal.homeRecipe;
    delete meal.prepared;
    meal.kcal = kcal;
    meal.protein = p;
    meal.fat = f;
    meal.carbs = c;
    meal.isCustom = true;
    meal.nutritionProvenance = null;
    meal.recipeId = "CUSTOM";
    meal.cookedWeightG = weight;
    meal.rawWeightG = weight;
    meal.ingredients = [{ name: title, weight, state: "готовый", dept: "Собственные блюда", yieldFactor: 1.0 }];
    meal.stepsStructured = [];

    if (shouldSaveToLibrary && title) {
        saveCustomMealToLibrary({ title, kcal, protein: p, fat: f, carbs: c, weight });
    }

    if (!meal.isOffPlan && !meal.isExtra) rebalanceEditedDay(store.selectedDayIndex);
    rebuildGroceryList();
    saveDiaryDay();
    renderApp();
    closeModal("edit-meal-modal");
    if (store.activeDetailMealId === mealId) openMealDetail(mealId);
    showToast(shouldSaveToLibrary ? "Блюдо сохранено и добавлено в «Мои блюда»" : "Блюдо сохранено");
    haptic("medium");
}

export function openZeroGuiltModal() {
    if (!store.proStatus?.isPro && typeof window.openProModal === "function") {
        window.openProModal("Учёт еды вне плана Zero-Guilt «Переел?» доступен в NutriX PRO");
        return;
    }
    document.getElementById("zg-food-input").value = "";
    document.getElementById("zg-brand-input").value = "";
    document.getElementById("zg-weight-input").value = "";
    ["zg-kcal-override", "zg-p", "zg-f", "zg-c"].forEach(id => { document.getElementById(id).value = ""; });
    document.getElementById("zero-guilt-modal").classList.remove("hidden");
    haptic("light");
}

export async function submitZeroGuilt() {
    const food = document.getElementById("zg-food-input").value.trim();
    if (!food) { showToast("Опишите, что съели"); return; }

    const brand = document.getElementById("zg-brand-input").value.trim();
    const weight = Number(document.getElementById("zg-weight-input").value);
    if (!Number.isFinite(weight) || weight <= 0 || weight > 10000) { showToast("Укажите вес порции в граммах"); return; }
    const macroIds = ["zg-kcal-override", "zg-p", "zg-f", "zg-c"];
    const manual = macroIds.some(id => document.getElementById(id).value.trim() !== "");
    const manualValues = manual ? readManualMealValues("zg-weight-input", macroIds) : null;
    if (manual && !manualValues) return;

    const btn = document.getElementById("zg-submit-btn");
    btn.disabled = true;
    btn.innerText = "Добавляем…";

    let est = manualValues;
    if (!manual) {
        try { est = await calculateAccurateProductNutrition(food, brand, weight); }
        catch (e) { btn.disabled = false; btn.innerText = "Проверить запись"; showToast(e.message); return; }
    }

    btn.disabled = false;
    btn.innerText = "Проверить запись";
    const title = est.matchedLabel || (brand ? `${food} (${brand})` : food);
    return reviewIntake({...est, title, grams:weight, dayIndex:getTodayDayIndex()},()=>closeModal("zero-guilt-modal"));
}

/* =========================================================================
   АДМИН-ПАНЕЛЬ, БАЗА V4, WORKER И ОБЛАЧНАЯ СИНХРОНИЗАЦИЯ
   ========================================================================= */
export function updateDbStatusBadge() {
    const rEl = document.getElementById("db-stat-recipes");
    const sEl = document.getElementById("db-stat-subs");
    const aEl = document.getElementById("adm-db-count");
    if (rEl) rEl.innerText = `${store.MASTER_RECIPES_DB.length} рецептов`;
    if (sEl) sEl.innerText = `${getActiveSubTable().length} пар`;
    if (aEl) aEl.innerText = `${store.MASTER_RECIPES_DB.length}`;
}

export function initOwnerAdminVisibility() {
    document.getElementById("owner-admin-btn")?.classList.toggle("hidden", !isOwnerAdmin());
}

export function openAdminModal() {
    if (!isOwnerAdmin()) return;
    updateDbStatusBadge();
    document.getElementById("admin-modal").classList.remove("hidden");
    refreshAdminStats();
    refreshAdminProAccess();
    haptic("medium");
}

async function refreshAdminProAccess() {
    const status = document.getElementById("adm-pro-status");
    try {
        const res = await fetchWithTimeout(`${getWorkerUrl().replace(/\/$/, "")}/admin/pro-access`, { headers: getWorkerHeaders(false) });
        if (!res.ok) throw new Error("HTTP " + res.status);
        const data = await res.json();
        if (status) status.textContent = data.globalEnabled ? "PRO для всех включён" : "PRO для всех выключен";
    } catch (e) {
        if (status) status.textContent = "Управление недоступно: нужен обновлённый сервер и база (" + e.message + ")";
    }
}

async function updateAdminProAccess(body) {
    const status = document.getElementById("adm-pro-status");
    try {
        const res = await fetchWithTimeout(`${getWorkerUrl().replace(/\/$/, "")}/admin/pro-access`, {
            method: "POST", headers: getWorkerHeaders(true), body: JSON.stringify(body)
        });
        const result = await res.json();
        if (!res.ok) throw new Error(result.error || `HTTP ${res.status}`);
        await refreshAdminProAccess();
        showToast(body.scope === "global" ? "Общий доступ обновлён" : "Индивидуальный доступ обновлён");
        // Сервер — источник истины; статус текущего пользователя обновится при следующем запросе.
        await fetchProStatus();
    } catch (e) { if (status) status.textContent = `Не удалось изменить доступ: ${e.message}`; }
}
export function setAdminGlobalPro(enabled) { return updateAdminProAccess({ scope: "global", enabled }); }
export function setAdminUserPro(enabled) {
    const value = document.getElementById("adm-pro-user")?.value.trim() || "";
    if (!/^[1-9]\d{0,15}$/.test(value) || !Number.isSafeInteger(Number(value))) {
        const status = document.getElementById("adm-pro-status");
        if (status) status.textContent = "Укажите корректный числовой Telegram ID.";
        return;
    }
    return updateAdminProAccess({ scope: "user", enabled, targetTgId: Number(value) });
}

export function openDbModal() {
    updateDbStatusBadge();
    document.getElementById("db-modal").classList.remove("hidden");
    haptic("light");
}

export function openWorkerModal() {
    document.getElementById("worker-url-input").value = getWorkerUrl();
    document.getElementById("worker-modal").classList.remove("hidden");
    haptic("light");
}

export function saveWorkerUrl() {
    const val = document.getElementById("worker-url-input").value.trim();
    if (val) setWorkerUrl(val);
    closeModal("worker-modal");
    showToast("URL воркера обновлён");
}

export async function handleDatabaseFileUpload(input) {
    const file = input?.files?.[0];
    if (!file) return;
    try {
        const text = await file.text();
        const json = JSON.parse(text);
        const parsed = json?.v === "4-lite" ? parseLiteMasterJson(json) : parseRelationalMasterJson(json);
        if (parsed && parsed.length > 0) {
            store.MASTER_RECIPES_DB = parsed;
            await saveMasterDbToIndexedDb(parsed, store.DYNAMIC_SUBS_V4);
            updateDbStatusBadge();
            CloudSync.rehydratePendingWeek();
            closeModal("db-modal");
            showToast(`Загружено ${parsed.length} рецептов`);
        } else {
            showToast("Неизвестный формат JSON");
        }
    } catch (e) {
        showToast(e instanceof RangeError ? e.message : "Ошибка чтения файла базы");
    }
}

export async function refreshAdminStats() {
    const logEl = document.getElementById("adm-log-box");
    const url = getWorkerUrl().replace(/\/$/, "");
    const t0 = performance.now();
    logEl.innerText = `[${new Date().toLocaleTimeString()}] Опрос ${url}/admin/stats…`;

    try {
        const res = await fetchWithTimeout(`${url}/admin/stats`, {
            headers: getWorkerHeaders(false)
        });
        const ms = Math.round(performance.now() - t0);
        document.getElementById("adm-worker-ping").innerText = `${ms} мс`;

        if (res.ok) {
            const st = await res.json();
            document.getElementById("adm-online").innerText = String(st.online_5m ?? 1);
            document.getElementById("adm-total-users").innerText = String(st.total_users ?? 1);
            logEl.innerText = [
                `[OK] Latency: ${ms} ms | Platform: ${tg?.platform || "web"}`,
                `Online (5 min): ${st.online_5m ?? 1} | Total unique: ${st.total_users ?? 1}`,
                `AI requests: ${st.ai_requests ?? 0} | Recipes in RAM: ${store.MASTER_RECIPES_DB.length}`,
                `CloudStorage: ${CloudSync.isSupported() ? "ACTIVE" : "OFF"} | Theme: ${appState.theme}`
            ].join("\n");
        } else {
            logEl.innerText = `[WARN] HTTP ${res.status}. Проверьте верификацию X-Telegram-Init-Data в worker.js.\nRecipes in RAM: ${store.MASTER_RECIPES_DB.length}`;
        }
    } catch (e) {
        document.getElementById("adm-worker-ping").innerText = "ERR";
        logEl.innerText = `[ERR] Worker недоступен: ${e.message}`;
    }
}

export function inspectCloudStorageAdmin() {
    const logEl = document.getElementById("adm-log-box");
    if (!CloudSync.isSupported()) {
        logEl.innerText = "Telegram CloudStorage недоступен вне Telegram.";
        return;
    }
    tg.CloudStorage.getKeys((err, keys) => {
        logEl.innerText = err ? `Ошибка: ${err}` : `CloudStorage keys (${keys.length}): ${keys.join(", ")}`;
    });
}

export function simulateCheckInPromptAdmin() {
    if (appState.checkIns?.length) {
        const d = new Date();
        d.setDate(d.getDate() - 8);
        appState.checkIns[appState.checkIns.length - 1].date = d.toISOString().slice(0, 10);
        saveState();
        renderHomeOverview();
        closeModal("admin-modal");
        switchTab("home");
        showToast("Баннер контрольного замера активирован");
    }
}

export function resetAllAppStateAdmin() {
    afterConfirmation("Сбросить локальные данные NutriX на этом устройстве?", "Сбросить", () => {
        localStorage.removeItem(STORAGE_KEY);
        localStorage.removeItem(STORAGE_KEY + ":home-layout");
        localStorage.removeItem(WELCOME_KEY);
        location.reload();
    }, true);
}


/* =========================================================================
   ДОБАВЛЕНИЕ ДОПОЛНИТЕЛЬНОГО ПРИЁМА ПИЩИ В ДЕНЬ (ПУНКТ 13)
   ========================================================================= */
let selectedUsdaReference = null;
let addMealBalanceMode = "fit"; // "fit" | "extra"

export function selectAddMealSlotName(label, btnEl) {
    const inp = document.getElementById("add-meal-slot-name");
    if (inp) inp.value = label;
    document.querySelectorAll("#add-meal-slot-chips .q-chip").forEach(b => b.classList.remove("active"));
    if (btnEl) btnEl.classList.add("active");
    hapticSelect();
}

export function setAddMealBalanceMode(mode) {
    addMealBalanceMode = mode === "extra" ? "extra" : "fit";
    document.getElementById("add-mode-fit")?.classList.toggle("active", addMealBalanceMode === "fit");
    document.getElementById("add-mode-extra")?.classList.toggle("active", addMealBalanceMode === "extra");
    hapticSelect();
}

function renderSavedMealsInAddModal() {
    const section = document.getElementById("add-saved-meals-section");
    const listEl = document.getElementById("add-saved-meals-list");
    if (!section || !listEl) return;
    const saved = Array.isArray(appState.savedCustomMeals) ? appState.savedCustomMeals : [];
    if (!saved.length) {
        section.classList.add("hidden");
        return;
    }
    section.classList.remove("hidden");
    listEl.innerHTML = saved.map(item => `
        <button type="button" class="saved-meal-row" onclick="addSavedCustomMealAsNew('${escapeInlineJsString(item.id)}')">
            <div class="nx-flex-1">
                <div class="cloud-sync-title">${escapeHtml(item.title)}</div>
                <div class="ing-meta">${Number(item.kcal)} ккал · Б ${Number(item.protein)} · Ж ${Number(item.fat)} · У ${Number(item.carbs)}</div>
            </div>
            ${renderIcon("plus", { size: 16, className: "nx-text-accent", strokeWidth: 1.8 })}
        </button>`).join("");
}

export function invalidateAddSource() {
    selectedUsdaReference = null;
    document.getElementById("add-source-badge")?.classList.add("hidden");
}

export function selectUsdaReference(fdcId) {
    const raw = document.getElementById("add-meal-weight")?.value.trim() || "";
    const result = scaleUsdaReference(fdcId, Number(raw));
    if (!raw || !result) { showToast("Сначала укажите вес сырого продукта в граммах"); return; }
    const {food, weightG, kcal, protein, fat, carbs} = result;
    document.getElementById("add-meal-title").value = food.nameRu;
    document.getElementById("add-meal-brand").value = "";
    for (const [id, value] of [["add-kcal",kcal],["add-p",protein],["add-f",fat],["add-c",carbs]]) document.getElementById(id).value = value;
    selectedUsdaReference = {fdcId: food.fdcId, title: food.nameRu, weightG, kcal, protein, fat, carbs};
    const badge = document.getElementById("add-source-badge");
    badge.innerHTML = `Справочный состав сырого продукта · <a href="https://fdc.nal.usda.gov/food-details/${food.fdcId}/nutrients" target="_blank" rel="noopener noreferrer">USDA FDC ${food.fdcId}</a> · апрель 2026. Не является этикеткой; после приготовления состав может измениться.`;
    badge.classList.remove("hidden");
}

export async function reviewIntake(data,close) {
    return openPersonalEditor("eaten",data,null,close);
}

async function openPersonalEditor(mode, saved, mealId, close) {
    try {
        const {openEditor} = await import("./mealEditor.js");
        openEditor(mode, saved, mealId, {
            back:syncTelegramBackButton,
            commit(idx) {
                syncSelectedDayMeals();
                rebuildGroceryList();
                saveDiaryDay(idx);
                if (close) close();
                else closeModal(mealId ? "edit-meal-modal" : "add-meal-modal");
                renderApp();
                if (store.activeDetailMealId) openMealDetail(store.activeDetailMealId);
            }
        });
    } catch (error) {
        console.error("Meal editor",error.name);
        showToast("Не удалось открыть форму. Попробуйте ещё раз.");
    }
}

export function openAddMealModal() {
    document.getElementById("add-home-recipe").onclick = () => openPersonalEditor("recipe");
    document.getElementById("add-eaten-food").onclick = () => openPersonalEditor("eaten");
    selectedUsdaReference = null;
    const referenceList = document.getElementById("usda-reference-list");
    if (referenceList) referenceList.innerHTML = USDA_REFERENCE.records.map(food => `<button type="button" class="db-search-item" onclick="selectUsdaReference('${food.fdcId}')"><span>${escapeHtml(food.nameRu)}</span></button>`).join("");
    addMealBalanceMode = "fit";
    document.getElementById("add-mode-fit")?.classList.add("active");
    document.getElementById("add-mode-extra")?.classList.remove("active");
    const slotInp = document.getElementById("add-meal-slot-name");
    if (slotInp) slotInp.value = "Перекус";
    document.querySelectorAll("#add-meal-slot-chips .q-chip").forEach((b, idx) => b.classList.toggle("active", idx === 0));

    ["add-recipe-search-input", "add-meal-title", "add-meal-brand", "add-meal-weight", "add-kcal", "add-p", "add-f", "add-c"]
        .forEach(id => { const el = document.getElementById(id); if (el) el.value = ""; });
    document.getElementById("add-recipe-search-results")?.classList.add("hidden");
    document.getElementById("add-source-badge")?.classList.add("hidden");

    renderSavedMealsInAddModal();
    document.getElementById("add-meal-modal")?.classList.remove("hidden");
    haptic("light");
}

function insertExtraMealIntoSelectedDay(newMeal) {
    syncSelectedDayMeals();
    const dayObj = appState.weekPlan?.[store.selectedDayIndex];
    if (!dayObj) return;

    dayObj.meals.push(newMeal);
    syncSelectedDayMeals();
    rebuildGroceryList();
    saveDiaryDay();
    renderApp();
    closeModal("add-meal-modal");
    showToast(`Добавлено: ${newMeal.dishTitle.slice(0, 32)} (+${newMeal.kcal} ккал)`);
    NutriXPerf.notify("success");
}

export function addSavedCustomMealAsNew(savedId) {
    const item = (appState.savedCustomMeals || []).find(s => s.id === savedId);
    if (!item) return;
    if (item.homeRecipe) return openPersonalEditor("recipe",item);
    const slotName = (document.getElementById("add-meal-slot-name")?.value || "Перекус").trim() || "Перекус";
    const w = Number(item.weight) || 220;
    const usda = item.nutritionProvenance?.kind === "usda";
    insertExtraMealIntoSelectedDay({
        id: `extra_${Date.now()}`,
        name: slotName,
        slotKey: "snack",
        recipeId: "CUSTOM",
        dishTitle: item.title,
        shortDescription: "Добавлено из «Моих блюд».",
        primaryCategory: "Мои блюда",
        cuisine: "Своё блюдо",
        prepTime: "Своё",
        kcal: Number(item.kcal),
        protein: Number(item.protein),
        fat: Number(item.fat),
        carbs: Number(item.carbs),
        fiber: null,
        nutritionProvenance: item.nutritionProvenance || null,
        rawWeightG: w,
        cookedWeightG: usda ? null : w,
        shelfLifeHours: 24,
        eaten: false,
        isCustom: true,
        isOffPlan: false,
        isExtra: true,
        ingredients: usda ? [] : [{ name: item.title, weight: w, state: "готовый", dept: "Собственные блюда", yieldFactor: 1.0 }],
        stepsStructured: []
    });
}

let _addSearchTimer;
export function searchRecipesInAddModal(query) {
    clearTimeout(_addSearchTimer);
    _addSearchTimer = setTimeout(() => renderAddRecipeSearch(query), 180);
}

function renderAddRecipeSearch(query) {
    const box = document.getElementById("add-recipe-search-results");
    if (!box) return;
    const q = (query || "").trim().toLowerCase();
    if (q.length < 2) {
        box.classList.add("hidden");
        return;
    }
    const hits = findRecipeMatches(q, 10);

    if (!hits.length) {
        box.innerHTML = `<div style="padding:10px 12px; font-size:12px; color:var(--nx-text-muted);">Ничего не нашлось — введи продукт ниже.</div>`;
        box.classList.remove("hidden");
        return;
    }

    box.innerHTML = hits.map(r => `
        <div class="db-search-item" onclick="addMasterRecipeAsNew('${escapeInlineJsString(r.recipe_id)}')">
            <div class="nx-flex-1">
                <div class="cloud-sync-title">${escapeHtml(r.title_ru)}</div>
                <div class="ing-meta">${Math.round(r.nutrition?.serving_kcal || 350)} ккал · ${r.total_time_min || 15} мин</div>
            </div>
            ${renderIcon("plus", { size: 16, className: "nx-text-accent", strokeWidth: 1.8 })}
        </div>`).join("");
    box.classList.remove("hidden");
}

export function addMasterRecipeAsNew(recipeId) {
    const master = store.MASTER_RECIPES_DB.find(r => r.recipe_id === recipeId);
    if (!master) return;
    const slotName = (document.getElementById("add-meal-slot-name")?.value || "Перекус").trim() || "Перекус";
    const targetKcal = Math.round(master.nutrition?.serving_kcal || 350);
    const meal = scaleMasterRecipeToMeal(master, slotName, "snack", `extra_${Date.now()}`, targetKcal);
    meal.isExtra = true;
    insertExtraMealIntoSelectedDay(meal);
}

export async function runAddMealLookup() {
    invalidateAddSource();
    const title = (document.getElementById("add-meal-title")?.value || "").trim();
    const brand = (document.getElementById("add-meal-brand")?.value || "").trim();
    const weight = Number(document.getElementById("add-meal-weight")?.value);
    if (!Number.isFinite(weight) || weight <= 0 || weight > 10000) { showToast("Укажите вес порции в граммах"); return; }
    if (!title) { showToast("Введи название продукта или блюда"); return; }

    const btn = document.getElementById("add-ai-btn");
    const badge = document.getElementById("add-source-badge");
    if (btn) { btn.disabled = true; btn.innerText = "Ищем КБЖУ…"; }

    let res;
    try { res = await calculateAccurateProductNutrition(title, brand, weight); }
    catch (e) { if (btn) { btn.disabled = false; btn.innerText = "Найти КБЖУ"; } showToast(e.message); return; }
    document.getElementById("add-kcal").value = res.kcal;
    document.getElementById("add-p").value = res.protein;
    document.getElementById("add-f").value = res.fat;
    document.getElementById("add-c").value = res.carbs;

    if (badge) {
        badge.innerHTML = `${renderIcon("sparkles", { size: 13 })}<span>${escapeHtml(res.matchedLabel)}</span>${res.sourceUrl ? ` <a href="${escapeHtml(res.sourceUrl)}" target="_blank" rel="noopener noreferrer">Источник</a> · <a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noopener noreferrer">ODbL</a>` : ""}`;
        badge.classList.remove("hidden");
    }
    if (btn) {
        btn.disabled = false;
        btn.innerHTML = `${renderIcon("sparkles", { size: 16, active: true })}<span>Найти КБЖУ (база / AI)</span>`;
    }
    haptic("light");
}

export async function submitAddMeal() {
    const slotName = (document.getElementById("add-meal-slot-name")?.value || "Перекус").trim() || "Перекус";
    const title = (document.getElementById("add-meal-title")?.value || "").trim();
    const brand = (document.getElementById("add-meal-brand")?.value || "").trim();
    if (!title) { showToast("Введи название блюда или выбери его из списка выше"); return; }
    const input = readManualMealValues("add-meal-weight", ["add-kcal", "add-p", "add-f", "add-c"]);
    if (!input) return;
    const {weight, kcal, protein, fat, carbs} = input;

    const fullTitle = brand ? `${title} (${brand})` : title;
    const selected = selectedUsdaReference;
    const sourceStillMatches = Boolean(selected && !brand && title === selected.title && weight === selected.weightG &&
        kcal === selected.kcal && protein === selected.protein && fat === selected.fat && carbs === selected.carbs);
    if (document.getElementById("add-save-to-my-meals-cb")?.checked) {
        saveCustomMealToLibrary({ title: fullTitle, kcal, protein, fat, carbs, weight, nutritionProvenance: sourceStillMatches ? {kind:"usda", fdcId:selected.fdcId} : null });
    }

    insertExtraMealIntoSelectedDay({
        id: `extra_${Date.now()}`,
        name: slotName,
        slotKey: "snack",
        recipeId: "CUSTOM",
        dishTitle: fullTitle,
        shortDescription: "Добавлено вручную.",
        primaryCategory: "Мои блюда",
        cuisine: "Своё блюдо",
        prepTime: "Своё",
        kcal, protein, fat, carbs,
        fiber: null,
        nutritionProvenance: sourceStillMatches ? {kind:"usda", fdcId:selected.fdcId} : null,
        rawWeightG: weight,
        cookedWeightG: sourceStillMatches ? null : weight,
        shelfLifeHours: 24,
        eaten: false,
        isCustom: true,
        isOffPlan: false,
        isExtra: true,
        ingredients: sourceStillMatches ? [] : [{ name: fullTitle, weight, state: "готовый", dept: "Собственные блюда", yieldFactor: 1.0 }],
        stepsStructured: []
    });
}

export async function forceCloudSyncNow() {
    if (store.cloudSyncStatus === "conflictMany") {
        if (await CloudSync.pull()) renderApp();
        return;
    }
    if (store.cloudSyncStatus === "conflict") {
        if (!await askForConfirmation("Открыть облачную версию дневника? Перед заменой текущий дневник сохранится в отдельной копии на этом устройстве.", "Восстановить")) return;
        const restored = await CloudSync.pull({ restore: true });
        if (restored) renderApp();
        showToast(restored ? "Открыта облачная версия. Местная копия доступна в профиле." : "Не удалось восстановить облачную версию. Дневник на этом устройстве сохранён.");
        return;
    }
    if (store.cloudSyncStatus === "readError") {
        if (await CloudSync.pull()) {
            renderApp();
            return;
        }
        if (["readError", "conflict", "conflictMany"].includes(store.cloudSyncStatus)) return;
    }
    const ok = await CloudSync.push();
    showToast(ok ? "Данные сохранены в облако Telegram" : "Не удалось сохранить — проверь сеть или открой в Telegram");
    haptic("medium");
}

export async function triggerAutoFetchMasterDb(notify = true) {
    const ok = await tryAutoFetchMasterDb(notify);
    if (ok && notify) closeModal("db-modal");
    return ok;
}
/* =========================================================================
   UI-КОНТРОЛЛЕР РЕЖИМА «СЕМЬЯ» (МОДАЛКИ, ИНВАЙТЫ, ПОРЦИИ, ГОЛОСОВАНИЕ)
   ========================================================================= */
let familyDraftSlots = ["dinner"];

export function renderProfileFamilyCard() {
    const card = document.getElementById("profile-family-card");
    const titleEl = document.getElementById("prof-family-title");
    const subEl = document.getElementById("prof-family-sub");
    if (!card || !titleEl || !subEl) return;

    if (isFamilyActive()) {
        const fam = familyStore.family;
        const cnt = fam.members?.length || 1;
        const slotsText = (fam.sharedSlots || ["dinner"]).map(k => FAMILY_SLOT_LABELS[k] || k).join(", ");
        card.classList.add("active");
        titleEl.innerText = `Семья «${fam.name}»`;
        subEl.innerText = `${formatCountRu(cnt, "участник", "участника", "участников")} · ${slotsText || "общая корзина"} · Co-op ${fam.coopStreak || 0} дн.`;
    } else {
        card.classList.remove("active");
        titleEl.innerText = "Режим «Семья»";
        subEl.innerText = "Готовьте одну кастрюлю под разные КБЖУ и ведите живую корзину покупок.";
    }
}

export function openFamilyModal() {
    renderFamilyModal();
    document.getElementById("family-modal")?.classList.remove("hidden");
    if (tg?.initData) fetchFamilyState(true).then(() => renderFamilyModal());
    if (isFamilyActive()) maybeShowNikoHint("family");
    haptic("light");
}

export function switchFamilySetupTab(tab) {
    const isCreate = tab !== "join";
    document.getElementById("fam-tab-create")?.classList.toggle("active", isCreate);
    document.getElementById("fam-tab-join")?.classList.toggle("active", !isCreate);
    document.getElementById("fam-pane-create")?.classList.toggle("hidden", !isCreate);
    document.getElementById("fam-pane-join")?.classList.toggle("hidden", isCreate);
    hapticSelect();
}

export function toggleFamilyDraftSlot(slotKey, btnEl) {
    const idx = familyDraftSlots.indexOf(slotKey);
    if (idx >= 0) {
        if (familyDraftSlots.length > 1) familyDraftSlots.splice(idx, 1);
    } else {
        familyDraftSlots.push(slotKey);
    }
    document.querySelectorAll("#family-create-slots .family-slot-pill").forEach(el => {
        el.classList.toggle("active", familyDraftSlots.includes(el.dataset.slot));
    });
    hapticSelect();
}

export async function submitCreateFamily() {
    const name = (document.getElementById("family-create-name")?.value || "Наша кухня").trim();
    const btn = document.getElementById("family-create-submit-btn");
    if (btn) { btn.disabled = true; btn.innerText = "Создаём семью…"; }
    const ok = await createFamilyApi(name, familyDraftSlots.slice());
    if (btn) { btn.disabled = false; btn.innerText = "Создать и получить ссылку"; }
    if (ok) {
        renderFamilyModal();
        renderApp();
        showToast(`Семья «${familyStore.family?.name || name}» создана`);
        NutriXPerf.notify("success");
    }
}

export async function submitJoinFamilyByCode() {
    const code = (document.getElementById("family-join-code-input")?.value || "").trim();
    const btn = document.getElementById("family-join-submit-btn");
    if (btn) { btn.disabled = true; btn.innerText = "Подключаемся…"; }
    const ok = await joinFamilyApi(code);
    if (btn) { btn.disabled = false; btn.innerText = "Присоединиться к семье"; }
    if (ok) {
        renderFamilyModal();
        renderApp();
        showToast(`Ты в семье «${familyStore.family?.name || "Семья"}»`);
        NutriXPerf.notify("success");
        setTimeout(() => showNikoMoment("family_joined"), 260);
    }
}

export function renderFamilyModal() {
    const setupPane = document.getElementById("family-setup-pane");
    const managePane = document.getElementById("family-manage-pane");
    const titleEl = document.getElementById("family-modal-title");
    const subEl = document.getElementById("family-modal-sub");
    const coopPill = document.getElementById("family-coop-pill");
    if (!setupPane || !managePane) return;

    if (!isFamilyActive()) {
        setupPane.classList.remove("hidden");
        managePane.classList.add("hidden");
        coopPill?.classList.add("hidden");
        if (titleEl) titleEl.innerText = "Режим «Семья»";
        if (subEl) subEl.innerText = "Приглашай пользователей NutriX в общую кухню. Вес и личные параметры тела остаются скрытыми.";
        return;
    }

    const fam = familyStore.family;
    const owner = isFamilyOwner();
    const me = getMyFamilyMember();
    const myId = Number(fam.myTgId || getCurrentTgUserId());

    setupPane.classList.add("hidden");
    managePane.classList.remove("hidden");
    if (titleEl) titleEl.innerText = fam.name;
    if (subEl) subEl.innerText = "Общие блюда пересчитываются под норму каждого участника. Личные параметры тела скрыты.";
    if (coopPill) {
        coopPill.innerText = `Co-op ${fam.coopStreak || 0} дн.`;
        coopPill.classList.remove("hidden");
    }

    const codeEl = document.getElementById("family-invite-code-display");
    if (codeEl) codeEl.innerText = fam.inviteCode || "------";
    const cntEl = document.getElementById("family-members-count");
    if (cntEl) cntEl.innerText = String(fam.members?.length || 1);

    const listEl = document.getElementById("family-members-list");
    if (listEl) {
        const today = getTodayStr();
        listEl.innerHTML = (fam.members || []).map(m => {
            const isMe = Number(m.tgId) === myId;
            const roleLbl = m.role === "owner" ? "Создатель" : (m.role === "shopper_only" ? "Только покупки" : "Участник");
            const doneToday = m.lastDayDoneDate === today;
            const statusParts = [roleLbl];
            if (m.inStore) statusParts.push("в магазине");
            else if (doneToday) statusParts.push("план дня закрыт");
            if (m.streakDays > 0) statusParts.push(`серия ${m.streakDays} дн.`);

            const delBtn = (owner && !isMe)
                ? `<button type="button" class="saved-meal-del" title="Удалить из семьи" aria-label="Удалить" onclick="removeFamilyMemberClick(${Number(m.tgId)})">${renderIcon("close", { size: 14 })}</button>`
                : "";
            const initial = (m.firstName || "U")[0].toUpperCase();
            return `
                <div class="family-member-row">
                    <div class="nx-row nx-minw0">
                        <div class="family-avatar">${escapeHtml(initial)}</div>
                        <div class="nx-minw0">
                            <div class="cloud-sync-title">${escapeHtml(m.firstName)}${isMe ? " (ты)" : ""}</div>
                            <div class="ing-meta">${escapeHtml(statusParts.join(" · "))}</div>
                        </div>
                    </div>
                    ${delBtn}
                </div>`;
        }).join("");
    }

    const shared = Array.isArray(fam.sharedSlots) ? fam.sharedSlots : ["dinner"];
    document.querySelectorAll("#family-manage-slots .family-slot-pill").forEach(el => {
        el.classList.toggle("active", shared.includes(el.dataset.slot));
    });

    const winsCb = document.getElementById("family-share-wins-cb");
    if (winsCb) winsCb.checked = me ? Boolean(me.shareWins) : true;

    const shopperRow = document.getElementById("family-shopper-role-row");
    const shopperCb = document.getElementById("family-shopper-only-cb");
    if (shopperRow && shopperCb) {
        shopperRow.classList.toggle("hidden", owner);
        shopperCb.checked = me?.role === "shopper_only";
    }
}

export function copyFamilyInviteLink() {
    const link = getFamilyInviteLink();
    const code = familyStore.family?.inviteCode || "";
    const text = link || code;
    if (!text) return;
    const fallback = () => {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        try { document.execCommand("copy"); showToast(link ? "Ссылка-приглашение скопирована" : "Код скопирован"); }
        catch (e) { showToast("Не удалось скопировать"); }
        document.body.removeChild(ta);
    };
    if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text)
            .then(() => showToast(link ? "Ссылка-приглашение скопирована" : "Код приглашения скопирован"))
            .catch(fallback);
    } else {
        fallback();
    }
    haptic("medium");
}

export function shareFamilyInviteLink() {
    const fam = familyStore.family;
    if (!fam) return;
    const link = getFamilyInviteLink();
    const shareText = link
        ? `Присоединяйся к нашей семье «${fam.name}» в NutriX — общие ужины под разные КБЖУ и живая корзина покупок.`
        : `Присоединяйся к семье «${fam.name}» в NutriX! Открой Профиль → Режим «Семья» и введи код: ${fam.inviteCode}`;
    const url = `https://t.me/share/url?url=${encodeURIComponent(link || " ")}&text=${encodeURIComponent(shareText)}`;
    if (tg?.openTelegramLink) tg.openTelegramLink(url);
    else window.open(url, "_blank");
    haptic("light");
}

export async function refreshFamilyNow() {
    const ok = await fetchFamilyState(false);
    renderFamilyModal();
    if (ok) showToast("Данные семьи обновлены");
    haptic("light");
}

export async function toggleFamilyLiveSlot(slotKey) {
    if (!isFamilyActive()) return;
    const cur = Array.isArray(familyStore.family.sharedSlots) ? familyStore.family.sharedSlots.slice() : ["dinner"];
    const idx = cur.indexOf(slotKey);
    if (idx >= 0) cur.splice(idx, 1);
    else cur.push(slotKey);
    const ok = await updateFamilySettingsApi({ sharedSlots: cur });
    if (ok) {
        renderFamilyModal();
        renderApp();
        showToast("Общие приёмы пищи обновлены");
    }
    hapticSelect();
}

export async function toggleFamilyShareWins(checked) {
    const ok = await updateFamilySettingsApi({ shareWins: Boolean(checked) });
    if (ok) showToast(checked ? "Нико будет делиться твоими победами" : "Уведомления о победах выключены");
    hapticSelect();
}

export async function toggleFamilyShopperRole(isShopperOnly) {
    const ok = await updateFamilySettingsApi({ myRole: isShopperOnly ? "shopper_only" : "member" });
    if (ok) {
        renderFamilyModal();
        renderApp();
        showToast(isShopperOnly ? "Включён режим «Только покупки»" : "Ты снова участвуешь в общих блюдах");
    }
    hapticSelect();
}

export async function removeFamilyMemberClick(targetTgId) {
    if (!await askForConfirmation("Удалить участника из семьи?", "Удалить", true)) return;
    const ok = await removeFamilyMemberApi(targetTgId);
    if (ok) {
        renderFamilyModal();
        renderApp();
        showToast("Участник удалён из семьи");
    }
}

export async function confirmLeaveFamily() {
    if (!await askForConfirmation("Выйти из текущей семьи? Твоё личное меню и прогресс сохранятся.", "Выйти", true)) return;
    const ok = await leaveFamilyApi();
    if (ok) {
        renderFamilyModal();
        renderApp();
        closeModal("family-modal");
        showToast("Ты вышел(ла) из семьи");
    }
}

/* --- Приглашение по диплинку (startapp=fam_CODE) --- */
export function showPendingFamilyInvitePrompt() {
    const code = familyStore.pendingInviteCode;
    if (!code || isFamilyActive() || !appState.user) return;
    const codeEl = document.getElementById("family-join-prompt-code");
    if (codeEl) codeEl.innerText = code;
    document.getElementById("family-join-prompt-modal")?.classList.remove("hidden");
    haptic("light");
}

export async function acceptPendingFamilyInvite() {
    const code = familyStore.pendingInviteCode;
    if (!code) { closeModal("family-join-prompt-modal"); return; }
    const btn = document.getElementById("family-join-prompt-btn");
    if (btn) { btn.disabled = true; btn.innerText = "Подключаемся…"; }
    const ok = await joinFamilyApi(code);
    if (btn) { btn.disabled = false; btn.innerText = "Присоединиться"; }
    if (ok) {
        closeModal("family-join-prompt-modal");
        renderApp();
        showToast(`Добро пожаловать в семью «${familyStore.family?.name || "Семья"}»`);
        NutriXPerf.notify("success");
    }
}

export function dismissFamilyJoinPrompt() {
    clearPendingFamilyInvite();
    closeModal("family-join-prompt-modal");
}

/* --- Семейные действия в Паспорте блюда --- */
export function setDetailFamilyMode(enabled) {
    store.detailFamilyMode = Boolean(enabled);
    document.getElementById("fp-self-btn")?.classList.toggle("active", !store.detailFamilyMode);
    document.getElementById("fp-family-btn")?.classList.toggle("active", store.detailFamilyMode);
    if (store.activeDetailMealId) {
        syncSelectedDayMeals();
        const meal = appState.meals.find(m => m.id === store.activeDetailMealId);
        if (meal) updateDetailWeightsAndIngredients(meal);
    }
    hapticSelect();
}

export async function toggleDetailEatingOut() {
    if (!store.activeDetailMealId) return;
    syncSelectedDayMeals();
    const meal = appState.meals.find(m => m.id === store.activeDetailMealId);
    if (!meal) return;
    const dateStr = getDateStrForWeekDay(store.selectedDayIndex, appState.weekStartDate);
    const ok = await toggleEatingOutApi(dateStr, meal.slotKey);
    if (ok) {
        const nowOut = isMeEatingOut(dateStr, meal.slotKey);
        openMealDetail(meal.id);
        renderNutritionDiary();
        renderGroceriesList();
        showToast(nowOut ? "Отмечено: ем вне дома — порция вычтена" : "Ты снова в общей кастрюле");
    }
    haptic("medium");
}

export async function toggleDetailCookDuty() {
    if (!store.activeDetailMealId) return;
    syncSelectedDayMeals();
    const meal = appState.meals.find(m => m.id === store.activeDetailMealId);
    if (!meal) return;
    const sharedInfo = getSharedMealInfo(store.selectedDayIndex, meal.slotKey);
    const myId = Number(familyStore.family?.myTgId || getCurrentTgUserId());
    const alreadyMe = Boolean(sharedInfo?.cookTgId && Number(sharedInfo.cookTgId) === myId);
    const ok = await syncSharedMealToFamily(
        store.selectedDayIndex,
        meal.slotKey,
        meal.recipeId,
        meal.dishTitle,
        { toggleCook: true, setCook: !alreadyMe, silent: false }
    );
    if (ok) {
        openMealDetail(meal.id);
        renderNutritionDiary();
        showToast(!alreadyMe ? "Отмечено: сегодня готовишь ты" : "Дежурство снято");
    }
    haptic("light");
}

export async function notifyDetailDinnerReady() {
    if (!store.activeDetailMealId) return;
    syncSelectedDayMeals();
    const meal = appState.meals.find(m => m.id === store.activeDetailMealId);
    if (!meal) return;
    const split = computeFamilyPortionSplit(meal, store.selectedDayIndex);
    const portions = (split?.splits || []).map(sp => ({
        tgId: sp.tgId,
        grams: sp.cookedGrams,
        pct: sp.sharePct
    }));
    const btn = document.getElementById("detail-dinner-ready-btn");
    if (btn) btn.disabled = true;
    const res = await notifyFamilyDinnerReadyApi(meal.dishTitle, portions);
    if (btn) btn.disabled = false;
    if (res?.ok) {
        if (res.data?.sent > 0) {
            showToast("Уведомление об ужине отправлено");
            NutriXPerf.notify("success");
        } else {
            showToast(res.data?.duplicate ? "Уведомление уже отправлено" : "Нет других получателей");
        }
    } else {
        showToast(res?.error || "Не удалось отправить уведомление");
    }
}

/* --- Семейная корзина покупок --- */
export function setGroceryScope(scope) {
    store.groceryScope = (scope === "family" && isFamilyActive()) ? "family" : "personal";
    rebuildGroceryList();
    renderGroceriesList();
    syncFamilyGroceryLivePolling();
    if (store.groceryScope === "family") fetchFamilyState(true);
    hapticSelect();
}

export async function toggleFamilyInStoreMode() {
    if (!isFamilyActive()) return;
    const me = getMyFamilyMember();
    const nextInStore = !Boolean(me?.inStore);
    const ok = await toggleFamilyInStoreApi(nextInStore);
    if (ok) {
        if (nextInStore) store.groceryScope = "family";
        rebuildGroceryList();
        renderGroceriesList();
        syncFamilyGroceryLivePolling();
        showToast(nextInStore ? "Режим «Я в магазине» включён — семья уведомлена" : "Поход в магазин завершён");
    }
    haptic("medium");
}

export function focusUrgentGroceryInput() {
    const inp = document.getElementById("custom-grocery-input");
    if (!inp) return;
    inp.scrollIntoView({ behavior: "smooth", block: "center" });
    setTimeout(() => inp.focus(), 180);
    haptic("light");
}

export function toggleFamilyUrgentItem(urgentId, nextChecked) {
    if (!submitFamilyStoreUrgentCheck(urgentId, nextChecked)) return;
    renderGroceriesList();
    if (nextChecked) showNikoReaction("grocery-check");
    else clearNikoReaction();
    hapticSelect();
}

/* --- Голосование за общий ужин --- */
function pickDinnerVoteCandidates(dayIdx) {
    const slotKey = "dinner";
    const pool = filterMasterRecipesForUser(slotKey, appState.user)
        .slice()
        .sort((a, b) => scoreRecipeForUser(b, appState.user) - scoreRecipeForUser(a, appState.user));
    const top = pool.slice(0, Math.min(pool.length, 24));
    const chosen = [];
    const seen = new Set();
    while (chosen.length < 4 && seen.size < top.length) {
        const pick = top[Math.floor(Math.random() * top.length)];
        if (!pick || seen.has(pick.recipe_id)) continue;
        seen.add(pick.recipe_id);
        chosen.push({
            recipe_id: pick.recipe_id,
            title_ru: pick.title_ru,
            kcal: Math.round(pick.nutrition?.serving_kcal || 420),
            time_min: Number(pick.total_time_min) || 20
        });
    }
    return chosen;
}

export function openDinnerVoteModal() {
    if (!isFamilyActive()) { openFamilyModal(); return; }
    renderDinnerVoteModal();
    document.getElementById("family-vote-modal")?.classList.remove("hidden");
    fetchFamilyState(true).then(() => renderDinnerVoteModal());
    haptic("light");
}

export function renderDinnerVoteModal() {
    const bodyEl = document.getElementById("family-vote-body");
    const dayPill = document.getElementById("family-vote-day-pill");
    const applyBtn = document.getElementById("family-vote-apply-btn");
    if (!bodyEl) return;

    const fam = familyStore.family;
    const vote = fam?.activeVote;
    const dayIdx = vote ? vote.dayIndex : store.selectedDayIndex;
    if (dayPill) dayPill.innerText = WEEK_DAYS[dayIdx]?.full || "Сегодня";

    if (!vote || vote.status !== "open" || !vote.candidates?.length) {
        applyBtn?.classList.add("hidden");
        bodyEl.innerHTML = `
            <div class="hint-ref-box nx-text-center">
                Открытого голосования пока нет. Нажми «Новые варианты», чтобы Нико предложил 4 ужина с учётом ограничений всей семьи.
            </div>`;
        return;
    }

    const myIdStr = String(fam.myTgId || getCurrentTgUserId() || "");
    const myVotes = vote.votes?.[myIdStr] || {};

    const scored = vote.candidates.map(c => {
        let total = 0;
        let voters = 0;
        Object.values(vote.votes || {}).forEach(userMap => {
            if (typeof userMap?.[c.recipe_id] === "number") {
                total += userMap[c.recipe_id];
                voters++;
            }
        });
        return { cand: c, total, voters };
    });

    const maxScore = Math.max(...scored.map(s => s.total));
    applyBtn?.classList.remove("hidden");

    bodyEl.innerHTML = scored.map(({ cand, total, voters }) => {
        const myChoice = myVotes[cand.recipe_id];
        const isLeader = voters > 0 && total === maxScore;
        return `
            <div class="vote-option-card ${isLeader ? "leader" : ""}">
                <div class="nx-row-between">
                    <div class="cloud-sync-title">${escapeHtml(cand.title_ru)}</div>
                    <span class="precision-pill">${total > 0 ? `+${total}` : total}</span>
                </div>
                <div class="ing-meta">${Number(cand.kcal)} ккал · ${Number(cand.time_min)} мин${voters ? ` · голосов: ${voters}` : ""}</div>
                <div class="vote-btns-row">
                    <button type="button" class="vote-btn ${myChoice === 2 ? "active" : ""}" onclick="castFamilyVoteClick('${escapeInlineJsString(vote.id)}', '${escapeInlineJsString(cand.recipe_id)}', 2)">Хочу</button>
                    <button type="button" class="vote-btn ${myChoice === 1 ? "active" : ""}" onclick="castFamilyVoteClick('${escapeInlineJsString(vote.id)}', '${escapeInlineJsString(cand.recipe_id)}', 1)">Нормально</button>
                    <button type="button" class="vote-btn dislike ${myChoice === -1 ? "active" : ""}" onclick="castFamilyVoteClick('${escapeInlineJsString(vote.id)}', '${escapeInlineJsString(cand.recipe_id)}', -1)">Не сегодня</button>
                </div>
            </div>`;
    }).join("");
}

export async function startNewFamilyDinnerVote() {
    const cands = pickDinnerVoteCandidates(store.selectedDayIndex);
    if (cands.length < 2) { showToast("Недостаточно рецептов для голосования"); return; }
    const ok = await startDinnerVoteApi(store.selectedDayIndex, "dinner", cands);
    if (ok) {
        renderDinnerVoteModal();
        renderFamilyDiaryBar();
        showToast("Голосование запущено — семья уведомлена");
        haptic("medium");
    }
}

export async function castFamilyVoteClick(voteId, recipeId, score) {
    await castDinnerVoteApi(voteId, recipeId, score);
    renderDinnerVoteModal();
    hapticSelect();
}

export async function applyFamilyVoteWinner() {
    const vote = familyStore.family?.activeVote;
    if (!vote?.candidates?.length) return;
    let best = vote.candidates[0];
    let bestScore = -999;
    vote.candidates.forEach(c => {
        let sum = 0;
        Object.values(vote.votes || {}).forEach(u => { sum += Number(u?.[c.recipe_id]) || 0; });
        if (sum > bestScore) { bestScore = sum; best = c; }
    });
    const ok = await applyDinnerVoteApi(vote.id, best.recipe_id, best.title_ru);
    if (ok) {
        closeModal("family-vote-modal");
        renderApp();
        showToast(`Ужин выбран: ${best.title_ru.slice(0, 32)}`);
        NutriXPerf.notify("success");
    } else {
        renderDinnerVoteModal();
    }
}
export async function toggleVeganMode() {
    if (!appState.user) return;
    const isVegan = !appState.user.isVegan;
    hapticSelect();
    if (!await applyMenuChange({ user: { ...appState.user, isVegan } }, (Number(store.variationSeed) || 0) + 1)) return;
    showToast(isVegan ? "Веганское меню включено" : "Веганское меню выключено");
}

// 38-ФЗ (ОРД / erid): обязательная маркировка любых рекламных и партнёрских карточек
export function renderAdBadge(item) {
    if (!item || !item.is_ad) return "";
    const adv = escapeHtml(item.advertiser_name || "[РЕКЛАМОДАТЕЛЬ, ИНН]");
    const erid = escapeInlineJsString(item.erid || "");
    return `<div class="nx-ad-bar"><span>Реклама · ${adv}</span>${erid ? `<button type="button" class="nx-ad-erid-btn" onclick="event.stopPropagation(); copyAdErid('${erid}')" title="Скопировать erid">•••</button>` : ""}</div>`;
}

export function copyAdErid(erid) {
    if (!erid) return;
    navigator.clipboard?.writeText(`erid: ${erid}`).catch(() => {});
    showToast(`Токен маркировки скопирован: erid ${erid}`);
}
