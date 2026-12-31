/* =========================================================================
   NUTRIX v14 — src/mascot.js
   Полноэкранный гид и SVG-Spotlight движок маскота Нико (Niko):
   • Прозрачные WebP-спрайты (public/assets/niko/*.webp)
   • Режим 1: Full-Screen Stage (в стиле Duolingo) — знакомство,
     100% выполнение дня (day_done), создание/вход в семью (family_joined)
   • Режим 2: SVG-Mask Spotlight Coachmark — затемнение всего экрана с вырезом
     под конкретную функцию (100% яркости), авто-разворот указки Нико (guide.webp),
     action-driven шаги (клик прямо по подсвеченной кнопке)
   • Самомонтируемый #nx-niko-root, 60 FPS, html.nx-low-power, безопасный
     перехват tg.BackButton и HapticFeedback, ноль эмодзи (только renderIcon).
   ========================================================================= */

import { renderIcon } from "./icons.js";
import { getTodayStr } from "./math.js";
import { tg, appState, store, saveState, haptic, hapticSelect, NutriXPerf } from "./storage.js";

export const NIKO_POSES = {
    idle: "./assets/niko/idle.webp",           // 01_waving — приветствие
    guide: "./assets/niko/guide.webp",         // 02_nutritionist — в очках с указкой вправо-вверх
    thinking: "./assets/niko/thinking.webp",   // 03_thinking — раздумья
    support: "./assets/niko/support.webp",     // 04_shy — мягкая поддержка (Zero Guilt / возврат)
    celebrate: "./assets/niko/celebrate.webp", // 05_celebrating — радость с листьями
    shop: "./assets/niko/shop.webp",           // 06_groceries — с эко-сумкой
    advice: "./assets/niko/advice.webp",       // 07_chef — повар с ложкой
    avatar: "./assets/niko/avatar.webp",
    "first-meal": "./assets/niko/first-meal.webp",
    "fresh-start": "./assets/niko/fresh-start.webp",
    "recipe-choice": "./assets/niko/recipe-choice.webp",
    "grocery-check": "./assets/niko/grocery-check.webp",
    "set-goal": "./assets/niko/set-goal.webp",
    rest: "./assets/niko/rest.webp"
};

const mHooks = {
    onSwitchTab: null,
    onSwitchNutritionSubtab: null,
    onToast: null
};

export function registerMascotHooks(partial) {
    Object.assign(mHooks, partial);
}

export function ensureMascotState() {
    if (!appState.mascot || typeof appState.mascot !== "object") {
        appState.mascot = { seenTours: {}, muted: false, lastVisitDate: getTodayStr(), lastCelebratedDay: "" };
    }
    if (!appState.mascot.seenTours || typeof appState.mascot.seenTours !== "object") {
        appState.mascot.seenTours = {};
    }
    return appState.mascot;
}

const _preloaded = new Set();
export function preloadNikoPoses(poses = Object.keys(NIKO_POSES)) {
    for (const pose of poses) {
        const src = NIKO_POSES[pose];
        if (!src || _preloaded.has(src)) continue;
        _preloaded.add(src);
        const img = new Image();
        img.decoding = "async";
        img.src = src;
    }
}

export function renderNiko(pose = "idle", opts = {}) {
    const src = NIKO_POSES[pose] || NIKO_POSES.idle;
    const size = Number(opts.size) || 64;
    const cls = [
        "niko-sprite",
        opts.breathe ? "niko-breathe" : "",
        opts.flipX ? "is-flipped" : "",
        opts.className || ""
    ].filter(Boolean).join(" ");
    const alt = opts.alt || "Нико — маскот NutriX";
    return `<img class="${cls}" src="${src}" width="${size}" height="${size}" alt="${alt}" loading="lazy" decoding="async">`;
}

/* =========================================================================
   СЦЕНАРИИ: ОНБОРДИНГ-ТУР (FULL-SCREEN -> 3 SPOTLIGHT-ШАГА)
   ========================================================================= */
const ONBOARDING_TOUR_STEPS = [
    {
        id: "welcome",
        mode: "stage",
        pose: "idle",
        badge: "Гид NutriX",
        title: "Привет! Я Нико",
        text: "Я уже собрал твоё меню на 7 дней и список продуктов. За 20 секунд покажу 3 главные функции, чтобы питание работало на автопилоте.",
        nextLabel: "Показать гид",
        skipLabel: "Пропустить"
    },
    {
        id: "hero",
        mode: "spotlight",
        tab: "home",
        selectors: ["#tab-home .nx-hero-card", "#tab-home .nx-ring-card"],
        pose: "guide",
        badge: "Баланс дня",
        title: "Твоя сводка на сегодня",
        text: "Здесь калории и БЖУ дня. Просто отмечай съеденное — остаток и прогресс пересчитаются автоматически.",
        nextLabel: "Дальше",
        padding: 8
    },
    {
        id: "zero_guilt",
        mode: "spotlight",
        tab: "home",
        selectors: ["#tab-home .dt-food-tools > summary", "#tab-home .nx-action-strip"],
        pose: "support",
        badge: "Zero Guilt",
        title: "Срывов больше нет",
        text: "Съел бургер, кофе с сиропом или что-то вне плана? Нажми сюда — я мягко перестрою остаток дня без стресса.",
        nextLabel: "Дальше",
        padding: 8
    },
    {
        id: "nutrition_nav",
        mode: "spotlight",
        tab: "home",
        selectors: ["#nav-nutrition"],
        pose: "guide",
        badge: "Меню и покупки",
        title: "Открой «Меню»",
        text: "Здесь можно выбрать день, заменить блюдо и посмотреть список покупок.",
        nextLabel: "Открыть меню",
        interaction: "tap-target",
        goToNutrition: true,
        padding: 6
    }
];

/* =========================================================================
   СЦЕНАРИИ: КОНТЕКСТНЫЕ SPOTLIGHT-ГИДЫ НА ЭКРАНАХ (1 РАЗ НА ЭКРАН)
   ========================================================================= */
const CONTEXT_HINTS = {
    diary: {
        pose: "guide",
        badge: "Нико · Рацион",
        title: "Настрой меню под свой ритм",
        text: "Здесь режимы «Быстро», «Эконом» и «На 2 дня». А карточки блюд ниже можно свайпать вправо (съедено) или влево (заменить).",
        selectors: [
            ".nut-settings-btn",
            "#meals-container .nx-meal-card-lg"
        ],
        ctaLabel: "Понятно",
        padding: 6
    },
    groceries: {
        pose: "shop",
        badge: "Нико · Покупки",
        title: "Корзина уже в пачках и штуках",
        text: "Нажми «Я в магазине» — экран не погаснет, строки станут крупными под одну руку, а купленное уедет в тележку.",
        selectors: [
            ".store-launch-cta",
            "#groceries-container .grocery-row"
        ],
        ctaLabel: "Понятно",
        interaction: "tap-target",
        padding: 6
    },
    detail: {
        pose: "advice",
        badge: "Нико · На кухне",
        title: "Готовь без кухонных весов",
        text: "Переключи на «Без весов» — покажу порции в ложках, ладонях и штуках. Шаги готовки ниже вычёркиваются тапом.",
        selectors: [
            "#wm-visual-btn",
            ".weight-mode-switch"
        ],
        ctaLabel: "Отлично",
        interaction: "tap-target",
        padding: 6
    },
    store: {
        pose: "shop",
        badge: "Нико · В магазине",
        title: "Удобно одной рукой",
        text: "Тап по строке кладёт товар в тележку. Если продукта нет на полке — свайпни влево или нажми «⋯», чтобы заменить, отложить или убрать в «Есть дома».",
        selectors: [
            "#store-items-list .store-item-row",
            "#store-dept-strip"
        ],
        ctaLabel: "За покупками",
        padding: 6
    },
    family: {
        pose: "celebrate",
        badge: "Нико · Семья",
        title: "Одна кастрюля — разные порции",
        text: "Выбирайте общие слоты и голосуйте за ужин — граммовки и live-корзина сами подстроятся под норму каждого участника.",
        selectors: [
            "#family-manage-slots",
            "#family-diary-bar"
        ],
        ctaLabel: "Понятно",
        padding: 6
    }
};

/* =========================================================================
   СЦЕНАРИИ: FULL-SCREEN MOMENTS (ЭМОЦИОНАЛЬНЫЕ ПИКИ В СТИЛЕ DUOLINGO)
   ========================================================================= */
const NIKO_MOMENTS = {
    day_done: {
        pose: "celebrate",
        badge: "День закрыт",
        title: "План дня выполнен на 100%",
        text: "Все приёмы пищи отмечены, серия растёт. Отличная дисциплина — так держать!",
        ctaLabel: "Продолжить"
    },
    family_joined: {
        pose: "celebrate",
        badge: "Режим «Семья»",
        title: "Добро пожаловать на общую кухню",
        text: "Теперь общие блюда масштабируются под норму каждого, а корзина покупок синхронизируется в реальном времени.",
        ctaLabel: "Отлично"
    }
};

/* =========================================================================
   ВНУТРЕННЕЕ СОСТОЯНИЕ И ДВИЖОК ОВЕРЛЕЯ (#nx-niko-root)
   ========================================================================= */
let _rootEl = null;
let _mode = null; // "stage" | "spotlight" | null
let _tourStepIdx = -1;
let _activeHintKey = null;
let _activeTargetEl = null;
let _activeStepConfig = null;
let _targetClickHandler = null;
let _resizeTimer = null;
let _rafMeasureId = 0;
let _hintDelayTimer = null;
let _tgBackBound = false;
let _tgBackWasVisible = false;
let _autoShownThisSession = 0;
let reaction = null;
let homePose = "guide";

// Check before the change so existing users with saved meals don't receive a
// first-time reaction after upgrading. Persist the flag with the meal itself.
export function recordFirstMeal() {
    const ms = ensureMascotState();
    if (ms.firstMealMarked) return false;
    ms.firstMealMarked = true;
    return !ms.muted && !appState.weekPlan?.some(day => day.meals?.some(m => m.eaten))
        && !Object.values(appState.dailyHistory || {}).some(day => day?.eatenCount > 0)
        && !Object.values(appState.dateLogs || {}).some(day => day?.eatenMealIds?.length);
}

export function updateHomeNiko(allMarked) {
    homePose = allMarked && !appState.mascot?.muted ? "rest" : "guide";
    const img = document.querySelector(".nx-next-mascot img");
    if (img && img !== reaction?.img) img.src = NIKO_POSES[homePose];
}

export function clearNikoReaction() {
    if (!reaction) return;
    clearTimeout(reaction.timer);
    if (reaction.home) reaction.img.src = NIKO_POSES[homePose];
    else reaction.img.remove();
    reaction = null;
}

function sceneImage(pose, size, className) {
    const img = new Image(size, size);
    img.className = className;
    img.dataset.pose = pose;
    img.alt = "";
    img.src = NIKO_POSES[pose];
    return img;
}

export function updateRecipeNiko(hasChoices) {
    const strip = document.getElementById("catalog-filter-chips");
    if (!strip) return;
    const existing = strip.querySelector(".nx-niko-choice");
    if (!hasChoices || appState.mascot?.muted) existing?.remove();
    else if (!existing) strip.prepend(sceneImage("recipe-choice", 44, "nx-niko-choice"));
}

export function showNikoReaction(pose) {
    if (appState.mascot?.muted || _mode || document.querySelector(".modal-overlay:not(.hidden)")) return;
    if (reaction?.pose === pose) return;
    clearNikoReaction();
    const home = pose !== "grocery-check" && document.querySelector("#tab-home:not(.hidden) .nx-next-mascot img");
    const header = pose === "set-goal" && document.querySelector("#tab-profile:not(.hidden) .nx-screen-head");
    const undo = pose === "grocery-check" && document.querySelector("#store-mode-view:not(.hidden) #store-undo-bar:not(.hidden)");
    let img;
    if (home) {
        img = home;
        img.src = NIKO_POSES[pose];
    } else if (header || undo) {
        img = sceneImage(pose, undo ? 36 : 56, "niko-sprite");
        if (undo) undo.prepend(img);
        else header.append(img);
    } else {
        img = sceneImage(pose, 64, "nx-niko-reaction");
        document.body.append(img);
    }
    const duration = pose === "fresh-start" ? 10000 : pose === "grocery-check" ? 2000 : 3000;
    reaction = { pose, img, home, timer: setTimeout(clearNikoReaction, duration) };
}

function ensureOverlayRoot() {
    if (_rootEl && document.body.contains(_rootEl)) return _rootEl;

    // Скрываем устаревшие плашки, если остались в index.html
    document.getElementById("niko-tour-overlay")?.classList.add("hidden");
    document.getElementById("niko-hint-banner")?.classList.add("hidden");

    const root = document.createElement("div");
    root.id = "nx-niko-root";
    root.className = "nx-niko-root hidden";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "Гид Нико");

    root.innerHTML = `
        <svg class="nx-niko-scrim-svg" width="100%" height="100%" aria-hidden="true">
            <defs>
                <mask id="nx-niko-spotlight-mask">
                    <rect x="0" y="0" width="100%" height="100%" fill="#ffffff"></rect>
                    <rect id="nx-niko-mask-hole" x="-100" y="-100" width="0" height="0" rx="16" ry="16" fill="#000000"></rect>
                </mask>
            </defs>
            <rect class="nx-niko-scrim-fill" x="0" y="0" width="100%" height="100%" mask="url(#nx-niko-spotlight-mask)"></rect>
        </svg>

        <div class="nx-niko-blockers" aria-hidden="true">
            <div class="nx-niko-blocker" data-side="top"></div>
            <div class="nx-niko-blocker" data-side="right"></div>
            <div class="nx-niko-blocker" data-side="bottom"></div>
            <div class="nx-niko-blocker" data-side="left"></div>
            <div class="nx-niko-blocker nx-niko-blocker-center" data-side="center"></div>
        </div>

        <div class="nx-niko-ring hidden" id="nx-niko-ring" aria-hidden="true"></div>

        <!-- РЕЖИМ 1: FULL-SCREEN STAGE -->
        <div class="nx-niko-stage hidden" id="nx-niko-stage">
            <button type="button" class="nx-niko-close-btn" id="nx-niko-stage-close" aria-label="Закрыть">${renderIcon("close", { size: 17 })}</button>
            <div class="nx-niko-stage-body">
                <div class="nx-niko-aura" aria-hidden="true"></div>
                <img class="nx-niko-stage-img niko-breathe" id="nx-niko-stage-img" src="${NIKO_POSES.idle}" alt="Нико" decoding="async">
                <div class="nx-niko-badge" id="nx-niko-stage-badge"></div>
                <h2 class="nx-niko-stage-title" id="nx-niko-stage-title"></h2>
                <p class="nx-niko-stage-text" id="nx-niko-stage-text"></p>
                <div class="nx-niko-dots" id="nx-niko-stage-dots"></div>
            </div>
            <div class="nx-niko-stage-actions">
                <button type="button" class="nx-niko-btn-primary" id="nx-niko-stage-primary"></button>
                <button type="button" class="nx-niko-btn-ghost hidden" id="nx-niko-stage-secondary"></button>
            </div>
        </div>

        <!-- РЕЖИМ 2: SPOTLIGHT COACHMARK -->
        <div class="nx-niko-coach hidden" id="nx-niko-coach">
            <div class="nx-niko-coach-row" id="nx-niko-coach-row">
                <div class="nx-niko-mascot-wrap">
                    <img class="nx-niko-coach-img niko-breathe" id="nx-niko-coach-img" src="${NIKO_POSES.guide}" alt="Нико" decoding="async">
                </div>
                <div class="nx-niko-bubble" id="nx-niko-bubble">
                    <div class="nx-niko-arrow" id="nx-niko-arrow" aria-hidden="true"></div>
                    <div class="nx-niko-bubble-head">
                        <span class="nx-niko-badge" id="nx-niko-coach-badge"></span>
                        <button type="button" class="nx-niko-icon-close" id="nx-niko-coach-close" aria-label="Закрыть">${renderIcon("close", { size: 15 })}</button>
                    </div>
                    <h3 class="nx-niko-coach-title" id="nx-niko-coach-title"></h3>
                    <p class="nx-niko-coach-text" id="nx-niko-coach-text"></p>
                    <div class="nx-niko-coach-foot">
                        <div class="nx-niko-dots" id="nx-niko-coach-dots"></div>
                        <div class="nx-niko-coach-btns">
                            <button type="button" class="nx-niko-btn-back hidden" id="nx-niko-coach-prev" aria-label="Назад">${renderIcon("chevronLeft", { size: 16 })}</button>
                            <button type="button" class="nx-niko-btn-primary nx-niko-btn-sm" id="nx-niko-coach-next"></button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `;

    document.body.appendChild(root);
    _rootEl = root;

    root.querySelector("#nx-niko-stage-close")?.addEventListener("click", handleDismissAction);
    root.querySelector("#nx-niko-coach-close")?.addEventListener("click", handleDismissAction);
    root.querySelector("#nx-niko-stage-secondary")?.addEventListener("click", handleDismissAction);
    root.querySelector("#nx-niko-stage-primary")?.addEventListener("click", handlePrimaryAction);
    root.querySelector("#nx-niko-coach-next")?.addEventListener("click", handlePrimaryAction);
    root.querySelector("#nx-niko-coach-prev")?.addEventListener("click", prevNikoTourStep);

    root.querySelectorAll(".nx-niko-blocker").forEach((el) => {
        el.addEventListener("click", (e) => {
            e.stopPropagation();
            if (_tourStepIdx >= 0) {
                pulseSpotlightRing();
                haptic("light");
            } else {
                handleDismissAction();
            }
        });
    });

    window.addEventListener("resize", scheduleReposition, { passive: true });
    window.addEventListener("scroll", scheduleReposition, { passive: true, capture: true });

    return root;
}

function pulseSpotlightRing() {
    const ring = document.getElementById("nx-niko-ring");
    if (!ring) return;
    ring.classList.remove("is-nudge");
    void ring.offsetWidth;
    ring.classList.add("is-nudge");
}

function bindBackButton() {
    if (_tgBackBound) return;
    const bb = tg?.BackButton;
    if (!bb) return;
    try {
        _tgBackWasVisible = Boolean(bb.isVisible);
        bb.onClick(handleBackButton);
        bb.show();
        _tgBackBound = true;
    } catch (e) {}
}

function unbindBackButton() {
    if (!_tgBackBound) return;
    _tgBackBound = false;
    const bb = tg?.BackButton;
    if (!bb) return;
    try {
        bb.offClick?.(handleBackButton);
        if (!_tgBackWasVisible) bb.hide();
    } catch (e) {}
}

function handleBackButton() {
    if (_tourStepIdx > 0) prevNikoTourStep();
    else handleDismissAction();
}

function detachTargetClick() {
    if (_activeTargetEl && _targetClickHandler) {
        _activeTargetEl.removeEventListener("click", _targetClickHandler, true);
    }
    _targetClickHandler = null;
    _activeTargetEl = null;
}

function findFirstVisibleTarget(selectors) {
    if (!selectors) return null;
    const list = Array.isArray(selectors) ? selectors : [selectors];
    for (const sel of list) {
        try {
            const el = document.querySelector(sel);
            if (!el) continue;
            const r = el.getBoundingClientRect();
            if (r.width > 4 && r.height > 4) return el;
        } catch (e) {}
    }
    return null;
}

function renderDots(container, total, activeIdx) {
    if (!container) return;
    if (!total || total <= 1) {
        container.innerHTML = "";
        container.classList.add("hidden");
        return;
    }
    container.classList.remove("hidden");
    let html = "";
    for (let i = 0; i < total; i++) {
        html += `<span class="nx-niko-dot${i === activeIdx ? " is-active" : ""}"></span>`;
    }
    container.innerHTML = html;
}

function setHoleRect(rect, radius = 16, allowCenterClick = false) {
    const hole = document.getElementById("nx-niko-mask-hole");
    const ring = document.getElementById("nx-niko-ring");
    const root = _rootEl;
    if (!hole || !ring || !root) return;

    const topBlocker = root.querySelector('[data-side="top"]');
    const rightBlocker = root.querySelector('[data-side="right"]');
    const bottomBlocker = root.querySelector('[data-side="bottom"]');
    const leftBlocker = root.querySelector('[data-side="left"]');
    const centerBlocker = root.querySelector('[data-side="center"]');

    if (!rect) {
        hole.setAttribute("x", "-100");
        hole.setAttribute("y", "-100");
        hole.setAttribute("width", "0");
        hole.setAttribute("height", "0");
        ring.classList.add("hidden");

        if (topBlocker) topBlocker.style.cssText = "inset:0;";
        if (rightBlocker) rightBlocker.style.cssText = "display:none;";
        if (bottomBlocker) bottomBlocker.style.cssText = "display:none;";
        if (leftBlocker) leftBlocker.style.cssText = "display:none;";
        if (centerBlocker) centerBlocker.style.cssText = "display:none;";
        return;
    }

    const { x, y, w, h } = rect;
    const rx = Math.min(radius, w / 2, h / 2);

    hole.setAttribute("x", String(x));
    hole.setAttribute("y", String(y));
    hole.setAttribute("width", String(w));
    hole.setAttribute("height", String(h));
    hole.setAttribute("rx", String(rx));
    hole.setAttribute("ry", String(rx));

    ring.classList.remove("hidden");
    ring.style.width = `${w}px`;
    ring.style.height = `${h}px`;
    ring.style.borderRadius = `${rx}px`;
    ring.style.transform = `translate3d(${x}px, ${y}px, 0)`;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (topBlocker) topBlocker.style.cssText = `top:0;left:0;width:${vw}px;height:${Math.max(0, y)}px;`;
    if (bottomBlocker) {
        const bTop = y + h;
        bottomBlocker.style.cssText = `top:${bTop}px;left:0;width:${vw}px;height:${Math.max(0, vh - bTop)}px;`;
    }
    if (leftBlocker) leftBlocker.style.cssText = `top:${y}px;left:0;width:${Math.max(0, x)}px;height:${h}px;`;
    if (rightBlocker) {
        const rLeft = x + w;
        rightBlocker.style.cssText = `top:${y}px;left:${rLeft}px;width:${Math.max(0, vw - rLeft)}px;height:${h}px;`;
    }
    if (centerBlocker) {
        centerBlocker.style.cssText = allowCenterClick
            ? "display:none;"
            : `top:${y}px;left:${x}px;width:${w}px;height:${h}px;`;
    }
}

function positionSpotlightUI() {
    if (_mode !== "spotlight" || !_activeStepConfig) return;

    const coach = document.getElementById("nx-niko-coach");
    const coachRow = document.getElementById("nx-niko-coach-row");
    const coachImg = document.getElementById("nx-niko-coach-img");
    const arrow = document.getElementById("nx-niko-arrow");
    const bubble = document.getElementById("nx-niko-bubble");
    if (!coach || !coachRow || !coachImg || !bubble) return;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const target = _activeTargetEl;

    if (!target) {
        setHoleRect(null);
        coach.classList.add("is-centered");
        coach.classList.remove("is-above", "is-below");
        coach.style.top = "";
        coach.style.bottom = "";
        coachRow.classList.remove("is-mirrored");
        coachImg.classList.remove("is-flipped");
        arrow?.classList.add("hidden");
        return;
    }

    coach.classList.remove("is-centered");
    const raw = target.getBoundingClientRect();
    const pad = Number(_activeStepConfig.padding ?? 8);
    const computedRadius = parseFloat(window.getComputedStyle(target).borderRadius) || 16;
    const holeRect = {
        x: Math.max(4, raw.left - pad),
        y: Math.max(4, raw.top - pad),
        w: Math.min(vw - 8, raw.width + pad * 2),
        h: Math.min(vh - 8, raw.height + pad * 2)
    };

    const allowClick = _activeStepConfig.interaction === "tap-target";
    setHoleRect(holeRect, computedRadius + 4, allowClick);

    const spaceAbove = holeRect.y;
    const spaceBelow = vh - (holeRect.y + holeRect.h);
    const placeAbove = spaceAbove > spaceBelow && spaceAbove > 180;

    coach.classList.toggle("is-above", placeAbove);
    coach.classList.toggle("is-below", !placeAbove);

    const gap = 14;
    if (placeAbove) {
        coach.style.top = "auto";
        coach.style.bottom = `${Math.max(16, vh - holeRect.y + gap)}px`;
    } else {
        coach.style.bottom = "auto";
        const coachHeight = coach.offsetHeight || 190;
        const idealTop = holeRect.y + holeRect.h + gap;
        const maxTop = Math.max(16, vh - coachHeight - 16);
        coach.style.top = `${Math.min(idealTop, maxTop)}px`;
    }

    // В guide.webp указка направлена вправо-вверх:
    // если цель слева -> зеркалим ряд и спрайт, чтобы указка смотрела прямо на неё
    const targetCenterX = holeRect.x + holeRect.w / 2;
    const mirror = targetCenterX < vw * 0.42;
    coachRow.classList.toggle("is-mirrored", mirror);

    const canFlipPose = _activeStepConfig.pose === "guide" || _activeStepConfig.pose === "advice";
    coachImg.classList.toggle("is-flipped", mirror && canFlipPose);

    if (arrow) {
        arrow.classList.remove("hidden");
        const bRect = bubble.getBoundingClientRect();
        const relX = Math.max(20, Math.min(bRect.width - 20, targetCenterX - bRect.left));
        arrow.style.left = `${relX}px`;
    }
}

function scheduleReposition() {
    if (_mode !== "spotlight") return;
    clearTimeout(_resizeTimer);
    cancelAnimationFrame(_rafMeasureId);
    _rafMeasureId = requestAnimationFrame(() => positionSpotlightUI());
    _resizeTimer = setTimeout(() => positionSpotlightUI(), 120);
}

/* =========================================================================
   РЕНДЕР РЕЖИМОВ (STAGE / SPOTLIGHT)
   ========================================================================= */
function openStageView(config, dotsMeta = null) {
    clearNikoReaction();
    const root = ensureOverlayRoot();
    detachTargetClick();
    _mode = "stage";
    _activeStepConfig = config;

    setHoleRect(null);
    root.classList.remove("hidden", "mode-spotlight");
    root.classList.add("mode-stage");

    document.getElementById("nx-niko-coach")?.classList.add("hidden");
    document.getElementById("nx-niko-stage")?.classList.remove("hidden");

    const img = document.getElementById("nx-niko-stage-img");
    if (img) {
        img.src = NIKO_POSES[config.pose] || NIKO_POSES.idle;
        img.classList.remove("is-pop");
        void img.offsetWidth;
        img.classList.add("is-pop");
    }

    const badge = document.getElementById("nx-niko-stage-badge");
    if (badge) {
        badge.innerText = config.badge || "";
        badge.classList.toggle("hidden", !config.badge);
    }
    const title = document.getElementById("nx-niko-stage-title");
    if (title) title.innerText = config.title || "";
    const text = document.getElementById("nx-niko-stage-text");
    if (text) text.innerText = config.text || "";

    const primaryBtn = document.getElementById("nx-niko-stage-primary");
    if (primaryBtn) primaryBtn.innerText = config.nextLabel || config.ctaLabel || "Понятно";

    const secondaryBtn = document.getElementById("nx-niko-stage-secondary");
    if (secondaryBtn) {
        if (config.skipLabel) {
            secondaryBtn.innerText = config.skipLabel;
            secondaryBtn.classList.remove("hidden");
        } else {
            secondaryBtn.classList.add("hidden");
        }
    }

    renderDots(
        document.getElementById("nx-niko-stage-dots"),
        dotsMeta?.total || 0,
        dotsMeta?.index || 0
    );

    bindBackButton();
}

function openSpotlightView(config, dotsMeta = null) {
    clearNikoReaction();
    const root = ensureOverlayRoot();
    detachTargetClick();
    _mode = "spotlight";
    _activeStepConfig = config;

    root.classList.remove("hidden", "mode-stage");
    root.classList.add("mode-spotlight");

    document.getElementById("nx-niko-stage")?.classList.add("hidden");
    document.getElementById("nx-niko-coach")?.classList.remove("hidden");

    const img = document.getElementById("nx-niko-coach-img");
    if (img) {
        img.src = NIKO_POSES[config.pose] || NIKO_POSES.guide;
        img.classList.remove("is-pop");
        void img.offsetWidth;
        img.classList.add("is-pop");
    }

    const badge = document.getElementById("nx-niko-coach-badge");
    if (badge) badge.innerText = config.badge || "Нико";
    const title = document.getElementById("nx-niko-coach-title");
    if (title) title.innerText = config.title || "";
    const text = document.getElementById("nx-niko-coach-text");
    if (text) text.innerText = config.text || "";

    const nextBtn = document.getElementById("nx-niko-coach-next");
    if (nextBtn) nextBtn.innerText = config.nextLabel || config.ctaLabel || "Дальше";

    const prevBtn = document.getElementById("nx-niko-coach-prev");
    if (prevBtn) prevBtn.classList.toggle("hidden", !(dotsMeta && dotsMeta.index > 0));

    renderDots(
        document.getElementById("nx-niko-coach-dots"),
        dotsMeta?.total || 0,
        dotsMeta?.index || 0
    );

    bindBackButton();

    const mountTarget = () => {
        const target = findFirstVisibleTarget(config.selectors);
        _activeTargetEl = target;

        if (target) {
            try { target.scrollIntoView({ behavior: "smooth", block: "center" }); } catch (e) {}

            if (config.interaction === "tap-target") {
                _targetClickHandler = () => {
                    setTimeout(() => {
                        if (_tourStepIdx >= 0) {
                            if (_tourStepIdx + 1 >= ONBOARDING_TOUR_STEPS.length) {
                                finishNikoTour(false);
                            } else {
                                _tourStepIdx++;
                                renderCurrentTourStep();
                            }
                            hapticSelect();
                        } else {
                            dismissNiko();
                        }
                    }, 30);
                };
                target.addEventListener("click", _targetClickHandler, true);
            }
        }

        requestAnimationFrame(() => {
            positionSpotlightUI();
            setTimeout(() => positionSpotlightUI(), 220);
        });
    };

    if (config.tab && typeof mHooks.onSwitchTab === "function") {
        mHooks.onSwitchTab(config.tab);
        setTimeout(mountTarget, 120);
    } else {
        mountTarget();
    }
}

function handlePrimaryAction() {
    if (_tourStepIdx >= 0) {
        nextNikoTourStep();
        return;
    }
    const onConfirm = _activeStepConfig?.onConfirm;
    dismissNiko();
    if (typeof onConfirm === "function") onConfirm();
}

function handleDismissAction() {
    if (_tourStepIdx >= 0) skipNikoTour();
    else dismissNiko();
}

/* =========================================================================
   ПУБЛИЧНЫЙ API: ТУР НОВИЧКОВ
   ========================================================================= */
export function startNikoOnboardingTour(force = false, goalConfirmed = false) {
    const ms = ensureMascotState();
    if (!force && (store.localSaveFailed || ms.muted || ms.seenTours.home_tour)) return false;

    clearTimeout(_hintDelayTimer);
    preloadNikoPoses(["idle", "guide", "support"]);
    _activeHintKey = null;
    _tourStepIdx = 0;
    renderCurrentTourStep(goalConfirmed);
    haptic("light");
    return true;
}

function renderCurrentTourStep(goalConfirmed = false) {
    const step = ONBOARDING_TOUR_STEPS[_tourStepIdx];
    if (!step) {
        finishNikoTour(false);
        return;
    }

    const nextStep = ONBOARDING_TOUR_STEPS[_tourStepIdx + 1];
    if (nextStep?.pose) preloadNikoPoses([nextStep.pose]);

    const dotsMeta = { total: ONBOARDING_TOUR_STEPS.length, index: _tourStepIdx };
    if (step.mode === "stage") openStageView(goalConfirmed ? { ...step, pose: "set-goal" } : step, dotsMeta);
    else openSpotlightView(step, dotsMeta);
}

export function nextNikoTourStep() {
    if (_tourStepIdx < 0) return;
    const step = ONBOARDING_TOUR_STEPS[_tourStepIdx];
    const goNut = Boolean(step?.goToNutrition);
    _tourStepIdx++;
    if (_tourStepIdx >= ONBOARDING_TOUR_STEPS.length) {
        finishNikoTour(goNut);
        return;
    }
    renderCurrentTourStep();
    hapticSelect();
}

export function prevNikoTourStep() {
    if (_tourStepIdx <= 0) return;
    _tourStepIdx--;
    renderCurrentTourStep();
    hapticSelect();
}

export function skipNikoTour() {
    finishNikoTour(false);
}

function finishNikoTour(openNutrition = false) {
    _tourStepIdx = -1;
    closeOverlay();

    const ms = ensureMascotState();
    ms.seenTours.home_tour = true;
    saveState();

    if (openNutrition) {
        mHooks.onSwitchTab?.("nutrition");
    }
    haptic("light");
}

/* =========================================================================
   ПУБЛИЧНЫЙ API: КОНТЕКСТНЫЕ SPOTLIGHT-ПОДСКАЗКИ И FULL-SCREEN МОМЕНТЫ
   ========================================================================= */
export function maybeShowNikoHint(screenKey) {
    const ms = ensureMascotState();
    if (document.getElementById("nx-meal-editor")?.open) return false;
    if (ms.muted || _mode !== null || _tourStepIdx >= 0) return false;
    if (_autoShownThisSession >= 1) return false;

    const hint = CONTEXT_HINTS[screenKey];
    if (!hint || ms.seenTours[`hint_${screenKey}`]) return false;

    clearTimeout(_hintDelayTimer);
    preloadNikoPoses([hint.pose]);

    // Небольшая задержка после switchTab, чтобы DOM успел отрисоваться для точного getBoundingClientRect
    _hintDelayTimer = setTimeout(() => {
        if (_mode !== null || _tourStepIdx >= 0 || document.getElementById("nx-meal-editor")?.open) return;
        _autoShownThisSession++;
        _activeHintKey = screenKey;
        openSpotlightView(hint);
        haptic("light");
    }, 180);
    return true;
}

export function showNikoSpotlight(config) {
    if (!config) return false;
    clearTimeout(_hintDelayTimer);
    _tourStepIdx = -1;
    _activeHintKey = config.key || null;
    if (config.pose) preloadNikoPoses([config.pose]);
    openSpotlightView(config);
    haptic("light");
    return true;
}

export function showNikoMoment(momentKey, overrides = {}) {
    const ms = ensureMascotState();
    if (!overrides.force && (ms.muted || _mode !== null)) return false;

    // Не спамим празднованием дня повторно в тот же календарный день
    if (momentKey === "day_done" && !overrides.force) {
        const today = getTodayStr();
        if (ms.lastCelebratedDay === today) return false;
        ms.lastCelebratedDay = today;
        saveState();
    }

    const base = NIKO_MOMENTS[momentKey] || {};
    const config = { ...base, ...overrides };
    if (!config.title && !config.text) return false;

    clearTimeout(_hintDelayTimer);
    _tourStepIdx = -1;
    _activeHintKey = momentKey || null;
    if (config.pose) preloadNikoPoses([config.pose]);
    openStageView(config);
    if (config.pose === "celebrate") NutriXPerf.notify("success");
    else haptic("light");
    return true;
}

export function checkNikoReturnGreeting() {
    const ms = ensureMascotState();
    const today = getTodayStr();
    const prev = ms.lastVisitDate;
    if (prev === today) return false;
    ms.lastVisitDate = today;
    saveState();

    if (!prev || ms.muted) return false;
    const daysAway = Math.floor((new Date(today) - new Date(prev)) / 86400000);
    if (daysAway >= 3 && document.querySelector("#tab-home:not(.hidden) .nx-next-mascot img")) {
        _autoShownThisSession++;
        showNikoReaction("fresh-start");
        return true;
    }
    return false;
}

function closeOverlay() {
    clearTimeout(_hintDelayTimer);
    detachTargetClick();
    cancelAnimationFrame(_rafMeasureId);
    clearTimeout(_resizeTimer);
    unbindBackButton();

    _mode = null;
    _activeStepConfig = null;

    if (_rootEl) {
        _rootEl.classList.add("hidden");
        _rootEl.classList.remove("mode-stage", "mode-spotlight");
    }
    document.getElementById("nx-niko-stage")?.classList.add("hidden");
    document.getElementById("nx-niko-coach")?.classList.add("hidden");
    document.getElementById("nx-niko-ring")?.classList.add("hidden");
}

export function dismissNiko() {
    if (_activeHintKey && CONTEXT_HINTS[_activeHintKey]) {
        const ms = ensureMascotState();
        ms.seenTours[`hint_${_activeHintKey}`] = true;
        saveState();
    }
    _activeHintKey = null;
    closeOverlay();
    hapticSelect();
}

export function dismissNikoHint() {
    dismissNiko();
}

export function toggleNikoMuted() {
    const ms = ensureMascotState();
    ms.muted = !ms.muted;
    if (ms.muted) {
        clearNikoReaction();
        clearTimeout(_hintDelayTimer);
        updateRecipeNiko(false);
        updateHomeNiko(false);
    }
    saveState();
    hapticSelect();
    return ms.muted;
}

export function replayNikoTourFromProfile() {
    const ms = ensureMascotState();
    ms.muted = false;
    ms.seenTours = {};
    _autoShownThisSession = 0;
    saveState();
    mHooks.onSwitchTab?.("home");
    setTimeout(() => startNikoOnboardingTour(true), 240);
}
