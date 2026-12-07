/* =========================================================================
   NUTRIX v15 — src/shareCard.js
   Генератор editorial-карточек (1080x1920 Stories) на <canvas>
   с маскотом Нико и статистикой -> tg.shareToStory / Web Share / PNG-скачивание.
   ========================================================================= */

import { getTodayDayIndex } from "./math.js";
import { tg, appState, store, haptic } from "./storage.js";
import { estimateGroceryBudgetAndSavings } from "./planner.js";
import { NIKO_POSES } from "./mascot.js";

let _hooks = {
    onShowToast: () => {}
};

export function registerShareCardHooks(hooks = {}) {
    _hooks = { ..._hooks, ...hooks };
}

function loadImage(src) {
    return new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = src;
    });
}

function drawRoundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}

export async function generateAndShareStoryCard() {
    haptic("medium");
    const W = 1080;
    const H = 1920;
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");

    // 1. Фон: Botanical Editorial Obsidian gradient
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, "#0A1410");
    bg.addColorStop(0.55, "#0F1D17");
    bg.addColorStop(1, "#070D0A");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Мягкое мятное свечение за Нико
    const glow = ctx.createRadialGradient(W / 2, 620, 40, W / 2, 620, 460);
    glow.addColorStop(0, "rgba(94, 194, 138, 0.28)");
    glow.addColorStop(1, "rgba(94, 194, 138, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 120, W, 1000);

    // 2. Шапка бренда
    ctx.fillStyle = "#10E59B";
    ctx.font = "700 44px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("NUTRIX", W / 2, 160);

    ctx.fillStyle = "rgba(246, 245, 240, 0.62)";
    ctx.font = "500 28px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.fillText("УМНЫЙ РАЦИОН И ЗАКУПКА", W / 2, 206);

    // 3. Спрайт Нико
    const nikoImg = await loadImage(NIKO_POSES.celebrate);
    if (nikoImg) {
        const nw = 440;
        const nh = Math.round((nikoImg.height / nikoImg.width) * nw);
        ctx.drawImage(nikoImg, (W - nw) / 2, 290, nw, nh);
    }

    // 4. Собираем реальную статистику пользователя
    const dayIdx = Number.isInteger(store.selectedDayIndex) ? store.selectedDayIndex : getTodayDayIndex();
    const meals = Array.isArray(appState.plan?.[dayIdx]?.meals) ? appState.plan[dayIdx].meals : [];
    const eatenKcal = Math.round(meals.filter(m => m.eaten).reduce((s, m) => s + (Number(m.kcal) || 0), 0));
    const eatenProt = Math.round(meals.filter(m => m.eaten).reduce((s, m) => s + (Number(m.protein) || 0), 0));
    const targetKcal = Math.round(Number(appState.targets?.dailyKcal) || 2000);
    const streak = Math.max(1, Math.round(Number(appState.streakDays) || 1));
    const flatGroc = Array.isArray(appState.groceryList)
        ? appState.groceryList
        : Object.entries(appState.groceryList || {}).reduce((all, [dept, arr]) => all.concat(Array.isArray(arr) ? arr.map(it => ({ ...it, dept, rawGrams: Number(it.weight || 200) })) : []), []);
    const pantryNames = Object.keys(appState.pantryItems || {}).filter(k => appState.pantryItems[k]);
    const pantryActive = Array.isArray(appState.pantryActiveList) ? appState.pantryActiveList.map(it => ({ ...it, rawGrams: Number(it.weight || 200), inFridge: true })) : [];
    const budget = estimateGroceryBudgetAndSavings([...flatGroc, ...pantryActive], pantryNames);

    // Заголовок достижения
    ctx.fillStyle = "#F3F6FA";
    ctx.font = "800 68px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.fillText(`Серия ${streak} дн. в цели`, W / 2, 860);

    ctx.fillStyle = "rgba(246, 245, 240, 0.72)";
    ctx.font = "500 34px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.fillText("План питания и закупка на автопилоте", W / 2, 920);

    // 5. Карточка метрик
    drawRoundedRect(ctx, 90, 1000, W - 180, 440, 44);
    ctx.fillStyle = "rgba(255, 255, 255, 0.05)";
    ctx.fill();
    ctx.strokeStyle = "rgba(94, 194, 138, 0.28)";
    ctx.lineWidth = 3;
    ctx.stroke();

    const stats = [
        { label: "СЕГОДНЯ", val: `${eatenKcal || targetKcal} ккал`, x: 295, y: 1150 },
        { label: "БЕЛОК", val: `${eatenProt || Math.round(appState.targets?.protein || 130)} г`, x: 785, y: 1150 },
        { label: "БЮДЖЕТ НЕДЕЛИ", val: budget.estimatedRub ? `~${budget.estimatedRub} ₽` : "По плану", x: 295, y: 1340 },
        { label: "СЭКОНОМЛЕНО ДОМА", val: `${budget.savedRub} ₽`, x: 785, y: 1340 }
    ];

    for (const s of stats) {
        ctx.fillStyle = "rgba(246, 245, 240, 0.54)";
        ctx.font = "600 24px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText(s.label, s.x, s.y - 44);
        ctx.fillStyle = "#10E59B";
        ctx.font = "800 54px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText(s.val, s.x, s.y + 18);
    }

    // 6. Нижний бейдж
    ctx.fillStyle = "rgba(246, 245, 240, 0.5)";
    ctx.font = "500 30px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    ctx.fillText("Собрано в NutriX · Telegram Mini App", W / 2, 1740);

    // 7. Экспорт PNG -> Web Share API / скачивание
    const blob = await new Promise((res) => canvas.toBlob(res, "image/png"));
    if (!blob) {
        _hooks.onShowToast("Не удалось сформировать карточку");
        return;
    }

    const file = new File([blob], "nutrix-story.png", { type: "image/png" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
            await navigator.share({
                title: "Мой прогресс в NutriX",
                text: `Серия ${streak} дн. в цели с NutriX`,
                files: [file]
            });
            return;
        } catch (e) {
            if (e?.name === "AbortError") return;
        }
    }

    // Фолбэк: прямое скачивание PNG (работает везде, включая Telegram Desktop)
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "nutrix-story.png";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    _hooks.onShowToast("Карточка для Stories сохранена в PNG");
}
