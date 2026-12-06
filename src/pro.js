/* =========================================================================
   NUTRIX v17 — src/pro.js
   Подписка NutriX PRO (150 ₽/мес · 100 Stars):
   • Серверная проверка статуса (/pro/status) и семейной скидки 40% (90 ₽ / 60 ★)
   • Двойная оплата: Platega.io (СБП / карта) + Telegram Stars (XTR)
   • Мягкая бенто-шторка без навязчивых всплывающих окон
   ========================================================================= */

import { renderIcon } from "./icons.js";
import { escapeHtml } from "./math.js";
import {
    store,
    tg,
    haptic,
    hapticSelect,
    getWorkerUrl,
    getWorkerHeaders
} from "./storage.js";

const DEFAULT_PRO_STATE = {
    isPro: false,
    proUntil: 0,
    daysLeft: 0,
    source: "",
    basePriceRub: 150,
    basePriceStars: 100,
    priceRub: 150,
    priceStars: 100,
    discount: null,
    photoUsedWeek: 0,
    photoFreeLimit: 3,
    plategaReady: false,
    starsReady: true
};

let _proHooks = {
    onShowToast: () => {}
};

export function registerProHooks(hooks = {}) {
    _proHooks = { ..._proHooks, ...hooks };
}

export function getProState() {
    return store.proStatus || DEFAULT_PRO_STATE;
}

export function isUserPro() {
    return Boolean(store.proStatus?.isPro);
}

export async function fetchProStatus() {
    const url = getWorkerUrl().replace(/\/$/, "");
    if (!url) return getProState();
    try {
        const res = await fetch(`${url}/pro/status`, {
            method: "GET",
            headers: getWorkerHeaders(false)
        });
        if (!res.ok) return getProState();
        const data = await res.json();
        store.proStatus = { ...DEFAULT_PRO_STATE, ...data };
        updateProfileProCard();
        return store.proStatus;
    } catch (e) {
        return getProState();
    }
}

export function updateProfileProCard() {
    const card = document.getElementById("profile-pro-card");
    if (!card) return;
    const st = getProState();
    const chipEl = document.getElementById("prof-pro-chip");
    const titleEl = document.getElementById("prof-pro-title");
    const subEl = document.getElementById("prof-pro-sub");
    const priceEl = document.getElementById("prof-pro-price");

    card.classList.toggle("is-pro-active", st.isPro);
    card.classList.toggle("has-family-discount", Boolean(st.discount?.active));

    if (st.isPro) {
        if (chipEl) chipEl.textContent = "активна";
        if (titleEl) titleEl.textContent = "NutriX PRO";
        if (subEl) subEl.textContent = `Осталось ${st.daysLeft} дн. · Безлимит фото и Zero-Guilt`;
        if (priceEl) priceEl.textContent = "PRO";
    } else if (st.discount?.active) {
        if (chipEl) chipEl.textContent = `скидка −${st.discount.pct}%`;
        if (titleEl) titleEl.textContent = "Семейное предложение PRO";
        if (subEl) subEl.textContent = `${st.discount.grantedByName} уже в PRO · осталось ${st.discount.daysLeft} дн.`;
        if (priceEl) priceEl.textContent = `${st.priceRub} ₽`;
    } else {
        if (chipEl) chipEl.textContent = "подписка";
        if (titleEl) titleEl.textContent = "NutriX PRO";
        if (subEl) subEl.textContent = "Безлимит фото еды, Zero-Guilt и −40% семье";
        if (priceEl) priceEl.textContent = `${st.basePriceRub} ₽`;
    }
}

function ensureProModalEl() {
    let el = document.getElementById("nx-pro-modal");
    if (!el) {
        el = document.createElement("div");
        el.id = "nx-pro-modal";
        el.className = "nx-pro-overlay hidden";
        el.addEventListener("click", (e) => {
            if (e.target === el) closeProModal();
        });
        document.body.appendChild(el);
    }
    return el;
}

export function closeProModal() {
    const el = document.getElementById("nx-pro-modal");
    if (el) el.classList.add("hidden");
}

export function openProModal(reason = "") {
    hapticSelect();
    const el = ensureProModalEl();
    renderProModalContent(el, reason);
    el.classList.remove("hidden");
    // Параллельно освежаем статус с сервера, чтобы цена/скидка всегда были актуальны
    fetchProStatus().then(() => {
        if (!el.classList.contains("hidden")) renderProModalContent(el, reason);
    });
}

function renderProModalContent(el, reason = "") {
    const st = getProState();
    const hasDisc = Boolean(st.discount?.active);
    const reasonHtml = reason
        ? `<div class="nx-pro-reason">${renderIcon("zap", { size: 15, active: true })}<span>${escapeHtml(reason)}</span></div>`
        : "";

    const discountBanner = hasDisc
        ? `<div class="nx-pro-disc-banner">
               <span class="nx-bento-chip">семейная скидка −${st.discount.pct}%</span>
               <div class="nx-pro-disc-text"><strong>${escapeHtml(st.discount.grantedByName)}</strong> уже в PRO — для тебя первый месяц за <strong>${st.priceRub} ₽</strong> вместо ${st.basePriceRub} ₽ (ещё ${st.discount.daysLeft} дн.)</div>
           </div>`
        : "";

    const activeHtml = st.isPro
        ? `<div class="nx-pro-active-box">
               <div class="nx-bento-top">
                   <span class="nx-bento-chip">статус</span>
                   <span class="nx-bento-pill-tag">Активна · ${st.daysLeft} дн.</span>
               </div>
               <div class="nx-pro-active-title">NutriX PRO подключена</div>
               <div class="nx-pro-active-sub">Все функции открыты. Участники твоей семьи (до 4 чел.) получают скидку 40% при наличии совместных действий в семье.</div>
           </div>`
        : `<div class="nx-pro-price-hero">
               <div class="nx-bento-top">
                   <span class="nx-bento-chip">30 дней</span>
                   <span class="nx-bento-pill-tag">${hasDisc ? `Выгода ${st.basePriceRub - st.priceRub} ₽` : "База остаётся бесплатной"}</span>
               </div>
               <div class="nx-bento-metric">
                   <strong class="nx-bento-num tabular">${st.priceRub} ₽</strong>
                   ${hasDisc ? `<span class="nx-pro-old-price tabular">${st.basePriceRub} ₽</span>` : `<span class="nx-bento-unit">/ месяц</span>`}
               </div>
               <div class="nx-pro-price-note">или ${st.priceStars} Telegram Stars · отмена в любой момент</div>
           </div>`;

    const payButtons = st.isPro
        ? `<button type="button" class="btn-primary nx-w-full" onclick="closeProModal()">Отлично, продолжить</button>`
        : `<div class="nx-pro-pay-stack">
               <button type="button" id="nx-pay-platega-btn" class="btn-primary nx-w-full nx-pro-pay-btn" onclick="startPlategaCheckout()">
                   <span>Оплатить СБП / Картой (Platega)</span>
                   <strong>${st.priceRub} ₽</strong>
               </button>
               <button type="button" id="nx-pay-stars-btn" class="nx-pro-stars-btn" onclick="startStarsCheckout()">
                   <span>Оплатить Telegram Stars</span>
                   <strong>${st.priceStars} Stars</strong>
               </button>
               <div id="nx-pro-pay-err" class="nx-pro-err hidden"></div>
           </div>`;

    el.innerHTML = `
        <div class="nx-pro-sheet">
            <div class="nx-pro-head">
                <div class="nx-row">
                    <span class="nx-pro-badge">PRO</span>
                    <div class="nx-pro-title">NutriX PRO</div>
                </div>
                <button type="button" class="nx-icon-circle" onclick="closeProModal()" aria-label="Закрыть">${renderIcon("x", { size: 18 })}</button>
            </div>
            ${reasonHtml}
            ${discountBanner}
            ${activeHtml}
            <div class="nx-pro-features">
                <div class="nx-pro-feat">
                    <span class="nx-pro-feat-ico">${renderIcon("camera", { size: 16, active: true })}</span>
                    <div><strong>Безлимит фото еды (AI)</strong><span>Вместо 3 бесплатных фото в неделю</span></div>
                </div>
                <div class="nx-pro-feat">
                    <span class="nx-pro-feat-ico">${renderIcon("zap", { size: 16, active: true })}</span>
                    <div><strong>Zero-Guilt «Переел?»</strong><span>Мягкий пересчёт лишних калорий с учётом брендов</span></div>
                </div>
                <div class="nx-pro-feat">
                    <span class="nx-pro-feat-ico">${renderIcon("users", { size: 16, active: true })}</span>
                    <div><strong>Скидка 40% всей семье</strong><span>До 3 близких в семье получат PRO за 90 ₽ на 7 дней</span></div>
                </div>
                <div class="nx-pro-feat">
                    <span class="nx-pro-feat-ico">${renderIcon("flame", { size: 16, active: true })}</span>
                    <div><strong>Адаптивный TDEE и День тренировки</strong><span>Автопересчёт калорий по тренду веса и +углеводы под нагрузку</span></div>
                </div>
                <div class="nx-pro-feat">
                    <span class="nx-pro-feat-dot"></span>
                    <div><strong>Заморозка серии и защита Дерева</strong><span>2 заморозки в месяц — твоё дерево не увянет при пропуске</span></div>
                </div>
                <div class="nx-pro-feat">
                    <span class="nx-pro-feat-dot"></span>
                    <div><strong>PDF-отчёт прогресса и PDF-корзина</strong><span>Готовый отчёт за 30 дней для тренера или врача</span></div>
                </div>
            </div>
            ${payButtons}
        </div>
    `;
}

function setPayError(msg) {
    const errEl = document.getElementById("nx-pro-pay-err");
    if (!errEl) return;
    if (!msg) {
        errEl.classList.add("hidden");
        errEl.textContent = "";
    } else {
        errEl.textContent = msg;
        errEl.classList.remove("hidden");
    }
}

export async function startPlategaCheckout() {
    haptic("medium");
    setPayError("");
    const btn = document.getElementById("nx-pay-platega-btn");
    if (btn) btn.disabled = true;
    try {
        const url = getWorkerUrl().replace(/\/$/, "");
        const res = await fetch(`${url}/pro/checkout/platega`, {
            method: "POST",
            headers: getWorkerHeaders(true),
            body: JSON.stringify({})
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.redirectUrl) {
            setPayError(data.error || "Не удалось открыть оплату Platega");
            return;
        }
        if (tg?.openLink) tg.openLink(data.redirectUrl);
        else window.open(data.redirectUrl, "_blank", "noopener");
        _proHooks.onShowToast("После оплаты СБП подписка активируется автоматически");
        // Мягкий опрос статуса через 6 и 15 сек после возврата
        setTimeout(() => fetchProStatus(), 6000);
        setTimeout(() => fetchProStatus(), 15000);
    } catch (e) {
        setPayError("Ошибка сети при создании платежа");
    } finally {
        if (btn) btn.disabled = false;
    }
}

export async function startStarsCheckout() {
    haptic("medium");
    setPayError("");
    const btn = document.getElementById("nx-pay-stars-btn");
    if (btn) btn.disabled = true;
    try {
        const url = getWorkerUrl().replace(/\/$/, "");
        const res = await fetch(`${url}/pro/checkout/stars`, {
            method: "POST",
            headers: getWorkerHeaders(true),
            body: JSON.stringify({})
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.invoiceLink) {
            setPayError(data.error || "Не удалось создать счёт Telegram Stars");
            return;
        }
        if (tg?.openInvoice) {
            tg.openInvoice(data.invoiceLink, async (status) => {
                if (status === "paid") {
                    haptic("success");
                    await fetchProStatus();
                    closeProModal();
                    _proHooks.onShowToast("NutriX PRO активирована!");
                }
            });
        } else if (tg?.openLink) {
            tg.openLink(data.invoiceLink);
        } else {
            window.open(data.invoiceLink, "_blank", "noopener");
        }
    } catch (e) {
        setPayError("Ошибка сети при создании счёта Stars");
    } finally {
        if (btn) btn.disabled = false;
    }
}
