import { getStreakTreeState, store } from "./storage.js";
import { NIKO_POSES } from "./mascot.js";

export function pluralDaysRu(n) {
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
