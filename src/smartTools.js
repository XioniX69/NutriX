/* =========================================================================
   NUTRIX v15.1 — src/smartTools.js
   Умные инструменты на понятном русском языке:
   • «Что есть в холодильнике» (подбор блюд из того, что уже дома)
   • «Сгладить лишние калории» (мягкий пересчёт без чувства вины)
   • «Умный пересчёт калорий по весу» (по реальному тренду за 2 недели)
   • Переключатель «День тренировки / День отдыха»
   • «Исключить продукты» (ручной список + частые теги -> preferencesText)
   • «Заказать доставку» (открытие в приложении через Universal Links / tg.openLink,
     мультипоиск Купера + построчная отправка в корзину сервиса)
   • Экспорт корзины покупок в настоящий PDF (чистый %PDF-1.4 с кириллицей)
   • Настройки умных напоминаний Нико
   ========================================================================= */

import { renderIcon } from "./icons.js";
import {
    escapeHtml,
    getTodayDayIndex,
    getTodayStr,
    computeAdaptiveTdeeAdjustment,
    computeTrainingDayMacros,
    scaleTargetsToKcal
} from "./math.js";
import {
    tg,
    appState,
    store,
    saveState,
    haptic,
    hapticSelect,
    syncPushPrefsToWorker
} from "./storage.js";
import {
    rankRecipesByFridge,
    computeZeroGuiltRebalance,
    estimateGroceryBudgetAndSavings,
    scaleMasterRecipeToMeal,
    rebuildUneatenMealsForWeek,
    rebuildGroceryList
} from "./planner.js";
import { NIKO_POSES } from "./mascot.js";

let _hooks = {
    onStateUpdated: () => {},
    onShowToast: () => {}
};

export function registerSmartToolsHooks(hooks = {}) {
    _hooks = { ..._hooks, ...hooks };
}


function getFlattenedGroceries() {
    const raw = appState.groceryList;
    if (Array.isArray(raw)) {
        return raw.map(it => ({
            ...it,
            rawGrams: Number(it.weight || it.rawGrams || 0),
            checked: Boolean(it.isChecked || it.checked || appState.checkedGroceries?.[it.name]),
            inFridge: Boolean(it.inFridge || appState.pantryItems?.[it.name])
        }));
    }
    if (raw && typeof raw === "object") {
        const out = [];
        for (const [dept, arr] of Object.entries(raw)) {
            if (!Array.isArray(arr)) continue;
            for (const it of arr) {
                if (!it || !it.name) continue;
                out.push({
                    ...it,
                    dept: it.dept || dept,
                    rawGrams: Number(it.weight || it.rawGrams || 0),
                    checked: Boolean(it.isChecked || it.checked || appState.checkedGroceries?.[it.name]),
                    inFridge: Boolean(it.inFridge || appState.pantryItems?.[it.name])
                });
            }
        }
        return out;
    }
    return [];
}

function getPantryNamesList() {
    const names = new Set();
    if (appState.pantryItems && typeof appState.pantryItems === "object") {
        for (const [k, v] of Object.entries(appState.pantryItems)) {
            if (v && k) names.add(k);
        }
    }
    if (Array.isArray(appState.pantryActiveList)) {
        for (const it of appState.pantryActiveList) {
            if (it?.name) names.add(it.name);
        }
    }
    if (Array.isArray(appState.fridge)) {
        for (const it of appState.fridge) {
            const n = typeof it === "string" ? it : it?.name;
            if (n) names.add(n);
        }
    }
    return Array.from(names);
}

function getUncheckedGroceries() {
    return getFlattenedGroceries().filter(it => !it.checked && !it.inFridge && !it.isDeferred);
}

function ensureSmartModal() {
    let el = document.getElementById("nx-smart-modal");
    if (el) return el;
    el = document.createElement("div");
    el.id = "nx-smart-modal";
    el.className = "nx-scanner-modal hidden";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    document.body.appendChild(el);
    return el;
}

export function closeSmartModal() {
    const el = document.getElementById("nx-smart-modal");
    if (!el) return;
    el.classList.remove("is-visible");
    setTimeout(() => el.classList.add("hidden"), 200);
}

function showSmartSheet(title, iconName, bodyHtml) {
    const el = ensureSmartModal();
    el.innerHTML = `
        <div class="nx-scanner-backdrop" onclick="closeSmartModal()"></div>
        <div class="nx-scanner-sheet">
            <div class="nx-scanner-head">
                <div class="nx-smart-title">${renderIcon(iconName, 18)}<span>${escapeHtml(title)}</span></div>
                <button type="button" class="nx-scanner-close" onclick="closeSmartModal()" aria-label="Закрыть">${renderIcon("close", 20)}</button>
            </div>
            <div class="nx-scanner-body">${bodyHtml}</div>
        </div>
    `;
    el.classList.remove("hidden");
    requestAnimationFrame(() => el.classList.add("is-visible"));
}

/* -------------------------------------------------------------------------
   1. РУЧНОЕ ИСКЛЮЧЕНИЕ НЕЖЕЛАТЕЛЬНЫХ ПРОДУКТОВ
   ------------------------------------------------------------------------- */
const COMMON_EXCL_CHIPS = [
    "Молочные продукты",
    "Лактоза",
    "Глютен",
    "Свинина",
    "Рыба и морепродукты",
    "Яйца",
    "Орехи",
    "Грибы",
    "Лук",
    "Кинза"
];

export function openExclusionsModal() {
    hapticSelect();
    const cur = String(appState.user?.preferencesText || "").trim();
    const low = cur.toLowerCase();

    const chipsHtml = COMMON_EXCL_CHIPS.map(label => {
        const active = low.includes(label.toLowerCase());
        return `<button type="button" class="nx-quiz-chip ${active ? "is-selected" : ""}" onclick="toggleExclChip('${escapeHtml(label)}')">${escapeHtml(label)}</button>`;
    }).join("");

    showSmartSheet("Исключить продукты", "sliders", `
        <div class="nx-smart-sub">Укажи продукты, которые ты не ешь или на которые есть аллергия. Я уберу их из подбора меню.</div>
        <div class="nx-quiz-chips" style="margin-bottom:12px;">${chipsHtml}</div>
        <label class="nx-scan-edit-field">
            <span>Свой список продуктов (через запятую)</span>
            <textarea id="nx-excl-textarea" class="nx-excl-textarea" rows="3" placeholder="Например: брокколи, печень, сельдерей, творог">${escapeHtml(cur)}</textarea>
        </label>
        <button type="button" class="nx-scan-submit" style="margin-top:8px;" onclick="saveExclusionsFromModal()">
            ${renderIcon("check", 18)}<span>Сохранить и обновить меню</span>
        </button>
    `);
}

export function toggleExclChip(label) {
    const ta = document.getElementById("nx-excl-textarea");
    if (!ta) return;
    const parts = String(ta.value || "").split(/[,;\n]+/).map(s => s.trim()).filter(Boolean);
    const idx = parts.findIndex(p => p.toLowerCase() === label.toLowerCase());
    if (idx >= 0) parts.splice(idx, 1);
    else parts.push(label);
    ta.value = parts.join(", ");
    hapticSelect();
    // Обновляем подсветку чипов без закрытия шторки
    const low = ta.value.toLowerCase();
    document.querySelectorAll("#nx-smart-modal .nx-quiz-chip").forEach(btn => {
        btn.classList.toggle("is-selected", low.includes(btn.textContent.trim().toLowerCase()));
    });
}

export function saveExclusionsFromModal() {
    const raw = String(document.getElementById("nx-excl-textarea")?.value || "").trim();
    if (!appState.user) appState.user = {};
    appState.user.preferencesText = raw;
    try {
        rebuildUneatenMealsForWeek();
        rebuildGroceryList();
    } catch (e) {
        console.warn("Rebuild after exclusions warning:", e);
    }
    saveState();
    haptic("medium");
    closeSmartModal();
    _hooks.onStateUpdated();
    _hooks.onShowToast(raw ? "Исключения сохранены, меню обновлено" : "Ограничения по продуктам сняты");
}

/* -------------------------------------------------------------------------
   2. «ЧТО ЕСТЬ В ХОЛОДИЛЬНИКЕ»
   ------------------------------------------------------------------------- */
let _fridgeCache = [];

const QUICK_PANTRY_SUGGESTIONS = ["Яйца", "Куриная грудка", "Гречка", "Рис", "Творог", "Сыр", "Помидоры", "Овсянка"];

export function addCustomPantryItem(explicitName = "") {
    const input = document.getElementById("nx-fridge-add-input");
    const raw = String(explicitName || input?.value || "").trim();
    if (!raw) return;
    if (!appState.pantryItems || typeof appState.pantryItems !== "object") appState.pantryItems = {};
    const parts = raw.split(/[,;\n]+/).map(s => s.trim()).filter(Boolean);
    for (const p of parts) {
        const clean = p.charAt(0).toUpperCase() + p.slice(1);
        appState.pantryItems[clean] = true;
    }
    try { rebuildGroceryList(); } catch (e) {}
    saveState();
    haptic("light");
    _hooks.onStateUpdated();
    openFridgeMatchModal();
}

export function removePantryItemFromFridge(encName) {
    const name = decodeURIComponent(encName || "").trim();
    if (!name) return;
    if (appState.pantryItems && appState.pantryItems[name]) {
        delete appState.pantryItems[name];
    }
    if (Array.isArray(appState.fridge)) {
        appState.fridge = appState.fridge.filter(x => (typeof x === "string" ? x : x?.name) !== name);
    }
    try { rebuildGroceryList(); } catch (e) {}
    saveState();
    hapticSelect();
    _hooks.onStateUpdated();
    openFridgeMatchModal();
}

export function openFridgeMatchModal() {
    hapticSelect();
    const fridgeList = getPantryNamesList();
    const recipes = Array.isArray(store.MASTER_RECIPES_DB) ? store.MASTER_RECIPES_DB : [];

    const addBarHtml = `
        <div class="nx-scan-input-row" style="margin-bottom:10px;">
            <input id="nx-fridge-add-input" type="text" placeholder="Добавить продукт (яйца, курица, гречка...)" onkeydown="if(event.key==='Enter') addCustomPantryItem()">
            <button type="button" class="nx-scan-btn-sm" onclick="addCustomPantryItem()">Добавить</button>
        </div>
    `;

    const myChipsHtml = fridgeList.length ? `
        <div class="nx-smart-sub" style="margin-bottom:6px;">Уже есть дома (${fridgeList.length}) — нажми, чтобы убрать:</div>
        <div class="nx-quiz-chips" style="margin-bottom:14px;">
            ${fridgeList.map(n => `<button type="button" class="nx-quiz-chip is-selected" onclick="removePantryItemFromFridge('${encodeURIComponent(n)}')">${escapeHtml(n)} ×</button>`).join("")}
        </div>
    ` : `
        <div class="nx-smart-sub" style="margin-bottom:6px;">Быстро отметить базовые продукты (или нажми «Есть дома» прямо в Списке покупок):</div>
        <div class="nx-quiz-chips" style="margin-bottom:14px;">
            ${QUICK_PANTRY_SUGGESTIONS.map(n => `<button type="button" class="nx-quiz-chip" onclick="addCustomPantryItem('${escapeHtml(n)}')">+ ${escapeHtml(n)}</button>`).join("")}
        </div>
    `;

    if (!fridgeList.length) {
        showSmartSheet("Что есть в холодильнике", "fridge", `
            ${addBarHtml}
            ${myChipsHtml}
            <div class="nx-smart-empty">
                <img src="${NIKO_POSES.thinking}" width="78" height="78" alt="Нико">
                <h4>Отметь продукты, которые уже дома</h4>
                <p>Я сразу подберу блюда с максимальным совпадением из 2 000 рецептов — и уберу эти продукты из Списка покупок.</p>
            </div>
        `);
        return;
    }

    _fridgeCache = rankRecipesByFridge(recipes, fridgeList, 12);
    if (!_fridgeCache.length) {
        showSmartSheet("Что есть в холодильнике", "fridge", `
            ${addBarHtml}
            ${myChipsHtml}
            <div class="nx-smart-empty">
                <img src="${NIKO_POSES.support}" width="78" height="78" alt="Нико">
                <h4>Пока мало совпадений</h4>
                <p>Добавь ещё 1–2 базовых продукта выше (крупы, яйца, курица, овощи), чтобы я собрал подборку блюд.</p>
            </div>
        `);
        return;
    }

    const cards = _fridgeCache.map((item, idx) => `
        <div class="nx-fridge-card">
            <div class="nx-fridge-card-top">
                <span class="nx-fridge-badge">${item.matchPct}% уже дома</span>
                <span class="nx-fridge-meta">${Math.round(item.recipe.nutrition?.serving_kcal || item.recipe.kcal || 350)} ккал · ${item.recipe.prep_time_min || item.recipe.time_min || 20} мин</span>
            </div>
            <div class="nx-fridge-title">${escapeHtml(item.recipe.title_ru || item.recipe.title || "Рецепт")}</div>
            <div class="nx-fridge-miss">
                ${item.missingCount === 0
                    ? "Все продукты уже есть дома"
                    : `Нужно докупить (${item.missingCount}): ${escapeHtml(item.missingNames.join(", "))}`
                }
            </div>
            <button type="button" class="nx-fridge-add" onclick="addFridgeRecipeToToday(${idx})">
                ${renderIcon("plus", 15)}<span>Добавить на сегодня</span>
            </button>
        </div>
    `).join("");

    showSmartSheet("Что приготовить из того, что дома", "fridge", `
        ${addBarHtml}
        ${myChipsHtml}
        <div class="nx-smart-sub">Лучшие совпадения из базы рецептов:</div>
        <div class="nx-fridge-list">${cards}</div>
    `);
}

export function addFridgeRecipeToToday(cacheIdx) {
    const entry = _fridgeCache[cacheIdx];
    if (!entry?.recipe) return;
    const dayIdx = Number.isInteger(store.selectedDayIndex)
        ? store.selectedDayIndex
        : (Number.isInteger(appState.currentDayIndex) ? appState.currentDayIndex : getTodayDayIndex());

    const planArr = Array.isArray(appState.plan) ? appState.plan : [];
    const dayObj = planArr[dayIdx] || planArr[0];
    if (!dayObj) {
        _hooks.onShowToast("Сначала сформируй план питания");
        return;
    }
    if (!Array.isArray(dayObj.meals)) dayObj.meals = [];

    const recipe = entry.recipe;
    const dishName = recipe.title_ru || recipe.title || recipe.name || "Блюдо из холодильника";
    const targetKcal = Math.round((Number(appState.targets?.dailyKcal) || 2000) * 0.28);
    const mealId = `fr_${Date.now()}_${cacheIdx}`;

    let meal = null;
    try {
        meal = scaleMasterRecipeToMeal(recipe, "Из холодильника", "snack", mealId, targetKcal);
        meal.isExtra = true;
        if (!meal.dishTitle) meal.dishTitle = dishName;
    } catch (e) {
        const n = recipe.nutrition || {};
        meal = {
            id: mealId,
            name: "Из холодильника",
            slotKey: "snack",
            recipeId: recipe.id || "FRIDGE",
            dishTitle: dishName,
            shortDescription: "Подобрано из продуктов дома.",
            primaryCategory: "Из холодильника",
            prepTime: `${recipe.prep_time_min || 20} мин`,
            kcal: Math.round(n.serving_kcal || recipe.kcal || 380),
            protein: Math.round(n.serving_protein_g || recipe.protein || 24),
            fat: Math.round(n.serving_fat_g || recipe.fat || 12),
            carbs: Math.round(n.serving_carbs_g || recipe.carbs || 38),
            fiber: 3,
            rawWeightG: 280,
            cookedWeightG: 280,
            eaten: false,
            isCustom: false,
            isOffPlan: false,
            isExtra: true,
            ingredients: recipe.ingredients || [],
            stepsStructured: []
        };
    }

    dayObj.meals.push(meal);
    try { rebuildGroceryList(); } catch (e) {}
    saveState();
    haptic("medium");
    closeSmartModal();
    _hooks.onStateUpdated();
    _hooks.onShowToast(`Добавлено в сегодня: ${meal.dishTitle || dishName}`);
}

/* -------------------------------------------------------------------------
   3. СГЛАДИТЬ ЛИШНИЕ КАЛОРИИ (БЕЗ ЧУВСТВА ВИНЫ)
   ------------------------------------------------------------------------- */
export function openRebalanceModal() {
    hapticSelect();
    const dayIdx = Number.isInteger(store.selectedDayIndex) ? store.selectedDayIndex : getTodayDayIndex();
    const meals = Array.isArray(appState.plan?.[dayIdx]?.meals) ? appState.plan[dayIdx].meals : [];
    const eatenKcal = meals.filter(m => m.eaten).reduce((s, m) => s + (Number(m.kcal) || 0), 0);
    const targetKcal = Number(appState.targets?.dailyKcal) || 2000;
    const plan = computeZeroGuiltRebalance(eatenKcal, targetKcal, 4);

    if (!plan.needed) {
        showSmartSheet("Сгладить лишние калории", "scale", `
            <div class="nx-smart-empty">
                <img src="${NIKO_POSES.idle}" width="84" height="84" alt="Нико">
                <h4>Сегодня всё по плану</h4>
                <p>Съедено ${Math.round(eatenKcal)} из ${Math.round(targetKcal)} ккал. Сглаживать ничего не нужно — идёшь ровно в цели.</p>
            </div>
        `);
        return;
    }

    showSmartSheet("Сгладить лишние калории", "scale", `
        <div class="nx-smart-hero-row">
            <img src="${NIKO_POSES.support}" width="78" height="78" alt="Нико">
            <div>
                <div class="nx-smart-badge">Лишние +${plan.surplus} ккал</div>
                <p class="nx-smart-copy">Ничего страшного — один сытный день не портит результат. Можно незаметно убрать по ${plan.dailyOffset} ккал на следующие ${plan.days} дн. (до ${plan.newDailyKcal} ккал в день), и итог недели останется в норме.</p>
            </div>
        </div>
        <div class="nx-scan-macros" style="margin-bottom:14px;">
            <div><span>Минус в день</span><strong>-${plan.dailyOffset}</strong></div>
            <div><span>На сколько</span><strong>${plan.days} дн.</strong></div>
            <div><span>Новая норма</span><strong>${plan.newDailyKcal}</strong></div>
        </div>
        <button type="button" class="nx-scan-submit" onclick="applyZeroGuiltRebalance(${plan.dailyOffset}, ${plan.days})">
            ${renderIcon("check", 18)}<span>Сгладить на ${plan.days} дня</span>
        </button>
    `);
}

export function applyZeroGuiltRebalance(dailyOffset, days) {
    const baseKcal = Number(appState.targets?.dailyKcal) || 2000;
    const nextKcal = Math.max(1300, Math.round(baseKcal - Number(dailyOffset || 0)));
    appState.rebalance = {
        active: true,
        dailyOffset: Number(dailyOffset) || 0,
        daysRemaining: Number(days) || 4,
        startedDate: getTodayStr(),
        originalKcal: baseKcal
    };
    if (typeof scaleTargetsToKcal === "function" && appState.targets) {
        appState.targets = scaleTargetsToKcal(appState.targets, nextKcal);
    } else if (appState.targets) {
        appState.targets.dailyKcal = nextKcal;
    }
    saveState();
    haptic("medium");
    closeSmartModal();
    _hooks.onStateUpdated();
    _hooks.onShowToast(`Норма мягко снижена до ${nextKcal} ккал на ${days} дн.`);
}

/* -------------------------------------------------------------------------
   4. УМНЫЙ ПЕРЕСЧЁТ КАЛОРИЙ ПО ВЕСУ И ДЕНЬ ТРЕНИРОВКИ
   ------------------------------------------------------------------------- */
export function openAdaptiveTdeeModal() {
    hapticSelect();
    const targetKcal = Number(appState.targets?.dailyKcal) || 2000;
    const goal = appState.user?.goal || "maintain";
    const info = computeAdaptiveTdeeAdjustment(appState.weightHistory, targetKcal, goal);

    const friendlyReason = info.reason
        .replace(/EMA-тренд/g, "Средний тренд веса");

    showSmartSheet("Умный пересчёт калорий по весу", "activity", `
        <div class="nx-smart-hero-row">
            <img src="${info.ready ? NIKO_POSES.guide : NIKO_POSES.thinking}" width="78" height="78" alt="Нико">
            <div>
                <div class="nx-smart-badge">${info.ready ? `Темп: ${info.weeklyKgRate > 0 ? "+" : ""}${info.weeklyKgRate} кг в неделю` : "Собираем замеры"}</div>
                <p class="nx-smart-copy">${escapeHtml(friendlyReason)}</p>
            </div>
        </div>
        ${info.ready && info.deltaKcal !== 0 ? `
            <div class="nx-scan-macros" style="margin-bottom:14px;">
                <div><span>Сейчас</span><strong>${Math.round(targetKcal)}</strong></div>
                <div><span>Поправка</span><strong>${info.deltaKcal > 0 ? "+" : ""}${info.deltaKcal}</strong></div>
                <div><span>Новая норма</span><strong>${info.suggestedKcal}</strong></div>
            </div>
            <button type="button" class="nx-scan-submit" onclick="applyAdaptiveTdeeKcal(${info.suggestedKcal})">
                ${renderIcon("check", 18)}<span>Обновить норму до ${info.suggestedKcal} ккал</span>
            </button>
        ` : `
            <button type="button" class="nx-scan-submit" onclick="closeSmartModal()">Понятно</button>
        `}
    `);
}

export function applyAdaptiveTdeeKcal(newKcal) {
    if (!appState.targets) return;
    if (typeof scaleTargetsToKcal === "function") {
        appState.targets = scaleTargetsToKcal(appState.targets, Number(newKcal));
    } else {
        appState.targets.dailyKcal = Number(newKcal);
    }
    saveState();
    haptic("medium");
    closeSmartModal();
    _hooks.onStateUpdated();
    _hooks.onShowToast(`Норма обновлена: ${newKcal} ккал`);
}

export function toggleTrainingDayMode() {
    if (!appState.targets) return;
    const today = getTodayStr();
    const isNowTraining = appState.trainingDayDate !== today;

    if (isNowTraining) {
        if (!appState.baseTargetsSnapshot) {
            appState.baseTargetsSnapshot = { ...appState.targets };
        }
        appState.targets = computeTrainingDayMacros(appState.baseTargetsSnapshot, true);
        appState.trainingDayDate = today;
        _hooks.onShowToast(`День тренировки: добавили +${appState.targets.extraCarbs || 25} г углеводов`);
    } else {
        if (appState.baseTargetsSnapshot) {
            appState.targets = { ...appState.baseTargetsSnapshot, isTrainingDay: false };
        }
        appState.trainingDayDate = "";
        _hooks.onShowToast("Включён обычный день отдыха");
    }

    haptic("light");
    saveState();
    _hooks.onStateUpdated();
}

/* -------------------------------------------------------------------------
   5. «ЗАКАЗАТЬ ДОСТАВКУ» (ПРИЛОЖЕНИЕ + ВЕБ + ПОСТРОЧНАЯ ОТПРАВКА + PDF)
   ------------------------------------------------------------------------- */
const DELIVERY_SERVICES = [
    {
        id: "kuper",
        name: "Купер",
        supportsMulti: true,
        itemUrl: (q) => `https://kuper.ru/multisearch?q=${encodeURIComponent(q)}`,
        multiUrl: (items) => `https://kuper.ru/multisearch?q=${encodeURIComponent(items.join(", "))}`
    },
    {
        id: "vkusvill",
        name: "ВкусВилл",
        supportsMulti: false,
        itemUrl: (q) => `https://vkusvill.ru/search/?q=${encodeURIComponent(q)}`
    },
    {
        id: "lavka",
        name: "Яндекс Лавка",
        supportsMulti: false,
        itemUrl: (q) => `https://lavka.yandex.ru/search?text=${encodeURIComponent(q)}`
    },
    {
        id: "pyaterochka",
        name: "Пятёрочка",
        supportsMulti: false,
        itemUrl: (q) => `https://5ka.ru/search/?text=${encodeURIComponent(q)}`
    }
];

let _activeDeliveryId = "kuper";
let _sentDeliveryItems = new Set();

function openExternalAppOrWeb(url) {
    // tg.openLink на iOS/Android запускает Universal Links / App Links -> открывает установленное приложение доставки
    if (tg && typeof tg.openLink === "function") {
        try {
            tg.openLink(url);
            return;
        } catch (e) {}
    }
    window.open(url, "_blank", "noopener,noreferrer");
}

export function selectDeliveryService(serviceId) {
    _activeDeliveryId = serviceId;
    hapticSelect();
    openDeliveryExportModal();
}

export function openDeliveryAllInKuper() {
    const unchecked = getUncheckedGroceries();
    if (!unchecked.length) {
        _hooks.onShowToast("Список покупок пуст");
        return;
    }
    const names = unchecked.slice(0, 15).map(it => it.name);
    const svc = DELIVERY_SERVICES.find(s => s.id === "kuper");
    haptic("medium");
    openExternalAppOrWeb(svc.multiUrl(names));
}

export function sendItemToDeliveryApp(idx) {
    const unchecked = getUncheckedGroceries();
    const item = unchecked[idx];
    if (!item) return;
    const svc = DELIVERY_SERVICES.find(s => s.id === _activeDeliveryId) || DELIVERY_SERVICES[0];
    _sentDeliveryItems.add(item.name);
    haptic("light");
    openExternalAppOrWeb(svc.itemUrl(item.name));
    openDeliveryExportModal();
}

export function openDeliveryExportModal() {
    hapticSelect();
    const list = getFlattenedGroceries();
    const pantryActive = Array.isArray(appState.pantryActiveList) ? appState.pantryActiveList.map(it => ({ ...it, rawGrams: Number(it.weight || 200), inFridge: true })) : [];
    const unchecked = getUncheckedGroceries();
    const budget = estimateGroceryBudgetAndSavings([...list, ...pantryActive], getPantryNamesList());
    const activeSvc = DELIVERY_SERVICES.find(s => s.id === _activeDeliveryId) || DELIVERY_SERVICES[0];

    const serviceTabs = DELIVERY_SERVICES.map(s => `
        <button type="button" class="nx-deliv-tab ${s.id === activeSvc.id ? "is-active" : ""}" onclick="selectDeliveryService('${s.id}')">${escapeHtml(s.name)}</button>
    `).join("");

    const itemRows = unchecked.map((it, idx) => {
        const sent = _sentDeliveryItems.has(it.name);
        return `
            <button type="button" class="nx-delivery-item-btn ${sent ? "is-sent" : ""}" onclick="sendItemToDeliveryApp(${idx})">
                <div class="nx-delivery-item-info">
                    <strong>${escapeHtml(it.name)}</strong>
                    <small>${escapeHtml(it.packLabel || `${it.rawGrams || 0} г`)}</small>
                </div>
                <span class="nx-delivery-item-cta">${sent ? "Открыто" : `В ${activeSvc.name}`} ${renderIcon(sent ? "check" : "chevronRight", 14)}</span>
            </button>
        `;
    }).join("");

    showSmartSheet("Заказать доставку", "truck", `
        <div class="nx-budget-strip">
            <div><span>Примерный чек</span><strong>~${budget.estimatedRub.toLocaleString("ru-RU")} ₽</strong></div>
            <div><span>Сэкономлено дома</span><strong class="is-mint">${budget.savedRub.toLocaleString("ru-RU")} ₽</strong></div>
        </div>

        <div class="nx-deliv-tabs">${serviceTabs}</div>

        ${activeSvc.supportsMulti && unchecked.length ? `
            <button type="button" class="nx-scan-submit" style="margin-bottom:10px;" onclick="openDeliveryAllInKuper()">
                ${renderIcon("truck", 17)}<span>Открыть весь список в Купере (${Math.min(15, unchecked.length)} поз.)</span>
            </button>
        ` : ""}

        <div class="nx-deliv-actions-row">
            <button type="button" class="nx-v15-pill nx-v15-pill--wide" onclick="copyCleanGroceryList()">
                ${renderIcon("copy", 15)}<span>Скопировать список</span>
            </button>
            <button type="button" class="nx-v15-pill nx-v15-pill--wide" onclick="exportGroceryListPdf()">
                ${renderIcon("share", 15)}<span>Скачать PDF</span>
            </button>
        </div>

        <div class="nx-smart-sub" style="margin-top:12px;">
            Нажми на любой продукт — откроется приложение <strong>${escapeHtml(activeSvc.name)}</strong> (или сайт, если оно не установлено) прямо на этом товаре:
        </div>
        ${unchecked.length
            ? `<div class="nx-delivery-items">${itemRows}</div>`
            : `<div class="nx-smart-empty"><p>Все продукты уже отмечены или есть дома.</p></div>`
        }
    `);
}

export async function copyCleanGroceryList() {
    const list = getUncheckedGroceries();
    if (!list.length) {
        _hooks.onShowToast("Список покупок пуст");
        return;
    }
    const text = "Список покупок NutriX:\n" + list.map(it => `- ${it.name} (${it.packLabel || `${it.rawGrams || 0} г`})`).join("\n");
    try {
        await navigator.clipboard.writeText(text);
        haptic("medium");
        _hooks.onShowToast("Список скопирован");
    } catch (e) {
        _hooks.onShowToast("Не удалось скопировать автоматически");
    }
}

/* -------------------------------------------------------------------------
   6. ЭКСПОРТ КОРЗИНЫ ПОКУПОК В PDF (ЧИСТЫЙ %PDF-1.4 БЕЗ ЗАВИСИМОСТЕЙ)
   ------------------------------------------------------------------------- */
function buildPdfFromJpegPages(pages) {
    // pages: [{ bytes: Uint8Array, width: number, height: number }]
    const enc = new TextEncoder();
    const chunks = [];
    const offsets = [0];
    let totalLen = 0;

    const pushBytes = (u8) => { chunks.push(u8); totalLen += u8.length; };
    const pushStr = (s) => pushBytes(enc.encode(s));

    pushStr("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");

    const pageCount = pages.length;
    // Object IDs: 1 = Catalog, 2 = Pages, then per page i: [3+3i]=Page, [4+3i]=Content, [5+3i]=Image
    const kidsRefs = pages.map((_, i) => `${3 + i * 3} 0 R`).join(" ");

    const startObj = (id) => {
        offsets[id] = totalLen;
        pushStr(`${id} 0 obj\n`);
    };

    startObj(1);
    pushStr(`<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);

    startObj(2);
    pushStr(`<< /Type /Pages /Kids [${kidsRefs}] /Count ${pageCount} >>\nendobj\n`);

    const ptW = 595.28; // A4 width in pt
    const ptH = 841.89; // A4 height in pt

    pages.forEach((pg, i) => {
        const pageId = 3 + i * 3;
        const contentId = 4 + i * 3;
        const imgId = 5 + i * 3;

        startObj(pageId);
        pushStr(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${ptW} ${ptH}] /Resources << /XObject << /Im${i} ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`);

        const streamStr = `q\n${ptW} 0 0 ${ptH} 0 0 cm\n/Im${i} Do\nQ\n`;
        const streamBytes = enc.encode(streamStr);
        startObj(contentId);
        pushStr(`<< /Length ${streamBytes.length} >>\nstream\n`);
        pushBytes(streamBytes);
        pushStr(`\nendstream\nendobj\n`);

        startObj(imgId);
        pushStr(`<< /Type /XObject /Subtype /Image /Width ${pg.width} /Height ${pg.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.bytes.length} >>\nstream\n`);
        pushBytes(pg.bytes);
        pushStr(`\nendstream\nendobj\n`);
    });

    const xrefOffset = totalLen;
    const objCount = 3 + pageCount * 3;
    pushStr(`xref\n0 ${objCount}\n0000000000 65535 f \n`);
    for (let id = 1; id < objCount; id++) {
        pushStr(String(offsets[id]).padStart(10, "0") + " 00000 n \n");
    }
    pushStr(`trailer\n<< /Size ${objCount} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`);

    const out = new Uint8Array(totalLen);
    let pos = 0;
    for (const c of chunks) {
        out.set(c, pos);
        pos += c.length;
    }
    return new Blob([out], { type: "application/pdf" });
}

function dataUrlToUint8Array(dataUrl) {
    const b64 = dataUrl.split(",")[1] || "";
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

export async function exportGroceryListPdf() {
    const list = getUncheckedGroceries();
    if (!list.length) {
        _hooks.onShowToast("Список покупок пуст — нечего выгружать в PDF");
        return;
    }
    haptic("medium");

    // Группируем товары по отделам магазина
    const byDept = new Map();
    for (const it of list) {
        const d = it.dept || "Прочее";
        if (!byDept.has(d)) byDept.set(d, []);
        byDept.get(d).push(it);
    }

    const lines = [];
    for (const [dept, items] of byDept.entries()) {
        lines.push({ kind: "dept", text: dept });
        for (const it of items) {
            lines.push({
                kind: "item",
                name: String(it.name || ""),
                pack: String(it.packLabel || `${it.rawGrams || 0} г`)
            });
        }
    }

    const pantryActive = Array.isArray(appState.pantryActiveList) ? appState.pantryActiveList.map(it => ({ ...it, rawGrams: Number(it.weight || 200), inFridge: true })) : [];
    const budget = estimateGroceryBudgetAndSavings([...getFlattenedGroceries(), ...pantryActive], getPantryNamesList());
    const dateLabel = new Date().toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" });

    // Рендерим A4 страницы на canvas (1240 x 1754 @ 150 DPI)
    const W = 1240;
    const H = 1754;
    const pages = [];
    const maxY = H - 140;

    let idx = 0;
    let pageNum = 1;
    while (idx < lines.length) {
        const canvas = document.createElement("canvas");
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext("2d");

        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, W, H);

        // Шапка листа
        ctx.fillStyle = "#174B38";
        ctx.fillRect(0, 0, W, 150);
        ctx.fillStyle = "#FFFFFF";
        ctx.font = "700 44px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText("NutriX · Список покупок", 72, 82);
        ctx.fillStyle = "rgba(255,255,255,0.82)";
        ctx.font = "400 24px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText(`${dateLabel}  ·  Позиций: ${list.length}  ·  Примерный чек: ~${budget.estimatedRub.toLocaleString("ru-RU")} ₽`, 72, 122);

        let y = 215;
        while (idx < lines.length && y < maxY) {
            const row = lines[idx];
            if (row.kind === "dept") {
                if (y > maxY - 95) break;
                y += 14;
                ctx.fillStyle = "#174B38";
                ctx.font = "700 26px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
                ctx.fillText(row.text.toUpperCase(), 72, y);
                ctx.fillStyle = "#D8E5DF";
                ctx.fillRect(72, y + 12, W - 144, 2);
                y += 48;
            } else {
                // Чекбокс
                ctx.strokeStyle = "#174B38";
                ctx.lineWidth = 2.5;
                ctx.strokeRect(72, y - 22, 24, 24);

                ctx.fillStyle = "#121815";
                ctx.font = "600 26px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
                ctx.fillText(row.name.slice(0, 48), 114, y);

                ctx.fillStyle = "#5B6B63";
                ctx.font = "500 24px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
                ctx.textAlign = "right";
                ctx.fillText(row.pack.slice(0, 32), W - 72, y);
                ctx.textAlign = "left";

                ctx.fillStyle = "#EEF2F0";
                ctx.fillRect(72, y + 14, W - 144, 1.5);
                y += 46;
            }
            idx++;
        }

        // Подвал страницы
        ctx.fillStyle = "#7A8982";
        ctx.font = "400 20px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText(`Сэкономлено за счёт продуктов дома: ${budget.savedRub.toLocaleString("ru-RU")} ₽`, 72, H - 56);
        ctx.textAlign = "right";
        ctx.fillText(`Стр. ${pageNum}`, W - 72, H - 56);
        ctx.textAlign = "left";

        const jpgUrl = canvas.toDataURL("image/jpeg", 0.88);
        pages.push({ bytes: dataUrlToUint8Array(jpgUrl), width: W, height: H });
        pageNum++;
    }

    const pdfBlob = buildPdfFromJpegPages(pages);
    const pdfFile = new File([pdfBlob], "nutrix-korzina.pdf", { type: "application/pdf" });

    if (navigator.canShare && navigator.canShare({ files: [pdfFile] })) {
        try {
            await navigator.share({
                title: "Список покупок NutriX",
                files: [pdfFile]
            });
            return;
        } catch (e) {
            if (e?.name === "AbortError") return;
        }
    }

    const url = URL.createObjectURL(pdfBlob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "nutrix-korzina.pdf";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    _hooks.onShowToast("PDF со списком покупок сохранён");
}

/* -------------------------------------------------------------------------
   7. НАСТРОЙКИ УМНЫХ НАПОМИНАНИЙ НИКО
   ------------------------------------------------------------------------- */
export function openPushPrefsModal() {
    hapticSelect();
    const p = appState.pushPrefs || { morningEnabled: true, eveningEnabled: true, sundayEnabled: true };
    showSmartSheet("Напоминания Нико", "bell", `
        <div class="nx-smart-hero-row">
            <img src="${NIKO_POSES.idle}" width="72" height="72" alt="Нико">
            <p class="nx-smart-copy">Нико пишет в Telegram только по делу и по твоему часовому поясу — никакого спама.</p>
        </div>
        <label class="nx-push-row">
            <div><strong>Утренний план (08:30)</strong><small>Напоминание о завтраке и цели дня</small></div>
            <input id="nx-push-morning" type="checkbox" ${p.morningEnabled !== false ? "checked" : ""}>
        </label>
        <label class="nx-push-row">
            <div><strong>Вечернее спасение серии (20:30)</strong><small>Только если день ещё не закрыт</small></div>
            <input id="nx-push-evening" type="checkbox" ${p.eveningEnabled !== false ? "checked" : ""}>
        </label>
        <label class="nx-push-row">
            <div><strong>Воскресная закупка (17:00)</strong><small>Собрать меню и список покупок на неделю</small></div>
            <input id="nx-push-sunday" type="checkbox" ${p.sundayEnabled !== false ? "checked" : ""}>
        </label>
        <button type="button" class="nx-scan-submit" style="margin-top:14px;" onclick="savePushPrefsFromModal()">
            ${renderIcon("check", 18)}<span>Сохранить настройки</span>
        </button>
    `);
}

export async function savePushPrefsFromModal() {
    const prefs = {
        morningEnabled: Boolean(document.getElementById("nx-push-morning")?.checked),
        eveningEnabled: Boolean(document.getElementById("nx-push-evening")?.checked),
        sundayEnabled: Boolean(document.getElementById("nx-push-sunday")?.checked)
    };
    appState.pushPrefs = prefs;
    saveState();
    await syncPushPrefsToWorker(prefs);
    haptic("medium");
    closeSmartModal();
    _hooks.onShowToast("Настройки напоминаний сохранены");
}
