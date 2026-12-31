/* =========================================================================
   NUTRIX v15.1 — src/onboarding.js
   Быстрая 30-секундная настройка с маскотом Нико:
   4 шага -> живой расчёт калорий и БЖУ -> ручной ввод исключений
   -> авто-генерация меню на 7 дней и корзины покупок.
   ========================================================================= */

import { renderIcon } from "./icons.js";
import { calculateTargets, scaleTargetsToKcal, escapeHtml, escapeInlineJsString, getTodayDayIndex, getTodayStr } from "./math.js";
import { tg, WELCOME_KEY, appState, applySmoothTargetTransition, getDayTypeTargets, saveState, haptic, hapticSelect, recordOnboardingConsents } from "./storage.js";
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
    { id: "cut", title: "Сбросить вес", desc: "Рацион с дефицитом калорий", icon: "flame" },
    { id: "recomp", title: "Подтянуть тело", desc: "Снизить долю жира и сохранить мышцы", icon: "activity" },
    { id: "maintain", title: "Держать текущий вес", desc: "Восполнять расход энергии", icon: "scale" },
    { id: "bulk", title: "Набрать массу", desc: "Рацион с запасом калорий", icon: "strength" },
    { id: "healthy", title: "Здоровое питание", desc: "Без цели изменить вес", icon: "leaf" }
];

const QUIZ_MODES = [
    { id: "quick", title: "Быстро", desc: "В приоритете блюда до 20 минут", icon: "bolt" },
    { id: "budget", title: "Экономно", desc: "Доступные продукты из обычных магазинов", icon: "wallet" },
    { id: "mealprep", title: "Готовлю на 2 дня", desc: "Готовка сразу на пару дней вперёд", icon: "layers" },
    { id: "diverse", title: "Разнообразно", desc: "Меньше повторов в меню", icon: "sparkles" }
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
            if (!el.querySelector(".nx-quiz-back:disabled") && !document.querySelector("#nx-global-loader:not(.hidden)")) closeQuickQuiz();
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
            planMode: appState.user.planModes?.find(mode => QUIZ_MODES.some(m => m.id === mode)) || "quick",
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

// Keep the current field, keyboard focus and scroll position when an option changes.
function markQuizOptions(selector, selected) {
    document.querySelectorAll("#nx-quiz-overlay " + selector).forEach(button => {
        const active = selected(button.dataset.value);
        button.classList.toggle("is-selected", active);
        button.setAttribute("aria-pressed", String(active));
    });
    hapticSelect();
}

export function quizSelectGoal(goalId) {
    _draft.goal = goalId;
    markQuizOptions(".nx-quiz-option", value => value === goalId);
}

export function quizSelectGender(gender) {
    _draft.gender = gender;
    markQuizOptions(".nx-quiz-seg-btn", value => value === gender);
}

export function quizSelectMode(modeId) {
    _draft.planMode = modeId;
    markQuizOptions(".nx-quiz-option", value => value === modeId);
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
    _draft.isVegan = !_draft.isVegan;
    markQuizOptions(".nx-quiz-chip[data-vegan]", () => _draft.isVegan);
}

export function quizToggleExclusion(label) {
    const idx = _draft.exclusions.indexOf(label);
    if (idx >= 0) _draft.exclusions.splice(idx, 1);
    else _draft.exclusions.push(label);
    markQuizOptions(".nx-quiz-chips .nx-quiz-chip", value => _draft.exclusions.includes(value));
}

function syncStep2Inputs(validate = false) {
    for (const field of document.querySelectorAll(".nx-quiz-fields input")) {
        const key = field.dataset.field;
        const raw = field.value.trim().replace(",", ".");
        if (!raw && key === "targetWeight" && !field.validity.badInput) {
            _draft.targetWeight = "";
            continue;
        }
        const value = Number(raw);
        const decimal = field.inputMode === "decimal";
        const valid = (decimal ? /^\d+(?:\.\d+)?$/ : /^\d+$/).test(raw)
            && value >= Number(field.min) && value <= Number(field.max);
        if (valid) _draft[key] = value;
        else if (validate) {
            const error = document.getElementById("nx-q-error");
            const label = field.closest("label").querySelector("span").textContent;
            error.textContent = label + " — " + (decimal ? "от " : "целое число от ") + field.min + " до " + field.max + ".";
            field.setAttribute("aria-invalid","true");
            field.setAttribute("aria-describedby",error.id);
            field.oninput = () => {
                field.removeAttribute("aria-invalid");
                field.removeAttribute("aria-describedby");
                error.textContent = "";
                field.oninput = null;
            };
            field.focus({preventScroll:true});
            field.closest(".nx-quiz-fields").scrollIntoView({block:"center"});
            return false;
        }
    }
    _draft.activityScore = Number(document.getElementById("nx-q-act").value);
    return true;
}

function syncStep3Input() {
    const el = document.getElementById("nx-q-custom-excl");
    if (el) _draft.customExclusions = String(el.value || "").trim();
}

function quizSportTypes() {
    return _draft.activityScore >= 7 ? ["strength"] : ["fitness"];
}

export function quizNextStep() {
    if (_step === 1 && !syncStep2Inputs(true)) return;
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

function quizPlan() {
    const mergedPrefs = [
        ..._draft.exclusions,
        ...String(_draft.customExclusions || "").split(/[,;\n]+/).map(s => s.trim()).filter(Boolean)
    ].join(", ");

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
        user: { ...appState.user, ...userPayload,
            trainingDays: appState.user?.trainingDays ? { ...appState.user.trainingDays } : null },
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
    return next;
}

export async function completeQuickQuiz() {
    if (!(_draft.consentOffer && _draft.consentPd)) {
        haptic("light");
        return;
    }
    haptic("medium");
    const next = quizPlan();

    const validationError = getPlanExclusionError(next.user.preferencesText);
    if (validationError) { alert(validationError); return; }

    // Не сохраняем профиль, пока сервер не подтвердил запись согласий.
    const submit = document.getElementById("nx-quiz-primary-btn");
    if (!submit || submit.disabled) return;
    const status = document.getElementById("nx-quiz-status");
    const controls = document.querySelectorAll("#nx-quiz-overlay :is(input,button)");
    controls.forEach(control => { control.disabled = true; });
    status.textContent = "Ждём подтверждения…";
    try {
        await recordOnboardingConsents(Boolean(_draft.consentMarketing));
        if (!submit.isConnected || !submit.closest(".is-visible")) return;
        status.textContent = "";
        await runWeeklyPlanWithLoader("Собираю рацион на 7 дней:", next);
        try { localStorage.setItem(WELCOME_KEY, "1"); } catch (_) {}
        saveState();
        closeQuickQuiz();
        _hooks.onQuizComplete();
    } catch (error) {
        status.textContent = error.message || "Не удалось собрать меню. Проверь ограничения и попробуй снова.";
        status.scrollIntoView({block:"nearest"});
    } finally {
        controls.forEach(control => { control.disabled = false; });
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
        title = "Какая у тебя цель?";
        subtitle = "От цели зависят расчёт калорий и размер порций.";
        bodyHtml = `<div class="nx-quiz-grid">${QUIZ_GOALS.map(g => `
            <button type="button" data-value="${g.id}" class="nx-quiz-option ${_draft.goal === g.id ? "is-selected" : ""}" onclick="quizSelectGoal('${g.id}')">
                <span class="nx-quiz-opt-ic">${renderIcon(g.icon, 20)}</span>
                <span class="nx-quiz-opt-body">
                    <strong>${escapeHtml(g.title)}</strong>
                    <small>${escapeHtml(g.desc)}</small>
                </span>
            </button>
        `).join("")}</div>`;
    } else if (_step === 1) {
        title = "Твои параметры";
        subtitle = "Проверь данные для расчёта калорий и порций.";
        bodyHtml = `
            <div class="nx-quiz-seg">
                <button type="button" data-value="male" class="nx-quiz-seg-btn ${_draft.gender === "male" ? "is-selected" : ""}" onclick="quizSelectGender('male')">Мужчина</button>
                <button type="button" data-value="female" class="nx-quiz-seg-btn ${_draft.gender === "female" ? "is-selected" : ""}" onclick="quizSelectGender('female')">Женщина</button>
            </div>
            <div class="nx-quiz-fields">
                <label class="nx-quiz-field">
                    <span>Возраст, лет</span>
                    <input id="nx-q-age" data-field="age" type="number" min="14" max="90" value="${_draft.age}" inputmode="numeric">
                </label>
                <label class="nx-quiz-field">
                    <span>Вес, кг</span>
                    <input id="nx-q-weight" data-field="weight" type="text" min="35" max="220" value="${_draft.weight}" inputmode="decimal">
                </label>
                <label class="nx-quiz-field">
                    <span>Рост, см</span>
                    <input id="nx-q-height" data-field="height" type="number" min="130" max="230" value="${_draft.height}" inputmode="numeric">
                </label>
                <label class="nx-quiz-field">
                    <span>Целевой вес, кг</span>
                    <input id="nx-q-target-weight" data-field="targetWeight" type="text" min="35" max="220" placeholder="опц." value="${_draft.targetWeight || ""}" inputmode="decimal">
                </label>
            </div>
            <div id="nx-q-error" role="alert"></div>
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
                <button type="button" data-value="${m.id}" class="nx-quiz-option ${_draft.planMode === m.id ? "is-selected" : ""}" onclick="quizSelectMode('${m.id}')">
                    <span class="nx-quiz-opt-ic">${renderIcon(m.icon, 20)}</span>
                    <span class="nx-quiz-opt-body">
                        <strong>${escapeHtml(m.title)}</strong>
                        <small>${escapeHtml(m.desc)}</small>
                    </span>
                </button>
            `).join("")}</div>
            <div class="nx-quiz-subhead">Что исключить из меню?</div>
            <div class="nx-quiz-chips">${QUIZ_EXCL.map(ex => `
                <button type="button" data-value="${escapeHtml(ex)}" class="nx-quiz-chip ${_draft.exclusions.includes(ex) ? "is-selected" : ""}" onclick="quizToggleExclusion('${escapeInlineJsString(ex)}')">${escapeHtml(ex)}</button>
            `).join("")}</div>
            <button type="button" data-vegan class="nx-quiz-chip ${_draft.isVegan ? "is-selected" : ""}" aria-pressed="${_draft.isVegan}" onclick="quizToggleVegan()">Веганское меню</button>
            <label class="nx-quiz-custom-excl">
                <span>Другие продукты через запятую</span>
                <input id="nx-q-custom-excl" type="text" placeholder="Например: кинза, печень, баклажаны, лук" value="${escapeHtml(_draft.customExclusions)}">
            </label>
        `;
    } else {
        const next = quizPlan();
        const preview = getDayTypeTargets(next.currentDayIndex, next.activeTargets, appState.rebalance, next.user);
        const goalObj = QUIZ_GOALS.find(g => g.id === _draft.goal) || QUIZ_GOALS[0];
        title = "Цель на сегодня";
        subtitle = goalObj.title + (preview.dayType === "rest" ? " · День отдыха" : " · День тренировки");
        nextLabel = "Запустить мой план";
        bodyHtml = `
            <div class="nx-quiz-summary">
                <div class="nx-quiz-kcal-hero">
                    <span class="nx-quiz-kcal-num">${preview.dailyKcal}</span>
                    <span class="nx-quiz-kcal-unit">ккал</span>
                </div>
                <div class="nx-quiz-macro-row">
                    <div><span>Белки</span><strong>${preview.protein} г</strong></div>
                    <div><span>Жиры</span><strong>${preview.fat} г</strong></div>
                    <div><span>Углеводы</span><strong>${preview.carbs} г</strong></div>
                </div>
                <div class="nx-quiz-meta-note">
                    ${renderIcon("checkCircle", 16)}
                    <span>Цель зависит от дня недели. Дни тренировок можно изменить в меню.</span>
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
                ${_step === 3 ? '<div id="nx-quiz-status" role="status"></div>' : ""}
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
