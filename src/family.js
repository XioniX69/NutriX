import { groceryIdentity } from "./groceryLedger.js";
import { fetchWithTimeout } from "./network.js";
import { isHeldMealForProfile } from "./plan-conflicts.js";
/* =========================================================================
   NUTRIX — src/family.js
   Модуль режима «Семья»:
   • Только реальные пользователи Telegram NutriX (рост через инвайт-ссылки)
   • Приватность по умолчанию (вес/BF%/талия никогда не уходят в семью)
   • «Одна кастрюля — разные порции» + пересчёт в граммы и визуальные доли
   • Пересечение пищевых ограничений участников на общих слотах
   • Голосование за ужин, статус «Ем вне дома», дежурство, «Ужин готов»
   • Семейная корзина с live-синхронизацией, срочным дозаказом и Co-op серией
   • Уведомления от маскота Нико о достижениях участников
   ========================================================================= */

import {
    COOKING_WATER_NAME,
    recipeMatchesUserConstraints,
    getTodayStr,
    getDateStrForWeekDay,
    getWeekStartDateStr,
    toRawStoreGrams
} from "./math.js";

import {
    tg,
    store,
    appState,
    getWorkerUrl,
    getWorkerHeaders,
    accountKey, getCurrentTgUserId,
    getDayTypeTargets,
    syncSelectedDayMeals,
    saveState
} from "./storage.js";

const FAMILY_CACHE_KEY = accountKey("nutrix_family_cache_v1");
const PENDING_INVITE_KEY = accountKey("nutrix_pending_family_invite");

export const FAMILY_SLOT_LABELS = {
    breakfast: "Завтрак",
    lunch: "Обед",
    snack: "Полдник / Перекус",
    dinner: "Ужин"
};

export const familyStore = {
    family: null,
    botUsername: "",
    pendingInviteCode: null,
    loading: false,
    lastError: "",
    lastSyncAt: 0,
    notifiedStreaks: {}
};

const famHooks = {
    scaleMasterRecipeToMeal: null,
    rebuildGroceryList: null,
    onFamilyChanged: null,
    onToast: null
};

export function registerFamilyHooks(partial) {
    Object.assign(famHooks, partial);
}

/* =========================================================================
   КЭШ И ДЕТЕКЦИЯ ДИПЛИНКА ПРИГЛАШЕНИЯ (startapp=fam_CODE)
   ========================================================================= */
export function loadCachedFamily() {
    try {
        const raw = localStorage.getItem(FAMILY_CACHE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && parsed.id) {
                familyStore.family = parsed;
            }
        }
        const pending = localStorage.getItem(PENDING_INVITE_KEY);
        if (pending) familyStore.pendingInviteCode = pending;
    } catch (e) {}
}

let familyMembershipEpoch = 0;
let familyReadTicket = 0;

function persistCachedFamily(fam) {
    if (String(fam?.id ?? "") !== String(familyStore.family?.id ?? "")) {
        familyMembershipEpoch++;
        globalThis.document?.querySelector?.("#nx-meal-editor[data-family]")?.close?.();
        globalThis.document?.getElementById?.("family-vote-modal")?.classList.add("hidden");
    }
    familyStore.family = fam || null;
    familyStore.lastSyncAt = Date.now();
    try {
        if (fam) localStorage.setItem(FAMILY_CACHE_KEY, JSON.stringify({...fam,invites:undefined}));
        else localStorage.removeItem(FAMILY_CACHE_KEY);
    } catch (e) {}
    if (!fam && store.groceryScope === "family") {
        store.groceryScope = "personal";
    }
}

const invitePattern=/^fam_([a-f0-9]{16})$/i;
function inviteBot(){
    const name=String(familyStore.family?.botUsername||familyStore.botUsername||"").trim().replace(/^@/,"");
    if(/^[a-z0-9_]{5,32}$/i.test(name))return name;
    return import.meta.env?.VITE_NUTRIX_STAGE==="test"?"":"XioniXNutritionBot";
}

export function familyInviteLink(code){
    const bot=inviteBot();
    return bot&&/^[a-f0-9]{16}$/i.test(code)?"https://t.me/"+bot+"?startapp=fam_"+code.toUpperCase():"";
}

export function parseFamilyInvite(value){
    const raw=String(value||"").trim();
    if(/^[a-f0-9]{16}$/i.test(raw))return raw.toUpperCase();
    if(invitePattern.test(raw))return raw.slice(4).toUpperCase();
    try{
        const url=new URL(raw);
        const bot=inviteBot().toLowerCase();
        const path=url.pathname.toLowerCase().replace(/\/$/,"");
        if(!bot||url.origin!=="https://t.me"||url.username||url.password||
            !["/"+bot,"/"+bot+"/app"].includes(path)||url.searchParams.getAll("startapp").length!==1)return "";
        return invitePattern.exec(url.searchParams.get("startapp"))?.[1].toUpperCase()||"";
    }catch{return "";}
}

export function detectFamilyInviteParam() {
    let rawParam = "";
    try {
        rawParam = tg?.initDataUnsafe?.start_param || "";
    } catch (e) {}
    if (!rawParam) {
        try {
            const sp = new URLSearchParams(window.location.search);
            rawParam = sp.get("startapp") || sp.get("tgWebAppStartParam") || "";
        } catch (e) {}
    }
    const m = invitePattern.exec(String(rawParam || "").trim());
    if (m) {
        const code = m[1].toUpperCase();
        familyStore.pendingInviteCode = code;
        try { localStorage.setItem(PENDING_INVITE_KEY, code); } catch (e) {}
        return code;
    }
    return familyStore.pendingInviteCode || null;
}

export function clearPendingFamilyInvite() {
    familyStore.pendingInviteCode = null;
    try { localStorage.removeItem(PENDING_INVITE_KEY); } catch (e) {}
}

/* =========================================================================
   БАЗОВЫЕ ПРОВЕРКИ И СЕЛЕКТОРЫ СЕМЬИ
   ========================================================================= */
export function isFamilyActive() {
    return Boolean(familyStore.family && familyStore.family.id);
}

export function shoppingOnly(){
    return familyStore.family?.myRole==="shopper_only";
}

export function getMyFamilyMember() {
    const fam = familyStore.family;
    if (!fam?.members?.length) return null;
    const myId = Number(fam.myTgId || getCurrentTgUserId());
    return fam.members.find(m => Number(m.tgId) === myId) || fam.members[0] || null;
}

export function isFamilyOwner() {
    const fam = familyStore.family;
    const myId = Number(fam?.myTgId || getCurrentTgUserId());
    return Boolean(fam && myId && Number(fam.ownerTgId) === myId);
}

export function isSlotSharedInFamily(slotKey) {
    if (!isFamilyActive() || !slotKey) return false;
    return Array.isArray(familyStore.family.sharedSlots)
        && familyStore.family.sharedSlots.includes(slotKey);
}

export function getEatingOutIds(dateStr, slotKey) {
    const fam = familyStore.family;
    if (!fam?.eatingOut) return [];
    return Array.isArray(fam.eatingOut[`${dateStr}:${slotKey}`])
        ? fam.eatingOut[`${dateStr}:${slotKey}`].map(Number)
        : [];
}

export function isMeEatingOut(dateStr, slotKey) {
    const fam = familyStore.family;
    if (!fam) return false;
    const myId = Number(fam.myTgId || getCurrentTgUserId());
    return getEatingOutIds(dateStr, slotKey).includes(myId);
}

export function getActiveParticipantsForSlot(dateStr, slotKey) {
    const fam = familyStore.family;
    if (!fam?.members?.length) return [];
    const outIds = getEatingOutIds(dateStr, slotKey);
    return fam.members.filter(m => m.role !== "shopper_only" && !outIds.includes(Number(m.tgId)));
}

export function getSharedMealInfo(dayIdx, slotKey) {
    const fam = familyStore.family;
    if (!fam?.sharedMeals) return null;
    return fam.sharedMeals[`${dayIdx}:${slotKey}`] || null;
}

/**
 * Пересечение пищевых ограничений всех активных участников семьи для общих слотов.
 * Возвращает объединённую строку preferencesText — recipeMatchesUserConstraints()
 * автоматически исключит продукты, запрещённые хотя бы одному участнику.
 */
export function getMergedFamilyPreferences(slotKey) {
    const own = (appState.user?.preferencesText || "").trim();
    if (!isSlotSharedInFamily(slotKey)) return own;
    const fam = familyStore.family;
    if (!fam?.members?.length) return own;
    const parts = [own,fam.sharedExclusions];
    fam.members.forEach(m => {
        if (m.role === "shopper_only") return;
        const p = (m.preferencesText || "").trim();
        if (p) parts.push(p);
    });
    return parts.filter(Boolean).join(", ");
}

export function userForSlot(slotKey, user = appState.user) {
    return user && isSlotSharedInFamily(slotKey)
        ? { ...user, preferencesText: getMergedFamilyPreferences(slotKey) }
        : user;
}

function formatVisualFraction(shareRatio) {
    if (shareRatio >= 0.72) return "~3/4 кастрюли";
    if (shareRatio >= 0.62) return "~2/3 кастрюли";
    if (shareRatio >= 0.56) return "~3/5 кастрюли";
    if (shareRatio >= 0.45) return "~1/2 кастрюли";
    if (shareRatio >= 0.36) return "~2/5 кастрюли";
    if (shareRatio >= 0.28) return "~1/3 кастрюли";
    return "~1/4 кастрюли";
}

/**
 * Расчёт «Одна кастрюля — разные порции» для паспорта блюда.
 * Возвращает множитель общего веса кастрюли относительно моей личной порции
 * и точную раскладку по тарелкам (в граммах готового блюда и визуальных долях).
 */
export function computeFamilyPortionSplit(meal, dayIdx) {
    if (!meal || meal.isOffPlan || !isSlotSharedInFamily(meal.slotKey)) return null;
    const fam = familyStore.family;
    if (!fam?.members?.length) return null;

    const dateStr = getDateStrForWeekDay(dayIdx, appState.weekStartDate);
    const participants = getActiveParticipantsForSlot(dateStr, meal.slotKey);
    const outIds = getEatingOutIds(dateStr, meal.slotKey);
    const eatingOutMembers = fam.members.filter(m => outIds.includes(Number(m.tgId)));

    const myId = Number(fam.myTgId || getCurrentTgUserId());
    const myKcal = Number(appState.activeTargets?.dailyKcal || appState.targets?.dailyKcal || 2000);
    // Each meal is scaled from the local user's portion, even when they eat out.
    const reference = fam.members.find(m => Number(m.tgId) === myId) || participants[0];
    const relative = reference?.portionWeight > 0 && participants.every(m => m.portionWeight > 0);
    const weight = m => relative ? Number(m.portionWeight)
        : Math.max(1000, Number(m.tgId) === myId ? myKcal : Number(m.dailyKcal) || 2000);
    const total = participants.reduce((sum,m) => sum + weight(m), 0);
    const potMultiplier = total ? Math.min(6, Number((total / weight(reference)).toFixed(8))) : 0;

    const baseCooked = Number(meal.cookedWeightG) || 300;
    const baseRaw = Number(meal.rawWeightG) || 340;
    const totalCookedG = Math.round(baseCooked * potMultiplier);
    const totalRawG = Math.round(baseRaw * potMultiplier);

    // Round cumulative amounts so the displayed plates always add up to the pot.
    let used = 0, grams = 0, percent = 0;
    const splits = participants.map(m => {
        const ratio = weight(m) / total;
        used += weight(m);
        const nextGrams = Math.round(totalCookedG * used / total);
        const nextPercent = Math.round(100 * used / total);
        const cookedGrams = nextGrams - grams, sharePct = nextPercent - percent;
        grams = nextGrams;
        percent = nextPercent;
        return {
            tgId: m.tgId,
            firstName: m.firstName,
            isMe: Number(m.tgId) === myId,
            sharePct, cookedGrams,
            visualFraction: participants.length === 1 ? "вся порция" : formatVisualFraction(ratio)
        };
    });

    return {
        canScalePot: participants.length > 1 || (participants.length === 1 && potMultiplier !== 1),
        participants,
        eatingOutMembers,
        potMultiplier,
        totalCookedG,
        totalRawG,
        splits
    };
}

/**
 * Применяет общие блюда семьи к несъеденным слотам локального appState.weekPlan,
 * масштабируя их под личные калории текущего пользователя.
 */
export function applySharedMealsToLocalWeek() {
    const fam = familyStore.family;
    if (!fam?.sharedMeals || !Array.isArray(appState.weekPlan) || appState.weekPlan.length !== 7) return false;
    if (!famHooks.scaleMasterRecipeToMeal) return false;

    let changed = false;
    appState.weekPlan.forEach((dayObj, dIdx) => {
        if(getDateStrForWeekDay(dIdx,appState.weekStartDate)<getTodayStr())return;
        (dayObj.meals || []).forEach((meal, mIdx) => {
            if (meal.eaten || meal.prepared || meal.isOffPlan || meal.isExtra || meal.isPinned || appState.pinnedSlots?.[meal.name]) return;
            if (!isSlotSharedInFamily(meal.slotKey)) return;
            const shared = fam.sharedMeals[`${dIdx}:${meal.slotKey}`];
            if (!shared?.recipeId) return;
            if (meal.recipeId === shared.recipeId) return;

            const master = store.MASTER_RECIPES_DB.find(r => r.recipe_id === shared.recipeId);
            if (!master || !recipeMatchesUserConstraints(master, userForSlot(meal.slotKey))) return;
            const scaled = famHooks.scaleMasterRecipeToMeal(master, meal.name, meal.slotKey, meal.id, meal.kcal);
            dayObj.meals[mIdx] = scaled;
            changed = true;
        });
    });

    if (changed) {
        syncSelectedDayMeals();
        famHooks.rebuildGroceryList?.();
    }
    return changed;
}

export function isHeldPlanMeal(meal) {
    return isHeldMealForProfile(meal, userForSlot(meal?.slotKey, appState.user), store.MASTER_RECIPES_DB);
}

function aggregatePersonalGroceryUsage(needDays, plan = appState.weekPlan) {
    const map = new Map();
    if (!Array.isArray(appState.weekPlan)) return map;
    const today = getTodayStr();
    const week = appState.weekStartDate || getWeekStartDateStr();

    for (let dayIdx = 0; dayIdx < 7; dayIdx++) {
        const day = plan[dayIdx];
        if (!day) continue;
        const date = getDateStrForWeekDay(dayIdx, week);
        for (const meal of day.meals || []) {
            if (meal.isOffPlan) continue;
            const consumed = meal.prepared || (Boolean(meal.eaten) && date <= today);
            const planned = !meal.prepared && !meal.eaten && date >= today && needDays?.has(dayIdx) && !isHeldPlanMeal(meal);
            // Current restrictions govern new meals, never what was already eaten.
            if ((!consumed && !planned) || (isSlotSharedInFamily(meal.slotKey) && isMeEatingOut(date, meal.slotKey))) continue;

            for (const ing of meal.ingredients || []) {
                if (!ing?.name || ing.name === COOKING_WATER_NAME || ing.dept === "Собственные блюда") continue;
                if (meal.isCustom && !meal.homeRecipe && ing.name === meal.dishTitle) continue;
                const grams = toRawStoreGrams(ing);
                const { id, name } = groceryIdentity(ing.name, grams !== Math.round(Number(ing.weight ?? ing.amount_g) || 0));
                if (!id || !Number.isFinite(grams) || grams <= 0) continue;
                if (!map.has(id)) map.set(id, { n: name, d: ing.dept || "Бакалея и крупы", g: 0, w: week, u: 0 });
                map.get(id)[consumed ? "u" : "g"] += grams;
            }
        }
    }
    return map;
}

/** Raw-equivalent grams consumed at home this plan week, by canonical product ID. */
export function getPersonalGroceryConsumption(plan) {
    return new Map([...aggregatePersonalGroceryUsage(null, plan)].map(([id, item]) => [id, item.u]));
}

/**
 * g = still-planned raw grams, u = eaten at home in the whole plan week.
 * Even zero-demand rows must be sent when another family member could reuse a purchase.
 */
export function buildMyGroceryContribForWorker(daysIndices = null) {
    const needDays = new Set(Array.isArray(daysIndices) && daysIndices.length ? daysIndices : [0, 1, 2, 3, 4, 5, 6]);
    const rows = [...aggregatePersonalGroceryUsage(needDays).values()];
    // The Worker stores at most 120 rows; keep planned demand ahead of history-only rows.
    return [...rows.filter(row => row.g > 0), ...rows.filter(row => row.g === 0)].slice(0, 120);
}

/* =========================================================================
   HTTP-КЛИЕНТ ДЛЯ CLOUDFLARE WORKER (/family/*)
   ========================================================================= */
async function familyApiRequest(endpoint, method = "GET", body = null) {
    const membershipEpoch = familyMembershipEpoch;
    const base = getWorkerUrl().replace(/\/$/, "");
    if (!base) return { ok: false, error: "URL воркера не настроен" };
    if (!tg?.initData) {
        return { ok: false, offlineOrWeb: true, error: "Открой NutriX в Telegram, чтобы подключить режим «Семья»" };
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 9000);
    try {
        const res = await fetchWithTimeout(`${base}${endpoint}`, {
            method,
            headers: getWorkerHeaders(method === "POST"),
            body: method === "POST" ? JSON.stringify(body || {}) : undefined,
            signal: ctrl.signal
        });
        clearTimeout(timer);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
        return { ok: false, status: res.status, code: data.code, data, membershipEpoch, error: data.error || `Ошибка сервера (${res.status})` };
        }
        return { ok: true, data, membershipEpoch, endpoint };
    } catch (e) {
        clearTimeout(timer);
        return { ok: false, membershipEpoch, error: "Нет связи с сервером NutriX" };
    }
}

function handleFamilySnapshotResponse(res, silent = false) {
    if (res.membershipEpoch != null && res.membershipEpoch !== familyMembershipEpoch) {
        // A poll may have already confirmed the same explicit join/create/leave.
        return Boolean(res.ok && ["/family/create", "/family/join", "/family/leave"].includes(res.endpoint) &&
            String(res.data?.family?.id ?? "") === String(familyStore.family?.id ?? ""));
    }
    if (!res.ok) {
        familyStore.lastError = res.error || "";
        if (!silent && res.error) famHooks.onToast?.(res.error);
        return false;
    }
    if (res.data?.botUsername) familyStore.botUsername = res.data.botUsername;
    if ("family" in (res.data || {})) {
        const current = familyStore.family;
        const next = res.data.family;
        if (current && next && String(current.id) === String(next.id) &&
            Number.isFinite(current.serverTime) && Number.isFinite(next.serverTime) && next.serverTime < current.serverTime) {
            return false;
        }
        persistCachedFamily(next);
        if (res.data.family) {
            applySharedMealsToLocalWeek();
        }
        famHooks.rebuildGroceryList?.();
        famHooks.onFamilyChanged?.();
    }
    familyStore.lastError = "";
    return true;
}

export async function fetchFamilyState(silent = true) {
    const ticket = ++familyReadTicket;
    familyStore.loading = true;
    const res = await familyApiRequest("/family/me", "GET");
    if (ticket !== familyReadTicket) return false;
    familyStore.loading = false;
    return handleFamilySnapshotResponse(res, silent);
}

export async function createFamilyApi(name, sharedSlots = ["dinner"]) {
    const targetKcal = appState.activeTargets?.dailyKcal || appState.targets?.dailyKcal || 2000;
    const res = await familyApiRequest("/family/create", "POST", {
        name,
        sharedSlots,
        dailyKcal: targetKcal,
        mealsCount: appState.user?.mealsCount || 4,
        preferencesText: appState.user?.preferencesText || "",
        streakDays: appState.streakDays || 0
    });
    const ok = handleFamilySnapshotResponse(res, false);
    if (ok) {
        store.groceryScope = "family";
        syncMyFamilyProfile(false);
    }
    return ok;
}

export async function changeInviteApi(role,inviteCode){
    if(!isFamilyOwner())return false;
    const res=await familyApiRequest(inviteCode?"/family/revoke-invite":"/family/invite","POST",inviteCode?{inviteCode}:{role});
    return handleFamilySnapshotResponse(res,false);
}
export async function setGuestPortionsApi(body){
    if(!isFamilyActive()||shoppingOnly())return false;
    return handleFamilySnapshotResponse(await familyApiRequest("/family/guest-portions","POST",body),false);
}

export async function joinFamilyApi(inviteCode) {
    const cleanCode = String(inviteCode || "").trim().toUpperCase().replace(/^FAM_/, "");
    if (!cleanCode) {
        famHooks.onToast?.("Введи код приглашения");
        return false;
    }
    const res = await familyApiRequest("/family/join", "POST", {inviteCode:cleanCode});
    if([404,410].includes(res.status))clearPendingFamilyInvite();
    const ok = handleFamilySnapshotResponse(res, false);
    if (ok) {
        clearPendingFamilyInvite();
        store.groceryScope = "family";
        syncMyFamilyProfile(false);
    }
    return ok;
}

export async function leaveFamilyApi() {
    const res = await familyApiRequest("/family/leave", "POST", {});
    const ok = handleFamilySnapshotResponse(res, false);
    if (ok) {
        store.groceryScope = "personal";
        store.detailFamilyMode = false;
        stopFamilyGroceryPolling();
    }
    return ok;
}

export async function removeFamilyMemberApi(targetTgId) {
    const res = await familyApiRequest("/family/remove-member", "POST", { targetTgId });
    return handleFamilySnapshotResponse(res, false);
}

export async function updateFamilySettingsApi(patch) {
    const res = await familyApiRequest("/family/settings", "POST", patch);
    return handleFamilySnapshotResponse(res, false);
}

let _profileSyncTimer = null;
export function scheduleFamilyProfileSync(todayCompleted = false) {
    if (!isFamilyActive()) return;
    clearTimeout(_profileSyncTimer);
    _profileSyncTimer = setTimeout(() => syncMyFamilyProfile(todayCompleted), 1100);
}

export async function syncMyFamilyProfile(todayCompleted = false) {
    if (!isFamilyActive() || shoppingOnly() || !appState.user) return false;
    const targetKcal = appState.activeTargets?.dailyKcal || appState.targets?.dailyKcal || 2000;
    const res = await familyApiRequest("/family/sync-profile", "POST", {
        dailyKcal: targetKcal,
        mealsCount: appState.user.mealsCount || 4,
        preferencesText: appState.user.preferencesText || "",
        streakDays: appState.streakDays || 0,
        todayCompleted: Boolean(todayCompleted),
        groceryContrib: buildMyGroceryContribForWorker()
    });
    return handleFamilySnapshotResponse(res, true);
}

export async function syncSharedMealToFamily(dayIdx, slotKey, recipeId, dishTitle, opts = {}) {
    if (!isFamilyActive() || !isSlotSharedInFamily(slotKey)) return false;
    const res = await familyApiRequest("/family/shared-meals", "POST", {
        dayIndex: dayIdx,
        slotKey,
        recipeId,
        dishTitle,
        toggleCook: Boolean(opts.toggleCook),
        setCook: Boolean(opts.setCook)
    });
    return handleFamilySnapshotResponse(res, Boolean(opts.silent));
}

export async function toggleEatingOutApi(dateStr, slotKey) {
    if (!isFamilyActive()) return false;
    const nextOut = !isMeEatingOut(dateStr, slotKey);
    const res = await familyApiRequest("/family/eating-out", "POST", {
        dateStr,
        slotKey,
        isOut: nextOut
    });
    const ok = handleFamilySnapshotResponse(res, false);
    if (ok) syncMyFamilyProfile(false);
    return ok;
}

export async function startDinnerVoteApi(dayIdx, slotKey, candidates) {
    const res = await familyApiRequest("/family/vote/start", "POST", { dayIndex: dayIdx, slotKey, candidates });
    return handleFamilySnapshotResponse(res, false);
}

export async function castDinnerVoteApi(voteId, recipeId, score) {
    const res = await familyApiRequest("/family/vote/cast", "POST", { voteId, recipeId, score });
    if (res.status === 409) await fetchFamilyState(true);
    return handleFamilySnapshotResponse(res, false);
}

export async function applyDinnerVoteApi(voteId, recipeId, dishTitle) {
    const res = await familyApiRequest("/family/vote/apply", "POST", { voteId, recipeId, dishTitle });
    if (res.status === 409) await fetchFamilyState(true);
    return handleFamilySnapshotResponse(res, false);
}

function activeGroceryMutationScope() {
    const familyId = familyStore.family?.id, userId = getCurrentTgUserId();
    return familyId && userId ? { familyId, userId } : null;
}

function isGroceryMutationScope(scope) {
    const current = activeGroceryMutationScope();
    return Boolean(scope && current && String(scope.familyId) === String(current.familyId) &&
        String(scope.userId) === String(current.userId));
}

async function mutateFamilyGrocery(body, scope) {
    if (!isGroceryMutationScope(scope)) return false;
    const res = await familyApiRequest("/family/grocery/sync", "POST", {
        ...body, expectedFamilyId: scope.familyId
    });
    if (!isGroceryMutationScope(scope)) return false;
    if (res.status === 409 && res.code === "family_scope_changed") {
        void fetchFamilyState(true);
        return false;
    }
    if(res.status===409&&res.code==="grocery_conflict"){
        if(String(res.data?.family?.id)===String(scope.familyId))handleFamilySnapshotResponse({...res,ok:true},true);
        else await fetchFamilyState(true);
        return "conflict";
    }
    if (!res.ok || String(res.data?.family?.id) !== String(scope.familyId)) return false;
    return handleFamilySnapshotResponse(res, true);
}

export function syncFamilyGroceryCheckApi(itemKey, checked, scope = activeGroceryMutationScope()) {
    return mutateFamilyGrocery({ toggleCheck: true, itemKey, checked: Boolean(checked),requestId:scope?.requestId,expectedVersion:scope?.expectedVersion??0 }, scope);
}

export async function addFamilyUrgentItemApi(name, note = "", requestId, checked = false, scope = activeGroceryMutationScope()) {
    const added=await mutateFamilyGrocery({addUrgent:true,requestId,name,note},scope);
    if(added!==true||!checked)return added;
    const id=`${scope.familyId}:${scope.userId}:${requestId}`;
    return toggleFamilyUrgentItemApi(id,true,{...scope,requestId:requestId+"-check",expectedVersion:0});
}

export function toggleFamilyUrgentItemApi(urgentId, checked, scope = activeGroceryMutationScope()) {
    return mutateFamilyGrocery({ toggleUrgentId: urgentId, checked: Boolean(checked),requestId:scope?.requestId,expectedVersion:scope?.expectedVersion??0 }, scope);
}

export async function toggleFamilyInStoreApi(inStore) {
    if (!isFamilyActive()||shoppingOnly()) return false;
    const res = await familyApiRequest("/family/grocery/sync", "POST", {
        inStore: Boolean(inStore)
    });
    return handleFamilySnapshotResponse(res, false);
}

export async function clearFamilyGroceryChecksApi() {
    if (!isFamilyActive()) return false;
    const res = await familyApiRequest("/family/grocery/sync", "POST", { clearChecks: true });
    return handleFamilySnapshotResponse(res, true);
}

export async function notifyFamilyDinnerReadyApi(dishTitle, portions) {
    if (!isFamilyActive()) return { ok: false };
    return await familyApiRequest("/family/notify/dinner-ready", "POST", { dishTitle, portions });
}

export async function notifyFamilyAchievementApi(eventType, extra = {}) {
    if (!isFamilyActive()||shoppingOnly()) return false;
    const today = getTodayStr();
    const dedupKey = `${eventType}:${today}:${extra.days || ""}`;
    if (familyStore.notifiedStreaks[dedupKey]) return false;
    familyStore.notifiedStreaks[dedupKey] = true;

    const res = await familyApiRequest("/family/notify/achievement", "POST", Object.assign({ eventType }, extra));
    return Boolean(res.ok);
}

/* =========================================================================
   ЛЁГКИЙ LIVE-POLLING СЕМЕЙНОЙ КОРЗИНЫ (РАЗ В 4.5 СЕК)
   ========================================================================= */
let _familyPollTimer = null;

export function startFamilyGroceryPolling() {
    stopFamilyGroceryPolling();
    if (!isFamilyActive() || !tg?.initData) return;
    _familyPollTimer = setInterval(() => {
        if (document.visibilityState === "visible" && isFamilyActive()) {
            fetchFamilyState(true);
        }
    }, 4500);
}

export function stopFamilyGroceryPolling() {
    if (_familyPollTimer) {
        clearInterval(_familyPollTimer);
        _familyPollTimer = null;
    }
}
