/* =========================================================================
   NUTRIX v15.3 — src/scanner.js
   Zero-Friction ввод еды:
   1) Реальный сканер 1D штрих-кодов (EAN-13 / EAN-8 / UPC / Code-128) через
      живую камеру getUserMedia + встроенный BarcodeDetector API,
      с авто-фолбэком на ручной ввод цифр или «Фото этикетки» (для iOS/десктопа).
   2) Фото еды / этикетки: сжатие на клиенте до 512px JPEG ->
      Worker POST /ai/photo -> редактируемая карточка -> добавление в дневник.
   ========================================================================= */

import { renderIcon } from "./icons.js";
import { escapeHtml, getTodayDayIndex } from "./math.js";
import {
    appState,
    store,
    haptic,
    hapticSelect,
    lookupOpenFoodFactsByBarcode,
    scaleLabelNutrition,
    analyzeFoodPhotoWithAI
} from "./storage.js";
import { NIKO_POSES } from "./mascot.js";

let _hooks = {
    reviewIntake: () => {},
    onShowToast: () => {}
};

export function registerScannerHooks(hooks = {}) {
    _hooks = { ..._hooks, ...hooks };
}

let _mode = "barcode"; // "barcode" | "photo"
let _barcodeResult = null;
let _barcodeWeight = 100;
let _photoDataUrl = "";
let _photoResult = null;
let _isLoading = false;
let _errorMsg = "";
let _requestId = 0;
let _cameraId = 0;

// Состояние живой камеры для 1D штрих-кодов
let _camStream = null;
let _scanRafId = 0;
let _camActive = false;
let _camStatus = "";

function supportsNativeBarcodeDetector() {
    return typeof window !== "undefined" && typeof window.BarcodeDetector === "function";
}

function stopLiveBarcodeCamera() {
    ++_cameraId;
    _camActive = false;
    if (_scanRafId) {
        cancelAnimationFrame(_scanRafId);
        _scanRafId = 0;
    }
    if (_camStream) {
        try {
            _camStream.getTracks().forEach(t => t.stop());
        } catch (e) {}
        _camStream = null;
    }
}

function ensureScannerModal() {
    let el = document.getElementById("nx-scanner-modal");
    if (el) return el;
    el = document.createElement("div");
    el.id = "nx-scanner-modal";
    el.className = "nx-scanner-modal hidden";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    document.body.appendChild(el);
    return el;
}

export function closeFoodScanner() {
    ++_requestId;
    stopLiveBarcodeCamera();
    _isLoading = false;
    _barcodeResult = null;
    _photoDataUrl = "";
    _photoResult = null;
    const el = document.getElementById("nx-scanner-modal");
    if (!el) return;
    el.classList.remove("is-visible");
    clearTimeout(el.hideTimer);
    el.hideTimer = setTimeout(() => el.classList.add("hidden"), 200);
}

/* -------------------------------------------------------------------------
   1. СКАНЕР 1D ШТРИХ-КОДОВ (EAN-13 / EAN-8 / UPC)
   ------------------------------------------------------------------------- */
export function openBarcodeScanner() {
    ++_requestId;
    stopLiveBarcodeCamera();
    _mode = "barcode";
    _barcodeResult = null;
    _barcodeWeight = 100;
    _errorMsg = "";
    _camStatus = "";
    _isLoading = false;
    hapticSelect();

    const modal = ensureScannerModal();
    renderScannerModal();
    clearTimeout(modal.hideTimer);
    modal.classList.remove("hidden");
    requestAnimationFrame(() => modal.classList.add("is-visible"));

    // На устройствах с BarcodeDetector сразу запускаем живой сканер 1D штрих-кодов
    if (supportsNativeBarcodeDetector() && navigator.mediaDevices?.getUserMedia) {
        startLiveBarcodeCamera();
    }
}

export async function startLiveBarcodeCamera() {
    stopLiveBarcodeCamera();
    const cameraId = _cameraId;
    _errorMsg = "";

    if (!navigator.mediaDevices?.getUserMedia) {
        _camStatus = "Камера недоступна в этом браузере — введи цифры под штрих-кодом или сфотографируй этикетку.";
        renderScannerModal();
        return;
    }
    if (!supportsNativeBarcodeDetector()) {
        _camStatus = "Этот браузер (например, iOS WebView) не поддерживает живое сканирование 1D штрих-кодов. Введи цифры ниже или нажми «Фото еды» и сфотографируй этикетку.";
        renderScannerModal();
        return;
    }

    try {
        _camStatus = "Запускаю камеру...";
        _camActive = true;
        renderScannerModal();

        const stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
            audio: false
        });

        if (cameraId !== _cameraId) {
            stream.getTracks().forEach(track => track.stop());
            return;
        }
        _camStream = stream;
        const video = document.getElementById("nx-barcode-video");
        if (!video) {
            stopLiveBarcodeCamera();
            return;
        }
        video.srcObject = _camStream;
        await video.play();
        if (cameraId !== _cameraId) return;
        _camStatus = "Наведи камеру на штрих-код упаковки";
        const statusEl = document.getElementById("nx-barcode-status");
        if (statusEl) statusEl.textContent = _camStatus;

        const detector = new window.BarcodeDetector({
            formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39"]
        });

        let lastCheck = 0;
        const scanLoop = async (ts) => {
            if (cameraId !== _cameraId || !_camActive || !_camStream) return;
            if (ts - lastCheck >= 220 && video.readyState >= 2) {
                lastCheck = ts;
                try {
                    const codes = await detector.detect(video);
                    if (cameraId !== _cameraId) return;
                    if (codes && codes.length) {
                        const digits = String(codes[0].rawValue || "").replace(/[^0-9]/g, "");
                        if (digits.length >= 6 && digits.length <= 14) {
                            haptic("medium");
                            stopLiveBarcodeCamera();
                            runBarcodeLookup(digits);
                            return;
                        }
                    }
                } catch (e) {}
            }
            if (cameraId === _cameraId) _scanRafId = requestAnimationFrame(scanLoop);
        };
        _scanRafId = requestAnimationFrame(scanLoop);
    } catch (e) {
        if (cameraId !== _cameraId) return;
        stopLiveBarcodeCamera();
        _camStatus = "Нет доступа к камере. Введи цифры штрих-кода вручную или сделай фото этикетки.";
        renderScannerModal();
    }
}

export async function runBarcodeLookup(explicitCode = "") {
    stopLiveBarcodeCamera();
    const requestId = ++_requestId;
    _isLoading = false;
    _barcodeResult = null;
    const input = document.getElementById("nx-barcode-input");
    const code = String(explicitCode || input?.value || "").replace(/[^0-9]/g, "");
    if (code.length < 6 || code.length > 14) {
        _errorMsg = "Введи корректный штрих-код (от 6 до 14 цифр).";
        renderScannerModal();
        return;
    }
    _isLoading = true;
    _errorMsg = "";
    _barcodeResult = null;
    renderScannerModal();

    const res = await lookupOpenFoodFactsByBarcode(code, _barcodeWeight);
    if (requestId !== _requestId) return;
    _isLoading = false;
    if (!res) {
        _errorMsg = `Штрих-код ${code} не найден или данные КБЖУ неполные. Нажми «Фото еды» и просто сфотографируй таблицу КБЖУ на этикетке.`;
    } else {
        _barcodeResult = res.per100 ? { ...res, grams: _barcodeWeight, ...scaleLabelNutrition(res.per100, _barcodeWeight) } : res;
        haptic("light");
    }
    renderScannerModal();
}

export function setBarcodeWeight(g) {
    _barcodeWeight = Math.max(10, Math.min(2000, Number(g) || 100));
    if (_barcodeResult?.per100) {
        const m = scaleLabelNutrition(_barcodeResult.per100, _barcodeWeight);
        _barcodeResult = { ..._barcodeResult, grams: _barcodeWeight, ...m };
    }
    hapticSelect();
    renderScannerModal();
}

/* -------------------------------------------------------------------------
   2. ФОТО ЕДЫ / ЭТИКЕТКИ
   ------------------------------------------------------------------------- */
export function openPhotoFoodScanner() {
    ++_requestId;
    stopLiveBarcodeCamera();
    _mode = "photo";
    _photoDataUrl = "";
    _photoResult = null;
    _errorMsg = "";
    _isLoading = false;
    hapticSelect();

    const modal = ensureScannerModal();
    renderScannerModal();
    clearTimeout(modal.hideTimer);
    modal.classList.remove("hidden");
    requestAnimationFrame(() => modal.classList.add("is-visible"));
}

function validatedPhotoEstimate(result) {
    const fields = ["grams", "kcal", "protein", "fat", "carbs"];
    if (!result) return null;
    const values = fields.map(key => {
        const value = result[key];
        return typeof value === "number" || (typeof value === "string" && value.trim()) ? Number(value) : NaN;
    });
    const [grams, kcal, protein, fat, carbs] = values;
    if (values.some(value => !Number.isFinite(value) || value < 0) ||
        grams <= 0 || grams > 10000 || kcal > grams * 9 || protein + fat + carbs > grams * 1.05 || (kcal === 0 && protein + fat + carbs > 0)) return null;
    return { ...result, grams, kcal, protein, fat, carbs };
}

function compressImageFileToJpeg(file, maxSide = 512, quality = 0.78) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error("Ошибка чтения файла"));
        reader.onload = () => {
            const img = new Image();
            img.onerror = () => reject(new Error("Неподдерживаемый формат изображения"));
            img.onload = () => {
                let w = img.naturalWidth || img.width;
                let h = img.naturalHeight || img.height;
                if (w > maxSide || h > maxSide) {
                    const scale = maxSide / Math.max(w, h);
                    w = Math.round(w * scale);
                    h = Math.round(h * scale);
                }
                try {
                    const canvas = document.createElement("canvas");
                    canvas.width = Math.max(1, w);
                    canvas.height = Math.max(1, h);
                    const ctx = canvas.getContext("2d");
                    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                    resolve(canvas.toDataURL("image/jpeg", quality));
                } catch (error) { reject(error); }
            };
            img.src = reader.result;
        };
        reader.readAsDataURL(file);
    });
}

export async function handlePhotoFoodFileChange(inputEl) {
    const file = inputEl?.files?.[0];
    if (!file) return;
    const requestId = ++_requestId;
    _errorMsg = "";
    _photoDataUrl = "";
    _photoResult = null;
    _isLoading = true;
    renderScannerModal();
    try {
        const image = await compressImageFileToJpeg(file, 512, 0.78);
        if (requestId !== _requestId) return;
        _photoDataUrl = image;
        _isLoading = false;
        hapticSelect();
        renderScannerModal();
    } catch (e) {
        if (requestId !== _requestId) return;
        _isLoading = false;
        _errorMsg = e.message || "Не удалось обработать фото.";
        renderScannerModal();
    }
}

export async function runPhotoFoodAnalysis() {
    if (!_photoDataUrl) {
        _errorMsg = "Сначала сделай фото или выбери картинку из галереи.";
        renderScannerModal();
        return;
    }
    if (!document.getElementById("nx-photo-ai-confirm")?.checked) {
        _errorMsg = "Подтверди отправку фото для анализа.";
        renderScannerModal();
        return;
    }
    const hint = document.getElementById("nx-photo-hint")?.value || "";
    const requestId = ++_requestId;
    _photoResult = null;
    _isLoading = true;
    _errorMsg = "";
    renderScannerModal();

    const res = await analyzeFoodPhotoWithAI(_photoDataUrl, hint);
    if (requestId !== _requestId) return;
    _isLoading = false;
    if (res?.error) {
        if (res.code === "pro_required" && typeof window.openProModal === "function") {
            closeFoodScanner();
            window.openProModal(res.error);
            return;
        }
        _errorMsg = res.error;
    } else {
        _photoResult = validatedPhotoEstimate(res);
        if (!_photoResult) _errorMsg = "Не удалось получить согласованные КБЖУ по фото. Проверьте этикетку или введите данные вручную.";
        else haptic("medium");
    }
    renderScannerModal();
}

/* -------------------------------------------------------------------------
   3. ДОБАВЛЕНИЕ В ДНЕВНИК
   ------------------------------------------------------------------------- */
export function commitScannedMealToDiary() {
    let title = "";
    let kcal = 0;
    let protein = 0;
    let fat = 0;
    let carbs = 0;
    let grams = 100;

    if (_mode === "barcode" && _barcodeResult) {
        title = _barcodeResult.brand
            ? `${_barcodeResult.title} (${_barcodeResult.brand})`
            : _barcodeResult.title;
        kcal = Math.round(_barcodeResult.kcal);
        protein = Math.round(_barcodeResult.protein);
        fat = Math.round(_barcodeResult.fat);
        carbs = Math.round(_barcodeResult.carbs);
        grams = Math.round(_barcodeResult.grams || _barcodeWeight);
    } else if (_mode === "photo" && _photoResult) {
        title = (document.getElementById("nx-ph-title")?.value || _photoResult.title || "Блюдо по фото").trim();
        const values = ["nx-ph-g", "nx-ph-kcal", "nx-ph-p", "nx-ph-f", "nx-ph-c"].map(id => document.getElementById(id)?.value.trim() || "");
        if (values.some(v => !v || !Number.isFinite(Number(v)) || Number(v) < 0)) { _hooks.onShowToast("Укажите вес и все значения КБЖУ, включая нули"); return; }
        [grams, kcal, protein, fat, carbs] = values.map(Number);
        if (grams <= 0 || grams > 10000 || kcal > grams * 9 || protein + fat + carbs > grams * 1.05 || (kcal === 0 && protein + fat + carbs > 0)) { _hooks.onShowToast("Проверьте вес порции и значения КБЖУ"); return; }
    } else {
        return;
    }

    const dayIdx = Number.isInteger(store.selectedDayIndex) ? store.selectedDayIndex : getTodayDayIndex();
    const dayObj = Array.isArray(appState.weekPlan) ? appState.weekPlan[dayIdx] : null;
    if (!dayObj) {
        _hooks.onShowToast("Сначала сформируй план питания");
        return;
    }
    if (!Array.isArray(dayObj.meals)) dayObj.meals = [];

    return _hooks.reviewIntake({
        dayIndex:dayIdx,title,grams,kcal,protein,fat,carbs,
        nutritionProvenance: _mode === "barcode" ? {kind:"openfoodfacts", barcode:_barcodeResult.barcode} : {kind:"ai_photo"}
    },closeFoodScanner);
}

/* -------------------------------------------------------------------------
   РЕНДЕР МОДАЛЬНОЙ ШТОРКИ
   ------------------------------------------------------------------------- */
function renderScannerModal() {
    const modal = ensureScannerModal();
    const isBarcode = _mode === "barcode";
    const hasNative = supportsNativeBarcodeDetector();

    let body = "";
    if (isBarcode) {
        body = `
            ${_camActive ? `
                <div class="nx-barcode-cam-wrap">
                    <video id="nx-barcode-video" class="nx-barcode-video" autoplay playsinline muted></video>
                    <div class="nx-barcode-reticle"></div>
                    <div id="nx-barcode-status" class="nx-barcode-cam-status">${escapeHtml(_camStatus || "Наведи на штрих-код")}</div>
                </div>
            ` : `
                <div class="nx-barcode-actions">
                    ${hasNative ? `
                        <button type="button" class="nx-v15-pill nx-v15-pill--wide" onclick="startLiveBarcodeCamera()">
                            ${renderIcon("barcode", 16)}<span>Сканировать камерой</span>
                        </button>
                    ` : `
                        <button type="button" class="nx-v15-pill nx-v15-pill--wide" onclick="openPhotoFoodScanner()">
                            ${renderIcon("camera", 16)}<span>Сфоткать этикетку</span>
                        </button>
                    `}
                </div>
                ${_camStatus ? `<div class="nx-smart-sub" style="margin-top:8px;">${escapeHtml(_camStatus)}</div>` : ""}
            `}

            <div class="nx-scan-input-row" style="margin-top:10px;">
                <input id="nx-barcode-input" type="text" inputmode="numeric" placeholder="Цифры под штрих-кодом (460...)" value="${escapeHtml(_barcodeResult?.barcode || "")}" onkeydown="if(event.key==='Enter') runBarcodeLookup()">
                <button type="button" class="nx-scan-btn-sm" onclick="runBarcodeLookup()" ${_isLoading ? "disabled" : ""}>Найти</button>
            </div>
            ${_isLoading ? `<div class="nx-scan-loading"><img src="${NIKO_POSES.thinking}" width="56" height="56" alt="Нико"><span>Ищу продукт в базе...</span></div>` : ""}
            ${_errorMsg ? `<div class="nx-scan-error">${escapeHtml(_errorMsg)}</div>` : ""}
            ${_barcodeResult ? `
                <div class="nx-scan-card">
                    <div class="nx-scan-card-title">${escapeHtml(_barcodeResult.title)}</div>
                    <div class="nx-scan-card-sub">Источник: <a href="https://world.openfoodfacts.org/product/${_barcodeResult.barcode}" target="_blank" rel="noopener noreferrer">Open Food Facts</a>, <a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noopener noreferrer">ODbL</a>. Данные могут быть неполными или устаревшими — сверьте с упаковкой.</div>
                    ${_barcodeResult.brand ? `<div class="nx-scan-card-sub">${escapeHtml(_barcodeResult.brand)} · ${_barcodeResult.per100.kcal} ккал / 100 г</div>` : ""}
                    <div class="nx-scan-weights">
                        ${[50, 100, 150, 200, 250].map(w => `
                            <button type="button" class="nx-scan-w-chip ${_barcodeWeight === w ? "is-active" : ""}" onclick="setBarcodeWeight(${w})">${w} г</button>
                        `).join("")}
                    </div>
                    <div class="nx-scan-macros">
                        <div><span>Ккал</span><strong>${_barcodeResult.kcal}</strong></div>
                        <div><span>Белки</span><strong>${_barcodeResult.protein} г</strong></div>
                        <div><span>Жиры</span><strong>${_barcodeResult.fat} г</strong></div>
                        <div><span>Углев</span><strong>${_barcodeResult.carbs} г</strong></div>
                    </div>
                    <button type="button" class="nx-scan-submit" onclick="commitScannedMealToDiary()">
                        ${renderIcon("plus", 18)}<span>Проверить запись (${_barcodeWeight} г)</span>
                    </button>
                </div>
            ` : ""}
        `;
    } else {
        body = `
            <label class="nx-photo-drop">
                <input type="file" accept="image/*" capture="environment" onchange="handlePhotoFoodFileChange(this)" hidden>
                ${_photoDataUrl
                    ? `<img class="nx-photo-preview" src="${_photoDataUrl}" alt="Фото еды">`
                    : `<div class="nx-photo-placeholder">${renderIcon("camera", 32)}<strong>Сфотографировать тарелку или этикетку</strong><span>Нажми, чтобы открыть камеру или галерею</span></div>`
                }
            </label>
            ${_photoDataUrl && !_photoResult ? `
                <p class="nx-smart-copy">Фото и описание отправляются внешнему AI-сервису. Не отправляй лица, документы, контакты или сведения о здоровье. Оценка приблизительная.</p>
                <label class="nx-consent-row"><input type="checkbox" id="nx-photo-ai-confirm"><span>Согласен отправить это фото для анализа</span></label>
                <input id="nx-photo-hint" class="nx-scan-hint-input" type="text" placeholder="Уточнение (необязательно): например, без соуса, 250 г">
                <button type="button" class="nx-scan-submit" onclick="runPhotoFoodAnalysis()" ${_isLoading ? "disabled" : ""}>
                    ${renderIcon("sparkles", 18)}<span>${_isLoading ? "Нико анализирует фото..." : "Распознать калории"}</span>
                </button>
            ` : ""}
            ${_isLoading ? `<div class="nx-scan-loading"><img src="${NIKO_POSES.thinking}" width="56" height="56" alt="Нико"><span>Оцениваю состав и размер порции...</span></div>` : ""}
            ${_errorMsg ? `<div class="nx-scan-error">${escapeHtml(_errorMsg)}</div>` : ""}
            ${_photoResult ? `
                <div class="nx-scan-card">
                    <label class="nx-scan-edit-field">
                        <span>Блюдо</span>
                        <input id="nx-ph-title" type="text" value="${escapeHtml(_photoResult.title)}">
                    </label>
                    <div class="nx-scan-edit-grid">
                        <label><span>Вес (г)</span><input id="nx-ph-g" type="number" value="${_photoResult.grams}"></label>
                        <label><span>Ккал</span><input id="nx-ph-kcal" type="number" value="${_photoResult.kcal}"></label>
                        <label><span>Б (г)</span><input id="nx-ph-p" type="number" value="${_photoResult.protein}"></label>
                        <label><span>Ж (г)</span><input id="nx-ph-f" type="number" value="${_photoResult.fat}"></label>
                        <label><span>У (г)</span><input id="nx-ph-c" type="number" value="${_photoResult.carbs}"></label>
                    </div>
                    ${Array.isArray(_photoResult.items) && _photoResult.items.length ? `
                        <div class="nx-scan-tags">${_photoResult.items.map(it => `<span>${escapeHtml(it)}</span>`).join("")}</div>
                    ` : ""}
                    <button type="button" class="nx-scan-submit" onclick="commitScannedMealToDiary()">
                        ${renderIcon("check", 18)}<span>Проверить запись</span>
                    </button>
                </div>
            ` : ""}
        `;
    }

    modal.innerHTML = `
        <div class="nx-scanner-backdrop" onclick="closeFoodScanner()"></div>
        <div class="nx-scanner-sheet">
            <div class="nx-scanner-head">
                <div class="nx-scanner-tabs">
                    <button type="button" class="${isBarcode ? "is-active" : ""}" onclick="openBarcodeScanner()">${renderIcon("barcode", 16)}<span>Штрих-код</span></button>
                    <button type="button" class="${!isBarcode ? "is-active" : ""}" onclick="openPhotoFoodScanner()">${renderIcon("camera", 16)}<span>Фото еды</span></button>
                </div>
                <button type="button" class="nx-scanner-close" onclick="closeFoodScanner()" aria-label="Закрыть">${renderIcon("close", 20)}</button>
            </div>
            <div class="nx-scanner-body">${body}</div>
        </div>
    `;
}
