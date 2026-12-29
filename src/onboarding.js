/* =========================================================================
   NUTRIX v15.1 — src/onboarding.js
   Быстрая 30-секундная настройка с маскотом Нико:
   4 шага -> живой расчёт калорий и БЖУ -> ручной ввод исключений
   -> авто-генерация меню на 7 дней и корзины покупок.
   ========================================================================= */

import { renderIcon } from "./icons.js";
import { calculateTargets, scaleTargetsToKcal, escapeHtml, escapeInlineJsString, getTodayDayIndex, getTodayStr } from "./math.js";
import { tg, WELCOME_KEY, appState, applySmoothTargetTransition, saveState, haptic, hapticSelect, recordOnboardingConsents } from "./storage.js";
import { getPlanExclusionError, runWeeklyPlanWithLoader } from "./plannerAsync.js";
import { NIKO_POSES } from "./mascot.js";

let _hooks = {
    onQuizComplete: () => {},
    onOpenFullOnboarding: () => {}
};

export function registerOnboardingHooks(hooks = {}) {
    _hooks = { ..._hooks, ...hooks };
}

const QUIZ_GOALS = [
    { id: "cut", title: "Сбросить вес", desc: "Плавное похудение без чувства голода", icon: "flame" },
    { id: "recomp", title: "Подтянуть тело", desc: "Убрать лишнее и сохранить мышцы", icon: "activity" },
    { id: "maintain", title: "Держать текущий вес", desc: "Ровная энергия и удобное питание", icon: "scale" },
    { id: "bulk", title: "Набрать массу", desc: "Плюс к калориям для роста силы и мышц", icon: "strength" }
];

const QUIZ_MODES = [
    { id: "quick", title: "Быстро (до 20 мин)", desc: "Минимум времени у плиты", icon: "bolt" },
    { id: "budget", title: "Экономно", desc: "Доступные продукты из обычных магазинов", icon: "wallet" },
    { id: "mealprep", title: "Готовлю на 2 дня", desc: "Готовка сразу на пару дней вперёд", icon: "layers" },
    { id: "diverse", title: "Разнообразно", desc: "Новые блюда каждый день", icon: "sparkles" }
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
    targetWeight: "",
    height: 178,
    activityScore: 5,
    planMode: "quick",
    isVegan: false,
    consentOffer: false,
    consentPd: false,
    consentMarketing: false,
    exclusions: [],
    customExclusions: "",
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
    el.setAttribute("aria-labelledby", "nx-quiz-title");
    el.addEventListener("keydown", event => {
        if (event.key === "Escape") {
            event.preventDefault();
            if (!document.querySelector("#nx-global-loader:not(.hidden)")) closeQuickQuiz();
            return;
        }
        if (event.key !== "Tab") return;
        const focusable = [...el.querySelectorAll("button:not(:disabled), input:not(:disabled), a[href]")];
        if (!focusable.length) return;
        const index = focusable.indexOf(document.activeElement);
        if (index < 0 || (event.shiftKey ? index === 0 : index === focusable.length - 1)) {
            event.preventDefault();
            focusable[event.shiftKey ? focusable.length - 1 : 0].focus();
        }
    });
    document.body.appendChild(el);
    return el;
}

export function openQuickQuiz() {
    _step = 0;
    _draft.consentOffer = false;
    _draft.consentPd = false;
    _draft.consentMarketing = false;
    if (appState.user) {
        const existingPrefs = String(appState.user.preferencesText || "").trim();
        const parts = existingPrefs ? existingPrefs.split(/[,;\n]+/).map(s => s.trim()).filter(Boolean) : [];
        const matchedChips = parts.filter(p => QUIZ_EXCL.some(q => q.toLowerCase() === p.toLowerCase()));
        const customParts = parts.filter(p => !QUIZ_EXCL.some(q => q.toLowerCase() === p.toLowerCase()));
        _draft = {
            ..._draft,
            goal: appState.user.goal || "cut",
            gender: appState.user.gender || "male",
            age: Number(appState.user.age) || 26,
            weight: Number(appState.user.weight) || 78,
            targetWeight: appState.user.targetWeight ? Number(appState.user.targetWeight) : "",
            height: Number(appState.user.height) || 178,
            activityScore: Number(appState.user.activityScore) || 5,
            mealsCount: Number(appState.user.mealsCount) || 4,
            isVegan: Boolean(appState.user.isVegan),
            exclusions: matchedChips,
            customExclusions: customParts.join(", ")
        };
    }
    hapticSelect();
    const root = ensureQuizRoot();
    clearTimeout(root.hideTimer);
    if (!root.contains(document.activeElement)) root.openedFrom = document.activeElement;
    renderQuizStep();
    root.classList.remove("hidden");
    root.classList.add("is-visible");
    root.querySelector(".nx-quiz-back")?.focus({ preventScroll: true });
}

export function closeQuickQuiz() {
    const root = document.getElementById("nx-quiz-overlay");
    if (!root) return;
    clearTimeout(root.hideTimer);
    root.classList.remove("is-visible");
    root.hideTimer = setTimeout(() => {
        root.classList.add("hidden");
        if (root.openedFrom?.getClientRects().length) root.openedFrom.focus({ preventScroll: true });
        root.openedFrom = null;
    }, 200);
}

export function quizSelectGoal(goalId) {
    _draft.goal = goalId;
    hapticSelect();
    renderQuizStep();
}

export function quizSelectGender(gender) {
    syncStep2Inputs();
    _draft.gender = gender;
    hapticSelect();
    renderQuizStep();
}

export function quizSelectMode(modeId) {
    _draft.planMode = modeId;
    syncStep3Input();
    hapticSelect();
    renderQuizStep();
}

export function quizToggleConsent(field, checked) {
    if (field === "offer") _draft.consentOffer = Boolean(checked);
    if (field === "pd") _draft.consentPd = Boolean(checked);
    if (field === "marketing") _draft.consentMarketing = Boolean(checked);
    const btn = document.getElementById("nx-quiz-primary-btn");
    if (btn && _step === 3) {
        btn.disabled = !(_draft.consentOffer && _draft.consentPd);
    }
}

export function quizToggleVegan() {
    syncStep3Input();
    _draft.isVegan = !_draft.isVegan;
    hapticSelect();
    renderQuizStep();
}

export function quizToggleExclusion(label) {
    syncStep3Input();
    const idx = _draft.exclusions.indexOf(label);
    if (idx >= 0) _draft.exclusions.splice(idx, 1);
    else _draft.exclusions.push(label);
    hapticSelect();
    renderQuizStep();
}

function syncStep2Inputs() {
    const age = Number(document.getElementById("nx-q-age")?.value);
    const weight = Number(document.getElementById("nx-q-weight")?.value);
    const twRaw = String(document.getElementById("nx-q-target-weight")?.value || "").trim();
    const tw = twRaw ? Number(twRaw) : 0;
    const height = Number(document.getElementById("nx-q-height")?.value);
    const act = Number(document.getElementById("nx-q-act")?.value);
    if (age >= 14 && age <= 90) _draft.age = age;
    if (weight >= 35 && weight <= 220) _draft.weight = weight;
    _draft.targetWeight = (tw >= 35 && tw <= 220) ? tw : "";
    if (height >= 130 && height <= 230) _draft.height = height;
    if (act >= 1 && act <= 10) _draft.activityScore = act;
}

function syncStep3Input() {
    const el = document.getElementById("nx-q-custom-excl");
    if (el) _draft.customExclusions = String(el.value || "").trim();
}

function quizSportTypes() {
    return _draft.activityScore >= 7 ? ["strength"] : ["fitness"];
}

export function quizNextStep() {
    if (_step === 1) syncStep2Inputs();
    if (_step === 2) syncStep3Input();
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
    if (_step === 2) syncStep3Input();
    if (_step > 0) {
        _step--;
        hapticSelect();
        renderQuizStep();
    } else {
        closeQuickQuiz();
    }
}

export async function completeQuickQuiz() {
    if (!(_draft.consentOffer && _draft.consentPd)) {
        haptic("light");
        return;
    }
    haptic("medium");
    const mergedPrefs = [
        ..._draft.exclusions,
        ...String(_draft.customExclusions || "").split(/[,;\n]+/).map(s => s.trim()).filter(Boolean)
    ].join(", ");

    const validationError = getPlanExclusionError(mergedPrefs);
    if (validationError) { alert(validationError); return; }

    // Не сохраняем профиль, пока сервер не подтвердил запись согласий.
    const submit = document.getElementById("nx-quiz-primary-btn");
    if (submit) submit.disabled = true;
    try {
        await recordOnboardingConsents(Boolean(_draft.consentMarketing));
    } catch (e) {
        if (submit) submit.disabled = false;
        alert(e.message || "Не удалось связаться с сервером согласий. Проверьте соединение и попробуйте снова.");
        return;
    }
    const userPayload = {
        name: tg?.initDataUnsafe?.user?.first_name || appState.user?.name || "Пользователь",
        gender: _draft.gender,
        age: _draft.age,
        weight: _draft.weight,
        targetWeight: _draft.targetWeight ? Number(_draft.targetWeight) : null,
        height: _draft.height,
        goal: _draft.goal,
        activityScore: _draft.activityScore,
        mealsCount: _draft.mealsCount,
        planModes: [_draft.planMode],
        isVegan: Boolean(_draft.isVegan),
        preferencesText: mergedPrefs,
        sportTypes: quizSportTypes(),
        dietType: "standard",
        appetite: "normal"
    };

    const next = {
        user: { ...(appState.user || {}), ...userPayload },
        targets: appState.targets,
        activeTargets: appState.activeTargets,
        currentDayIndex: getTodayDayIndex(),
        weightHistory: Array.isArray(appState.weightHistory) && appState.weightHistory.length
            ? appState.weightHistory
            : [{ date: getTodayStr(), weight: _draft.weight }],
        checkIns: appState.checkIns?.length ? appState.checkIns : [{ date: getTodayStr(), weight: _draft.weight }]
    };
    const ideal = calculateTargets(next.user);
    const offset = Number(appState.adaptiveOffsetKcal) || 0;
    applySmoothTargetTransition(offset ? scaleTargetsToKcal(ideal, ideal.dailyKcal + offset) : ideal, "Цель из быстрой анкеты", next);

    try {
        await runWeeklyPlanWithLoader("Собираю рацион на 7 дней:", next);
        try { localStorage.setItem(WELCOME_KEY, "1"); } catch (_) {}
        saveState();
        closeQuickQuiz();
        _hooks.onQuizComplete();
    } catch (error) {
        if (submit) submit.disabled = false;
        alert(error.message || "Не удалось собрать план. Проверьте ограничения и попробуйте снова.");
    }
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
        subtitle = "Подстрою калории, белок и размер порций за 30 секунд.";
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
        subtitle = "Чтобы точно посчитать дневную норму калорий и размер порций.";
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
                <label class="nx-quiz-field">
                    <span>Целевой вес, кг</span>
                    <input id="nx-q-target-weight" type="number" min="35" max="220" step="0.5" placeholder="опц." value="${_draft.targetWeight || ""}" inputmode="decimal">
                </label>
            </div>
            <label class="nx-quiz-range">
                <div class="nx-quiz-range-head">
                    <span>Подвижность и спорт</span>
                    <strong id="nx-q-act-val">${_draft.activityScore} / 10</strong>
                </div>
                <input id="nx-q-act" type="range" min="1" max="10" value="${_draft.activityScore}" oninput="document.getElementById('nx-q-act-val').textContent = this.value + ' / 10'">
                <div class="nx-quiz-range-hints"><span>Офис</span><span>3 трен/нед</span><span>Спорт каждый день</span></div>
            </label>
        `;
    } else if (_step === 2) {
        title = "Как удобнее готовить?";
        subtitle = "Выбери стиль меню и укажи продукты, которые не ешь.";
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
            <div class="nx-quiz-subhead">Что исключить из меню (необязательно):</div>
            <div class="nx-quiz-chips">${QUIZ_EXCL.map(ex => `
                <button type="button" class="nx-quiz-chip ${_draft.exclusions.includes(ex) ? "is-selected" : ""}" onclick="quizToggleExclusion('${escapeInlineJsString(ex)}')">${escapeHtml(ex)}</button>
            `).join("")}</div>
            <button type="button" class="nx-quiz-chip ${_draft.isVegan ? "is-selected" : ""}" aria-pressed="${_draft.isVegan}" onclick="quizToggleVegan()">Веганское меню</button>
            <label class="nx-quiz-custom-excl">
                <span>Или впиши любые продукты вручную (через запятую):</span>
                <input id="nx-q-custom-excl" type="text" placeholder="Например: кинза, печень, баклажаны, лук" value="${escapeHtml(_draft.customExclusions)}">
            </label>
        `;
    } else {
        const preview = calculateTargets({ ..._draft, sportTypes: quizSportTypes() });
        const goalObj = QUIZ_GOALS.find(g => g.id === _draft.goal) || QUIZ_GOALS[0];
        title = "Цель питания на день";
        subtitle = goalObj.title;
        nextLabel = "Запустить мой план";
        bodyHtml = `
            <div class="nx-quiz-summary">
                <div class="nx-quiz-kcal-hero">
                    <span class="nx-quiz-kcal-num">${preview.dailyKcal}</span>
                    <span class="nx-quiz-kcal-unit">ккал в день</span>
                </div>
                <div class="nx-quiz-macro-row">
                    <div><span>Белки</span><strong>${preview.protein} г</strong></div>
                    <div><span>Жиры</span><strong>${preview.fat} г</strong></div>
                    <div><span>Углеводы</span><strong>${preview.carbs} г</strong></div>
                </div>
                <div class="nx-quiz-meta-note">
                    ${renderIcon("checkCircle", 16)}
                    <span>NutriX рассчитает меню на 7 дней после подтверждения настроек.</span>
                </div>
                <div class="nx-consent-box">
                    <label class="nx-consent-row">
                        <input type="checkbox" id="nx-c-offer" ${_draft.consentOffer ? "checked" : ""} onchange="quizToggleConsent('offer', this.checked)">
                        <span>Принимаю <a href="./legal.html#offer" target="_blank" rel="noopener">пользовательское соглашение</a> (обязательно)</span>
                    </label>
                    <label class="nx-consent-row">
                        <input type="checkbox" id="nx-c-pd" ${_draft.consentPd ? "checked" : ""} onchange="quizToggleConsent('pd', this.checked)">
                        <span>Даю отдельное <a href="./legal.html#pd-consent" target="_blank" rel="noopener">Согласие на обработку ПДн</a> в соответствии с <a href="./legal.html#privacy" target="_blank" rel="noopener">Политикой ПДн</a> (обязательно)</span>
                    </label>
                    <label class="nx-consent-row">
                        <input type="checkbox" id="nx-c-mkt" ${_draft.consentMarketing ? "checked" : ""} onchange="quizToggleConsent('marketing', this.checked)">
                        <span>Согласен на получение рекламных и акционных сообщений в Telegram (необязательно)</span>
                    </label>
                </div>
                <p class="nx-med-disclaimer-inline">Приложение носит исключительно информационно-справочный характер и не является медицинской услугой, диагнозом или индивидуальной врачебной рекомендацией. Перед изменением рациона или приёмом спортивных добавок проконсультируйтесь с врачом. При наличии заболеваний и аллергий учитывайте ограничения самостоятельно.</p>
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
                <a href="./legal.html#documents" style="color:inherit;font-size:13px">Условия</a>
                <span class="nx-quiz-step-num">${_step + 1}/4</span>
            </div>

            <div class="nx-quiz-hero">
                <img class="nx-quiz-niko niko-breathe" src="${poses[_step]}" alt="Нико" width="112" height="112">
                <h2 id="nx-quiz-title" class="nx-quiz-title" tabindex="-1">${escapeHtml(title)}</h2>
                <p class="nx-quiz-subtitle">${escapeHtml(subtitle)}</p>
            </div>

            <div class="nx-quiz-content">${bodyHtml}</div>

            <div class="nx-quiz-footer">
                <button type="button" id="nx-quiz-primary-btn" class="nx-quiz-primary" ${_step === 3 && !(_draft.consentOffer && _draft.consentPd) ? "disabled" : ""} onclick="quizNextStep()">
                    <span>${nextLabel}</span>
                    ${renderIcon(_step === 3 ? "check" : "chevronRight", 18)}
                </button>
                ${_step === 0 ? `<button type="button" class="nx-quiz-link" onclick="closeQuickQuiz(); showOnboarding(false);">Подробная анкета с замерами</button>` : ""}
            </div>
        </div>
    `;
    if (root.classList.contains("is-visible")) root.querySelector("#nx-quiz-title")?.focus({ preventScroll: true });
}
