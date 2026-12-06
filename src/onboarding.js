/* =========================================================================
   NUTRIX v15 — src/onboarding.js
   30-секундный интерактивный квиз-онбординг с маскотом Нико:
   4 шага -> живой расчёт КБЖУ и прогноз -> авто-генерация рациона и корзины.
   Строго ациклический модуль; UI-колбэки прокидываются из src/main.js.
   ========================================================================= */

import { renderIcon } from "./icons.js";
import { calculateTargets, escapeHtml, getTodayDayIndex } from "./math.js";
import { tg, appState, saveState, haptic, hapticSelect } from "./storage.js";
import { generateWeeklyPlanOptimized, rebuildGroceryList } from "./planner.js";
import { NIKO_POSES } from "./mascot.js";

let _hooks = {
    onQuizComplete: () => {},
    onOpenFullOnboarding: () => {}
};

export function registerOnboardingHooks(hooks = {}) {
    _hooks = { ..._hooks, ...hooks };
}

const QUIZ_GOALS = [
    { id: "cut", title: "Сбросить вес", desc: "Дефицит -20%, сытный белок без голода", icon: "flame" },
    { id: "recomp", title: "Рельеф и тонус", desc: "Мягкий дефицит -10% и акцент на мышцы", icon: "activity" },
    { id: "maintain", title: "Держать форму", desc: "Ровная энергия и стабильный вес", icon: "scale" },
    { id: "bulk", title: "Набрать массу", desc: "Профицит +12% для роста силы и мышц", icon: "strength" }
];

const QUIZ_MODES = [
    { id: "quick", title: "Быстро (до 20 мин)", desc: "Минимум времени у плиты", icon: "bolt" },
    { id: "budget", title: "Экономно", desc: "Доступные продукты из сетей РФ", icon: "wallet" },
    { id: "mealprep", title: "Готовлю на 2 дня", desc: "Готовка партиями, меньше мытья", icon: "layers" },
    { id: "diverse", title: "Разнообразно", desc: "Новые вкусы каждый день", icon: "sparkles" }
];

const QUIZ_EXCL = [
    "Молочные продукты",
    "Глютен",
    "Свинина",
    "Рыба и морепродукты",
    "Орехи",
    "Грибы"
];

let _step = 0;
let _draft = {
    goal: "cut",
    gender: "male",
    age: 26,
    weight: 78,
    height: 178,
    activityScore: 5,
    planMode: "quick",
    exclusions: [],
    mealsCount: 4
};

function ensureQuizRoot() {
    let el = document.getElementById("nx-quiz-overlay");
    if (el) return el;
    el = document.createElement("div");
    el.id = "nx-quiz-overlay";
    el.className = "nx-quiz-overlay hidden";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    document.body.appendChild(el);
    return el;
}

export function openQuickQuiz() {
    _step = 0;
    if (appState.user) {
        _draft = {
            ..._draft,
            goal: appState.user.goal || "cut",
            gender: appState.user.gender || "male",
            age: Number(appState.user.age) || 26,
            weight: Number(appState.user.weight) || 78,
            height: Number(appState.user.height) || 178,
            activityScore: Number(appState.user.activityScore) || 5,
            mealsCount: Number(appState.user.mealsCount) || 4
        };
    }
    hapticSelect();
    renderQuizStep();
    const root = ensureQuizRoot();
    root.classList.remove("hidden");
    requestAnimationFrame(() => root.classList.add("is-visible"));
}

export function closeQuickQuiz() {
    const root = document.getElementById("nx-quiz-overlay");
    if (!root) return;
    root.classList.remove("is-visible");
    setTimeout(() => root.classList.add("hidden"), 200);
}

export function quizSelectGoal(goalId) {
    _draft.goal = goalId;
    hapticSelect();
    renderQuizStep();
}

export function quizSelectGender(gender) {
    _draft.gender = gender;
    hapticSelect();
    renderQuizStep();
}

export function quizSelectMode(modeId) {
    _draft.planMode = modeId;
    hapticSelect();
    renderQuizStep();
}

export function quizToggleExclusion(label) {
    const idx = _draft.exclusions.indexOf(label);
    if (idx >= 0) _draft.exclusions.splice(idx, 1);
    else _draft.exclusions.push(label);
    hapticSelect();
    renderQuizStep();
}

function syncStep2Inputs() {
    const age = Number(document.getElementById("nx-q-age")?.value);
    const weight = Number(document.getElementById("nx-q-weight")?.value);
    const height = Number(document.getElementById("nx-q-height")?.value);
    const act = Number(document.getElementById("nx-q-act")?.value);
    if (age >= 14 && age <= 90) _draft.age = age;
    if (weight >= 35 && weight <= 220) _draft.weight = weight;
    if (height >= 130 && height <= 230) _draft.height = height;
    if (act >= 1 && act <= 10) _draft.activityScore = act;
}

export function quizNextStep() {
    if (_step === 1) syncStep2Inputs();
    if (_step < 3) {
        _step++;
        hapticSelect();
        renderQuizStep();
    } else {
        completeQuickQuiz();
    }
}

export function quizPrevStep() {
    if (_step === 1) syncStep2Inputs();
    if (_step > 0) {
        _step--;
        hapticSelect();
        renderQuizStep();
    } else {
        closeQuickQuiz();
    }
}

export function completeQuickQuiz() {
    haptic("medium");
    const userPayload = {
        name: tg?.initDataUnsafe?.user?.first_name || appState.user?.name || "Пользователь",
        gender: _draft.gender,
        age: _draft.age,
        weight: _draft.weight,
        height: _draft.height,
        goal: _draft.goal,
        activityScore: _draft.activityScore,
        mealsCount: _draft.mealsCount,
        planModes: [_draft.planMode],
        exclusionsText: _draft.exclusions.join(", "),
        sportTypes: _draft.activityScore >= 7 ? ["strength"] : ["fitness"],
        dietType: "standard",
        appetite: "normal"
    };

    const targets = calculateTargets(userPayload);
    appState.user = { ...(appState.user || {}), ...userPayload };
    appState.targets = targets;
    appState.currentDayIndex = getTodayDayIndex();

    if (!Array.isArray(appState.weightHistory) || !appState.weightHistory.length) {
        appState.weightHistory = [{ date: new Date().toISOString().slice(0, 10), weight: _draft.weight }];
    }

    try {
        generateWeeklyPlanOptimized();
        rebuildGroceryList();
    } catch (e) {
        console.warn("QuickQuiz plan gen fallback:", e);
    }

    try { localStorage.setItem("nutrix_seen_welcome", "1"); } catch (e) {}
    saveState();
    closeQuickQuiz();
    _hooks.onQuizComplete();
}

function renderQuizStep() {
    const root = ensureQuizRoot();
    const poses = [NIKO_POSES.idle, NIKO_POSES.guide, NIKO_POSES.thinking, NIKO_POSES.celebrate];
    const progressPct = Math.round(((_step + 1) / 4) * 100);

    let bodyHtml = "";
    let title = "";
    let subtitle = "";
    let nextLabel = "Дальше";

    if (_step === 0) {
        title = "Какая у нас цель?";
        subtitle = "Я подстрою калорийность, белок и порции под твой ритм за 30 секунд.";
        bodyHtml = `<div class="nx-quiz-grid">${QUIZ_GOALS.map(g => `
            <button type="button" class="nx-quiz-option ${_draft.goal === g.id ? "is-selected" : ""}" onclick="quizSelectGoal('${g.id}')">
                <span class="nx-quiz-opt-ic">${renderIcon(g.icon, 20)}</span>
                <span class="nx-quiz-opt-body">
                    <strong>${escapeHtml(g.title)}</strong>
                    <small>${escapeHtml(g.desc)}</small>
                </span>
            </button>
        `).join("")}</div>`;
    } else if (_step === 1) {
        title = "Твои параметры";
        subtitle = "Нужны для точной формулы Миффлина — Сан-Жеора и расчёта порций.";
        bodyHtml = `
            <div class="nx-quiz-seg">
                <button type="button" class="nx-quiz-seg-btn ${_draft.gender === "male" ? "is-selected" : ""}" onclick="quizSelectGender('male')">Мужчина</button>
                <button type="button" class="nx-quiz-seg-btn ${_draft.gender === "female" ? "is-selected" : ""}" onclick="quizSelectGender('female')">Женщина</button>
            </div>
            <div class="nx-quiz-fields">
                <label class="nx-quiz-field">
                    <span>Возраст, лет</span>
                    <input id="nx-q-age" type="number" min="14" max="90" value="${_draft.age}" inputmode="numeric">
                </label>
                <label class="nx-quiz-field">
                    <span>Вес, кг</span>
                    <input id="nx-q-weight" type="number" min="35" max="220" step="0.5" value="${_draft.weight}" inputmode="decimal">
                </label>
                <label class="nx-quiz-field">
                    <span>Рост, см</span>
                    <input id="nx-q-height" type="number" min="130" max="230" value="${_draft.height}" inputmode="numeric">
                </label>
            </div>
            <label class="nx-quiz-range">
                <div class="nx-quiz-range-head">
                    <span>Уровень активности</span>
                    <strong id="nx-q-act-val">${_draft.activityScore} / 10</strong>
                </div>
                <input id="nx-q-act" type="range" min="1" max="10" value="${_draft.activityScore}" oninput="document.getElementById('nx-q-act-val').textContent = this.value + ' / 10'">
                <div class="nx-quiz-range-hints"><span>Офис</span><span>3 трен/нед</span><span>Спорт каждый день</span></div>
            </label>
        `;
    } else if (_step === 2) {
        title = "Как тебе удобнее готовить?";
        subtitle = "Выбери приоритет для меню и отметь, что исключить из рецептов.";
        bodyHtml = `
            <div class="nx-quiz-grid">${QUIZ_MODES.map(m => `
                <button type="button" class="nx-quiz-option ${_draft.planMode === m.id ? "is-selected" : ""}" onclick="quizSelectMode('${m.id}')">
                    <span class="nx-quiz-opt-ic">${renderIcon(m.icon, 20)}</span>
                    <span class="nx-quiz-opt-body">
                        <strong>${escapeHtml(m.title)}</strong>
                        <small>${escapeHtml(m.desc)}</small>
                    </span>
                </button>
            `).join("")}</div>
            <div class="nx-quiz-subhead">Исключить из меню (необязательно):</div>
            <div class="nx-quiz-chips">${QUIZ_EXCL.map(ex => `
                <button type="button" class="nx-quiz-chip ${_draft.exclusions.includes(ex) ? "is-selected" : ""}" onclick="quizToggleExclusion('${escapeHtml(ex)}')">${escapeHtml(ex)}</button>
            `).join("")}</div>
        `;
    } else {
        const preview = calculateTargets(_draft);
        const goalObj = QUIZ_GOALS.find(g => g.id === _draft.goal) || QUIZ_GOALS[0];
        const weeklyDelta = _draft.goal === "cut" ? "-0.5 кг/нед"
            : _draft.goal === "recomp" ? "-0.25 кг/нед"
            : _draft.goal === "bulk" ? "+0.3 кг/нед"
            : "стабильный вес";
        title = "Твой персональный план готов";
        subtitle = `Цель: ${goalObj.title}. Прогноз темпа: ${weeklyDelta}.`;
        nextLabel = "Запустить мой план";
        bodyHtml = `
            <div class="nx-quiz-summary">
                <div class="nx-quiz-kcal-hero">
                    <span class="nx-quiz-kcal-num">${preview.dailyKcal}</span>
                    <span class="nx-quiz-kcal-unit">ккал / день</span>
                </div>
                <div class="nx-quiz-macro-row">
                    <div><span>Белки</span><strong>${preview.protein} г</strong></div>
                    <div><span>Жиры</span><strong>${preview.fat} г</strong></div>
                    <div><span>Углеводы</span><strong>${preview.carbs} г</strong></div>
                </div>
                <div class="nx-quiz-meta-note">
                    ${renderIcon("checkCircle", 16)}
                    <span>Сейчас соберу меню на 7 дней из 2 000 рецептов и готовую корзину покупок.</span>
                </div>
            </div>
        `;
    }

    root.innerHTML = `
        <div class="nx-quiz-shell">
            <div class="nx-quiz-top">
                <button type="button" class="nx-quiz-back" onclick="quizPrevStep()" aria-label="Назад">
                    ${renderIcon(_step === 0 ? "close" : "chevronLeft", 20)}
                </button>
                <div class="nx-quiz-bar"><span style="width:${progressPct}%"></span></div>
                <span class="nx-quiz-step-num">${_step + 1}/4</span>
            </div>

            <div class="nx-quiz-hero">
                <img class="nx-quiz-niko niko-breathe" src="${poses[_step]}" alt="Нико" width="112" height="112">
                <h2 class="nx-quiz-title">${escapeHtml(title)}</h2>
                <p class="nx-quiz-subtitle">${escapeHtml(subtitle)}</p>
            </div>

            <div class="nx-quiz-content">${bodyHtml}</div>

            <div class="nx-quiz-footer">
                <button type="button" class="nx-quiz-primary" onclick="quizNextStep()">
                    <span>${nextLabel}</span>
                    ${renderIcon(_step === 3 ? "check" : "chevronRight", 18)}
                </button>
                ${_step === 0 ? `<button type="button" class="nx-quiz-link" onclick="closeQuickQuiz(); showOnboarding(false);">Полная анкета с замерами</button>` : ""}
            </div>
        </div>
    `;
}
