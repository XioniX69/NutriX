import { fetchWithTimeout } from "./network.js";
/* =========================================================================
   NUTRIX v17.2 — src/pro.js
   Статус NutriX PRO, тарифы в Telegram Stars и управление подпиской.
   ========================================================================= */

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
    yearlyPriceRub: 1190,
    yearlyBaseRub: 1800,
    yearlySaveRub: 610,
    yearlySavePct: 34,
    yearlyPriceStars: 790,
    yearlyBaseStars: 1200,
    discount: null,
    photoUsedWeek: 0,
    photoFreeLimit: 3,
    plategaReady: false,
    starsReady: true,
    isAdmin: false
};

let _proHooks = {
    onShowToast: () => {},
    onProChanged: () => {}
};

// По умолчанию выбран годовой тариф (максимальная выгода), но если активна семейная скидка −40%, начинаем с месяца
let _selectedBillingPlan = "yearly";
let _lastModalReason = "";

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
        const res = await fetchWithTimeout(`${url}/pro/status`, {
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
        if (subEl) subEl.textContent = st.adminGranted ? "Доступ предоставлен администратором" : `Осталось ${st.daysLeft} дн. · PRO-функции открыты`;
        if (priceEl) priceEl.textContent = "PRO";
    } else if (st.discount?.active) {
        if (chipEl) chipEl.textContent = `скидка −${st.discount.pct}%`;
        if (titleEl) titleEl.textContent = "Семейное предложение PRO";
        if (subEl) subEl.textContent = `${st.discount.grantedByName} уже в PRO · осталось ${st.discount.daysLeft} дн.`;
        if (priceEl) priceEl.textContent = `${st.priceStars} Stars`;
    } else {
        if (chipEl) chipEl.textContent = "подписка";
        if (titleEl) titleEl.textContent = "NutriX PRO";
        if (subEl) subEl.textContent = "Тарифы на 30 и 365 дней";
        if (priceEl) priceEl.textContent = "Тарифы";
    }

    const adminBar = document.getElementById("profile-admin-pro-bar");
    if (adminBar) {
        if (st.isAdmin) {
            adminBar.classList.remove("hidden");
            adminBar.innerHTML = `
                <div class="nx-admin-pro-bar">
                    <div class="nx-admin-pro-info">
                        <strong>Режим админа · Тест PRO</strong>
                        <span>Сейчас: ${st.isPro ? "PRO включена" : "Free-тариф"}</span>
                    </div>
                    <button type="button" class="nx-admin-pro-btn ${st.isPro ? "is-on" : ""}" onclick="toggleAdminProMode()">
                        ${st.isPro ? "Отключить PRO" : "Включить PRO"}
                    </button>
                </div>
            `;
        } else {
            adminBar.classList.add("hidden");
            adminBar.innerHTML = "";
        }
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

export function selectProBillingPlan(plan) {
    _selectedBillingPlan = plan === "monthly" ? "monthly" : "yearly";
    hapticSelect();
    const el = document.getElementById("nx-pro-modal");
    if (el?.dataset.screen === "plans" && !el.classList.contains("hidden")) {
        renderProModalContent(el, _lastModalReason);
    }
}

export function openProModal(reason = "") {
    hapticSelect();
    _lastModalReason = reason || "";
    const st = getProState();
    _selectedBillingPlan = st.discount?.active ? "monthly" : "yearly";
    const el = ensureProModalEl();
    el.dataset.screen = "plans";
    renderProModalContent(el, _lastModalReason);
    el.classList.remove("hidden");
    fetchProStatus().then(() => {
        if (el.dataset.screen === "plans" && !el.classList.contains("hidden")) renderProModalContent(el, _lastModalReason);
    });
}

const PRO_ICONS = {
    close: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>`,
    camera: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.6l1.2-1.8A1.5 1.5 0 0 1 10.6 3.5h2.8a1.5 1.5 0 0 1 1.3.7L15.9 6h1.6A2.5 2.5 0 0 1 20 8.5v8.5a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17V8.5Z"/><circle cx="12" cy="12.5" r="3.2"/></svg>`,
    zap: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2.5 4.5 13.5H11l-1 8 9.5-11H13l0-8Z"/></svg>`,
    trend: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17l6-6 4 4 7-8"/><path d="M15 7h5v5"/></svg>`,
    shield: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 4.5 6.2v5.3c0 4.6 3.1 8.4 7.5 9.5 4.4-1.1 7.5-4.9 7.5-9.5V6.2L12 3Z"/><path d="M9.2 12.2 11 14l3.8-4"/></svg>`,
    file: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6"/><path d="M9 17h4"/></svg>`,
    users: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.2"/><path d="M3.5 18.5c.6-3 2.8-4.5 5.5-4.5s4.9 1.5 5.5 4.5"/><circle cx="16.5" cy="9.2" r="2.4"/><path d="M16.5 14c2 0 3.7 1.1 4.2 3.5"/></svg>`,
    star: `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.4l2.8 5.9 6.5.9-4.7 4.5 1.1 6.4L12 17l-5.7 3.1 1.1-6.4-4.7-4.5 6.5-.9L12 2.4z"/></svg>`,
    card: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="5" width="19" height="14" rx="3"/><path d="M2.5 10h19"/><path d="M6.5 15h4"/></svg>`
};

function renderProModalContent(el, reason = "") {
    const st = getProState();
    const hasDisc = Boolean(st.discount?.active);
    const isYearly = _selectedBillingPlan === "yearly";

    const yearlyStars = Number(st.yearlyPriceStars) || 790;
    const activePriceStars = isYearly ? yearlyStars : st.priceStars;

    const reasonHtml = reason
        ? `<div class="nx-pro-reason">
               <span class="nx-pro-reason-ico">${PRO_ICONS.zap}</span>
               <span>${escapeHtml(reason)}</span>
           </div>`
        : "";

    const discountBanner = (!st.isPro && hasDisc)
        ? `<div class="nx-pro-disc-banner">
               <span class="nx-pro-disc-pill">СЕМЕЙНАЯ СКИДКА −${st.discount.pct}%</span>
               <div class="nx-pro-disc-text"><strong>${escapeHtml(st.discount.grantedByName)}</strong> уже в PRO — твой первый месяц стоит <strong>${st.priceStars} Stars</strong> вместо ${st.basePriceStars} Stars (осталось ${st.discount.daysLeft} дн.).</div>
           </div>`
        : "";

    const planPickerHtml = st.isPro
        ? `<div class="nx-pro-active-box">
               <div class="nx-pro-active-top">
                   <span class="nx-pro-active-pill">АКТИВНА · ${st.daysLeft} ДН.</span>
               </div>
               <div class="nx-pro-active-title">NutriX PRO подключена</div>
               <div class="nx-pro-active-sub">${st.source === "test_stars"
                    ? "Тестовый доступ без автопродления. Возврат тестовых Stars отключит этот доступ."
                    : "Все AI-инструменты, защита Дерева серии и PDF-отчёты открыты. Участники твоей семьи (до 4 чел.) получают −40% на первый месяц."}</div>
           </div>`
        : `<div class="nx-pro-plans" role="radiogroup" aria-label="Выбор периода подписки">
               <button type="button" class="nx-pro-plan-card ${!isYearly ? "is-selected" : ""}" onclick="selectProBillingPlan('monthly')">
                   <div class="nx-pro-plan-name">30 дней</div>
                   <strong class="tabular">${st.priceStars} Stars</strong>
               </button>
               <button type="button" class="nx-pro-plan-card is-featured ${isYearly ? "is-selected" : ""}" onclick="selectProBillingPlan('yearly')">
                   <div class="nx-pro-plan-name">365 дней</div>
                   <strong class="tabular">${yearlyStars} Stars</strong>
               </button>
           </div>`;

    const featuresHtml = `
        <div class="nx-pro-features">
            <div class="nx-pro-feat">
                <span class="nx-pro-feat-ico is-emerald">${PRO_ICONS.camera}</span>
                <div class="nx-pro-feat-copy">
                    <strong>Ввод по фото и голосом</strong>
                    <span>Опиши еду голосом или сделай фото. Проверь продукты и порции перед записью в дневник.</span>
                </div>
            </div>
            <div class="nx-pro-feat">
                <span class="nx-pro-feat-ico is-amber">${PRO_ICONS.zap}</span>
                <div class="nx-pro-feat-copy">
                    <strong>Коррекция рациона</strong>
                    <span>При превышении цели от 180 ккал можно снизить цели на следующие четыре дня.</span>
                </div>
            </div>
            <div class="nx-pro-feat">
                <span class="nx-pro-feat-ico is-cyan">${PRO_ICONS.trend}</span>
                <div class="nx-pro-feat-copy">
                    <strong>Итоги недели и пересчёт по весу</strong>
                    <span>Сводка дневника за 7 дней. Для пересчёта цели нужны минимум 4 замера веса с интервалом от 10 дней между первым и последним.</span>
                </div>
            </div>
            <div class="nx-pro-feat">
                <span class="nx-pro-feat-ico is-sky">${PRO_ICONS.shield}</span>
                <div class="nx-pro-feat-copy">
                    <strong>Заморозка серии</strong>
                    <span>Дважды в месяц можно сохранить серию, включив заморозку на сегодня.</span>
                </div>
            </div>
            <div class="nx-pro-feat">
                <span class="nx-pro-feat-ico is-violet">${PRO_ICONS.file}</span>
                <div class="nx-pro-feat-copy">
                    <strong>Отчёты и покупки в PDF</strong>
                    <span>Можно скачать отчёт за 30 дней и список покупок.</span>
                </div>
            </div>
            <div class="nx-pro-feat">
                <span class="nx-pro-feat-ico is-rose">${PRO_ICONS.users}</span>
                <div class="nx-pro-feat-copy">
                    <strong>Семейная скидка</strong>
                    <span>Скидка 40% на первый месяц для участников семьи при действующем предложении.</span>
                </div>
            </div>
        </div>
    `;

    const testStars = import.meta.env?.VITE_NUTRIX_STAGE === "test" && st.testStars && tg?.openInvoice;
    const payButtons = st.isPro
        ? `<div class="nx-pro-pay-stack">
               <button type="button" class="nx-pro-cta-primary" onclick="closeProModal()"><span>Продолжить в NutriX</span></button>
               ${testStars && st.source === "test_stars"
                   ? '<button type="button" class="nx-pro-cta-stars" id="nx-test-refund">Вернуть тестовые Stars</button>'
                   : '<button type="button" class="nx-pro-cta-stars" onclick="closeProModal(); openSubscriptionManageModal();"><span>Управление подпиской и автопродлением</span></button>'}
           </div>`
        : `<div class="nx-pro-pay-stack">
               <div class="nx-pay-legal-info">${testStars ? "Тестовая покупка без автопродления" : "Покупка PRO пока недоступна"}</div>
               <button type="button" id="nx-pay-stars-btn" class="nx-pro-cta-stars" ${testStars ? 'onclick="startStarsCheckout()"' : "disabled"}>
                   <span>Telegram Stars</span><strong class="tabular">${activePriceStars} Stars</strong>
               </button>
               <div id="nx-pro-pay-err" class="nx-pro-err hidden"></div>
               <div class="nx-pro-trust-note">Дневник и график прогресса доступны на бесплатном тарифе</div>
           </div>`;

    el.innerHTML = `
        <div class="nx-pro-sheet">
            <div class="nx-pro-aura" aria-hidden="true"></div>
            <div class="nx-pro-head">
                <div class="nx-pro-brand-wrap">
                    <span class="nx-pro-emblem">NX</span>
                    <div class="nx-pro-brand-copy">
                        <div class="nx-pro-title-row">
                            <span class="nx-pro-title">NutriX</span>
                            <span class="nx-pro-badge">PRO</span>
                        </div>
                        <div class="nx-pro-subtitle">План питания и отчёты</div>
                    </div>
                </div>
                <button type="button" class="nx-pro-close-btn" onclick="closeProModal()" aria-label="Закрыть">${PRO_ICONS.close}</button>
            </div>
            ${reasonHtml}
            ${discountBanner}
            ${planPickerHtml}
            ${featuresHtml}
            ${payButtons}
            ${renderProLegalLinks()}
            ${st.isAdmin ? `<button type="button" class="nx-admin-pro-modal-btn" onclick="toggleAdminProMode()">Админ-переключатель: ${st.isPro ? "Отключить PRO (тест Free)" : "Включить PRO бесплатно"}</button>` : ""}
        </div>
    `;
    el.querySelector("#nx-test-refund")?.addEventListener("click", async event => {
        const button = event.currentTarget;
        if (!window.confirm("Вернуть тестовые Stars и отключить PRO?")) return;
        button.disabled = true;
        try {
            await postStars("/test/refund", {});
            await fetchProStatus();
            renderProModalContent(el, reason);
        } catch { _proHooks.onShowToast("Возврат не подтверждён"); }
        finally { button.disabled = false; }
    });
}

function renderProLegalLinks() {
    return `<nav class="nx-pay-docs" aria-label="Условия PRO">
        <a href="./legal.html#offer" target="_blank" rel="noopener">Пользовательское соглашение</a>
        <a href="./legal.html#privacy" target="_blank" rel="noopener">Политика конфиденциальности</a>
        <a href="./legal.html#prices" target="_blank" rel="noopener">Тарифы</a>
        <button type="button" onclick="closeProModal(); openSupportModal('Оплата и PRO')">Поддержка</button>
    </nav>`;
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

export function startPlategaCheckout() { setPayError("Покупка PRO пока закрыта"); }
async function postStars(path, body) {
    const result = await fetchWithTimeout(getWorkerUrl() + "/pro" + path, {
        method: "POST", headers: getWorkerHeaders(), body: JSON.stringify(body)
    });
    if (!result.ok) throw new Error("Stars request failed");
    return result.json();
}

export async function startStarsCheckout() {
    if (import.meta.env?.VITE_NUTRIX_STAGE !== "test" || !getProState().testStars || !tg?.openInvoice) {
        return setPayError("Покупка PRO пока закрыта");
    }
    const button = document.getElementById("nx-pay-stars-btn");
    if (!button || button.disabled) return;
    button.disabled = true;
    let txId;
    try {
        const data = await postStars("/checkout/stars", { plan: _selectedBillingPlan });
        txId = data.txId;
        const status = await new Promise(resolve => tg.openInvoice(data.invoice, resolve));
        if (status === "cancelled" || status === "failed") {
            await postStars("/test/cancel", { txId });
            return setPayError(status === "cancelled" ? "Оплата отменена" : "Оплата не прошла");
        }
        for (let attempt = 0; attempt < 5; attempt++) {
            if (attempt) await new Promise(resolve => setTimeout(resolve, 1000));
            if ((await fetchProStatus()).isPro) {
                const modal = document.getElementById("nx-pro-modal");
                if (modal?.dataset.screen === "plans") renderProModalContent(modal, _lastModalReason);
                return;
            }
        }
        setPayError("Ждём подтверждение. Открой PRO позже, чтобы проверить статус.");
    } catch {
        if (txId) await postStars("/test/cancel", { txId }).catch(() => {});
        setPayError("Не удалось открыть или проверить счёт");
    } finally { button.disabled = false; }
}

export async function toggleAdminProMode() {
    haptic("medium");
    try {
        const url = getWorkerUrl().replace(/\/$/, "");
        const res = await fetchWithTimeout(`${url}/admin/pro-toggle`, {
            method: "POST",
            headers: getWorkerHeaders(true),
            body: JSON.stringify({})
        });
        if (!res.ok) {
            _proHooks.onShowToast("Доступно только администратору");
            return;
        }
        const data = await res.json();
        store.proStatus = { ...DEFAULT_PRO_STATE, ...data };
        updateProfileProCard();
        const modal = document.getElementById("nx-pro-modal");
        if (modal && !modal.classList.contains("hidden")) {
            renderProModalContent(modal, _lastModalReason);
        }
        _proHooks.onProChanged();
        _proHooks.onShowToast(store.proStatus.isPro ? "Админ: NutriX PRO включена" : "Админ: PRO отключена (режим Free)");
    } catch (e) {
        _proHooks.onShowToast("Ошибка сети при переключении PRO");
    }
}

export function syncPaywallConsentState() {
    const ok = Boolean(document.getElementById("nx-pay-consent-chk")?.checked);
    const b1 = document.getElementById("nx-pay-platega-btn");
    const b2 = document.getElementById("nx-pay-stars-btn");
    // Оплата отключена независимо от состояния чекбокса.
    if (b1) b1.disabled = true;
    if (b2) b2.disabled = true;
}

export async function cancelAutoRenewNow() {
    const statusEl = document.getElementById("nx-sub-mgmt-status");
    const btn = document.getElementById("nx-sub-cancel-btn");
    if (btn) { btn.disabled = true; btn.innerText = "Отключаем автосписание…"; }
    try {
        const res = await fetchWithTimeout(`${getWorkerUrl()}/pro/cancel-renew`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Telegram-Init-Data": tg?.initData || "" }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) throw new Error(data.error || "Не удалось отключить автосписание");
        store.proStatus = { ...(store.proStatus || {}), autoRenew: false };
        haptic("medium");
        const untilStr = data.proUntil ? new Date(data.proUntil).toLocaleDateString("ru-RU") : "конца оплаченного периода";
        if (statusEl) statusEl.innerText = `Запрос выполнен. Проверьте статус автопродления у платёжного провайдера. Доступ к NutriX PRO сохранится до ${untilStr}.`;
        if (btn) btn.classList.add("hidden");
    } catch (e) {
        if (statusEl) statusEl.innerText = e.message || "Ошибка сети";
        if (btn) { btn.disabled = false; btn.innerText = "Отвязать карту / Отключить автосписание"; }
    }
}

export function openSubscriptionManageModal() {
    const st = getProState();
    const untilStr = st.proUntil ? new Date(st.proUntil).toLocaleDateString("ru-RU") : "—";
    const root = ensureProModalEl();
    root.dataset.screen = "subscription";
    root.innerHTML = `
        <div class="nx-pro-sheet">
            <div class="nx-pro-head">
                <div class="nx-pro-brand-wrap">
                    <span class="nx-pro-emblem">NX</span>
                    <div class="nx-pro-brand-copy">
                        <div class="nx-pro-title">Управление подпиской</div>
                    </div>
                </div>
                <button type="button" class="nx-pro-close-btn" onclick="closeProModal()" aria-label="Закрыть">${PRO_ICONS.close}</button>
            </div>
            <div class="nx-pay-legal-info" style="margin-bottom:14px;">
                <div><strong>Текущий статус:</strong> ${st.isPro ? "NutriX PRO активен" : "Бесплатный тариф"}</div>
                ${st.isPro && !st.adminGranted ? `<div><strong>Оплаченный период до:</strong> ${untilStr}</div>` : ""}
                ${st.adminGranted ? `<div>Доступ предоставлен администратором</div>` : ""}
                ${st.isPro ? `<div><strong>Автопродление в NutriX:</strong> ${st.autoRenew ? "Включено" : "Отключено"}</div>` : ""}
            </div>
            ${st.isPro && st.autoRenew ? `
                <button type="button" id="nx-sub-cancel-btn" class="nx-btn-danger-outline" onclick="cancelAutoRenewNow()">
                    Отвязать карту / Отключить автосписание
                </button>
            ` : (!st.isPro ? `<button type="button" class="nx-pro-cta-primary" onclick="openProModal()"><span>Посмотреть тарифы PRO</span></button>` : "")}
            <div id="nx-sub-mgmt-status" class="nx-pro-trust-note" style="margin-top:10px;text-align:left;"></div>
            ${renderProLegalLinks()}
        </div>
    `;
    root.classList.remove("hidden");
    requestAnimationFrame(() => root.classList.add("is-visible"));
}
