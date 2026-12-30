import {tg,getCurrentTgUserId,haptic,hapticSelect,NutriXPerf} from "./storage.js";
import {getTodayStr,escapeHtml} from "./math.js";
import {renderIcon} from "./icons.js";
import {maybeShowNikoHint,showNikoMoment} from "./mascot.js";
import {renderApp,showToast,closeModal,askForConfirmation} from "./ui.js";
import {familyStore,fetchFamilyState,isFamilyActive,isFamilyOwner,getMyFamilyMember,shoppingOnly,changeInviteApi,familyInviteLink,parseFamilyInvite,
    createFamilyApi,joinFamilyApi,leaveFamilyApi,removeFamilyMemberApi,updateFamilySettingsApi} from "./family.js";

const familyDraftSlots=["dinner"];
const roleName=role=>role==="shopper_only"?"Только покупки":"Участник семьи";
export async function newFamilyInvite(role,btn){
    if(familyStore.family?.invites?.some(i=>i.role===role&&i.expiresAt>Date.now())
        &&!await askForConfirmation("Предыдущая ссылка для этой роли перестанет действовать.","Заменить"))return;
    btn.disabled=true;
    try{
        if(await changeInviteApi(role))renderFamilyModal();
    }finally{btn.disabled=false;}
}
function invitations(fam,owner){
    const box=document.getElementById("family-invitations");
    const list=document.getElementById("family-invite-list");
    box.hidden=!owner;
    list.replaceChildren();
    if(!owner)return;
    for(const invite of fam.invites||[]){
        const {inviteCode,expiresAt,role}=invite;
        if(!/^[A-F0-9]{16}$/.test(inviteCode)||!(expiresAt>Date.now()))continue;
        const row=document.createElement("div");
        row.className="family-invite-hint";
        const label=document.createElement("p");
        label.textContent=roleName(role)+" · до "+new Date(expiresAt).toLocaleString("ru-RU",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"});
        const code=document.createElement("code");
        code.textContent=inviteCode;
        const controls=document.createElement("div");
        row.append(label,code,controls);
        const link=familyInviteLink(inviteCode);
        function control(name,run){
            const btn=document.createElement("button");
            btn.type="button";btn.className="btn-small";btn.textContent=name;
            btn.onclick=async()=>{
                if(!isFamilyOwner()||expiresAt<=Date.now()||familyStore.family?.id!==fam.id||!familyStore.family.invites?.some(i=>i.inviteCode===inviteCode&&i.role===role)){
                    renderFamilyModal();showToast("Приглашение больше не действует");return;
                }
                btn.disabled=true;
                try{await run();}finally{btn.disabled=false;}
            };
            controls.append(btn);
        }
        async function copy(value){
            try{
                await navigator.clipboard.writeText(value);
                showToast(value===link?"Ссылка скопирована":"Код скопирован");
            }catch{
                if(!row.isConnected)return;
                const field=row.querySelector("input")||document.createElement("input");
                field.readOnly=true;field.className="form-input";field.value=value;
                field.setAttribute("aria-label",value===link?"Ссылка для приглашения":"Код приглашения");
                row.append(field);field.focus();field.select();
                showToast("Скопируйте выделенный текст");
            }
        }
        if(link){
            if(tg?.openTelegramLink||navigator.share)control("Отправить ссылку",async()=>{
                const detail=role==="shopper_only"?"Список товаров и отметки покупок":"Общие блюда, порции и покупки";
                const text="NutriX · "+detail+"\nКод приглашения · "+inviteCode;
                try{
                    if(tg?.openTelegramLink)tg.openTelegramLink("https://t.me/share/url?url="+encodeURIComponent(link)+"&text="+encodeURIComponent(text));
                    else await navigator.share({text,url:link});
                }catch(error){if(error.name!=="AbortError")await copy(link);}
            });
            control("Копировать ссылку",()=>copy(link));
        }
        control("Копировать код",()=>copy(inviteCode));
        control("Отозвать",async()=>{if(await changeInviteApi(role,inviteCode))renderFamilyModal();});
        list.append(row);
    }
}
export function displayFamilyPanel() {
    renderFamilyModal();

    if (tg?.initData) fetchFamilyState(true).then(() => renderFamilyModal());
    if (isFamilyActive()&&!shoppingOnly()) maybeShowNikoHint("family");
    haptic("light");
}

export function switchFamilySetupTab(tab) {
    const isCreate = tab !== "join";
    document.getElementById("fam-tab-create")?.classList.toggle("active", isCreate);
    document.getElementById("fam-tab-join")?.classList.toggle("active", !isCreate);
    document.getElementById("fam-pane-create")?.classList.toggle("hidden", !isCreate);
    document.getElementById("fam-pane-join")?.classList.toggle("hidden", isCreate);
    hapticSelect();
}

export function toggleFamilyDraftSlot(slotKey, btnEl) {
    const idx = familyDraftSlots.indexOf(slotKey);
    if (idx >= 0) {
        if (familyDraftSlots.length > 1) familyDraftSlots.splice(idx, 1);
    } else {
        familyDraftSlots.push(slotKey);
    }
    document.querySelectorAll("#family-create-slots .family-slot-pill").forEach(el => {
        el.classList.toggle("active", familyDraftSlots.includes(el.dataset.slot));
    });
    hapticSelect();
}

export async function submitCreateFamily() {
    const name = (document.getElementById("family-create-name")?.value || "Наша кухня").trim();
    const btn = document.getElementById("family-create-submit-btn");
    if (btn) { btn.disabled = true; btn.innerText = "Создаём семью…"; }
    const ok = await createFamilyApi(name, familyDraftSlots.slice());
    if (btn) { btn.disabled = false; btn.innerText = "Создать семью"; }
    if (ok) {
        renderFamilyModal();
        renderApp();
        showToast(`Семья «${familyStore.family?.name || name}» создана`);
        NutriXPerf.notify("success");
    }
}

export async function submitJoinFamilyByCode() {
    const field = document.getElementById("family-join-code-input");
    const code = parseFamilyInvite(field?.value);
    if (!code) {
        showToast("Вставьте ссылку NutriX или код из 16 знаков");
        field?.focus();
        return;
    }
    const btn = document.getElementById("family-join-submit-btn");
    if (btn) { btn.disabled = true; btn.innerText = "Подключаемся…"; }
    const ok = await joinFamilyApi(code);
    if (btn) { btn.disabled = false; btn.innerText = "Присоединиться к семье"; }
    if (ok) {
        field.value="";
        renderFamilyModal();
        renderApp();
        showToast(shoppingOnly()?"Доступны общие покупки":`Ты в семье «${familyStore.family?.name || "Семья"}»`);
        NutriXPerf.notify("success");
        if(!shoppingOnly())setTimeout(() => showNikoMoment("family_joined"), 260);
    }
}

export function renderFamilyModal() {
    const setupPane = document.getElementById("family-setup-pane");
    const managePane = document.getElementById("family-manage-pane");
    const titleEl = document.getElementById("family-modal-title");
    const subEl = document.getElementById("family-modal-sub");
    const coopPill = document.getElementById("family-coop-pill");
    if (!setupPane || !managePane) return;

    if (!isFamilyActive()) {
        invitations(null,false);
        document.getElementById("family-members-list").replaceChildren();
        setupPane.classList.remove("hidden");
        managePane.classList.add("hidden");
        coopPill?.classList.add("hidden");
        if (titleEl) titleEl.innerText = "Режим «Семья»";
        if (subEl) subEl.innerText = "Участники видят общие блюда, порции и покупки. Покупатель видит только список.";
        return;
    }

    const fam = familyStore.family;
    const owner = isFamilyOwner();
    const me = getMyFamilyMember();
    const myId = Number(fam.myTgId || getCurrentTgUserId());

    setupPane.classList.add("hidden");
    managePane.classList.remove("hidden");
    invitations(fam,owner);
    document.getElementById("family-member-controls").hidden=shoppingOnly();
    if(shoppingOnly()){
        titleEl.innerText="Только покупки";
        subEl.innerText="Можно смотреть общий список и отмечать купленные товары.";
        document.getElementById("family-members-list").replaceChildren();
        coopPill?.classList.add("hidden");
        return;
    }
    if (titleEl) titleEl.innerText = fam.name;
    if (subEl) subEl.innerText = "Общие блюда и покупки";
    if (coopPill) {
        coopPill.innerText = `Co-op ${fam.coopStreak || 0} дн.`;
        coopPill.classList.remove("hidden");
    }

    const cntEl = document.getElementById("family-members-count");
    if (cntEl) cntEl.innerText = String(fam.members?.length || 1);

    const listEl = document.getElementById("family-members-list");
    if (listEl) {
        const today = getTodayStr();
        listEl.innerHTML = (fam.members || []).map(m => {
            const isMe = Number(m.tgId) === myId;
            const roleLbl = m.role === "owner" ? "Создатель" : (m.role === "shopper_only" ? "Только покупки" : "Участник");
            const doneToday = m.lastDayDoneDate === today;
            const statusParts = [roleLbl];
            if (m.inStore) statusParts.push("в магазине");
            else if (doneToday) statusParts.push("план дня закрыт");
            if (m.streakDays > 0) statusParts.push(`серия ${m.streakDays} дн.`);

            const delBtn = (owner && !isMe)
                ? `<button type="button" class="saved-meal-del" title="Удалить из семьи" aria-label="Удалить" onclick="removeFamilyMemberClick(${Number(m.tgId)})">${renderIcon("close", { size: 14 })}</button>`
                : "";
            const initial = (m.firstName || "U")[0].toUpperCase();
            return `
                <div class="family-member-row">
                    <div class="nx-row nx-minw0">
                        <div class="family-avatar">${escapeHtml(initial)}</div>
                        <div class="nx-minw0">
                            <div class="cloud-sync-title">${escapeHtml(m.firstName)}${isMe ? " (ты)" : ""}</div>
                            <div class="ing-meta">${escapeHtml(statusParts.join(" · "))}</div>
                        </div>
                    </div>
                    ${delBtn}
                </div>`;
        }).join("");
    }

    const shared = Array.isArray(fam.sharedSlots) ? fam.sharedSlots : ["dinner"];
    document.querySelectorAll("#family-manage-slots .family-slot-pill").forEach(el => {
        el.classList.toggle("active", shared.includes(el.dataset.slot));
        el.disabled=!owner;
    });

    const winsCb = document.getElementById("family-share-wins-cb");
    if (winsCb) winsCb.checked = me ? Boolean(me.shareWins) : true;

}

export async function refreshFamilyNow() {
    const ok = await fetchFamilyState(false);
    renderFamilyModal();
    if (ok) showToast("Данные семьи обновлены");
    haptic("light");
}

export async function toggleFamilyLiveSlot(slotKey) {
    if (!isFamilyActive()) return;
    const cur = Array.isArray(familyStore.family.sharedSlots) ? familyStore.family.sharedSlots.slice() : ["dinner"];
    const idx = cur.indexOf(slotKey);
    if (idx >= 0) cur.splice(idx, 1);
    else cur.push(slotKey);
    const ok = await updateFamilySettingsApi({ sharedSlots: cur });
    if (ok) {
        renderFamilyModal();
        renderApp();
        showToast("Общие приёмы пищи обновлены");
    }
    hapticSelect();
}

export async function toggleFamilyShareWins(checked) {
    const ok = await updateFamilySettingsApi({ shareWins: Boolean(checked) });
    if (ok) showToast(checked ? "Нико будет делиться твоими победами" : "Уведомления о победах выключены");
    hapticSelect();
}

export async function removeFamilyMemberClick(targetTgId) {
    if (!await askForConfirmation("Удалить участника из семьи?", "Удалить", true)) return;
    const ok = await removeFamilyMemberApi(targetTgId);
    if (ok) {
        renderFamilyModal();
        renderApp();
        showToast("Участник удалён из семьи");
    }
}

export async function confirmLeaveFamily() {
    if (!await askForConfirmation("Выйти из текущей семьи? Твоё личное меню и прогресс сохранятся.", "Выйти", true)) return;
    const ok = await leaveFamilyApi();
    if (ok) {
        renderFamilyModal();
        renderApp();
        closeModal("family-modal");
        showToast("Ты вышел(ла) из семьи");
    }
}
