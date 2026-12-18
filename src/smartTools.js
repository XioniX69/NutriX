import { fetchWithTimeout } from "./network.js";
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
    escapeInlineJsString,
    formatRetailPack,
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
    syncPushPrefsToWorker,
    recalculateStreakDays,
    getStreakTreeState,
    calculateFoodWithAI,
    recordTodaySnapshot,
    runWithLoader,
    analyzeCafeMenuPhotoWithAI
} from "./storage.js";
import {
    rankRecipesByFridge,
    computeZeroGuiltRebalance,
    estimateGroceryBudgetAndSavings,
    estimateWeeklyMenuBudget,
    calculateGroceryPurchase,
    formatGroceryRub,
    groceryBudgetNote,
    scaleMasterRecipeToMeal,
    rebuildUneatenMealsForWeek,
    rebuildGroceryList,
    runProAutopilotRebalance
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

export function openGroceryInputs(encName) {
    const name = decodeURIComponent(encName);
    const item = [...getFlattenedGroceries(), ...(appState.pantryActiveList || [])].find(it => it.name === name);
    if (!item) return;
    const saved = appState.groceryInputs?.[name] || {};
    const defaultSize = formatRetailPack(name, item.weight).packGrams;
    const period = store.groceryPeriod === 7 ? "неделю" : store.groceryPeriod === 3 ? "3 дня" : "1 день";
    const field = (id, label, value, min) => `
        <label class="form-label" for="grocery-${id}">${label}
            <input class="form-input" id="grocery-${id}" type="number" inputmode="numeric" min="${min}" step="1" value="${Number(value) || ""}">
        </label>`;

    showSmartSheet(name, "wallet", `
        <form id="grocery-inputs">
            <div class="nx-smart-sub">${item.isCustom ? "Своя покупка" : `На ${period} нужно ${item.weight} г`} · ${defaultSize ? `типовая фасовка ≈${defaultSize} г` : "расчёт на вес"}</div>
            ${item.isCustom ? field("required", "Нужно купить, г", item.weight, 1) : ""}
            <div class="grocery-input-grid">
                ${field("stock", "Есть дома, г", saved.stockGrams, 0)}
                ${field("pack", "Фасовка, г", saved.packGrams ?? defaultSize, 1)}
            </div>
            <div class="nx-smart-sub">Для покупки на вес очистите поле «Фасовка».</div>
            <label class="form-label" for="grocery-price"><span id="grocery-price-unit"></span>
                <input class="form-input" id="grocery-price" type="text" inputmode="decimal" value="${Number(saved.priceRub) || ""}" placeholder="Не указана">
            </label>
            ${saved.observedOn ? `<div class="nx-smart-sub">Ваши данные о покупке от ${escapeHtml(String(saved.observedOn).split("-").reverse().join("."))}</div>` : ""}
            <div class="nx-digest-box" id="grocery-preview" aria-live="polite"></div>
            <div class="nx-smart-sub">Данные хранятся на этом устройстве. Обновляйте запас вручную после расхода.</div>
            <button type="submit" class="nx-scan-submit" id="grocery-save">Сохранить</button>
            <button type="button" class="text-btn" id="grocery-reset">Вернуть исходные значения</button>
        </form>
    `);

    const form = document.getElementById("grocery-inputs");
    const pack = form.querySelector("#grocery-pack");
    const stock = form.querySelector("#grocery-stock");
    const price = form.querySelector("#grocery-price");
    const required = form.querySelector("#grocery-required");
    const preview = form.querySelector("#grocery-preview");
    function draft() {
        const packGrams = Number(pack.value);
        const priceRub = Number(price.value.trim().replace(",", "."));
        const inputs = {};
        if (Number(stock.value)) inputs.stockGrams = Number(stock.value);
        if (Number(required?.value)) inputs.requiredGrams = Number(required.value);
        if (packGrams !== defaultSize || priceRub) inputs.packGrams = packGrams;
        if (priceRub) inputs.priceRub = priceRub;
        return inputs;
    }
    function updatePreview() {
        const input = draft();
        form.querySelector("#grocery-price-unit").textContent = pack.value ? "Цена упаковки, ₽" : "Цена за кг, ₽";
        const validPrice = !price.value.trim() || (/^\d+(?:[,.]\d{1,2})?$/.test(price.value.trim()) &&
            Number.isFinite(input.priceRub) && input.priceRub > 0);
        price.setCustomValidity(validPrice ? "" : "Укажите цену больше нуля с точностью до копеек.");
        if (!form.checkValidity()) {
            preview.textContent = price.validationMessage || "Укажите массу в целых граммах.";
            return;
        }
        const row = calculateGroceryPurchase({
            name, dept: item.dept, rawGrams: required ? input.requiredGrams : item.weight
        }, input);
        const details = [];
        if (!row.requiredGrams) details.push("Укажите нужный вес, чтобы рассчитать покупку.");
        else {
            const weight = row.packCount > 1 || row.packLabel.includes("шт.") ? ` (${row.purchasedGrams} г)` : "";
            details.push(row.covered ? "Запаса хватит" : `Купить ${row.packLabel}${weight}`);
            details.push(`Останется ${row.leftoverGrams} г`);
            if (!row.covered) {
                if (row.priceSource === "unknown") details.push("Цена неизвестна");
                else {
                    if (row.priceSource === "department") details.push(`Ориентир по отделу ${formatGroceryRub(row.pricePerKgRub)}/кг`);
                    details.push(`За покупку ${formatGroceryRub(row.totalRub)} · за нужные ${row.neededGrams} г — ${formatGroceryRub(row.usedRub)}`);
                }
            }
        }
        preview.textContent = details.join("\n");
    }
    pack.addEventListener("input", () => {
        // Цена старой упаковки не должна стать ценой за килограмм (или наоборот).
        if (Boolean(pack.value) !== Boolean(saved.packGrams) && Number(price.value) === saved.priceRub) price.value = "";
    });
    form.addEventListener("input", updatePreview);
    form.querySelector("#grocery-reset").onclick = () => {
        pack.value = defaultSize || "";
        price.value = stock.value = "";
        if (required) required.value = "";
        updatePreview();
    };
    form.onsubmit = event => {
        event.preventDefault();
        const input = draft();
        if (input.packGrams != null) {
            input.observedOn = saved.priceRub === input.priceRub && saved.packGrams === input.packGrams && saved.observedOn
                ? saved.observedOn : getTodayStr();
        }
        if (Object.keys(input).length) appState.groceryInputs = { ...appState.groceryInputs, [name]: input };
        else if (appState.groceryInputs) delete appState.groceryInputs[name];
        rebuildGroceryList();
        saveState();
        closeSmartModal();
        _hooks.onStateUpdated();
        if (store.inStoreFullscreen) window.renderStoreModeView?.();
        haptic("light");
    };
    updatePreview();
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
        return `<button type="button" class="nx-quiz-chip ${active ? "is-selected" : ""}" onclick="toggleExclChip('${escapeInlineJsString(label)}')">${escapeHtml(label)}</button>`;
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
            ${fridgeList.map(n => `<button type="button" class="nx-quiz-chip is-selected" onclick="removePantryItemFromFridge('${encodeURIComponent(n).replace(/'/g, '%27')}')">${escapeHtml(n)} ×</button>`).join("")}
        </div>
    ` : `
        <div class="nx-smart-sub" style="margin-bottom:6px;">Быстро отметить базовые продукты (или нажми «Есть дома» прямо в Списке покупок):</div>
        <div class="nx-quiz-chips" style="margin-bottom:14px;">
            ${QUICK_PANTRY_SUGGESTIONS.map(n => `<button type="button" class="nx-quiz-chip" onclick="addCustomPantryItem('${escapeInlineJsString(n)}')">+ ${escapeHtml(n)}</button>`).join("")}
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
    if (!store.proStatus?.isPro && typeof window.openProModal === "function") {
        window.openProModal("Мягкий пересчёт Zero-Guilt «Переел?» доступен в NutriX PRO");
        return;
    }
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
    if (!store.proStatus?.isPro) {
        if (typeof window.openProModal === "function") {
            window.openProModal("Умный пересчёт калорий по тренду веса доступен в NutriX PRO");
        }
        return;
    }
    const targetKcal = Number(appState.targets?.dailyKcal) || 2000;
    const goal = appState.user?.goal || "maintain";
    const info = computeAdaptiveTdeeAdjustment(appState.weightHistory, targetKcal, goal);

    const friendlyReason = info.reason
        .replace(/EMA-тренд/g, "Средний тренд веса");

    showSmartSheet("Умный пересчёт калорий по весу", "activity", `
        <div class="nx-smart-hero-row">
            <img src="${info.ready ? NIKO_POSES.guide : NIKO_POSES.thinking}" width="78" height="78" alt="Нико">
            <div>
                <div class="nx-smart-badge">${info.ready ? `Автопилот PRO · Темп: ${info.weeklyKgRate > 0 ? "+" : ""}${info.weeklyKgRate} кг/нед.` : "Автопилот PRO · Собираем замеры"}</div>
                <p class="nx-smart-copy">${escapeHtml(friendlyReason)} В NutriX PRO эта поправка автоматически учитывается при расчёте рациона.</p>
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
        if (!store.proStatus?.isPro) {
            if (typeof window.openProModal === "function") {
                window.openProModal("Режим «День тренировки» (+углеводы под нагрузку) доступен в NutriX PRO");
            }
            return;
        }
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
    const unchecked = getUncheckedGroceries();
    const budget = estimateGroceryBudgetAndSavings(unchecked);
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
            <div><span>К покупке · ${unchecked.length} поз.</span><strong>${formatGroceryRub(budget.estimatedRub, budget.approximateCount)}</strong></div>
            <div><span>По нужному весу</span><strong class="is-mint">${formatGroceryRub(budget.usedRub, budget.approximateCount)}</strong></div>
        </div>
        <div class="nx-smart-sub">${groceryBudgetNote(budget)}</div>

        <div class="nx-deliv-tabs">${serviceTabs}</div>

        ${activeSvc.supportsMulti && unchecked.length ? `
            <button type="button" class="nx-scan-submit" style="margin-bottom:10px;" onclick="openDeliveryAllInKuper()">
                ${renderIcon("truck", 17)}<span>Искать в Купере (${Math.min(15, unchecked.length)} поз.)</span>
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
            Нажмите на продукт, чтобы открыть поиск в сервисе «${escapeHtml(activeSvc.name)}».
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
    if (!store.proStatus?.isPro) {
        if (typeof window.openProModal === "function") {
            window.openProModal("Экспорт списка покупок и отчётов в PDF доступен в NutriX PRO");
        }
        return;
    }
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

    const budget = estimateGroceryBudgetAndSavings(list);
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
        ctx.fillText(`${dateLabel}  ·  ${list.length} поз.  ·  К покупке ${formatGroceryRub(budget.estimatedRub, budget.approximateCount)}`, 72, 122);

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
        ctx.fillText(`По нужному весу ${formatGroceryRub(budget.usedRub, budget.approximateCount)} · Без расчёта ${budget.unknownCount} поз. · Цены и фасовки ориентировочные`, 72, H - 56, W - 265);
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


/* -------------------------------------------------------------------------
   8. PDF-ОТЧЁТ ПРОГРЕССА (NUTRIX PRO — ДЛЯ ТРЕНЕРА ИЛИ ВРАЧА)
   ------------------------------------------------------------------------- */
export async function exportProgressPdfReport() {
    if (!store.proStatus?.isPro) {
        if (typeof window.openProModal === "function") {
            window.openProModal("PDF-отчёт прогресса за 30 дней для тренера и врача доступен в NutriX PRO");
        }
        return;
    }
    haptic("medium");

    const user = appState.user || {};
    const targets = appState.targets || { dailyKcal: 2000, protein: 140, fat: 65, carbs: 210 };
    const hist = appState.dailyHistory || {};
    const tree = getStreakTreeState();

    // Собираем последние 30 дней дневника
    const now = new Date();
    const days30 = [];
    for (let i = 29; i >= 0; i--) {
        const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
        const y = dt.getFullYear();
        const m = String(dt.getMonth() + 1).padStart(2, "0");
        const d = String(dt.getDate()).padStart(2, "0");
        const key = `${y}-${m}-${d}`;
        const rec = hist[key];
        if (rec && (Number(rec.eatenKcal) > 0 || Number(rec.eatenCount) > 0)) {
            days30.push({ date: key, kcal: Number(rec.eatenKcal) || 0, p: Number(rec.p) || 0, f: Number(rec.f) || 0, c: Number(rec.c) || 0 });
        }
    }

    const activeDays = days30.length;
    const avgKcal = activeDays ? Math.round(days30.reduce((a, b) => a + b.kcal, 0) / activeDays) : 0;
    const avgP = activeDays ? Math.round(days30.reduce((a, b) => a + b.p, 0) / activeDays) : 0;
    const avgF = activeDays ? Math.round(days30.reduce((a, b) => a + b.f, 0) / activeDays) : 0;
    const avgC = activeDays ? Math.round(days30.reduce((a, b) => a + b.c, 0) / activeDays) : 0;

    const weights = (Array.isArray(appState.weightHistory) ? appState.weightHistory : [])
        .filter(w => Number(w?.weight) > 20)
        .slice(-14);

    const goalLabels = { lose: "Похудение", gain: "Набор массы", maintain: "Поддержание формы" };
    const dateLabel = now.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" });

    const W = 1240;
    const H = 1754;
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, W, H);

    // Шапка
    ctx.fillStyle = "#0C1119";
    ctx.fillRect(0, 0, W, 175);
    ctx.fillStyle = "#10E59B";
    ctx.fillRect(0, 170, W, 5);

    ctx.fillStyle = "#FFFFFF";
    ctx.font = "700 44px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.fillText("NutriX PRO · Отчёт прогресса", 72, 82);
    ctx.fillStyle = "rgba(255,255,255,0.78)";
    ctx.font = "400 24px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.fillText(`${dateLabel}  ·  Цель: ${goalLabels[user.goal] || "Баланс"}  ·  Активных дней (30д): ${activeDays}`, 72, 128);

    // KPI-блоки
    const kpis = [
        { label: "ЦЕЛЬ ККАЛ / ДЕНЬ", val: `${Math.round(targets.dailyKcal)} ккал`, sub: `Б ${Math.round(targets.protein)} · Ж ${Math.round(targets.fat)} · У ${Math.round(targets.carbs)}` },
        { label: "СРЕДНЕЕ ЗА 30 ДНЕЙ", val: activeDays ? `${avgKcal} ккал` : "Нет данных", sub: activeDays ? `Б ${avgP} · Ж ${avgF} · У ${avgC}` : "Отмечай приёмы пищи" },
        { label: "СЕРИЯ / РЕКОРД", val: `${tree.streak} дн.`, sub: `Рекорд: ${tree.bestStreak} дн.` }
    ];
    kpis.forEach((k, idx) => {
        const bx = 72 + idx * 372;
        const by = 220;
        ctx.fillStyle = "#F4F7FA";
        ctx.fillRect(bx, by, 350, 150);
        ctx.fillStyle = "#64748B";
        ctx.font = "700 18px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText(k.label, bx + 24, by + 42);
        ctx.fillStyle = "#0F172A";
        ctx.font = "700 36px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText(k.val, bx + 24, by + 92);
        ctx.fillStyle = "#475569";
        ctx.font = "500 20px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText(k.sub, bx + 24, by + 128);
    });

    // График веса
    let y = 430;
    ctx.fillStyle = "#0F172A";
    ctx.font = "700 28px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.fillText("Динамика веса", 72, y);
    y += 28;

    const chartX = 72, chartY = y, chartW = W - 144, chartH = 300;
    ctx.fillStyle = "#F8FAFC";
    ctx.fillRect(chartX, chartY, chartW, chartH);
    ctx.strokeStyle = "#E2E8F0";
    ctx.lineWidth = 2;
    ctx.strokeRect(chartX, chartY, chartW, chartH);

    if (weights.length >= 2) {
        const vals = weights.map(w => Number(w.weight));
        const minW = Math.min(...vals) - 0.5;
        const maxW = Math.max(...vals) + 0.5;
        const span = Math.max(0.5, maxW - minW);

        ctx.strokeStyle = "#059669";
        ctx.lineWidth = 4;
        ctx.beginPath();
        weights.forEach((pt, idx) => {
            const px = chartX + 48 + (idx / (weights.length - 1)) * (chartW - 96);
            const py = chartY + chartH - 44 - ((Number(pt.weight) - minW) / span) * (chartH - 88);
            if (idx === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        });
        ctx.stroke();

        weights.forEach((pt, idx) => {
            const px = chartX + 48 + (idx / (weights.length - 1)) * (chartW - 96);
            const py = chartY + chartH - 44 - ((Number(pt.weight) - minW) / span) * (chartH - 88);
            ctx.fillStyle = "#10E59B";
            ctx.beginPath();
            ctx.arc(px, py, 6, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = "#0F172A";
            ctx.font = "600 18px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
            ctx.textAlign = "center";
            if (idx === 0 || idx === weights.length - 1 || idx % 3 === 0) {
                ctx.fillText(`${Number(pt.weight).toFixed(1)}`, px, py - 14);
            }
            ctx.textAlign = "left";
        });
    } else {
        ctx.fillStyle = "#64748B";
        ctx.font = "500 22px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText("Добавь минимум 2 замера веса в «Прогресс», чтобы построить график.", chartX + 36, chartY + 160);
    }

    // Таблица последних дней дневника
    y = chartY + chartH + 64;
    ctx.fillStyle = "#0F172A";
    ctx.font = "700 28px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.fillText("Последние записи дневника (до 12 дней)", 72, y);
    y += 38;

    ctx.fillStyle = "#EEF2F6";
    ctx.fillRect(72, y - 28, W - 144, 42);
    ctx.fillStyle = "#334155";
    ctx.font = "700 20px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.fillText("Дата", 92, y);
    ctx.fillText("Калории", 340, y);
    ctx.fillText("Белки", 560, y);
    ctx.fillText("Жиры", 760, y);
    ctx.fillText("Углеводы", 960, y);
    y += 42;

    const recentRows = days30.slice(-12).reverse();
    if (!recentRows.length) {
        ctx.fillStyle = "#64748B";
        ctx.font = "400 22px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText("За последние 30 дней пока нет завершённых записей питания.", 92, y + 10);
    } else {
        recentRows.forEach((r) => {
            ctx.fillStyle = "#0F172A";
            ctx.font = "500 22px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
            ctx.fillText(r.date, 92, y);
            ctx.fillText(`${Math.round(r.kcal)} ккал`, 340, y);
            ctx.fillText(`${Math.round(r.p)} г`, 560, y);
            ctx.fillText(`${Math.round(r.f)} г`, 760, y);
            ctx.fillText(`${Math.round(r.c)} г`, 960, y);
            ctx.fillStyle = "#E2E8F0";
            ctx.fillRect(72, y + 14, W - 144, 1.5);
            y += 46;
        });
    }

    ctx.fillStyle = "#64748B";
    ctx.font = "400 20px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.fillText("Сформировано в NutriX PRO · t.me/NutriX", 72, H - 56);

    const jpgUrl = canvas.toDataURL("image/jpeg", 0.9);
    const pdfBlob = buildPdfFromJpegPages([{ bytes: dataUrlToUint8Array(jpgUrl), width: W, height: H }]);
    const pdfFile = new File([pdfBlob], "nutrix-progress-report.pdf", { type: "application/pdf" });

    if (navigator.canShare && navigator.canShare({ files: [pdfFile] })) {
        try {
            await navigator.share({ title: "Отчёт прогресса NutriX PRO", files: [pdfFile] });
            return;
        } catch (e) {
            if (e?.name === "AbortError") return;
        }
    }

    const url = URL.createObjectURL(pdfBlob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "nutrix-progress-report.pdf";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    _hooks.onShowToast("PDF-отчёт прогресса сохранён");
}

/* -------------------------------------------------------------------------
   9. ЖИВОЕ ДЕРЕВО СЕРИИ (BENTO STREAK TREE + PRO ЗАМОРОЗКА СЕРИИ)
   ------------------------------------------------------------------------- */
function pluralDaysRu(n) {
    const v = Math.abs(Math.round(Number(n) || 0));
    const mod100 = v % 100;
    const mod10 = v % 10;
    if (mod100 >= 11 && mod100 <= 14) return `${v} дней`;
    if (mod10 === 1) return `${v} день`;
    if (mod10 >= 2 && mod10 <= 4) return `${v} дня`;
    return `${v} дней`;
}

export function renderStreakTreeSvg(tree) {
    const st = tree?.status || "wilted";
    const stage = tree?.stage || "seed";

    if (st === "wilted") {
        // Увядшее дерево (смещено чуть влево, чтобы рядом стоял грустный Нико)
        return `
        <div class="nx-tree-wilted-scene">
            <svg class="nx-tree-svg nx-tree-svg--wilted" viewBox="0 0 116 108" fill="none" aria-hidden="true">
                <ellipse cx="44" cy="96" rx="34" ry="6.5" fill="rgba(148,163,184,0.14)"/>
                <path d="M44 94 C43 78, 42 64, 44 46" stroke="#6E6A63" stroke-width="4.4" stroke-linecap="round"/>
                <path d="M43 68 C33 61, 26 57, 20 59" stroke="#6E6A63" stroke-width="2.7" stroke-linecap="round"/>
                <path d="M44 60 C54 54, 61 52, 67 56" stroke="#6E6A63" stroke-width="2.5" stroke-linecap="round"/>
                <path d="M44 50 C38 40, 34 34, 30 33" stroke="#6E6A63" stroke-width="2.1" stroke-linecap="round"/>
                <path d="M44 49 C50 40, 55 36, 60 37" stroke="#6E6A63" stroke-width="2.1" stroke-linecap="round"/>
                <path class="nx-tree-fall-leaf" d="M60 62 C65 61, 68 65, 64 69 C60 70, 57 66, 60 62Z" fill="#9A7B56" opacity="0.8"/>
                <ellipse cx="29" cy="94" rx="5" ry="2.2" transform="rotate(-14 29 94)" fill="#8B6F4E" opacity="0.65"/>
            </svg>
            <img class="nx-tree-sad-niko" src="${NIKO_POSES.support}" alt="Грустный Нико" loading="lazy">
        </div>`;
    }

    if (st === "at_risk") {
        // Под угрозой — начинает вянуть, янтарные поникшие листья опадают
        return `
        <svg class="nx-tree-svg" viewBox="0 0 116 108" fill="none" aria-hidden="true">
            <defs>
                <radialGradient id="nx-tree-risk-glow" cx="50%" cy="46%" r="48%">
                    <stop offset="0%" stop-color="#F5B041" stop-opacity="0.28"/>
                    <stop offset="100%" stop-color="#F5B041" stop-opacity="0"/>
                </radialGradient>
            </defs>
            <circle cx="58" cy="48" r="44" fill="url(#nx-tree-risk-glow)"/>
            <ellipse cx="58" cy="96" rx="40" ry="7" fill="rgba(245,176,65,0.14)"/>
            <path d="M58 94 C56 76, 56 62, 58 46" stroke="#8C6B48" stroke-width="5.2" stroke-linecap="round"/>
            <path d="M57 67 C47 62, 41 58, 37 54" stroke="#8C6B48" stroke-width="3" stroke-linecap="round"/>
            <path d="M58 62 C68 57, 74 53, 79 50" stroke="#8C6B48" stroke-width="3" stroke-linecap="round"/>
            <g class="nx-tree-canopy nx-tree-canopy--droop">
                <circle cx="42" cy="52" r="16" fill="#C98A32" opacity="0.85"/>
                <circle cx="74" cy="53" r="15" fill="#B87A2B" opacity="0.85"/>
                <circle cx="58" cy="40" r="20" fill="#E0A13B" opacity="0.92"/>
                <circle cx="54" cy="34" r="9" fill="#F5C16C" opacity="0.55"/>
            </g>
            <path class="nx-tree-fall-leaf" d="M32 68 C37 67, 40 71, 36 75 C32 76, 29 72, 32 68Z" fill="#F5B041"/>
            <path class="nx-tree-fall-leaf nx-tree-fall-leaf--d2" d="M81 66 C86 65, 88 69, 84 73 C80 74, 78 70, 81 66Z" fill="#D98A2B"/>
        </svg>`;
    }

    if (st === "frozen") {
        // Заморожено PRO — кристальный щит сохраняет пышную крону
        return `
        <svg class="nx-tree-svg" viewBox="0 0 116 108" fill="none" aria-hidden="true">
            <defs>
                <radialGradient id="nx-tree-ice-glow" cx="50%" cy="48%" r="48%">
                    <stop offset="0%" stop-color="#38BDF8" stop-opacity="0.34"/>
                    <stop offset="100%" stop-color="#38BDF8" stop-opacity="0"/>
                </radialGradient>
            </defs>
            <circle cx="58" cy="50" r="46" fill="url(#nx-tree-ice-glow)"/>
            <ellipse cx="58" cy="96" rx="40" ry="7" fill="rgba(56,189,248,0.18)"/>
            <path d="M58 94 C57 76, 57 62, 58 46" stroke="#64829A" stroke-width="5.2" stroke-linecap="round"/>
            <g class="nx-tree-canopy">
                <circle cx="42" cy="50" r="17" fill="#0EA5E9" opacity="0.82"/>
                <circle cx="74" cy="50" r="17" fill="#0284C7" opacity="0.82"/>
                <circle cx="58" cy="37" r="22" fill="#38BDF8" opacity="0.92"/>
                <circle cx="52" cy="30" r="9" fill="#BAE6FD" opacity="0.65"/>
            </g>
            <path d="M58 8 L96 26 L96 62 C96 80 78 92 58 98 C38 92 20 80 20 62 L20 26 Z" stroke="#7DD3FC" stroke-width="1.6" stroke-dasharray="4 3" opacity="0.72"/>
            <circle class="nx-tree-petal" cx="34" cy="32" r="2.2" fill="#E0F2FE"/>
            <circle class="nx-tree-petal nx-tree-petal--d2" cx="84" cy="38" r="2" fill="#BAE6FD"/>
        </svg>`;
    }

    // BLOOMING — живое, цветущее дерево (разные стадии по длине серии)
    if (stage === "sprout") {
        return `
        <svg class="nx-tree-svg" viewBox="0 0 116 108" fill="none" aria-hidden="true">
            <defs>
                <radialGradient id="nx-tree-sprout-glow" cx="50%" cy="56%" r="44%">
                    <stop offset="0%" stop-color="#10E59B" stop-opacity="0.32"/>
                    <stop offset="100%" stop-color="#10E59B" stop-opacity="0"/>
                </radialGradient>
            </defs>
            <circle cx="58" cy="60" r="40" fill="url(#nx-tree-sprout-glow)"/>
            <ellipse cx="58" cy="96" rx="36" ry="6.5" fill="rgba(16,229,155,0.16)"/>
            <path d="M58 94 C58 80, 57 68, 58 54" stroke="#5A8F69" stroke-width="4.5" stroke-linecap="round"/>
            <g class="nx-tree-canopy">
                <path d="M58 64 C44 62, 36 52, 40 44 C49 44, 57 52, 58 64Z" fill="#10E59B"/>
                <path d="M58 58 C72 56, 80 46, 76 38 C67 38, 59 46, 58 58Z" fill="#22D3EE"/>
                <circle cx="58" cy="46" r="6" fill="#A7F3D0"/>
            </g>
            <circle class="nx-tree-petal" cx="44" cy="34" r="2.4" fill="#6EE7B7"/>
        </svg>`;
    }

    // sapling / bloom / legend — пышное цветущее дерево с цветами и парящими лепестками
    const hasBlossoms = stage === "bloom" || stage === "legend";
    const isLegend = stage === "legend";
    return `
    <svg class="nx-tree-svg" viewBox="0 0 116 108" fill="none" aria-hidden="true">
        <defs>
            <radialGradient id="nx-tree-bloom-glow" cx="50%" cy="44%" r="48%">
                <stop offset="0%" stop-color="${isLegend ? "#22D3EE" : "#10E59B"}" stop-opacity="0.36"/>
                <stop offset="100%" stop-color="#10E59B" stop-opacity="0"/>
            </radialGradient>
            <linearGradient id="nx-crown-grad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#34F5B2"/>
                <stop offset="100%" stop-color="#059669"/>
            </linearGradient>
        </defs>
        <circle cx="58" cy="46" r="46" fill="url(#nx-tree-bloom-glow)"/>
        <ellipse cx="58" cy="96" rx="42" ry="7" fill="rgba(16,229,155,0.18)"/>
        <path d="M58 94 C56 76, 56 62, 58 46" stroke="#7D5E45" stroke-width="5.6" stroke-linecap="round"/>
        <path d="M57 68 C47 62, 41 58, 37 53" stroke="#7D5E45" stroke-width="3" stroke-linecap="round"/>
        <path d="M58 63 C68 57, 74 53, 79 48" stroke="#7D5E45" stroke-width="3" stroke-linecap="round"/>
        <g class="nx-tree-canopy">
            <circle cx="40" cy="50" r="18" fill="#0B9E6D"/>
            <circle cx="76" cy="50" r="18" fill="#0D9488"/>
            <circle cx="58" cy="36" r="24" fill="url(#nx-crown-grad)"/>
            <circle cx="50" cy="28" r="10" fill="#A7F3D0" opacity="0.45"/>
            ${hasBlossoms ? `
                <circle cx="44" cy="42" r="4.2" fill="#F9A8D4"/>
                <circle cx="44" cy="42" r="1.6" fill="#FEF08A"/>
                <circle cx="70" cy="38" r="4.5" fill="#FBCFE8"/>
                <circle cx="70" cy="38" r="1.7" fill="#FEF08A"/>
                <circle cx="58" cy="25" r="4.2" fill="#F472B6"/>
                <circle cx="58" cy="25" r="1.6" fill="#FEF9C3"/>
                <circle cx="62" cy="49" r="3.6" fill="#F9A8D4"/>
            ` : `
                <circle cx="47" cy="40" r="3.2" fill="#A7F3D0"/>
                <circle cx="68" cy="42" r="3.2" fill="#67E8F9"/>
            `}
        </g>
        <ellipse class="nx-tree-petal" cx="27" cy="32" rx="3" ry="1.8" transform="rotate(-24 27 32)" fill="${hasBlossoms ? "#F9A8D4" : "#6EE7B7"}"/>
        <ellipse class="nx-tree-petal nx-tree-petal--d2" cx="89" cy="34" rx="2.8" ry="1.6" transform="rotate(28 89 34)" fill="${hasBlossoms ? "#FBCFE8" : "#67E8F9"}"/>
        <ellipse class="nx-tree-petal nx-tree-petal--d3" cx="78" cy="20" rx="2.4" ry="1.4" transform="rotate(-15 78 20)" fill="#A7F3D0"/>
    </svg>`;
}

export function renderHomeStreakTreeCard() {
    const card = document.getElementById("home-streak-tree-card");
    if (!card) return;
    const tree = getStreakTreeState();

    card.classList.remove("is-blooming", "is-at-risk", "is-wilted", "is-frozen");
    card.classList.add(
        tree.status === "blooming" ? "is-blooming" :
        tree.status === "at_risk" ? "is-at-risk" :
        tree.status === "frozen" ? "is-frozen" : "is-wilted"
    );

    const statusBadge = {
        blooming: tree.stage === "legend" ? "прайм · цветёт" : tree.stage === "bloom" ? "цветёт" : tree.stage === "sapling" ? "крепнет" : "росток ожил",
        at_risk: "начинает вянуть",
        frozen: "заморожено",
        wilted: "увяло"
    }[tree.status];

    const subText = {
        blooming: `Рекорд: ${pluralDaysRu(tree.bestStreak)} · Серия продлена сегодня`,
        at_risk: "Отметь приём пищи сегодня, чтобы дерево не увяло",
        frozen: `Серия под защитой · Осталось заморозок: ${tree.freezesLeft}/${tree.freezesMax}`,
        wilted: "Отметь любой приём пищи — дерево начнёт цвести"
    }[tree.status];

    const dotsHtml = tree.last7Days.map(d => {
        const cls = d.done ? "is-done" : d.frozen ? "is-frozen" : d.isToday ? "is-today" : "";
        const label = d.done ? "Есть запись" : d.frozen ? "Серия защищена" : "Без отметки";
        return `<span class="nx-tree-day ${cls}" title="${d.dateStr} · ${label}"><i>${d.done ? "✓" : "·"}</i><small>${d.label}</small></span>`;
    }).join("");

    const showFreezeBtn = tree.status === "at_risk" || tree.status === "blooming";
    const isPro = Boolean(store.proStatus?.isPro);

    card.innerHTML = `
        <div class="nx-tree-visual">${renderStreakTreeSvg(tree)}</div>
        <div class="nx-tree-info">
            <div class="nx-tree-top">
                <span class="nx-tree-badge">${statusBadge}</span>
                ${showFreezeBtn ? `
                    <button type="button" class="nx-tree-freeze-btn" onclick="event.stopPropagation(); activateStreakFreeze();" title="Заморозить серию (PRO)">
                        <span>Заморозить</span>${isPro ? `<b>${tree.freezesLeft}/${tree.freezesMax}</b>` : `<span class="nx-pro-inline-tag">PRO</span>`}
                    </button>
                ` : ""}
            </div>
            <div class="nx-tree-count">${pluralDaysRu(tree.streak)}</div>
            <div class="nx-tree-sub">${subText}</div>
            <div class="nx-tree-week">${dotsHtml}</div>
        </div>
    `;
}

export function openStreakTreeModal() {
    hapticSelect();
    const tree = getStreakTreeState();
    const isPro = Boolean(store.proStatus?.isPro);

    const stages = [
        { key: "sprout", title: "1–2 дня · Росток", desc: "Первые ростки дисциплины" },
        { key: "sapling", title: "3–6 дней · Молодая крона", desc: "Привычка набирает силу" },
        { key: "bloom", title: "7–20 дней · Цветение", desc: "Крона расцветает лепестками" },
        { key: "legend", title: "21+ дней · Прайм", desc: "Максимальное сияние и ритм" }
    ];

    const stagesHtml = stages.map(st => {
        const active = tree.stage === st.key;
        return `<div class="nx-tree-stage-row ${active ? "is-current" : ""}">
            <strong>${st.title}</strong>
            <span>${st.desc}</span>
        </div>`;
    }).join("");

    showSmartSheet("Дерево серии", "sparkles", `
        <div class="nx-tree-modal-hero">
            ${renderStreakTreeSvg(tree)}
            <div>
                <div class="nx-tree-modal-num">${pluralDaysRu(tree.streak)}</div>
                <div class="nx-tree-modal-meta">Рекорд: ${pluralDaysRu(tree.bestStreak)} · Заморозок в этом месяце: ${tree.freezesLeft} из ${tree.freezesMax}</div>
            </div>
        </div>
        <p class="nx-smart-copy" style="margin-bottom:12px;">Отмечай хотя бы один приём пищи каждый день, чтобы дерево росло и цвело. Если день пропущен, крона начинает вянуть — но с <strong>PRO-заморозкой</strong> серию можно спасти 2 раза в месяц.</p>
        <div class="nx-tree-stages">${stagesHtml}</div>
        <button type="button" class="nx-scan-submit" style="margin-top:14px;" onclick="activateStreakFreeze()">
            ${renderIcon("shield", 17)}<span>${tree.frozenToday ? "Заморозка на сегодня уже активна" : isPro ? `Заморозить серию (${tree.freezesLeft}/${tree.freezesMax})` : "Заморозить серию · NutriX PRO"}</span>
        </button>
    `);
}

export function activateStreakFreeze() {
    if (!store.proStatus?.isPro) {
        closeSmartModal();
        if (typeof window.openProModal === "function") {
            window.openProModal("Заморозка серии (2 раза в месяц) сохраняет твоё Дерево при пропуске дня — доступно в NutriX PRO");
        }
        return;
    }

    const tree = getStreakTreeState();
    const todayStr = getTodayStr();
    if (!Array.isArray(appState.streakFreezeDates)) appState.streakFreezeDates = [];

    if (appState.streakFreezeDates.includes(todayStr)) {
        _hooks.onShowToast("Сегодняшний день уже под защитой заморозки");
        return;
    }
    if (tree.freezesLeft <= 0) {
        _hooks.onShowToast("Лимит заморозок в этом месяце (2/2) исчерпан");
        return;
    }

    appState.streakFreezeDates.push(todayStr);
    recalculateStreakDays();
    saveState();
    haptic("medium");
    renderHomeStreakTreeCard();
    closeSmartModal();
    _hooks.onStateUpdated();
    _hooks.onShowToast(`Серия заморожена на сегодня. Осталось заморозок: ${Math.max(0, tree.freezesLeft - 1)}/${tree.freezesMax}`);
}


/* -------------------------------------------------------------------------
   10. NUTRIX PRO v18 (ШАГ 1) — ГОЛОСОВОЙ ВВОД ЕДЫ (VOICE-TO-MACROS)
   ------------------------------------------------------------------------- */
let _voiceRec = null;
let _voiceListening = false;
let _voiceParsedResult = null;

function stopVoiceRecognition() {
    _voiceListening = false;
    if (_voiceRec) {
        try { _voiceRec.stop(); } catch (e) {}
        _voiceRec = null;
    }
    const btn = document.getElementById("nx-voice-mic-btn");
    const st = document.getElementById("nx-voice-status");
    if (btn) btn.classList.remove("is-recording");
    if (st) st.textContent = "Нажми на микрофон и продиктуй, что съел";
}

export function openVoiceFoodModal() {
    hapticSelect();
    if (!store.proStatus?.isPro) {
        if (typeof window.openProModal === "function") {
            window.openProModal("Голосовой ввод еды в 1 тап (Voice-to-Macros) доступен в NutriX PRO");
        }
        return;
    }
    _voiceParsedResult = null;
    stopVoiceRecognition();

    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    const hintText = SpeechRec
        ? "Нажми на микрофон и продиктуй, что съел"
        : "Нажми на поле ниже и используй микрофон клавиатуры";

    showSmartSheet("Голосовой ввод еды · PRO", "mic", `
        <div class="nx-voice-hero">
            <button type="button" id="nx-voice-mic-btn" class="nx-voice-mic-btn" onclick="toggleVoiceFoodListening()" aria-label="Записать голос">
                <span class="nx-voice-ring"></span>
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <rect x="9" y="3" width="6" height="11" rx="3"/>
                    <path d="M5 11a7 7 0 0 0 14 0"/>
                    <path d="M12 18v3"/>
                    <path d="M8.5 21h7"/>
                </svg>
            </button>
            <div id="nx-voice-status" class="nx-voice-status">${hintText}</div>
        </div>

        <label class="nx-scan-edit-field">
            <span>Что съел (можно подправить вручную)</span>
            <textarea id="nx-voice-textarea" class="nx-excl-textarea" rows="3" placeholder="Например: два яйца всмятку, кусок бородинского с сыром и латте без сахара"></textarea>
        </label>

        <p class="nx-smart-copy">Текст отправляется внешнему AI-сервису. Укажите только еду и порцию, без имён, контактов и сведений о здоровье. Результат приблизительный.</p>
        <button type="button" id="nx-voice-analyze-btn" class="nx-scan-submit" style="margin-top:8px;" onclick="analyzeVoiceFoodInput()">
            ${renderIcon("sparkles", 17)}<span>Разобрать КБЖУ за 3 секунды</span>
        </button>

        <div id="nx-voice-result-box" class="hidden" style="margin-top:12px;"></div>
    `);
}

export function toggleVoiceFoodListening() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    const ta = document.getElementById("nx-voice-textarea");
    const btn = document.getElementById("nx-voice-mic-btn");
    const st = document.getElementById("nx-voice-status");

    if (!SpeechRec) {
        if (ta) ta.focus();
        if (st) st.textContent = "На этом устройстве используй микрофон на клавиатуре";
        _hooks.onShowToast("Нажми значок микрофона на клавиатуре");
        return;
    }

    if (_voiceListening) {
        stopVoiceRecognition();
        return;
    }

    try {
        const rec = new SpeechRec();
        rec.lang = "ru-RU";
        rec.interimResults = true;
        rec.continuous = false;
        _voiceRec = rec;
        _voiceListening = true;
        haptic("light");
        if (btn) btn.classList.add("is-recording");
        if (st) st.textContent = "Слушаю… продиктуй приём пищи";

        rec.onresult = (event) => {
            let full = "";
            for (let i = 0; i < event.results.length; i++) {
                full += event.results[i][0].transcript + " ";
            }
            if (ta) ta.value = full.trim();
        };
        rec.onerror = () => {
            stopVoiceRecognition();
            if (st) st.textContent = "Не удалось услышать. Попробуй ещё раз или введи с клавиатуры.";
        };
        rec.onend = () => {
            stopVoiceRecognition();
            if (ta && ta.value.trim()) {
                if (st) st.textContent = "Готово! Нажми «Разобрать КБЖУ»";
            }
        };
        rec.start();
    } catch (e) {
        stopVoiceRecognition();
        if (ta) ta.focus();
    }
}

export async function analyzeVoiceFoodInput() {
    stopVoiceRecognition();
    const ta = document.getElementById("nx-voice-textarea");
    const btn = document.getElementById("nx-voice-analyze-btn");
    const box = document.getElementById("nx-voice-result-box");
    const text = String(ta?.value || "").trim();
    if (!text) {
        _hooks.onShowToast("Сначала продиктуй или напиши, что ты съел");
        return;
    }

    haptic("medium");
    if (btn) btn.disabled = true;
    if (box) {
        box.classList.remove("hidden");
        box.innerHTML = `<div class="nx-smart-copy" style="text-align:center;padding:12px;">Считаю КБЖУ через AI…</div>`;
    }

    try {
        const res = await calculateFoodWithAI(text);
        _voiceParsedResult = {
            title: text.length > 52 ? text.slice(0, 50) + "…" : text,
            kcal: Math.max(10, Math.round(Number(res.kcal) || 320)),
            protein: Math.max(0, Math.round(Number(res.protein) || 0)),
            fat: Math.max(0, Math.round(Number(res.fat) || 0)),
            carbs: Math.max(0, Math.round(Number(res.carbs) || 0))
        };

        if (box) {
            box.innerHTML = `
                <div class="nx-voice-card">
                    <div class="nx-voice-card-title">${escapeHtml(_voiceParsedResult.title)}</div>
                    <div class="nx-scan-macros" style="margin:10px 0 12px;">
                        <div><span>Калории</span><strong>${_voiceParsedResult.kcal}</strong></div>
                        <div><span>Белки</span><strong>${_voiceParsedResult.protein} г</strong></div>
                        <div><span>Жиры</span><strong>${_voiceParsedResult.fat} г</strong></div>
                        <div><span>Углеводы</span><strong>${_voiceParsedResult.carbs} г</strong></div>
                    </div>
                    <button type="button" class="nx-scan-submit" onclick="commitVoiceFoodMeal()">
                        ${renderIcon("check", 17)}<span>Добавить в дневник сегодня</span>
                    </button>
                </div>
            `;
        }
    } catch (e) {
        if (box) box.innerHTML = `<div class="nx-smart-copy">${escapeHtml(e.message || "Ошибка расчёта. Попробуй ещё раз.")}</div>`;
    } finally {
        if (btn) btn.disabled = false;
    }
}

export function commitVoiceFoodMeal() {
    if (!_voiceParsedResult) return;
    const todayIdx = getTodayDayIndex();
    if (!Array.isArray(appState.weekPlan)) return;
    const dayObj = appState.weekPlan[todayIdx];
    if (!dayObj) return;
    if (!Array.isArray(dayObj.meals)) dayObj.meals = [];

    dayObj.meals.push({
        id: `voice_${Date.now()}`,
        slot: "Дополнительно",
        title: _voiceParsedResult.title,
        kcal: _voiceParsedResult.kcal,
        protein: _voiceParsedResult.protein,
        fat: _voiceParsedResult.fat,
        carbs: _voiceParsedResult.carbs,
        grams: 250,
        eaten: true,
        isExtra: true,
        source: "voice_pro"
    });

    recordTodaySnapshot();
    saveState();
    haptic("success");
    closeSmartModal();
    _hooks.onStateUpdated();
    _hooks.onShowToast(`Добавлено: ${_voiceParsedResult.kcal} ккал`);
}

/* -------------------------------------------------------------------------
   11. NUTRIX PRO v18 (ШАГ 1) — ЕЖЕНЕДЕЛЬНЫЙ AI-РАЗБОР ОТ НИКО
   ------------------------------------------------------------------------- */
export function computeWeeklyNikoDigest(dailyHistory = {}, weightHistory = [], targets = {}, user = {}) {
    const goalKcal = Math.max(1200, Number(targets?.dailyKcal) || 2000);
    const goalProtein = Math.max(60, Number(targets?.protein) || 130);
    const now = new Date();
    const dayNames = ["Воскресенье", "Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота"];

    const days = [];
    for (let i = 6; i >= 0; i--) {
        const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
        const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
        const rec = dailyHistory?.[key];
        const kcal = Number(rec?.eatenKcal) || 0;
        const p = Number(rec?.p) || 0;
        const active = kcal > 0 || (Number(rec?.eatenCount) || 0) >= 1;
        days.push({ key, dayName: dayNames[dt.getDay()], kcal, p, active, diff: kcal - goalKcal });
    }

    const activeDays = days.filter(d => d.active);
    const activeCount = activeDays.length;
    const avgKcal = activeCount ? Math.round(activeDays.reduce((a, b) => a + b.kcal, 0) / activeCount) : 0;
    const avgProtein = activeCount ? Math.round(activeDays.reduce((a, b) => a + b.p, 0) / activeCount) : 0;
    const kcalAdherencePct = activeCount ? Math.max(0, Math.min(100, Math.round(100 - (Math.abs(avgKcal - goalKcal) / goalKcal) * 100))) : 0;
    const proteinGapG = activeCount ? Math.round(goalProtein - avgProtein) : 0;

    // Самый сложный день недели (перебор >15% или пропуск)
    let hardestDay = null;
    const overDays = activeDays.filter(d => d.diff > goalKcal * 0.15).sort((a, b) => b.diff - a.diff);
    if (overDays.length) {
        hardestDay = { dayName: overDays[0].dayName, reason: `перебор +${Math.round(overDays[0].diff)} ккал` };
    } else {
        const missed = days.find(d => !d.active);
        if (missed) hardestDay = { dayName: missed.dayName, reason: "день остался без записей" };
    }

    // Динамика веса и прогноз
    const cleanW = (Array.isArray(weightHistory) ? weightHistory : []).filter(w => Number(w?.weight) > 20);
    const latestWeight = cleanW.length ? Number(cleanW[cleanW.length - 1].weight) : Number(user?.weight || 0);
    const prevWeight = cleanW.length >= 2 ? Number(cleanW[Math.max(0, cleanW.length - 7)].weight) : latestWeight;
    const weightDeltaKg = Number((latestWeight - prevWeight).toFixed(1));

    const targetWeight = Number(user?.targetWeight || 0);
    let etaText = "Добавь целевой вес и 2 замера — построю прогноз даты цели";
    if (latestWeight > 0 && targetWeight > 0 && Math.abs(latestWeight - targetWeight) >= 0.3) {
        const remainingKg = Math.abs(latestWeight - targetWeight);
        const weeklyRate = Math.max(0.25, Math.min(1.0, Math.abs(weightDeltaKg) >= 0.15 ? Math.abs(weightDeltaKg) : 0.45));
        const weeks = Math.max(1, Math.ceil(remainingKg / weeklyRate));
        const etaDate = new Date(now.getTime() + weeks * 7 * 24 * 3600 * 1000);
        const etaLabel = etaDate.toLocaleDateString("ru-RU", { day: "numeric", month: "long" });
        etaText = `При темпе ~${weeklyRate.toFixed(2)} кг/нед. до ${targetWeight} кг примерно ${weeks} нед. (около ${etaLabel})`;
    }

    // Что Автопилот PRO автоматически корректирует на новую неделю (без ручных заданий пользователю)
    const actions = [];
    if (proteinGapG >= 15) {
        actions.push(`Зафиксирован недобор ${proteinGapG} г белка/день — Автопилот PRO автоматически усилил белковые порции и точность БЖУ в новом плане.`);
    } else if (activeCount >= 4) {
        actions.push("Баланс белка в норме — Автопилот PRO удерживает текущий профиль БЖУ и 6 ключевых микронутриентов без лишних правок.");
    } else {
        actions.push("Отмечай съеденные приёмы (или надиктуй голосом за 3 сек) — Автопилот PRO сам подстроит остаток дня под твой факт.");
    }

    if (hardestDay) {
        actions.push(`В ${hardestDay.dayName} на прошлой неделе был ${hardestDay.reason} — Автопилот PRO автоматически сглаживает такие отклонения на следующий день.`);
    } else {
        actions.push("Все 7 дней закрыты ровно — Автопилот PRO автоматически калибрует калорийность по тренду веса и целевому весу.");
    }

    return {
        activeCount,
        avgKcal,
        avgProtein,
        goalKcal: Math.round(goalKcal),
        goalProtein: Math.round(goalProtein),
        kcalAdherencePct,
        proteinGapG,
        hardestDay,
        weightDeltaKg,
        etaText,
        actions
    };
}

export function openWeeklyNikoDigestModal() {
    hapticSelect();
    if (!store.proStatus?.isPro) {
        if (typeof window.openProModal === "function") {
            window.openProModal("Еженедельный персональный AI-разбор от Нико доступен в NutriX PRO");
        }
        return;
    }

    const d = computeWeeklyNikoDigest(appState.dailyHistory, appState.weightHistory, appState.targets, appState.user);
    const pose = d.activeCount >= 5 ? NIKO_POSES.celebrate : d.activeCount >= 2 ? NIKO_POSES.guide : NIKO_POSES.support;

    showSmartSheet("Итоги недели от Нико · PRO", "sparkles", `
        <div class="nx-smart-hero-row">
            <img src="${pose}" width="76" height="76" alt="Нико">
            <div>
                <div class="nx-smart-badge">Активных дней: ${d.activeCount} из 7</div>
                <p class="nx-smart-copy">${d.activeCount ? `Среднее попадание в норму калорий — <strong>${d.kcalAdherencePct}%</strong>. Вот твой персональный разбор и 2 правки на новую неделю.` : "За последние 7 дней ещё нет записей — отметь сегодня первый приём, и я соберу точный разбор."}</p>
            </div>
        </div>

        <div class="nx-scan-macros" style="margin-bottom:12px;">
            <div><span>Ср. калории</span><strong>${d.avgKcal || "—"}</strong></div>
            <div><span>Ср. белок</span><strong>${d.avgProtein ? `${d.avgProtein} г` : "—"}</strong></div>
            <div><span>Вес (7 дн.)</span><strong>${d.weightDeltaKg > 0 ? "+" : ""}${d.weightDeltaKg} кг</strong></div>
        </div>

        <div class="nx-digest-box">
            <div class="nx-digest-lbl">ПРОГНОЗ ЦЕЛИ</div>
            <div class="nx-digest-val">${escapeHtml(d.etaText)}</div>
        </div>

        <div class="nx-digest-actions">
            <div class="nx-digest-lbl">ЧТО АВТОПИЛОТ PRO УЖЕ УЧЁЛ</div>
            ${d.actions.map((a, idx) => `<div class="nx-digest-step"><span>${idx + 1}</span><p>${escapeHtml(a)}</p></div>`).join("")}
        </div>

        <button type="button" class="nx-scan-submit" style="margin-top:12px;" onclick="applyProAutopilotNow('digest')">
            ${renderIcon("sparkles", 17)}<span>Пересобрать неделю с Автопилотом PRO</span>
        </button>
    `);
}


/* -------------------------------------------------------------------------
   12. NUTRIX PRO v18.1 (ШАГ 2) — КОНСТРУКТОР МЕНЮ ПОД БЮДЖЕТ (₽/НЕД.)
   ------------------------------------------------------------------------- */
const EXPENSIVE_ING_RE = /лосос|форел|семг|сёмг|креветк|кальмар|миди|тунец|говядин|телятин|стейк|авокад|кешью|миндал|фисташк|фундук|кедров|пармезан|моцарелл|дорблю|манго|голубик|малин|спарж/i;
const MID_ING_RE = /индейк|куриц|курин|филе|грудк|треск|минтай|горбуш|сыр|творог|йогурт|яйц|шампиньон|брокколи|перец|помидор|томат|огурц|ягод|банан/i;

export function estimateRecipePortionRub(recipe) {
    if (Number(recipe?.cost_rub) > 0) return Math.round(Number(recipe.cost_rub));
    const title = String(recipe?.title || recipe?.name || "");
    const ings = Array.isArray(recipe?.ingredients)
        ? recipe.ingredients.map(i => (typeof i === "string" ? i : (i?.name || ""))).join(" ")
        : "";
    const text = `${title} ${ings}`;
    let cost = 95;
    if (EXPENSIVE_ING_RE.test(text)) cost += 145;
    else if (MID_ING_RE.test(text)) cost += 35;
    const kcal = Number(recipe?.kcal || 450);
    if (kcal > 650) cost += 25;
    else if (kcal < 300) cost -= 15;
    return Math.max(55, Math.round(cost / 5) * 5);
}

let _draftBudgetRub = 5000;

export function openBudgetPlannerModal() {
    hapticSelect();
    if (!store.proStatus?.isPro) {
        if (typeof window.openProModal === "function") {
            window.openProModal("Умный конструктор меню под бюджет в рублях доступен в NutriX PRO");
        }
        return;
    }

    const curBudget = estimateWeeklyMenuBudget();
    _draftBudgetRub = Number(appState.weeklyBudgetRub) || Math.max(3000, Math.min(8500, Math.round((curBudget.estimatedRub || 5500) * 0.8 / 500) * 500));

    renderBudgetPlannerSheet(curBudget);
}

function renderBudgetPlannerSheet(budget = estimateWeeklyMenuBudget()) {
    const target = _draftBudgetRub;
    const presets = [
        { rub: 3500, name: "Эконом", sub: "Курица, яйца, крупы" },
        { rub: 5500, name: "Оптимум", sub: "Баланс вкуса и цены" },
        { rub: 8500, name: "Свободный", sub: "Рыба, авокадо, орехи" }
    ];

    showSmartSheet("Рацион под бюджет · PRO", "wallet", `
        <div class="nx-budget-strip" style="margin-bottom:12px;">
            <div><span>Моё меню на неделю</span><strong>${budget.itemsCount ? formatGroceryRub(budget.estimatedRub, budget.approximateCount) : "Нет данных"}</strong></div>
            <div><span>Цель недели</span><strong id="nx-budget-target-val" class="is-mint">${target.toLocaleString("ru-RU")} ₽</strong></div>
        </div>
        <div class="nx-smart-sub">Покупки для личного меню с учётом запасов и целых упаковок. ${groceryBudgetNote(budget)}</div>

        <div class="nx-budget-presets">
            ${presets.map(pr => `
                <button type="button" class="nx-budget-preset ${target === pr.rub ? "is-selected" : ""}" onclick="selectBudgetPreset(${pr.rub})">
                    <strong>${pr.rub.toLocaleString("ru-RU")} ₽</strong>
                    <span>${pr.name}</span>
                    <small>${pr.sub}</small>
                </button>
            `).join("")}
        </div>

        <label class="nx-budget-range-wrap">
            <span>Свой лимит на неделю: <strong id="nx-budget-slider-lbl">${target.toLocaleString("ru-RU")} ₽</strong></span>
            <input type="range" min="2500" max="12000" step="500" value="${target}" oninput="selectBudgetPreset(Number(this.value), 0, true)">
        </label>

        <div class="nx-digest-box" style="margin-top:10px;">
            <div class="nx-digest-lbl">ПРИМЕРНАЯ ОЦЕНКА</div>
            <div id="nx-budget-save-msg" class="nx-digest-val">При подборе учитывается условная категория цены. Реальные цены отличаются, поэтому попадание в сумму и экономия не гарантируются. Ориентир хранится на этом устройстве.</div>
        </div>

        <button type="button" class="nx-scan-submit" onclick="applyBudgetMenuPlan()">
            ${renderIcon("check", 17)}<span id="nx-budget-apply-label">Пересобрать меню под ${target.toLocaleString("ru-RU")} ₽/нед.</span>
        </button>
    `);
}

export function selectBudgetPreset(rub, _currentCheckRub = 0, fromSlider = false) {
    _draftBudgetRub = Math.max(2500, Math.min(12000, Number(rub) || 5000));
    if (!fromSlider) {
        hapticSelect();
        renderBudgetPlannerSheet();
        return;
    }
    const valEl = document.getElementById("nx-budget-target-val");
    const lblEl = document.getElementById("nx-budget-slider-lbl");
    const saveEl = document.getElementById("nx-budget-save-msg");
    if (valEl) valEl.textContent = `${_draftBudgetRub.toLocaleString("ru-RU")} ₽`;
    if (lblEl) lblEl.textContent = `${_draftBudgetRub.toLocaleString("ru-RU")} ₽`;
    const applyLabel = document.getElementById("nx-budget-apply-label");
    if (applyLabel) applyLabel.textContent = `Пересобрать меню под ${_draftBudgetRub.toLocaleString("ru-RU")} ₽/нед.`;
    if (saveEl) saveEl.textContent = "При подборе учитывается условная категория цены. Реальные цены отличаются, поэтому попадание в сумму и экономия не гарантируются. Ориентир хранится на этом устройстве.";
}

export async function applyBudgetMenuPlan() {
    if (!store.proStatus?.isPro) {
        closeSmartModal();
        if (typeof window.openProModal === "function") window.openProModal("Конструктор меню под бюджет доступен в NutriX PRO");
        return;
    }
    if (!appState.user) return;
    const oldUser = appState.user, oldBudget = appState.weeklyBudgetRub;
    const oldOverlap = appState.optimizeOverlap, oldWeek = appState.weekPlan;
    const modes = Array.isArray(oldUser.planModes) ? oldUser.planModes.slice() : (oldUser.planMode ? [oldUser.planMode] : []);
    if (!modes.includes("budget")) modes.push("budget");
    try {
        await runWithLoader("Подбираем рацион с учётом бюджета…", () => {
            appState.user = { ...oldUser, planModes: modes, planMode: modes[0] || null };
            appState.weeklyBudgetRub = _draftBudgetRub;
            appState.optimizeOverlap = true;
            // Единый планировщик учитывает ограничения и сохраняет съеденные и закреплённые блюда.
            rebuildUneatenMealsForWeek();
        });
        closeSmartModal();
        _hooks.onStateUpdated();
        _hooks.onShowToast("Рацион обновлён; итоговая стоимость примерная");
        haptic("medium");
    } catch (e) {
        appState.user = oldUser;
        appState.weeklyBudgetRub = oldBudget;
        appState.optimizeOverlap = oldOverlap;
        appState.weekPlan = oldWeek;
        rebuildGroceryList();
        saveState();
        _hooks.onStateUpdated();
        _hooks.onShowToast(e.message || "Не удалось обновить рацион. Измените настройки и попробуйте снова.");
    }
}

/* -------------------------------------------------------------------------
   13. NUTRIX PRO v18.1 (ШАГ 2) — РАДАР КЛЮЧЕВЫХ МИКРОНУТРИЕНТОВ
   ------------------------------------------------------------------------- */
const MICRO_DEFS = [
    {
        key: "fiber", name: "Клетчатка", unit: "г", target: 28,
        re: /овсян|гречк|чечевиц|нут|фасол|броккол|капуст|яблок|груш|авокад|ягод|отруб|цельнозерн|овощ|салат|морков|шпинат|перловк|булгур/i,
        perHit: 6.5, base: 5,
        tip: "Добавь 1 порцию гречки, овсянки или салата из капусты/брокколи."
    },
    {
        key: "omega3", name: "Омега-3", unit: "г", target: 1.6,
        re: /лосос|форел|семг|сёмг|скумбри|сельдь|сардин|тунец|чиа|льнян|грецк/i,
        perHit: 1.1, base: 0.15,
        tip: "Добавь 1–2 порции жирной рыбы (скумбрия, форель) или ложку льняного масла."
    },
    {
        key: "iron", name: "Железо", unit: "мг", target: 14,
        re: /говядин|печен|индейк|гречк|шпинат|чечевиц|фасол|яйц|тыквен|куриц|курин/i,
        perHit: 3.6, base: 2.5,
        tip: "Включи гречку, индейку, говядину или шпинат с источником витамина C."
    },
    {
        key: "calcium", name: "Кальций", unit: "мг", target: 1000,
        re: /творог|сыр|йогурт|кефир|молок|ряженк|броккол|кунжут|миндал|сметан/i,
        perHit: 260, base: 140,
        tip: "Добавь порцию творога, натурального йогурта или 30 г сыра."
    },
    {
        key: "vitD", name: "Витамин D", unit: "мкг", target: 15,
        re: /лосос|форел|семг|сёмг|скумбри|сельдь|яйц|гриб|шампиньон|печен/i,
        perHit: 4.2, base: 1.2,
        tip: "Обрати внимание на яйца, жирную рыбу и прогулки при дневном свете."
    },
    {
        key: "potassium", name: "Калий", unit: "мг", target: 3400,
        re: /картоф|банан|авокад|шпинат|лосос|фасол|томат|помидор|куриц|творог|гречк|кабач|тыкв/i,
        perHit: 680, base: 650,
        tip: "Добавь запечённый картофель, банан, томаты или кабачок."
    }
];

export function computeMicronutrientRadar(weekPlan = []) {
    const days = Array.isArray(weekPlan) ? weekPlan.filter(d => d && Array.isArray(d.meals) && d.meals.length) : [];
    const dayCount = Math.max(1, days.length);

    const items = MICRO_DEFS.map(def => {
        let totalHits = 0;
        for (const d of days) {
            for (const m of d.meals) {
                const txt = `${m.title || ""} ${(Array.isArray(m.ingredients) ? m.ingredients.map(i => (typeof i === "string" ? i : i?.name || "")).join(" ") : "")}`;
                if (def.re.test(txt)) totalHits += 1;
            }
        }
        const avgHitsPerDay = totalHits / dayCount;
        const avgVal = Number((def.base + avgHitsPerDay * def.perHit).toFixed(def.target < 20 ? 1 : 0));
        const pct = Math.max(8, Math.min(100, Math.round((avgVal / def.target) * 100)));
        const level = pct >= 80 ? "good" : pct >= 48 ? "mid" : "low";
        return {
            key: def.key,
            name: def.name,
            unit: def.unit,
            avgVal,
            target: def.target,
            pct,
            level,
            tip: def.tip
        };
    });

    const weakest = [...items].sort((a, b) => a.pct - b.pct).slice(0, 2);
    const overallPct = Math.round(items.reduce((a, b) => a + b.pct, 0) / items.length);
    return { items, weakest, overallPct };
}

export function openMicronutrientRadarModal() {
    hapticSelect();
    if (!store.proStatus?.isPro) {
        if (typeof window.openProModal === "function") {
            window.openProModal("Справочный радар пищевой ценности (6 микронутриентов) доступен в NutriX PRO");
        }
        return;
    }

    const radar = computeMicronutrientRadar(appState.weekPlan);
    const barsHtml = radar.items.map(it => `
        <div class="nx-micro-row">
            <div class="nx-micro-head">
                <strong>${it.name}</strong>
                <span class="tabular">${it.avgVal} / ${it.target} ${it.unit} · <b>${it.pct}%</b></span>
            </div>
            <div class="nx-micro-track">
                <div class="nx-micro-fill is-${it.level}" style="width:${it.pct}%;"></div>
            </div>
        </div>
    `).join("");

    const autoNotes = (appState.proAutopilotLog?.notes || []).slice(0, 3);
    const statusSteps = autoNotes.length
        ? autoNotes
        : [
            `Автопилот PRO сам подбирает блюда с источниками ${radar.weakest.map(w => w.name.toLowerCase()).join(" и ")} с учётом твоих ограничений и точного БЖУ.`,
            "Тебе не нужно вручную искать и добавлять продукты — нажми кнопку ниже, чтобы сразу пересобрать меню с усиленным балансом."
        ];

    showSmartSheet("Радар микронутриентов · Автопилот PRO", "activity", `
        <div class="nx-smart-hero-row">
            <img src="${radar.overallPct >= 75 ? NIKO_POSES.celebrate : NIKO_POSES.guide}" width="72" height="72" alt="Нико">
            <div>
                <div class="nx-smart-badge">Автопилот PRO · Покрытие ${radar.overallPct}%</div>
                <p class="nx-smart-copy">NutriX PRO автоматически балансирует все 6 микронутриентов прямо внутри рациона без ручных правок с твоей стороны.</p>
            </div>
        </div>

        <div class="nx-micro-list">${barsHtml}</div>

        <div class="nx-digest-actions" style="margin-top:12px;">
            <div class="nx-digest-lbl">РАБОТА АВТОПИЛОТА PRO</div>
            ${statusSteps.map((txt, idx) => `<div class="nx-digest-step"><span>${idx + 1}</span><p>${escapeHtml(txt)}</p></div>`).join("")}
        </div>

        <button type="button" class="nx-scan-submit" style="margin-top:12px;" onclick="applyProAutopilotNow('radar')">
            ${renderIcon("sparkles", 17)}<span>Усилить баланс микронутриентов автоматически</span>
        </button>
    `);
}


/* -------------------------------------------------------------------------
   14. NUTRIX PRO v18.2 (ШАГ 3) — ФОТО МЕНЮ В КАФЕ («ЧТО ЗАКАЗАТЬ?»)
   ------------------------------------------------------------------------- */
let _cafeMenuDataUrl = "";
let _cafeMenuPicks = [];

function getTodayRemainingMacros() {
    const t = appState.targets || { dailyKcal: 2000, protein: 140, fat: 65, carbs: 210 };
    const todayIdx = getTodayDayIndex();
    const meals = appState.weekPlan?.[todayIdx]?.meals || [];
    let eatenKcal = 0, eatenP = 0, eatenF = 0, eatenC = 0;
    for (const m of meals) {
        if (m && m.eaten) {
            eatenKcal += Number(m.kcal) || 0;
            eatenP += Number(m.protein) || 0;
            eatenF += Number(m.fat) || 0;
            eatenC += Number(m.carbs) || 0;
        }
    }
    return {
        kcal: Math.max(200, Math.round((Number(t.dailyKcal) || 2000) - eatenKcal)),
        protein: Math.max(15, Math.round((Number(t.protein) || 140) - eatenP)),
        fat: Math.max(10, Math.round((Number(t.fat) || 65) - eatenF)),
        carbs: Math.max(20, Math.round((Number(t.carbs) || 210) - eatenC))
    };
}

export function openCafeMenuModal() {
    hapticSelect();
    if (!store.proStatus?.isPro) {
        if (typeof window.openProModal === "function") {
            window.openProModal("Умное фото меню в кафе («Что заказать под остаток КБЖУ?») доступно в NutriX PRO");
        }
        return;
    }
    _cafeMenuDataUrl = "";
    _cafeMenuPicks = [];
    const rem = getTodayRemainingMacros();

    showSmartSheet("Что заказать в кафе · PRO", "camera", `
        <div class="nx-smart-hero-row">
            <img src="${NIKO_POSES.advice}" width="72" height="72" alt="Нико">
            <div>
                <div class="nx-smart-badge">Остаток дня: ${rem.kcal} ккал · Б ${rem.protein} г</div>
                <p class="nx-smart-copy">Сфотографируй страницу меню в кафе или ресторане — я выберу <strong>Топ-3 блюда</strong>, которые идеально впишутся в твой остаток на сегодня.</p>
            </div>
        </div>

        <label class="nx-cafe-upload-box">
            <input type="file" accept="image/*" capture="environment" onchange="handleCafeMenuPhotoChange(this)" style="display:none;">
            <span id="nx-cafe-upload-label">${renderIcon("camera", 18)}<span>Сфотографировать или выбрать меню</span></span>
        </label>

        <p class="nx-smart-copy">Фото и остаток КБЖУ отправляются внешнему AI-сервису. Не загружайте личные документы, лица или сведения о здоровье. Результат приблизительный.</p>
        <label class="nx-consent-row"><input type="checkbox" id="nx-cafe-ai-confirm"><span>Согласен отправить это фото для анализа</span></label>
        <img id="nx-cafe-preview" class="nx-cafe-preview hidden" alt="Превью меню">

        <button type="button" id="nx-cafe-run-btn" class="nx-scan-submit hidden" style="margin-top:10px;" onclick="runCafeMenuAnalysis()">
            ${renderIcon("sparkles", 17)}<span>Подобрать Топ-3 блюда</span>
        </button>

        <div id="nx-cafe-picks-box" class="nx-cafe-picks hidden"></div>
    `);
}

export function handleCafeMenuPhotoChange(input) {
    const file = input?.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
        const img = new Image();
        img.onload = () => {
            const maxDim = 1024;
            let w = img.width, h = img.height;
            if (w > maxDim || h > maxDim) {
                const ratio = Math.min(maxDim / w, maxDim / h);
                w = Math.round(w * ratio);
                h = Math.round(h * ratio);
            }
            const c = document.createElement("canvas");
            c.width = w;
            c.height = h;
            c.getContext("2d").drawImage(img, 0, 0, w, h);
            _cafeMenuDataUrl = c.toDataURL("image/jpeg", 0.78);
            const prev = document.getElementById("nx-cafe-preview");
            const btn = document.getElementById("nx-cafe-run-btn");
            if (prev) { prev.src = _cafeMenuDataUrl; prev.classList.remove("hidden"); }
            if (btn) btn.classList.remove("hidden");
        };
        img.onerror = () => _hooks.onShowToast("Не удалось открыть фото. Выберите JPEG или PNG.");
        img.src = String(reader.result || "");
    };
    reader.onerror = () => _hooks.onShowToast("Не удалось прочитать фото.");
    reader.readAsDataURL(file);
}

export async function runCafeMenuAnalysis() {
    if (!_cafeMenuDataUrl) return;
    if (!document.getElementById("nx-cafe-ai-confirm")?.checked) { _hooks.onShowToast("Подтвердите отправку фото для анализа"); return; }
    const btn = document.getElementById("nx-cafe-run-btn");
    const box = document.getElementById("nx-cafe-picks-box");
    const rem = getTodayRemainingMacros();

    haptic("medium");
    if (btn) btn.disabled = true;
    if (box) {
        box.classList.remove("hidden");
        box.innerHTML = `<div class="nx-smart-copy" style="text-align:center;padding:12px;">Изучаю меню под твой остаток ${rem.kcal} ккал…</div>`;
    }

    const res = await analyzeCafeMenuPhotoWithAI(_cafeMenuDataUrl, rem);
    if (btn) btn.disabled = false;

    if (!res.ok) {
        if (res.code === "pro_required" && typeof window.openProModal === "function") {
            closeSmartModal();
            window.openProModal(res.error);
            return;
        }
        if (box) box.innerHTML = `<div class="nx-smart-copy">${escapeHtml(res.error || "Не удалось прочитать меню")}</div>`;
        return;
    }

    _cafeMenuPicks = res.picks || [];
    if (!_cafeMenuPicks.length) {
        if (box) box.innerHTML = `<div class="nx-smart-copy">Блюда на фото не распознаны. Попробуй снять ближе.</div>`;
        return;
    }

    if (box) {
        box.innerHTML = _cafeMenuPicks.map((p, idx) => `
            <div class="nx-cafe-pick-card">
                <div class="nx-cafe-pick-head">
                    <strong>${idx + 1}. ${escapeHtml(p.title)}</strong>
                    <span class="nx-cafe-match">${p.matchPct}% матч</span>
                </div>
                <div class="nx-cafe-pick-reason">${escapeHtml(p.reason)}</div>
                <div class="nx-cafe-pick-macros tabular">${p.kcal} ккал · Б ${p.protein} · Ж ${p.fat} · У ${p.carbs}</div>
                <button type="button" class="nx-v15-pill nx-v15-pill--wide" style="margin-top:8px;" onclick="commitCafeMenuDish(${idx})">
                    <span>Закажу это (+ в дневник)</span>
                </button>
            </div>
        `).join("");
    }
}

export function commitCafeMenuDish(idx) {
    const pick = _cafeMenuPicks[idx];
    if (!pick) return;
    const todayIdx = getTodayDayIndex();
    const dayObj = appState.weekPlan?.[todayIdx];
    if (!dayObj) return;
    if (!Array.isArray(dayObj.meals)) dayObj.meals = [];

    dayObj.meals.push({
        id: `cafe_${Date.now()}`,
        slot: "Кафе",
        title: pick.title,
        kcal: pick.kcal,
        protein: pick.protein,
        fat: pick.fat,
        carbs: pick.carbs,
        grams: 300,
        eaten: true,
        isExtra: true,
        source: "cafe_pro"
    });
    recordTodaySnapshot();
    saveState();
    haptic("success");
    closeSmartModal();
    _hooks.onStateUpdated();
    _hooks.onShowToast(`Добавлено из меню: ${pick.title}`);
}

/* -------------------------------------------------------------------------
   15. NUTRIX PRO v18.2 (ШАГ 3) — СЕМЕЙНЫЙ АВТОПИЛОТ («ОБЩАЯ КАСТРЮЛЯ»)
   ------------------------------------------------------------------------- */
export function computeSharedPotPortions(members = [], totalCookedGrams = 1000, kcalPer100g = 145, proteinPer100g = 14) {
    const clean = (Array.isArray(members) ? members : [])
        .filter(m => m && Number(m.dailyKcal) > 500)
        .slice(0, 4);
    if (!clean.length) return [];

    const totalNorm = clean.reduce((sum, m) => sum + Number(m.dailyKcal), 0);
    const potG = Math.max(200, Number(totalCookedGrams) || 1000);
    const k100 = Math.max(30, Number(kcalPer100g) || 145);
    const p100 = Math.max(1, Number(proteinPer100g) || 14);

    let assignedG = 0;
    return clean.map((m, idx) => {
        const share = Number(m.dailyKcal) / totalNorm;
        const grams = idx === clean.length - 1
            ? Math.max(50, Math.round(potG - assignedG))
            : Math.round((potG * share) / 5) * 5;
        assignedG += grams;
        return {
            name: String(m.first_name || m.name || `Участник ${idx + 1}`).slice(0, 24),
            dailyKcal: Math.round(Number(m.dailyKcal)),
            sharePct: Math.round(share * 100),
            grams,
            kcal: Math.round((grams / 100) * k100),
            protein: Math.round((grams / 100) * p100)
        };
    });
}

let _potGrams = 1000;
let _potKcal100 = 145;
let _potProt100 = 14;

export function openSharedPotModal() {
    hapticSelect();
    if (!store.proStatus?.isPro) {
        if (typeof window.openProModal === "function") {
            window.openProModal("Семейный автопилот «Общая кастрюля» (точные граммовки на каждого члена семьи) доступен в NutriX PRO");
        }
        return;
    }
    renderSharedPotSheet();
}

function getSharedPotMembers() {
    const famMembers = store.familySnapshot?.members;
    if (Array.isArray(famMembers) && famMembers.length >= 2) {
        return famMembers.slice(0, 4).map(m => ({
            name: m.first_name || "Участник",
            dailyKcal: Number(m.daily_kcal) || 2000
        }));
    }
    const myKcal = Math.round(Number(appState.targets?.dailyKcal) || 2200);
    const partnerKcal = myKcal >= 2100 ? 1650 : 2300;
    return [
        { name: "Я (твоя норма)", dailyKcal: myKcal },
        { name: "Партнёр (пример)", dailyKcal: partnerKcal }
    ];
}

export function updateSharedPotCalc(grams, kcal100) {
    _potGrams = Math.max(300, Math.min(4000, Number(grams) || 1000));
    if (kcal100) _potKcal100 = Math.max(50, Math.min(500, Number(kcal100) || 145));
    renderSharedPotSheet();
}

function renderSharedPotSheet() {
    const members = getSharedPotMembers();
    const portions = computeSharedPotPortions(members, _potGrams, _potKcal100, _potProt100);
    const hasRealFamily = Array.isArray(store.familySnapshot?.members) && store.familySnapshot.members.length >= 2;

    const rowsHtml = portions.map(p => `
        <div class="nx-pot-row">
            <div class="nx-pot-person">
                <strong>${escapeHtml(p.name)}</strong>
                <span>Норма ${p.dailyKcal} ккал · доля ${p.sharePct}%</span>
            </div>
            <div class="nx-pot-grams">
                <strong class="tabular">${p.grams} г</strong>
                <span class="tabular">${p.kcal} ккал · Б ${p.protein} г</span>
            </div>
        </div>
    `).join("");

    showSmartSheet("Общая кастрюля · PRO", "users", `
        <p class="nx-smart-copy" style="margin-bottom:10px;">
            ${hasRealFamily
                ? "Готовь одно блюдо на всех — NutriX точно разделил готовую кастрюлю под личную норму КБЖУ каждого участника семьи."
                : "Пример расчёта на двоих. Пригласи близких в «Семью», чтобы их реальные нормы подтягивались автоматически."}
        </p>

        <div class="nx-pot-controls">
            <label class="nx-budget-range-wrap">
                <span>Вес готового блюда в кастрюле: <strong class="tabular">${_potGrams} г</strong></span>
                <input type="range" min="400" max="2500" step="50" value="${_potGrams}" onchange="updateSharedPotCalc(this.value, ${_potKcal100})">
            </label>
            <div class="nx-pot-presets">
                <button type="button" class="nx-budget-preset ${_potKcal100 === 115 ? "is-selected" : ""}" onclick="updateSharedPotCalc(${_potGrams}, 115)"><strong>Суп / рагу</strong><small>~115 ккал/100г</small></button>
                <button type="button" class="nx-budget-preset ${_potKcal100 === 145 ? "is-selected" : ""}" onclick="updateSharedPotCalc(${_potGrams}, 145)"><strong>Курица + крупа</strong><small>~145 ккал/100г</small></button>
                <button type="button" class="nx-budget-preset ${_potKcal100 === 190 ? "is-selected" : ""}" onclick="updateSharedPotCalc(${_potGrams}, 190)"><strong>Паста / плов</strong><small>~190 ккал/100г</small></button>
            </div>
        </div>

        <div class="nx-pot-list">${rowsHtml}</div>

        <button type="button" class="nx-scan-submit" style="margin-top:12px;" onclick="closeSmartModal()">
            ${renderIcon("check", 17)}<span>Готово</span>
        </button>
    `);
}

export function applyProAutopilotNow(reopenMode = "") {
    if (!store.proStatus?.isPro) {
        if (typeof window.openProModal === "function") {
            window.openProModal("Полный Автопилот БЖУ и микронутриентов доступен в NutriX PRO");
        }
        return;
    }
    runWithLoader("Автопилот PRO балансирует БЖУ и микронутриенты…", () => {
        store.variationSeed = (Number(store.variationSeed) || 0) + 1;
        runProAutopilotRebalance();
        haptic("medium");
        _hooks.onStateUpdated();
        _hooks.onShowToast("Автопилот PRO: рацион пересобран с идеальным БЖУ и микронутриентами");
        if (reopenMode === "radar") openMicronutrientRadarModal();
        else if (reopenMode === "digest") openWeeklyNikoDigestModal();
        else closeSmartModal();
    }).catch(e => _hooks.onShowToast(e.message || "Не удалось обновить план. Повторите попытку."));
}

/* -------------------------------------------------------------------------
   16. ПОДДЕРЖКА NUTRIX — ОФОРМЛЕНИЕ ЗАЯВКИ (ТИКЕТА) ДЛЯ МЕНЕДЖЕРА
   ------------------------------------------------------------------------- */
let _supportTopic = "Оплата и PRO";
const SUPPORT_TOPICS = ["Оплата и PRO", "Персональные данные", "Ошибка / баг", "База продуктов", "Предложение", "Другое"];

export function openSupportModal(topic = _supportTopic) {
    _supportTopic = SUPPORT_TOPICS.includes(topic) ? topic : SUPPORT_TOPICS[0];
    hapticSelect();
    const chipsHtml = SUPPORT_TOPICS.map(tp => `
        <button type="button" class="nx-sup-chip ${_supportTopic === tp ? "is-active" : ""}" onclick="selectSupportTopic('${tp}')">${tp}</button>
    `).join("");

    showSmartSheet("Поддержка NutriX", "help", `
        <div class="nx-smart-hero-row">
            <img src="${NIKO_POSES.support}" width="72" height="72" alt="Нико">
            <div>
                <p class="nx-smart-copy">Выбери тему и опиши вопрос. Номер карты, пароли и коды из банка указывать не нужно.</p>
            </div>
        </div>
        <div class="nx-sup-chips" id="nx-sup-chips">${chipsHtml}</div>
        <textarea id="nx-sup-text" class="nx-sup-textarea" rows="4" maxlength="1500" placeholder="Опиши проблему или вопрос (например: не прошла оплата, ошибка в блюде или идея)…"></textarea>
        <div id="nx-sup-status" class="nx-sup-status"></div>
        <button type="button" class="nx-scan-submit" id="nx-sup-submit" onclick="submitSupportTicket()">
            ${renderIcon("send", 17)}<span>Отправить заявку</span>
        </button>
    `);
}

export function selectSupportTopic(topic) {
    _supportTopic = topic;
    hapticSelect();
    document.querySelectorAll("#nx-sup-chips .nx-sup-chip").forEach(btn => {
        btn.classList.toggle("is-active", btn.innerText.trim() === topic);
    });
}

export async function submitSupportTicket() {
    const txtEl = document.getElementById("nx-sup-text");
    const statusEl = document.getElementById("nx-sup-status");
    const btn = document.getElementById("nx-sup-submit");
    const message = String(txtEl?.value || "").trim();
    if (message.length < 5) {
        if (statusEl) statusEl.innerText = "Напиши чуть подробнее (минимум 5 символов).";
        return;
    }
    if (btn) { btn.disabled = true; btn.innerText = "Создаём заявку…"; }
    if (statusEl) statusEl.innerText = "";

    try {
        const base = typeof getWorkerUrl === "function" ? getWorkerUrl() : "https://nutrix.zaharshitov222.workers.dev";
        const res = await fetchWithTimeout(`${base}/support/ticket`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Telegram-Init-Data": tg?.initData || ""
            },
            body: JSON.stringify({ topic: _supportTopic, message })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) {
            throw new Error(data.error || "Не удалось отправить заявку. Попробуй позже.");
        }
        haptic("medium");
        const botLink = data.supportBotUsername
            ? `<a class="nx-scan-submit" style="margin-top:10px;text-decoration:none;display:flex;align-items:center;justify-content:center;gap:8px;" href="https://t.me/${escapeHtml(data.supportBotUsername)}" target="_blank" rel="noopener">Открыть чат «NutriX Поддержка»</a>`
            : "";
        showSmartSheet("Заявка оформлена", "check", `
            <div class="nx-smart-hero-row">
                <img src="${NIKO_POSES.celebrate}" width="72" height="72" alt="Нико">
                <div>
                    <div class="nx-smart-badge">Тикет #${escapeHtml(data.code)}</div>
                    <p class="nx-smart-copy">Сохрани номер заявки. Для ответа в Telegram запусти бот «NutriX Поддержка».</p>
                </div>
            </div>
            ${botLink}
            <button type="button" class="nx-scan-submit" style="margin-top:10px;" onclick="closeSmartModal()">Готово</button>
        `);
    } catch (err) {
        if (statusEl) statusEl.innerText = err.message || "Ошибка отправки";
        if (btn) { btn.disabled = false; btn.innerText = "Отправить заявку"; }
    }
}

/* -------------------------------------------------------------------------
   17. ПРАВОВОЙ ХАБ (152-ФЗ, 323-ФЗ, ЗоЗПП, 38-ФЗ) И УДАЛЕНИЕ АККАУНТА
   ------------------------------------------------------------------------- */
export function openLegalHubModal() {
    hapticSelect();
    const mktOn = Boolean(store.proStatus?.marketingConsent);
    showSmartSheet("Правовая информация и данные", "shield", `
        <div class="nx-legal-hub-list">
            <a class="nx-legal-hub-row" href="./legal.html#offer" target="_blank" rel="noopener">
                <span>Пользовательское соглашение</span>
                ${renderIcon("chevronRight", 16)}
            </a>
            <a class="nx-legal-hub-row" href="./legal.html#privacy" target="_blank" rel="noopener">
                <span>Политика конфиденциальности</span>
                ${renderIcon("chevronRight", 16)}
            </a>
            <a class="nx-legal-hub-row" href="./legal.html#pd-consent" target="_blank" rel="noopener">
                <span>Отдельное согласие на обработку ПДн</span>
                ${renderIcon("chevronRight", 16)}
            </a>
            <a class="nx-legal-hub-row" href="./legal.html#disclaimer" target="_blank" rel="noopener">
                <span>О расчётах КБЖУ</span>
                ${renderIcon("chevronRight", 16)}
            </a>
            <a class="nx-legal-hub-row" href="./legal.html#prices" target="_blank" rel="noopener">
                <span>Тарифы</span>
                ${renderIcon("chevronRight", 16)}
            </a>
            <button type="button" class="nx-legal-hub-row" onclick="closeSmartModal(); openSubscriptionManageModal();">
                <span>Управление подпиской</span>
                ${renderIcon("chevronRight", 16)}
            </button>
            <button type="button" class="nx-legal-hub-row" onclick="closeSmartModal(); openSupportModal();">
                <span>Написать в поддержку</span>
                ${renderIcon("chevronRight", 16)}
            </button>
        </div>

        <label class="nx-consent-row" style="margin:12px 0;">
            <input type="checkbox" id="nx-hub-mkt-chk" ${mktOn ? "checked" : ""} onchange="toggleMarketingConsentNow(this.checked)">
            <span>Согласие на получение рекламных и акционных сообщений в Telegram (38-ФЗ)</span>
        </label>

        <p class="nx-med-disclaimer-inline" style="margin-bottom:14px;">Приложение носит исключительно информационно-справочный характер и не является медицинской услугой, диагнозом или индивидуальной врачебной рекомендацией. Перед изменением рациона или приёмом спортивных добавок проконсультируйтесь с врачом. При наличии заболеваний и аллергий учитывайте ограничения самостоятельно.</p>

        <button type="button" id="nx-del-acc-btn" class="nx-btn-danger-outline" onclick="closeSmartModal(); openSupportModal('Персональные данные')">
            Запросить удаление данных
        </button>
    `);
}

export async function toggleMarketingConsentNow(enabled) {
    try {
        const base = typeof getWorkerUrl === "function" ? getWorkerUrl() : "https://nutrix.zaharshitov222.workers.dev";
        const res = await fetchWithTimeout(`${base}/legal/marketing`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Telegram-Init-Data": tg?.initData || "" },
            body: JSON.stringify({ enabled: Boolean(enabled) })
        });
        if (res.ok) {
            store.proStatus = { ...(store.proStatus || {}), marketingConsent: Boolean(enabled) };
            _hooks.onShowToast(enabled ? "Согласие на рекламные сообщения включено" : "Вы отписаны от рекламных сообщений");
        } else {
            const checkbox = document.getElementById("nx-hub-mkt-chk");
            if (checkbox) checkbox.checked = !enabled;
            _hooks.onShowToast("Не удалось изменить согласие. Попробуйте снова.");
        }
    } catch (e) {
        const checkbox = document.getElementById("nx-hub-mkt-chk");
        if (checkbox) checkbox.checked = !enabled;
        _hooks.onShowToast("Не удалось изменить согласие. Попробуйте снова.");
    }
}

export async function confirmDeleteAccountNow() {
    const ok = typeof window !== "undefined" && window.confirm
        ? window.confirm("Удалить аккаунт и все твои персональные данные из NutriX без возможности восстановления?")
        : true;
    if (!ok) return;
    const btn = document.getElementById("nx-del-acc-btn");
    if (btn) { btn.disabled = true; btn.innerText = "Удаляем данные…"; }
    try {
        const base = typeof getWorkerUrl === "function" ? getWorkerUrl() : "https://nutrix.zaharshitov222.workers.dev";
        const response = await fetchWithTimeout(`${base}/account/delete`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Telegram-Init-Data": tg?.initData || "" }
        });
        if (!response.ok) throw new Error("delete failed");
        try { localStorage.clear(); } catch (e) {}
        try { indexedDB.deleteDatabase("NutriX_MasterDB_v5"); } catch (e) {}
        _hooks.onShowToast("Аккаунт и персональные данные удалены");
        setTimeout(() => window.location.reload(), 650);
    } catch (e) {
        if (btn) { btn.disabled = false; btn.innerText = "Удалить аккаунт и все мои данные (152-ФЗ)"; }
        _hooks.onShowToast("Не удалось подтвердить удаление на сервере. Попробуйте снова или обратитесь в поддержку.");
    }
}
