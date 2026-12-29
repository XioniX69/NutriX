import {appState,store,getCurrentTgUserId,haptic,hapticSelect,NutriXPerf,saveState} from "./storage.js";
import {getTodayDayIndex,getWeekStartDateStr,WEEK_DAYS,escapeHtml,escapeInlineJsString} from "./math.js";
import {isSlotPinned,previewGroceries} from "./planner.js";
import {showToast,renderApp,closeModal,openFamilyModal} from "./ui.js";
import {eligibleDinners,pickDinnerVoteCandidates,voteLeader,scores} from "./weeklyTools.js";
import {familyStore,isFamilyActive,isSlotSharedInFamily,fetchFamilyState,startDinnerVoteApi,castDinnerVoteApi,applyDinnerVoteApi,scheduleFamilyProfileSync} from "./family.js";
import {compareGroceries} from "./dayChange.js";

function available(day){
    if(!isSlotSharedInFamily("dinner")||appState.weekStartDate!==getWeekStartDateStr()||day<getTodayDayIndex())return false;
    const m=appState.weekPlan?.[day]?.meals.find(x=>x.slotKey==="dinner"&&!x.isExtra&&!x.isOffPlan);
    return !!m&&!m.eaten&&!m.prepared&&!m.isPinned&&!isSlotPinned(m.name);
}

export function openDinnerVoteModal(){
    if(!isFamilyActive()){openFamilyModal();return;}
    renderDinnerVoteModal();
    document.getElementById("family-vote-modal")?.classList.remove("hidden");
    fetchFamilyState(true).then(renderDinnerVoteModal);
    haptic("light");
}
function renderDinnerVoteModal() {
    const bodyEl = document.getElementById("family-vote-body");
    const dayPill = document.getElementById("family-vote-day-pill");
    const applyBtn = document.getElementById("family-vote-apply-btn");
    if (!bodyEl) return;

    document.getElementById("family-vote-sub").textContent="Меню изменится после выбора лидера.";
    const fam = familyStore.family;
    const vote = fam?.activeVote;
    const dayIdx = vote?.status==="open" ? vote.dayIndex : store.selectedDayIndex;
    if (dayPill) dayPill.innerText = WEEK_DAYS[dayIdx]?.full || "Сегодня";

    if (!vote || vote.status !== "open" || !vote.candidates?.length) {
        applyBtn?.classList.add("hidden");
        bodyEl.innerHTML = `
            <div class="hint-ref-box nx-text-center">
                Нажмите «Новые варианты», чтобы выбрать из двух ужинов.
            </div>`;
        return;
    }

    const myIdStr = String(fam.myTgId || getCurrentTgUserId() || "");
    const myVotes = vote.votes?.[myIdStr] || {};

    const scored=scores(vote);
    const best=voteLeader(vote);
    applyBtn?.classList.toggle("hidden",!best||!available(dayIdx));
    document.getElementById("family-vote-sub").textContent=best?
        (available(dayIdx)?"Покупки изменятся после выбора лидера.":"Этот ужин уже нельзя заменить."):
        "Для выбора нужен один лидер с положительной оценкой.";

    bodyEl.innerHTML = scored.map(({ cand, total, voters }) => {
        const myChoice = myVotes[cand.recipe_id];
        const isLeader = cand===best;
        return `
            <div class="vote-option-card ${isLeader ? "leader" : ""}">
                <div class="nx-row-between">
                    <div class="cloud-sync-title">${escapeHtml(cand.title_ru)}</div>
                    <span class="precision-pill">${total > 0 ? `+${total}` : total}</span>
                </div>
                <div class="ing-meta">${Number(cand.kcal)} ккал · ${Number(cand.time_min)>0?Number(cand.time_min)+" мин":"время неизвестно"}${voters ? ` · голосов: ${voters}` : ""}</div>
                <div class="vote-btns-row">
                    <button type="button" class="vote-btn ${myChoice === 2 ? "active" : ""}" onclick="castFamilyVoteClick('${escapeInlineJsString(vote.id)}', '${escapeInlineJsString(cand.recipe_id)}', 2)">Хочу</button>
                    <button type="button" class="vote-btn ${myChoice === 1 ? "active" : ""}" onclick="castFamilyVoteClick('${escapeInlineJsString(vote.id)}', '${escapeInlineJsString(cand.recipe_id)}', 1)">Нормально</button>
                    <button type="button" class="vote-btn dislike ${myChoice === -1 ? "active" : ""}" onclick="castFamilyVoteClick('${escapeInlineJsString(vote.id)}', '${escapeInlineJsString(cand.recipe_id)}', -1)">Не сегодня</button>
                </div>
            </div>`;
    }).join("");
}

export async function startNewFamilyDinnerVote() {
    if(!available(store.selectedDayIndex)){showToast("Выберите день с общим ужином, который можно заменить");return;}
    const cands = pickDinnerVoteCandidates();
    if (cands.length < 2) { showToast("Недостаточно рецептов для голосования"); return; }
    const ok = await startDinnerVoteApi(store.selectedDayIndex, "dinner", cands);
    if (ok) {
        renderDinnerVoteModal();
        renderApp();
        showToast("Голосование открыто");
        haptic("medium");
    }
}

export async function castFamilyVoteClick(voteId, recipeId, score) {
    await castDinnerVoteApi(voteId, recipeId, score);
    renderDinnerVoteModal();
    hapticSelect();
}

export async function applyFamilyVoteWinner() {
    const vote = familyStore.family?.activeVote;
    if (!vote?.candidates?.length) return;
    const best=voteLeader(vote);
    const recipe=best&&eligibleDinners().find(r=>r.recipe_id===best.recipe_id);
    if(!recipe||vote.status!=="open"||!available(vote.dayIndex)){
        showToast("Проверьте выбор и ограничения для ужина");
        renderDinnerVoteModal();return;
    }
    const before=previewGroceries(null,null,7);
    const ok=await applyDinnerVoteApi(vote.id,best.recipe_id,recipe.title_ru);
    if(!ok){renderDinnerVoteModal();return;}
    closeModal("family-vote-modal");
    scheduleFamilyProfileSync();
    saveState();
    renderApp();
    const diff=compareGroceries(before,previewGroceries(null,null,7));
    const cost=diff.rub==null?"":(" · "+(diff.rub>0?"+":"")+diff.rub+" ₽");
    showToast("Ужин выбран. Изменений в покупках · "+diff.changes.length+cost);
    NutriXPerf.notify("success");
}
