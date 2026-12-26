import {renderIcon} from "../icons.js"

// Только локальный просмотр. Формы, обработчики и данные остаются у клиента.
export function nikoTicket(box,pose){
  const img=document.createElement("img")
  img.className="dt-niko"
  img.alt=""
  img.src="./assets/niko/"+pose+".webp"
  box.classList.add("dt-ticket")
  box.append(img)
}

export function familyAndProfile(observe){
  const q=s=>document.querySelector(s)
  for(const modal of document.querySelectorAll("#family-modal,#family-join-prompt-modal,#family-vote-modal")){
    modal.classList.add("dt-planning-sheet","dt-family")
    modal.querySelector(".family-code-box")?.classList.add("dt-ticket")
    const heading=modal.querySelector(".sheet-handle + .nx-row-between")
    if(heading){
      const close=document.createElement("button")
      close.type="button"
      close.className="nx-scanner-close"
      close.setAttribute("aria-label","Закрыть")
      close.innerHTML=renderIcon("close",{size:18})
      close.onclick=()=>window.closeModal(modal.id)
      heading.append(close)
    }
  }
  for(const id of ["family-create-name","family-join-code-input"]){
    const field=q("#"+id).closest(".form-group")
    field.querySelector("label").htmlFor=id
    nikoTicket(field,id==="family-create-name"?"guide":"idle")
  }
  q("#family-join-code-input").placeholder="A7K9P2"
  q(".family-invite-hint").textContent="Отправь ссылку в Telegram. Чтобы вступить в семью, нужно подтвердить приглашение в NutriX."
  q("#family-manage-pane .family-code-box button span").textContent="Копировать"
  q("#fam-pane-create .hint-ref-box").textContent="Близкие смогут присоединиться по ссылке или коду. У каждого останется своя норма КБЖУ."
  q("#fam-pane-join .hint-ref-box").textContent="Попроси у создателя семьи код из раздела «Семья» или ссылку в Telegram."

  const card=q("#wizard-card-container")
  q("#onboarding-view").classList.add("dt-wizard")
  observe(card,()=>{
    const title=card.querySelector(".wizard-q-title")
    if(!title)return
    const head=document.createElement("header")
    const badge=card.querySelector(".wizard-badge")
    badge.before(head)
    head.append(badge,title,card.querySelector(".wizard-q-desc"))
    nikoTicket(head,card.querySelector(".big-num-box,.wizard-bio-grid")?"set-goal":"guide")
    if(!card.closest(".dt-single")){
      card.querySelectorAll(".wizard-gender-btn,.meals-pill-btn,.q-chip").forEach(button=>{
        button.setAttribute("aria-pressed",String(button.classList.contains("active")))
      })
    }
    card.querySelectorAll(".choice-card").forEach(choice=>{
      choice.tabIndex=0
      choice.setAttribute("role","button")
      choice.setAttribute("aria-pressed",String(choice.classList.contains("active")))
      choice.onkeydown=e=>{
        if(e.key!=="Enter"&&e.key!==" ")return
        e.preventDefault()
        const index=[...card.querySelectorAll(".choice-card")].indexOf(choice)
        choice.click()
        card.querySelectorAll(".choice-card")[index]?.focus({preventScroll:true})
      }
    })
  })

  // Встроенный документ загружается из сборки. Сохраняем якоря и исходный текст.
  document.addEventListener("load",e=>{
    if(!e.target.matches?.('dialog > iframe[title="Документы NutriX"][srcdoc]'))return
    const root=e.target.contentDocument?.documentElement
    if(!root)return
    const theme=getComputedStyle(document.documentElement)
    for(const [key,token] of Object.entries({bg:"bg",card:"surface",text:"text",accent:"text",muted:"text-muted",border:"border"})){
      root.style.setProperty("--"+key,theme.getPropertyValue("--nx-"+token))
    }
  },true)
}

export function styleFamilyTools(sheet){
  const find=s=>sheet.querySelector(s)
  const pot=find(".nx-pot-controls")
  const support=find("#nx-sup-text")
  const ticket=find(".nx-smart-badge")?.textContent.startsWith("Тикет #")
  if(!pot&&!support&&!ticket&&!find("#nx-push-save,.nx-legal-hub-list"))return false
  sheet.classList.add("dt-planning-sheet","dt-family-tools")
  find(".nx-smart-hero-row")?.classList.add("dt-ticket")
  if(pot){
    const range=find(".nx-budget-range-wrap")
    range.classList.add("dt-ticket")
    find(".nx-pot-presets").classList.add("nx-budget-presets")
  }
  if(support){
    support.setAttribute("aria-label","Вопрос в поддержку")
    find("#nx-sup-status").setAttribute("role","status")
  }
  return true
}
