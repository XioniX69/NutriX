// The camera and AI photo UI are not needed to render the diary or onboarding.
let scanner;
let loading;
let hooks = {};
let generation = 0;

export function registerScannerHooks(next = {}) {
    hooks = { ...hooks, ...next };
    scanner?.registerScannerHooks(next);
}

function loadScanner() {
    loading ??= import("./scanner.js").then(module => {
        scanner = module;
        scanner.registerScannerHooks(hooks);
        return scanner;
    }).catch(() => {
        loading = null;
        hooks.onShowToast?.("Не удалось открыть сканер. Проверь сеть и попробуй снова.");
        return null;
    });
    return loading;
}

function callScanner(name, args) {
    if (scanner) return scanner[name](...args);
    const requested = generation;
    return loadScanner().then(module => {
        // A delayed import must not reopen a camera the user has already closed or replaced.
        if (module && requested === generation) return module[name](...args);
    });
}

export function openBarcodeScanner(...args) {
    ++generation;
    return callScanner("openBarcodeScanner", args);
}
export function openPhotoFoodScanner(...args) {
    ++generation;
    return callScanner("openPhotoFoodScanner", args);
}
export function closeFoodScanner() {
    ++generation;
    return scanner?.closeFoodScanner();
}
export const runBarcodeLookup = (...args) => callScanner("runBarcodeLookup", args);
export const setBarcodeWeight = (...args) => callScanner("setBarcodeWeight", args);
export const handlePhotoFoodFileChange = (...args) => callScanner("handlePhotoFoodFileChange", args);
export const runPhotoFoodAnalysis = (...args) => callScanner("runPhotoFoodAnalysis", args);
export const commitScannedMealToDiary = (...args) => callScanner("commitScannedMealToDiary", args);
export const startLiveBarcodeCamera = (...args) => callScanner("startLiveBarcodeCamera", args);
