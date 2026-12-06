/* =========================================================================
   NUTRIX v15 — src/smartTools.js
   Умные инструменты реальной жизни:
   • «Что есть в холодильнике» (Reverse Planner по 2 000 рецептов)
   • Мягкая компенсация (Zero-Guilt Rebalance)
   • Адаптивный TDEE по 14-дневному EMA веса
   • Переключатель «День тренировки / День отдыха»
   • Экспорт корзины в доставки РФ (Купер, ВкусВилл, Яндекс Лавка, Пятёрочка)
     + оценка бюджета и экономии
   • Настройки умных уведомлений Нико (утро / вечер / воскресенье)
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
    scaleMasterRecipeToMeal
} from "./planner.js";
import { NIKO_POSES } from "./mascot.js";

let _hooks = {
    onStateUpdated: () => {},
    onShowToast: () => {}
};

export function registerSmartToolsHooks(hooks = {}) {
    _hooks = { ..._hooks, ...hooks };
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
   1. «ЧТО ЕСТЬ В ХОЛОДИЛЬНИКЕ» (REVERSE PLANNER)
   ------------------------------------------------------------------------- */
let _fridgeCache = [];

export function openFridgeMatchModal() {
    hapticSelect();
    const fridgeList = Array.isArray(appState.fridge) ? appState.fridge : [];
    const recipes = Array.isArray(store.MASTER_RECIPES_DB) ? store.MASTER_RECIPES_DB : [];

    if (!fridgeList.length) {
        showSmartSheet("Что есть в холодильнике", "fridge", `
            <div class="nx-smart-empty">
                <img src="${NIKO_POSES.thinking}" width="84" height="84" alt="Нико">
                <h4>Список «Есть дома» пока пуст</h4>
                <p>Отметь продукты, которые уже лежат дома (в разделе «Корзина -> Есть дома»), и я подберу блюда с максимальным совпадением из 2 000 рецептов.</p>
            </div>
        `);
        return;
    }

    _fridgeCache = rankRecipesByFridge(recipes, fridgeList, 12);
    if (!_fridgeCache.length) {
        showSmartSheet("Что есть в холодильнике", "fridge", `
            <div class="nx-smart-empty">
                <img src="${NIKO_POSES.support}" width="84" height="84" alt="Нико">
                <h4>Мало совпадений</h4>
                <p>Добавь ещё 2–3 базовых продукта в «Есть дома» (крупы, яйца, курица, овощи), чтобы я собрал подборку.</p>
            </div>
        `);
        return;
    }

    const cards = _fridgeCache.map((item, idx) => `
        <div class="nx-fridge-card">
            <div class="nx-fridge-card-top">
                <span class="nx-fridge-badge">${item.matchPct}% дома</span>
                <span class="nx-fridge-meta">${item.recipe.kcal || 0} ккал · ${item.recipe.time_min || 20} мин</span>
            </div>
            <div class="nx-fridge-title">${escapeHtml(item.recipe.title_ru || item.recipe.title || "Рецепт")}</div>
            <div class="nx-fridge-miss">
                ${item.missingCount === 0
                    ? "Все ингредиенты уже есть дома"
                    : `Докупить (${item.missingCount}): ${escapeHtml(item.missingNames.join(", "))}`
                }
            </div>
            <button type="button" class="nx-fridge-add" onclick="addFridgeRecipeToToday(${idx})">
                ${renderIcon("plus", 15)}<span>Добавить на сегодня</span>
            </button>
        </div>
    `).join("");

    showSmartSheet("Что приготовить из того, что дома", "fridge", `
        <div class="nx-smart-sub">Проверено продуктов дома: <strong>${fridgeList.length}</strong>. Топ совпадений из базы:</div>
        <div class="nx-fridge-list">${cards}</div>
    `);
}

export function addFridgeRecipeToToday(cacheIdx) {
    const entry = _fridgeCache[cacheIdx];
    if (!entry?.recipe) return;
    const dayIdx = Number.isInteger(appState.currentDayIndex) ? appState.currentDayIndex : getTodayDayIndex();
    if (!Array.isArray(appState.weeklyPlan)) appState.weeklyPlan = [[], [], [], [], [], [], []];
    if (!Array.isArray(appState.weeklyPlan[dayIdx])) appState.weeklyPlan[dayIdx] = [];

    const targetKcal = Math.round((Number(appState.targets?.dailyKcal) || 2000) * 0.28);
    let meal = null;
    try {
        meal = scaleMasterRecipeToMeal(entry.recipe, targetKcal, "extra", "Из холодильника");
    } catch (e) {
        meal = {
            id: `fr_${Date.now()}`,
            slotKey: "extra",
            typeLabel: "Из холодильника",
            title: entry.recipe.title_ru || entry.recipe.title || "Блюдо",
            kcal: Math.round(entry.recipe.kcal || 400),
            protein: Math.round(entry.recipe.protein || 25),
            fat: Math.round(entry.recipe.fat || 12),
            carbs: Math.round(entry.recipe.carbs || 40),
            eaten: false,
            isExtra: true,
            ingredients: entry.recipe.ingredients || []
        };
    }
    meal.id = `fr_${Date.now()}_${cacheIdx}`;
    meal.isExtra = true;
    appState.weeklyPlan[dayIdx].push(meal);
    saveState();
    haptic("medium");
    closeSmartModal();
    _hooks.onStateUpdated();
    _hooks.onShowToast(`Добавлено: ${meal.title}`);
}

/* -------------------------------------------------------------------------
   2. ZERO-GUILT REBALANCE (МЯГКАЯ КОМПЕНСАЦИЯ ПЕРЕЕДАНИЯ)
   ------------------------------------------------------------------------- */
export function openRebalanceModal() {
    hapticSelect();
    const dayIdx = Number.isInteger(appState.currentDayIndex) ? appState.currentDayIndex : getTodayDayIndex();
    const meals = Array.isArray(appState.weeklyPlan?.[dayIdx]) ? appState.weeklyPlan[dayIdx] : [];
    const eatenKcal = meals.filter(m => m.eaten).reduce((s, m) => s + (Number(m.kcal) || 0), 0);
    const targetKcal = Number(appState.targets?.dailyKcal) || 2000;
    const plan = computeZeroGuiltRebalance(eatenKcal, targetKcal, 4);

    if (!plan.needed) {
        showSmartSheet("Мягкая компенсация", "scale", `
            <div class="nx-smart-empty">
                <img src="${NIKO_POSES.idle}" width="84" height="84" alt="Нико">
                <h4>Ты в целевом коридоре</h4>
                <p>Сейчас съедено ${Math.round(eatenKcal)} из ${Math.round(targetKcal)} ккал. Компенсация не нужна — всё идёт по плану.</p>
            </div>
        `);
        return;
    }

    showSmartSheet("Мягкая компенсация (Zero Guilt)", "scale", `
        <div class="nx-smart-hero-row">
            <img src="${NIKO_POSES.support}" width="78" height="78" alt="Нико">
            <div>
                <div class="nx-smart-badge">Профицит +${plan.surplus} ккал</div>
                <p class="nx-smart-copy">${escapeHtml(plan.message)}</p>
            </div>
        </div>
        <div class="nx-scan-macros" style="margin-bottom:14px;">
            <div><span>Сдвиг/день</span><strong>-${plan.dailyOffset}</strong></div>
            <div><span>Срок</span><strong>${plan.days} дн.</strong></div>
            <div><span>Новая цель</span><strong>${plan.newDailyKcal}</strong></div>
        </div>
        <button type="button" class="nx-scan-submit" onclick="applyZeroGuiltRebalance(${plan.dailyOffset}, ${plan.days})">
            ${renderIcon("check", 18)}<span>Применить мягкий ребаланс</span>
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
    _hooks.onShowToast(`Ребаланс включён: ${nextKcal} ккал на ${days} дн.`);
}

/* -------------------------------------------------------------------------
   3. АДАПТИВНЫЙ TDEE И ДЕНЬ ТРЕНИРОВКИ
   ------------------------------------------------------------------------- */
export function openAdaptiveTdeeModal() {
    hapticSelect();
    const targetKcal = Number(appState.targets?.dailyKcal) || 2000;
    const goal = appState.user?.goal || "maintain";
    const info = computeAdaptiveTdeeAdjustment(appState.weightHistory, targetKcal, goal);

    showSmartSheet("Адаптивный TDEE (EMA 14 дней)", "activity", `
        <div class="nx-smart-hero-row">
            <img src="${info.ready ? NIKO_POSES.guide : NIKO_POSES.thinking}" width="78" height="78" alt="Нико">
            <div>
                <div class="nx-smart-badge">${info.ready ? `Тренд: ${info.weeklyKgRate > 0 ? "+" : ""}${info.weeklyKgRate} кг/нед` : "Сбор данных"}</div>
                <p class="nx-smart-copy">${escapeHtml(info.reason)}</p>
            </div>
        </div>
        ${info.ready && info.deltaKcal !== 0 ? `
            <div class="nx-scan-macros" style="margin-bottom:14px;">
                <div><span>Сейчас</span><strong>${Math.round(targetKcal)}</strong></div>
                <div><span>Сдвиг</span><strong>${info.deltaKcal > 0 ? "+" : ""}${info.deltaKcal}</strong></div>
                <div><span>Новая цель</span><strong>${info.suggestedKcal}</strong></div>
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
        _hooks.onShowToast(`День тренировки: +${appState.targets.extraCarbs || 25} г углеводов`);
    } else {
        if (appState.baseTargetsSnapshot) {
            appState.targets = { ...appState.baseTargetsSnapshot, isTrainingDay: false };
        }
        appState.trainingDayDate = "";
        _hooks.onShowToast("Возвращён обычный режим дня отдыха");
    }

    haptic("light");
    saveState();
    _hooks.onStateUpdated();
}

/* -------------------------------------------------------------------------
   4. ЭКСПОРТ КОРЗИНЫ В ДОСТАВКИ РФ + ОЦЕНКА БЮДЖЕТА
   ------------------------------------------------------------------------- */
const RF_DELIVERIES = [
    { id: "kuper", name: "Купер (СберМаркет)", url: (q) => `https://kuper.ru/multisearch?q=${encodeURIComponent(q)}` },
    { id: "vkusvill", name: "ВкусВилл", url: (q) => `https://vkusvill.ru/search/?q=${encodeURIComponent(q)}` },
    { id: "lavka", name: "Яндекс Лавка", url: (q) => `https://lavka.yandex.ru/search?text=${encodeURIComponent(q)}` },
    { id: "pyaterochka", name: "Пятёрочка", url: (q) => `https://5ka.ru/search/?text=${encodeURIComponent(q)}` }
];

export function openDeliveryExportModal() {
    hapticSelect();
    const list = Array.isArray(appState.groceryList) ? appState.groceryList : [];
    const unchecked = list.filter(it => !it.checked && !it.inFridge);
    const budget = estimateGroceryBudgetAndSavings(list, appState.fridge || []);

    const sampleQuery = unchecked.slice(0, 3).map(it => it.name).join(" ");
    const deliveryLinks = RF_DELIVERIES.map(d => `
        <a class="nx-delivery-link" href="${d.url(sampleQuery || "куриная грудка")}" target="_blank" rel="noopener noreferrer">
            ${renderIcon("truck", 16)}
            <span>${escapeHtml(d.name)}</span>
            ${renderIcon("chevronRight", 16)}
        </a>
    `).join("");

    const itemRows = unchecked.slice(0, 12).map(it => `
        <div class="nx-delivery-item">
            <span>${escapeHtml(it.name)}</span>
            <small>${escapeHtml(it.packLabel || `${it.rawGrams || 0} г`)}</small>
        </div>
    `).join("");

    showSmartSheet("Доставка РФ и бюджет", "truck", `
        <div class="nx-budget-strip">
            <div><span>Ориентир корзины</span><strong>~${budget.estimatedRub.toLocaleString("ru-RU")} ₽</strong></div>
            <div><span>Сэкономлено дома</span><strong class="is-mint">${budget.savedRub.toLocaleString("ru-RU")} ₽</strong></div>
        </div>
        <button type="button" class="nx-scan-submit" style="margin-bottom:12px;" onclick="copyCleanGroceryList()">
            ${renderIcon("copy", 17)}<span>Скопировать чистый список (${unchecked.length} поз.)</span>
        </button>
        <div class="nx-smart-sub">Открыть поиск в доставках РФ:</div>
        <div class="nx-delivery-grid">${deliveryLinks}</div>
        ${unchecked.length ? `<div class="nx-smart-sub" style="margin-top:12px;">К покупке:</div><div class="nx-delivery-items">${itemRows}</div>` : ""}
    `);
}

export async function copyCleanGroceryList() {
    const list = (appState.groceryList || []).filter(it => !it.checked && !it.inFridge);
    if (!list.length) {
        _hooks.onShowToast("Список покупок пуст");
        return;
    }
    const text = "Список покупок NutriX:\n" + list.map(it => `- ${it.name} (${it.packLabel || `${it.rawGrams || 0} г`})`).join("\n");
    try {
        await navigator.clipboard.writeText(text);
        haptic("medium");
        _hooks.onShowToast("Список скопирован в буфер обмена");
    } catch (e) {
        _hooks.onShowToast("Не удалось скопировать автоматически");
    }
}

/* -------------------------------------------------------------------------
   5. НАСТРОЙКИ УМНЫХ УВЕДОМЛЕНИЙ НИКО (CRON В TELEGRAM-БОТЕ)
   ------------------------------------------------------------------------- */
export function openPushPrefsModal() {
    hapticSelect();
    const p = appState.pushPrefs || { morningEnabled: true, eveningEnabled: true, sundayEnabled: true };
    showSmartSheet("Умные напоминания Нико", "bell", `
        <div class="nx-smart-hero-row">
            <img src="${NIKO_POSES.idle}" width="72" height="72" alt="Нико">
            <p class="nx-smart-copy">Нико присылает в Telegram только полезные триггеры по твоему часовому поясу — без спама.</p>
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
            <div><strong>Воскресная закупка (17:00)</strong><small>Собрать меню и корзину на новую неделю</small></div>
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
    _hooks.onShowToast("Настройки напоминаний Нико сохранены");
}
