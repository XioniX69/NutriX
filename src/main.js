/* =========================================================================
   NUTRIX v12 — src/main.js
   Точка входа Vite: подключение стилей, связывание ES-модулей (включая
   режим «Семья»), экспорт обработчиков в window, обновление приветствия и
   семьи при возврате (visibilitychange) и неблокирующий bootstrapNutriX().
   ========================================================================= */

import "./styles.css";
import { balanceEditableMeals } from "./dayChange.js";
import { getTodayDayIndex, calculateTargets } from "./math.js";
import { getPlanExclusionError } from "./plannerAsync.js";
import {
    tg,
    TELEGRAM_TEST_MODE,
    STORAGE_KEY, WELCOME_KEY,
    appState, store,
    ensureCurrentWeekRollover, syncSelectedDayMeals, saveState, persistLocalDiary,
    haptic,
    hapticSelect,
    NutriXPerf,
    normalizeThemeId,
    registerStorageHooks,
    initMasterDatabase,
    CloudSync,
    loadState,
    legacyDiaryRecoveryMode,
    restoreLegacyBrowserDiary,
    checkAndAdvanceAdaptation,
    sendTelemetryHeartbeat
} from "./storage.js";
import {
    scaleMasterRecipeToMeal,
    rebuildGroceryList,
    refreshStoredPlan,
    findInlineSubs,
    grocerySubstitutionMatches,
    generateWeeklyPlanOptimized,
    rebuildUneatenMealsForWeek
} from "./planner.js";
import {
    familyStore,
    registerFamilyHooks,
    loadCachedFamily,
    detectFamilyInviteParam,
    isFamilyActive,
    isHeldPlanMeal,
    fetchFamilyState,
    syncMyFamilyProfile
} from "./family.js";
import {
    registerStoreModeHooks,
    initStoreModeSystem,
    onFamilyUpdateInStoreMode,
    openStoreMode,
    closeStoreMode,
    finishStoreTrip,
    requestStoreWakeLock,
    renderStoreModeView,
    selectStoreDept,
    toggleStoreCartAccordion,
    toggleStoreDeferredAccordion,
    storeTapItem,
    storeUncheckItem,
    storeTapUrgentItem,
    storeUncheckUrgentItem,
    restoreDeferredStoreItem,
    openStoreItemActions,
    saveStoreItemNote,
    triggerStoreItemSubstitute,
    deferActiveStoreItem,
    markActiveStoreItemPantry,
    undoLastStoreAction,
    openStoreQuickAddModal,
    submitStoreQuickAdd,
    openPantryModal,
    restorePantryItem,
    clearAllPantryItems,
    openDeptOrderModal,
    moveDeptOrder,
    resetDeptOrder
} from "./storeMode.js";
import {
    registerMascotHooks,
    startNikoOnboardingTour,
    nextNikoTourStep,
    prevNikoTourStep,
    skipNikoTour,
    dismissNiko,
    dismissNikoHint,
    showNikoMoment,
    showNikoSpotlight,
    toggleNikoMuted,
    checkNikoReturnGreeting,
    replayNikoTourFromProfile
} from "./mascot.js";
import {
    registerScannerHooks,
    openBarcodeScanner,
    openPhotoFoodScanner,
    closeFoodScanner,
    runBarcodeLookup,
    setBarcodeWeight,
    handlePhotoFoodFileChange,
    runPhotoFoodAnalysis,
    commitScannedMealToDiary,
    startLiveBarcodeCamera
} from "./scannerLazy.js";
import {
    registerProHooks,
    fetchProStatus,
    openProModal,
    closeProModal,
    selectProBillingPlan,
    startPlategaCheckout,
    startStarsCheckout,
    toggleAdminProMode,
    syncPaywallConsentState,
    openSubscriptionManageModal,
    cancelAutoRenewNow
} from "./pro.js";


import {
    showToast,
    applyTheme,
    showWelcomeScreen,
    startFromWelcome,
    openWelcomeReplay,
    showOnboarding,
    openSingleStepEditor,
    cancelOnboarding,
    setDraftVal,
    toggleDraftSport,
    stepDraftNum,
    setDraftNum,
    setDraftPrefs,
    togglePrefChip,
    handleDynamicActivityInput,
    setActivityScoreExact,
    wizardPrevStep,
    wizardSkipStep,
    wizardNextStep,
    closeModal,
    switchTab,
    switchNutritionSubtab,
    renderApp,
    renderHomeOverview,
    renderCloudStatusCard,
    toggleCompleteWholeDay,
    toggleHeroRingView,
    openMenuSettingsModal,
    saveMealPreferences,
    selectDay,
    openDayTypeModal,
    cycleSelectedDayTrainingType,
    setDayTrainingType,
    setCuisineStyle,
    togglePlanMode,
    clearAllPlanModes,
    setPlanMode,
    regenerateCurrentDay,
    regenerateFullWeek,
    deleteExtraMeal,
    setDetailWeightMode,
    setDetailPortionMult,
    toggleDetailStepDone,
    openMealDetail,
    applyInlineDetailSub,
    revertInlineDetailSub,
    closeMealDetail,
    toggleMealFromDetail,
    swapMealFromDetail,
    openEditFromDetail,
    togglePinMealFromDetail,
    debouncedCatalogSearch,
    renderRecipesCatalog,
    setCatalogFilter,
    assignCatalogRecipeToSelectedDay,
    addCatalogProductToSelectedDay,
    toggleVeganMode,
    copyAdErid,
    setProgressMode,
    setGroceryPeriod,
    toggleOverlapOptimization,
    toggleHideCheckedGroceries,
    toggleGroceryItem,
    addCustomGroceryItem,
    clearGroceryChecks,
    removeManualGroceryItem,
    openSubstitutionModal,
    markGroceryAsPantry,
    unmarkGroceryFromPantry,
    applyIngredientSubstitution,
    copyGroceriesToClipboard,
    shareGroceriesToTelegram,
    quickAddWater250,
    openWaterModal,
    logWaterIntake,
    undoLastWater,
    openCheckInModal,
    submitCheckIn,
    openChooseMealSheet,
    handleMealChoiceClick,
    applySavedCustomMealToSlot,
    deleteSavedCustomMeal,
    openEditMealModal,
    quickSwapFromModal,
    searchMasterRecipesInModal,
    selectMasterRecipeInModal,
    runAccurateProductLookup,
    submitEditMeal,
    reviewIntake,
    openAddMealModal,
    selectUsdaReference,
    invalidateAddSource,
    selectAddMealSlotName,
    setAddMealBalanceMode,
    addSavedCustomMealAsNew,
    searchRecipesInAddModal,
    addMasterRecipeAsNew,
    runAddMealLookup,
    submitAddMeal,
    openZeroGuiltModal,
    submitZeroGuilt,
    updateDbStatusBadge,
    initOwnerAdminVisibility,
    openAdminModal,
    setAdminGlobalPro,
    setAdminUserPro,
    openDbModal,
    openWorkerModal,
    saveWorkerUrl,
    handleDatabaseFileUpload,
    refreshAdminStats,
    inspectCloudStorageAdmin,
    simulateCheckInPromptAdmin,
    resetAllAppStateAdmin,
    forceCloudSyncNow,
    triggerAutoFetchMasterDb,
    openFamilyModal,
    showPendingFamilyInvitePrompt,
    acceptPendingFamilyInvite,
    dismissFamilyJoinPrompt,
    setDetailFamilyMode,
    toggleDetailEatingOut,
    toggleDetailCookDuty,
    notifyDetailDinnerReady,
    setGroceryScope,
    toggleFamilyInStoreMode,
    focusUrgentGroceryInput,
    toggleFamilyUrgentItem,
    openDinnerVoteModal,
    startNewFamilyDinnerVote,
    castFamilyVoteClick,
    applyFamilyVoteWinner
} from "./ui.js";

// 1. Регистрируем колбэки модулей (строго ациклический граф)
registerStorageHooks({
    balanceEditableMeals,
    scaleMasterRecipeToMeal,
    rebuildGroceryList,
    generateWeeklyPlanOptimized,
    rebuildUneatenMealsForWeek,
    onDbUpdated: updateDbStatusBadge,
    onCloudRehydrated: () => {
        if (!appState.user) return;
        refreshStoredPlan();
        renderApp();
    },
    onApplyTheme: applyTheme,
    onToast: showToast,
    onCloudStatusChanged: renderCloudStatusCard,
    onLocalSaveChanged(failed) {
        const warning = document.getElementById("local-save-warning");
        warning.hidden = !failed;
        if (failed) warning.querySelector("button").onclick = () => {
            showToast(persistLocalDiary() ? "Сохранено на устройстве" : "Проверь свободное место и доступ к хранилищу");
        };
        renderCloudStatusCard();
    }
});

registerFamilyHooks({
    scaleMasterRecipeToMeal,
    rebuildGroceryList,
    onFamilyChanged: () => {
        if (appState.user) renderApp();
        onFamilyUpdateInStoreMode();
        if(!document.getElementById("family-modal")?.classList.contains("hidden"))window.renderFamilyModal?.();
    },
    onToast: showToast
});

registerStoreModeHooks({
    onExitStoreMode: () => { if (appState.user) renderApp(); },
    onOpenSubstitution: openSubstitutionModal,
    onToast: showToast,
    onGroceriesChanged: () => { if (appState.user) renderApp(); }
});

registerMascotHooks({
    onSwitchTab: switchTab,
    onSwitchNutritionSubtab: switchNutritionSubtab,
    onToast: showToast
});

// 2. Автоматическая смена темы Telegram в режиме «Авто»
if (tg?.onEvent) {
    try {
        tg.onEvent("themeChanged", () => {
            const cur = normalizeThemeId(appState?.theme || localStorage.getItem("nutrix_theme") || "auto");
            if (cur === "auto") applyTheme("auto", false);
        });
    } catch (e) {}
}

// 3. Обновление адаптивного приветствия и семьи при возврате в Mini App
function advanceOpenDiaryWeek() {
    if (!appState.user || !ensureCurrentWeekRollover()) return false;
    const wasViewingMeal = Boolean(store.activeDetailMealId);
    store.selectedDayIndex = getTodayDayIndex();
    syncSelectedDayMeals();
    rebuildGroceryList();
    saveState();
    if (wasViewingMeal) closeMealDetail();
    renderApp();
    return true;
}

document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && appState.user) {
        if (!advanceOpenDiaryWeek()) renderHomeOverview();
        checkNikoReturnGreeting();
        if (isFamilyActive()) fetchFamilyState(true);
    }
});
window.addEventListener("pageshow", advanceOpenDiaryWeek);
document.addEventListener("click", event => {
    // A foreground app may remain open across Monday midnight without visibility events.
    // Ignore a click on a card that was just replaced while rolling to the new week.
    if (!advanceOpenDiaryWeek()) return;
    const target = event.target;
    if (!target?.isConnected || target.closest?.("#tab-meal-detail")) {
        event.preventDefault();
        event.stopImmediatePropagation();
        showToast("Началась новая неделя. Выбери блюдо в обновлённом меню.");
    }
}, true);

// 4. Экспорт всех обработчиков HTML-атрибутов в глобальный window

const quizHooks = {
    onQuizComplete: () => {
        document.getElementById("welcome-view")?.classList.add("hidden");
        document.getElementById("onboarding-view")?.classList.add("hidden");
        document.getElementById("main-view")?.classList.remove("hidden");
        document.getElementById("bottom-nav")?.classList.remove("hidden");
        renderApp();
        switchTab("home");
        if(familyStore.pendingInviteCode&&!isFamilyActive())showPendingFamilyInvitePrompt();
        else setTimeout(() => startNikoOnboardingTour(false, true), 450);
    },
    onOpenFullOnboarding: () => showOnboarding(false)
};

// A cloud restore can dismiss the welcome screen while the quiz is loading.
{
    const actions = ["openQuickQuiz","closeQuickQuiz","quizSelectGoal","quizSelectGender","quizSelectMode","quizToggleExclusion","quizToggleVegan","quizToggleConsent","quizNextStep","quizPrevStep","completeQuickQuiz"];
    let loading, generation = 0;
    for (const name of actions) {
        window[name] = (...args) => {
            if (name === "closeQuickQuiz") { generation++; return; }
            if (name === "openQuickQuiz") generation++;
            const request = generation;
            loading ??= import("./onboarding.js").then(quiz => {
                quiz.registerOnboardingHooks(quizHooks);
                for (const key of actions) window[key] = quiz[key];
                return quiz;
            }).catch(() => {
                loading = null;
                if (request === generation) showToast("Не удалось открыть анкету. Попробуйте ещё раз.");
            });
            return loading.then(quiz => {
                if (quiz && request === generation) return quiz[name](...args);
            });
        };
    }
}

registerProHooks({ onShowToast: showToast, onProChanged: () => renderApp() });
registerScannerHooks({
    reviewIntake,
    onShowToast: (msg) => showToast(msg)
});

// Только карточка серии нужна на главной. Остальные инструменты открываются по запросу.
const toolNames = `
    openSupportModal selectSupportTopic submitSupportTicket openLegalHubModal toggleMarketingConsentNow confirmDeleteAccountNow applyProAutopilotNow
    closeSmartModal openGroceryInputs openFridgeMatchModal addFridgeRecipeToToday openRebalanceModal
    applyZeroGuiltRebalance openAdaptiveTdeeModal applyAdaptiveTdeeKcal toggleTrainingDayMode
    openDeliveryExportModal copyCleanGroceryList openPushPrefsModal savePushPrefsFromModal
    openExclusionsModal toggleExclChip saveExclusionsFromModal
    selectDeliveryService openDeliveryAllInKuper sendItemToDeliveryApp exportGroceryListPdf
    addCustomPantryItem removePantryItemFromFridge
    openStreakTreeModal activateStreakFreeze exportProgressPdfReport
    openVoiceFoodModal toggleVoiceFoodListening analyzeVoiceFoodInput commitVoiceFoodMeal openWeeklyNikoDigestModal
    openBudgetPlannerModal selectBudgetPreset applyBudgetMenuPlan openMicronutrientRadarModal
    openCafeMenuModal handleCafeMenuPhotoChange runCafeMenuAnalysis commitCafeMenuDish openSharedPotModal updateSharedPotCalc
`.trim().split(/\s+/);
function installTools(tools) {
    tools.registerSmartToolsHooks({ onStateUpdated: () => renderApp(), onShowToast: showToast, reviewIntake });
    for (const name of toolNames) window[name] = tools[name];
    return tools;
}
{
    let loading, generation = 0;
    for (const name of toolNames) {
        window[name] = (...args) => {
            const request = ++generation;
            if (name === "closeSmartModal") return;
            loading ??= import("./smartTools.js").then(installTools).catch(() => {
                loading = null;
                showToast("Не удалось загрузить инструмент. Проверь сеть и попробуй снова.");
            });
            return loading.then(tools => {
                if (tools && request === generation) return tools[name](...args);
            });
        };
    }
}

// Inline handlers must be callable even on the first frame of the lazy panel.
for (const name of ["switchFamilySetupTab","toggleFamilyDraftSlot","submitCreateFamily",
    "submitJoinFamilyByCode","newFamilyInvite","refreshFamilyNow","toggleFamilyLiveSlot",
    "toggleFamilyShareWins","removeFamilyMemberClick","confirmLeaveFamily"]) {
    window[name]=async(...args)=>{
        const panel=await import("./familyPanel.js").catch(()=>null);
        if(!panel){showToast("Не удалось открыть раздел семьи. Проверьте связь.");return;}
        if(!document.getElementById("family-modal")?.classList.contains("hidden"))return panel[name](...args);
    };
}

let shareCardBusy = false;
async function generateAndShareStoryCard(personal=false) {
    if (shareCardBusy) return;
    shareCardBusy = true;
    try {
        const module = await import("./shareCard.js");
        module.registerShareCardHooks({ onShowToast: showToast });
        await module.generateAndShareStoryCard(personal===true);
    } catch (error) {
        showToast("Не удалось сформировать карточку. Попробуй ещё раз.");
    } finally {
        shareCardBusy = false;
    }
}

Object.assign(window, {
    // NutriX v15: Quick Quiz, Scanner/Photo, Smart Tools, Share Story
    openBarcodeScanner, openPhotoFoodScanner, closeFoodScanner, runBarcodeLookup,
    setBarcodeWeight, handlePhotoFoodFileChange, runPhotoFoodAnalysis, commitScannedMealToDiary, startLiveBarcodeCamera,
    generateAndShareStoryCard,
    async openWeekSheet(view) {
        try { (await import("./weekSheet.js")).openWeekSheet(view); }
        catch { showToast("Не удалось открыть раздел. Попробуйте ещё раз."); }
    },
    getTodayDayIndex,
    haptic,
    hapticSelect,
    applyTheme,
    startFromWelcome,
    openWelcomeReplay,
    showOnboarding,
    openSingleStepEditor,
    cancelOnboarding,
    setDraftVal,
    toggleDraftSport,
    stepDraftNum,
    setDraftNum,
    setDraftPrefs,
    togglePrefChip,
    handleDynamicActivityInput,
    setActivityScoreExact,
    wizardPrevStep,
    wizardSkipStep,
    wizardNextStep,
    closeModal,
    switchTab,
    switchNutritionSubtab,
    toggleCompleteWholeDay,
    toggleHeroRingView,
    openProModal,
    closeProModal,
    selectProBillingPlan,
    startPlategaCheckout,
    startStarsCheckout,
    toggleAdminProMode, syncPaywallConsentState, openSubscriptionManageModal, cancelAutoRenewNow,
    openMenuSettingsModal,
    saveMealPreferences,
    selectDay,
    openDayTypeModal,
    cycleSelectedDayTrainingType,
    setDayTrainingType,
    setCuisineStyle,
    togglePlanMode,
    clearAllPlanModes,
    setPlanMode,
    regenerateCurrentDay,
    regenerateFullWeek,
    deleteExtraMeal,
    setDetailWeightMode,
    setDetailPortionMult,
    toggleDetailStepDone,
    openMealDetail,
    applyInlineDetailSub,
    revertInlineDetailSub,
    closeMealDetail,
    toggleMealFromDetail,
    swapMealFromDetail,
    openEditFromDetail,
    togglePinMealFromDetail,
    debouncedCatalogSearch,
    renderRecipesCatalog,
    setCatalogFilter,
    assignCatalogRecipeToSelectedDay, addCatalogProductToSelectedDay, toggleVeganMode, copyAdErid,
    setProgressMode,
    setGroceryPeriod,
    toggleOverlapOptimization,
    toggleHideCheckedGroceries,
    toggleGroceryItem,
    addCustomGroceryItem,
    clearGroceryChecks,
    removeManualGroceryItem,
    openSubstitutionModal,
    markGroceryAsPantry,
    unmarkGroceryFromPantry,
    applyIngredientSubstitution,
    copyGroceriesToClipboard,
    shareGroceriesToTelegram,
    quickAddWater250,
    openWaterModal,
    logWaterIntake,
    undoLastWater,
    openCheckInModal,
    submitCheckIn,
    openChooseMealSheet,
    handleMealChoiceClick,
    applySavedCustomMealToSlot,
    deleteSavedCustomMeal,
    openEditMealModal,
    quickSwapFromModal,
    searchMasterRecipesInModal,
    selectMasterRecipeInModal,
    runAccurateProductLookup,
    submitEditMeal,
    openAddMealModal,
    selectUsdaReference,
    invalidateAddSource,
    selectAddMealSlotName,
    setAddMealBalanceMode,
    addSavedCustomMealAsNew,
    searchRecipesInAddModal,
    addMasterRecipeAsNew,
    runAddMealLookup,
    submitAddMeal,
    openZeroGuiltModal,
    submitZeroGuilt,
    openAdminModal,
    setAdminGlobalPro,
    setAdminUserPro,
    openDbModal,
    openWorkerModal,
    saveWorkerUrl,
    handleDatabaseFileUpload,
    refreshAdminStats,
    inspectCloudStorageAdmin,
    simulateCheckInPromptAdmin,
    resetAllAppStateAdmin,
    forceCloudSyncNow,
    tryAutoFetchMasterDb: triggerAutoFetchMasterDb,
    openFamilyModal,
    acceptPendingFamilyInvite,
    dismissFamilyJoinPrompt,
    setDetailFamilyMode,
    toggleDetailEatingOut,
    toggleDetailCookDuty,
    notifyDetailDinnerReady,
    setGroceryScope,
    toggleFamilyInStoreMode,
    focusUrgentGroceryInput,
    toggleFamilyUrgentItem,
    openDinnerVoteModal,
    startNewFamilyDinnerVote,
    castFamilyVoteClick,
    applyFamilyVoteWinner,
    openStoreMode,
    closeStoreMode,
    finishStoreTrip,
    requestStoreWakeLock,
    renderStoreModeView,
    selectStoreDept,
    toggleStoreCartAccordion,
    toggleStoreDeferredAccordion,
    storeTapItem,
    storeUncheckItem,
    storeTapUrgentItem,
    storeUncheckUrgentItem,
    restoreDeferredStoreItem,
    openStoreItemActions,
    saveStoreItemNote,
    triggerStoreItemSubstitute,
    deferActiveStoreItem,
    markActiveStoreItemPantry,
    undoLastStoreAction,
    openStoreQuickAddModal,
    submitStoreQuickAdd,
    openPantryModal,
    restorePantryItem,
    clearAllPantryItems,
    openDeptOrderModal,
    moveDeptOrder,
    resetDeptOrder,
    startNikoOnboardingTour,
    nextNikoTourStep,
    prevNikoTourStep,
    skipNikoTour,
    dismissNiko,
    dismissNikoHint,
    showNikoMoment,
    showNikoSpotlight,
    toggleNikoMuted,
    replayNikoTourFromProfile
});

function withTimeout(promise, ms = 1500) {
    return Promise.race([
        Promise.resolve(promise).catch(() => false),
        new Promise(resolve => setTimeout(() => resolve(false), ms))
    ]);
}


function registerOfflineServiceWorker() {
    // Тестовый origin не должен получать service worker обычной версии.
    if (TELEGRAM_TEST_MODE) return;
    if (import.meta.env?.VITE_NUTRIX_STAGE === "test") return;
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const isSecure = location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1";
    if (!isSecure) return;
    // The design import may finish after the page's load event.
    const register = () => navigator.serviceWorker.register("./sw.js").catch(() => {});
    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });
}

async function bootstrapDemo() {
    // Отдельная тестовая сборка допускает Telegram WebView, но не отправляет его данные серверу.
    if (!TELEGRAM_TEST_MODE && tg?.initData) { document.body.textContent = "Демо доступно только вне Telegram."; return; }
    let old = null;
    try { old = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null"); } catch (_) {}
    if (old?.user && !old.demoOnly) {
        document.body.textContent = "Демо не заменяет существующий профиль. Откройте предпросмотр в приватном окне.";
        return;
    }
    const originalFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
        const url = new URL(typeof input === "string" ? input : input.url, location.href);
        const method = String(init?.method || (typeof input === "object" && input.method) || "GET").toUpperCase();
        if (url.origin !== location.origin || method !== "GET") return Promise.reject(new Error("Тестовый режим: серверные запросы отключены"));
        return originalFetch(input, init);
    };
    NutriXPerf.init();
    initStoreModeSystem();
    if (old?.demoOnly) loadState();
    else {
        const demoUser = { name: "Демо", gender: "female", age: 30, height: 170, weight: 65, goal: "maintain", activityScore: 4, mealsCount: 4, sportTypes: ["fitness"], isVegan: false, preferencesText: "", dietType: "standard" };
        appState.user = demoUser;
        appState.demoOnly = true;
        appState.targets = calculateTargets(demoUser);
        appState.activeTargets = appState.targets;
        appState.idealTargets = appState.targets;
    }
    await initMasterDatabase();
    if (!appState.weekPlan?.length) generateWeeklyPlanOptimized();
    else refreshStoredPlan();
    document.getElementById("main-view").classList.remove("hidden");
    document.getElementById("bottom-nav").classList.remove("hidden");
    const banner = document.createElement("div");
    banner.className = "nx-demo-banner";
    banner.textContent = TELEGRAM_TEST_MODE
        ? "ТЕСТ · только вымышленные данные · сервер и AI отключены"
        : "ДЕМО · вымышленные данные · сервер отключён";
    document.body.appendChild(banner);
    if (designScreen) {
        const theme = new URLSearchParams(location.search).get("theme");
        applyTheme(["daylight", "obsidian"].includes(theme) ? theme : appState.theme || "auto", false);
    }
    renderApp();
    if (designScreen === "review") {
        const { openDesignReview } = await import("../docs/design/review.js");
        await openDesignReview(new URLSearchParams(location.search).get("state"));
        return;
    }
    if (["welcome", "quiz", "onboarding"].includes(designScreen)) {
        // В демо показываем первый запуск без сохранения нового профиля.
        appState.user = null;
        showWelcomeScreen();
        if (designScreen === "quiz") await window.openQuickQuiz();
        if (designScreen === "onboarding") showOnboarding(false);
    } else if (designScreen === "tour") {
        switchTab("home");
        startNikoOnboardingTour(true, true);
    } else if (designScreen === "pro" || designScreen === "subscription") {
        switchTab("profile");
        if (designScreen === "pro") openProModal();
        else openSubscriptionManageModal();
    } else if (designScreen === "water") {
        openWaterModal();
    } else if (designScreen === "checkin") {
        switchTab("progress");
        openCheckInModal();
    } else if (["price", "pantry", "substitute", "delivery"].includes(designScreen)) {
        switchTab("nutrition", "groceries");
        if (designScreen === "pantry") openPantryModal();
        if (designScreen === "delivery") await window.openDeliveryExportModal();
        if (designScreen === "price") {
            const first = Object.values(appState.groceryList || {}).flat()[0];
            if (first) await window.openGroceryInputs(encodeURIComponent(first.name));
        }
        if (designScreen === "substitute") {
            const items = Object.values(appState.groceryList || {}).flat();
            const source = items.find(item => findInlineSubs(item.name, item.alt)
                .some(option => grocerySubstitutionMatches(item.name, option).length)) || items[0];
            if (source) openSubstitutionModal(encodeURIComponent(source.name), encodeURIComponent(source.alt || ""));
        }
    } else if (designScreen === "day-type") {
        switchTab("nutrition", "diary");
        openDayTypeModal();
    } else if (designScreen === "exclusions") {
        switchTab("profile");
        await window.openExclusionsModal();
    } else if (designScreen === "fridge") {
        switchTab("home");
        await window.openFridgeMatchModal();
    } else if (["family", "edit-goal", "edit-activity", "reminders", "support", "documents"].includes(designScreen)) {
        switchTab("profile");
        if (designScreen === "family") openFamilyModal();
        if (designScreen === "edit-goal") openSingleStepEditor("goal");
        if (designScreen === "edit-activity") openSingleStepEditor("activityLevel");
        if (designScreen === "reminders") await window.openPushPrefsModal();
        if (designScreen === "support") await window.openSupportModal();
        if (designScreen === "documents") await window.openLegalHubModal();
    } else if (designScreen === "photo" || designScreen === "streak") {
        switchTab("home");
        if (designScreen === "photo") await openPhotoFoodScanner();
        else await window.openStreakTreeModal();
    } else if (designScreen === "catalog" || designScreen === "add-meal") {
        switchTab("nutrition", designScreen === "catalog" ? "recipes" : "diary");
        if (designScreen === "add-meal") openAddMealModal();
    } else if (designScreen === "menu" || designScreen === "shopping") {
        switchTab("nutrition", designScreen === "shopping" ? "groceries" : "diary");
    } else if (designScreen === "settings") {
        openMenuSettingsModal();
    } else if (["store", "store-add", "store-item", "store-order"].includes(designScreen)) {
        switchTab("nutrition", "groceries");
        openStoreMode();
        if (designScreen === "store-add") openStoreQuickAddModal();
        if (designScreen === "store-item") document.querySelector("#store-items-list .store-more-btn")?.click();
        if (designScreen === "store-order") openDeptOrderModal();
    } else if (designScreen === "progress" || designScreen === "profile") {
        switchTab(designScreen);
    } else if (designScreen === "recipe" || designScreen === "replace") {
        switchTab("nutrition", "diary");
        const meals = appState.meals.filter(meal => !isHeldPlanMeal(meal));
        const next = meals.find(meal => !meal.eaten) || meals[0];
        if (next && designScreen === "recipe") openMealDetail(next.id);
        if (next && designScreen === "replace") openEditMealModal(next.id);
    } else switchTab("home");
    checkNikoReturnGreeting();
}

function showRestoredCloudDiary() {
    if (!appState.user) return;
    applyTheme(appState.theme || "auto", false);
    checkAndAdvanceAdaptation();
    document.getElementById("welcome-view").classList.add("hidden");
    document.getElementById("onboarding-view").classList.add("hidden");
    document.getElementById("main-view").classList.remove("hidden");
    document.getElementById("bottom-nav").classList.remove("hidden");
    renderApp();
    switchTab("home");
    if(familyStore.pendingInviteCode&&!isFamilyActive())showPendingFamilyInvitePrompt();
    checkNikoReturnGreeting();
}

function offerLegacyDiaryRecovery(readInitialCloud) {
    const mode = legacyDiaryRecoveryMode();
    if (!mode) return;
    const panel = document.getElementById("welcome-diary-recovery");
    const message = document.getElementById("welcome-diary-message");
    const button = document.getElementById("welcome-diary-restore");
    panel.classList.remove("hidden");
    if (mode === "browser") {
        message.textContent = "На этом устройстве найден прежний дневник. Его можно вернуть в этом браузере без переноса в Telegram.";
        button.textContent = "Вернуть дневник";
        button.classList.remove("hidden");
        button.onclick = () => {
            if (restoreLegacyBrowserDiary()) location.reload();
            else message.textContent = "Не удалось открыть прежний дневник. Исходная копия осталась на устройстве.";
        };
        return;
    }
    message.textContent = "На устройстве найдена прежняя копия, но в ней не указан аккаунт Telegram. Данные не удалены. Открой NutriX в аккаунте, где ты вёл дневник, чтобы проверить облачную копию.";
    if (!CloudSync.isSupported()) return;
    button.textContent = "Проверить облачную копию";
    button.classList.remove("hidden");
    button.onclick = async () => {
        button.disabled = true;
        try {
            const loaded = await readInitialCloud();
            if (loaded || await CloudSync.pull()) {
                if (document.getElementById("main-view").classList.contains("hidden")) showRestoredCloudDiary();
            } else message.textContent = "Облачная копия недоступна. Проверь сеть и аккаунт Telegram. Исходная копия осталась на устройстве.";
        } finally {
            button.disabled = false;
        }
    };
}

// The legal viewer opens without navigating away from an unfinished form.
let legalDocumentOpening = false;
function openLegalDocument(event) {
    const link = event.target.closest?.('a[href^="./legal.html#"]');
    if (!link || event.defaultPrevented || event.ctrlKey || event.metaKey ||
        !window.HTMLDialogElement?.prototype.showModal) return;
    event.preventDefault();
    if (legalDocumentOpening || document.getElementById("nx-legal-dialog")) return;
    legalDocumentOpening = true;
    import("./legalDocument.js")
        .then(module => module.showLegalDocument(link.hash))
        .catch(() => showToast("Не удалось открыть документы. Попробуй ещё раз."))
        .finally(() => { legalDocumentOpening = false; });
}

// Параметры демонстрационных экранов доступны исключительно в dev.
const designScreen = import.meta.env.DEV && new URLSearchParams(location.search).has("demo") && new URLSearchParams(location.search).get("design");
async function bootstrapNutriX() {
    const design = await import("./design/preview.js").catch(error => {
        if (import.meta.env.DEV) throw error;
        // Сбой загрузки оформления до изменения DOM не должен блокировать дневник.
        console.warn("NutriX: не удалось загрузить оформление, используется базовый интерфейс.");
        return null;
    });
    if (design) design.mountDesign(showToast);
    else {
        // The fallback UI also uses the base rules for the secondary screens.
        await import("./design/screens.js").catch(() => {});
    }
    document.addEventListener("click", openLegalDocument);
    if (import.meta.env?.VITE_NUTRIX_STAGE === "test") {
        try { sessionStorage.removeItem("qa-session-attempt"); } catch {}
    }
    if (import.meta.env?.VITE_NUTRIX_STAGE === "test" && new URLSearchParams(location.search).get("documents") === "1") {
        document.querySelector('a[href="./legal.html#documents"]')?.click();
    }
    if (TELEGRAM_TEST_MODE || (import.meta.env.DEV && new URLSearchParams(location.search).has("demo"))) {
        bootstrapDemo().catch(err => { document.body.textContent = "Не удалось запустить демо: " + err.message; });
        return;
    }
    registerOfflineServiceWorker();
    try {
        NutriXPerf.init();
        initStoreModeSystem();
        loadCachedFamily();
        detectFamilyInviteParam();

        let savedTheme = "auto";
        try { savedTheme = localStorage.getItem("nutrix_theme") || "auto"; } catch (e) {}
        applyTheme(savedTheme, false);

        let demoStored = false;
        if (import.meta.env.DEV) {
            try { demoStored = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null")?.demoOnly === true; } catch (_) {}
        }
        const hasLocal = demoStored ? false : loadState();
        let seenWelcome = false;
        try { seenWelcome = Boolean(localStorage.getItem(WELCOME_KEY)); } catch (e) {}

        if (hasLocal && appState.user) {
            applyTheme(appState.theme || "auto", false);
            checkAndAdvanceAdaptation();
            document.getElementById("main-view").classList.remove("hidden");
            document.getElementById("bottom-nav").classList.remove("hidden");
            renderApp();
            switchTab("home");
            checkNikoReturnGreeting();
        } else if (!seenWelcome || legacyDiaryRecoveryMode()) {
            showWelcomeScreen();
            offerLegacyDiaryRecovery(() => cloudReady);
            if (import.meta.env.DEV && !tg?.initData) {
                const demoButton = document.createElement("button");
                demoButton.className = "nx-btn-ghost nx-mt-8";
                demoButton.textContent = "Посмотреть демо без регистрации";
                demoButton.onclick = () => { location.search = "?demo=1"; };
                document.querySelector(".welcome-footnote")?.before(demoButton);
            }
        } else {
            showOnboarding(false);
        }

        initOwnerAdminVisibility();
        sendTelemetryHeartbeat();
        const proReady = fetchProStatus();
        setInterval(sendTelemetryHeartbeat, 120000);

        const catalogReady = initMasterDatabase();
        const cloudReady = withTimeout(catalogReady, 2500).then(() => CloudSync.pull());
        // The timeout below is for loading family data; a late diary restore must
        // still dismiss the welcome screen and render the actual saved account.
        cloudReady.then(pulled => {
            if (pulled && appState.user && document.getElementById("main-view").classList.contains("hidden")) {
                window.closeQuickQuiz();
                showRestoredCloudDiary();
            }
        }).catch(() => {});
        // A slow cloud response may still restore a newer week after the UI
        // timeout. Wait for both reads before saving any local upgrade.
        Promise.all([catalogReady, cloudReady, proReady]).then(([loaded]) => {
            if (loaded && !CloudSync._pendingCompactWeek && !getPlanExclusionError(appState.user?.preferencesText) && refreshStoredPlan()) renderApp();
        }).catch(() => console.warn("Не удалось обновить сохранённый план"));
        withTimeout(cloudReady, 4100)
            .then(() => {
                if (appState.user) renderApp();
                return withTimeout(fetchFamilyState(true), 2200);
            })
            .then(() => {
                if (!appState.user) return;
                if (isFamilyActive()) {
                    syncMyFamilyProfile(false);
                } else if (familyStore.pendingInviteCode) {
                    showPendingFamilyInvitePrompt();
                }
            });
    } catch (err) {
        console.error("NutriX bootstrap error:", err);
        showWelcomeScreen();
    }
}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootstrapNutriX);
} else {
    bootstrapNutriX();
}
