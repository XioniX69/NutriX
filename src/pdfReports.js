// Canvas and PDF encoding are loaded on demand after a PRO export is requested.
import { getDateStrForWeekDay, getTodayStr, GOALS_V4 } from "./math.js";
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

export function renderGroceryListPdf(list, budget, formatGroceryRub, period) {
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

    const dateLabel = period || new Date().toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" });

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
        ctx.fillText(`${dateLabel}  ·  ${list.length} поз.  ·  К покупке ${formatGroceryRub(budget.estimatedRub, budget.approximateCount)}`, 72, 122, W - 144);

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

    return buildPdfFromJpegPages(pages);
}

export function renderProgressPdf(user, targets, hist, weightHistory, tree) {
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

    const today = getTodayStr(), start = getDateStrForWeekDay(-29, today);
    const weights = (Array.isArray(weightHistory) ? weightHistory : [])
        .filter(w => Number(w?.weight) > 20 && w.date >= start && w.date <= today);

    const goal = GOALS_V4.find(g => g.val === user.goal)?.title
        || ({ lose: "Похудение", gain: "Набор массы" })[user.goal] || "Не указана";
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
    ctx.fillText(`${dateLabel}  ·  Цель: ${goal}  ·  Дней с записями: ${activeDays} из 30`, 72, 128, W - 144);

    // KPI-блоки
    const kpis = [
        { label: "БАЗОВАЯ ЦЕЛЬ НА ДЕНЬ", val: `${Math.round(targets.dailyKcal)} ккал`, sub: `Б ${Math.round(targets.protein)} · Ж ${Math.round(targets.fat)} · У ${Math.round(targets.carbs)} г` },
        { label: "В СРЕДНЕМ ПО ЗАПИСЯМ", val: activeDays ? `${avgKcal} ккал` : "Нет данных", sub: activeDays ? `Б ${avgP} · Ж ${avgF} · У ${avgC} г` : "Отмечай приёмы пищи" },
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
    ctx.fillText("Вес за 30 дней, кг", 72, y);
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
        ctx.fillText("Для графика нужны минимум 2 замера веса за последние 30 дней.", chartX + 36, chartY + 160);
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
    ctx.fillText("Сформировано в NutriX PRO", 72, H - 56);

    const jpgUrl = canvas.toDataURL("image/jpeg", 0.9);
    return buildPdfFromJpegPages([{ bytes: dataUrlToUint8Array(jpgUrl), width: W, height: H }]);
}
