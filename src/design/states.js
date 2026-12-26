import {nikoTicket} from "./family-profile.js"
import {renderIcon} from "../icons.js"

const q=(selector,root=document)=>root.querySelector(selector)

// Текст подтверждения приходит из того же обработчика, что и в системном окне.
export function confirmSheet(message,action,destructive=false){
  if(!window.HTMLDialogElement?.prototype.showModal)return window.confirm(message)
  if(q(".dt-confirm[open]"))return false
  const dialog=document.createElement("dialog")
  dialog.className="dt-confirm"
  dialog.setAttribute("aria-labelledby","dt-question")
  dialog.innerHTML='<form method="dialog"><h2 id="dt-question"></h2><p></p><div><button value="cancel" autofocus>Отмена</button><button value="accept"></button></div></form>'
  const title=q("h2",dialog)
  const copy=q("p",dialog)
  const accept=q('[value="accept"]',dialog)
  const split=message.indexOf("?")
  if(split>=0&&split<90){
    title.textContent=message.slice(0,split+1)
    copy.textContent=message.slice(split+1).trim()
  }else{
    title.textContent=action==="Продолжить"?"Изменения в меню":action==="Добавить в дневник"?"Проверь порцию":"Подтверди действие"
    copy.textContent=message
  }
  if(copy.textContent){copy.id="dt-question-copy";dialog.setAttribute("aria-describedby",copy.id)}
  accept.textContent=action
  accept.classList.toggle("dt-danger",destructive)
  dialog.addEventListener("click",event=>{if(event.target===dialog)dialog.close()})
  document.body.append(dialog)
  return new Promise(resolve=>{
    dialog.addEventListener("close",()=>{
      dialog.remove()
      resolve(dialog.returnValue==="accept")
    },{once:true})
    dialog.showModal()
  })
}

function services({fold,el,observe}){
  const panel=q("#admin-modal")
  const db=q("#db-modal")
  const worker=q("#worker-modal")
  const modals=[panel,db,worker]
  let active=null
  const opener=new WeakMap()
  function syncFocus(){
    const next=modals.filter(m=>!m.classList.contains("hidden")).at(-1)||null
    if(next===active)return
    const old=active
    const previous=old&&opener.get(old)
    if(next&&(!old||modals.indexOf(next)>modals.indexOf(old)))opener.set(next,document.activeElement)
    active=next
    for(const modal of modals){
      modal.inert=Boolean(next&&modal!==next&&!modal.classList.contains("hidden"))
      modal.setAttribute("aria-modal",String(modal===next))
    }
    const target=next?(next.contains(previous)?previous:q(".modal-title",next)):previous
    if(target?.isConnected)target.focus({preventScroll:true})
  }
  document.addEventListener("keydown",event=>{
    if(!active||q("dialog[open]"))return
    if(event.key==="Escape"){
      event.preventDefault()
      window.closeModal(active.id)
      return
    }
    if(event.key!=="Tab")return
    const items=[...active.querySelectorAll('button:not([disabled]),input:not([disabled]),summary,a[href]')].filter(e=>e.getClientRects().length&&e.tabIndex>=0)
    if(!items.length)return
    const index=items.indexOf(document.activeElement)
    if(index<0||(!event.shiftKey&&index===items.length-1)||(event.shiftKey&&index===0)){
      event.preventDefault()
      items[event.shiftKey?items.length-1:0].focus()
    }
  })
  for(const modal of modals){
    modal.classList.add("dt-planning-sheet","dt-service")
    modal.setAttribute("role","dialog")
    modal.setAttribute("aria-modal","true")
    const title=q(".modal-title",modal)
    title.id=modal.id+"-title"
    title.tabIndex=-1
    modal.setAttribute("aria-labelledby",title.id)
    observe(modal,()=>{
      if(!modal.classList.contains("hidden"))q(".modal-sheet",modal).scrollTop=0
      syncFocus()
    },{attributes:true,attributeFilter:["class"]})
  }
  q(".admin-badge-live",panel).textContent="Владелец"
  const kpis=q(".admin-kpi-grid",panel)
  const actions=[...panel.querySelectorAll(".admin-actions-grid")]
  const status=q("#adm-pro-status")
  const note=status.previousElementSibling
  const accessHeading=note.previousElementSibling
  const user=q("#adm-pro-user")
  const log=q("#adm-log-box")
  const tools=el("div","dt-service-links")
  const control=name=>q('[onclick^="'+name+'("]',panel)
  const refresh=control("refreshAdminStats")
  const cloud=control("inspectCloudStorageAdmin")
  const reset=control("resetAllAppStateAdmin")
  const base=control("openDbModal")
  const url=control("openWorkerModal")
  const check=control("simulateCheckInPromptAdmin")
  q("span",base).textContent="База рецептов"
  q("span",url).textContent="Адрес Worker"
  q("span",check).textContent="Напомнить о замере"
  q("span",cloud).textContent="Облако"
  q("span",reset).textContent="Сбросить данные на устройстве"
  q("#adm-worker-ping").previousElementSibling.textContent="Отклик Worker"
  q("#adm-db-count").previousElementSibling.textContent="Рецептов в памяти"
  q("#adm-online").parentElement.classList.add("dt-live")
  note.textContent="Отключение общего доступа сохранит оплаченные периоды и индивидуальные выдачи."
  accessHeading.before(tools)
  tools.append(base,url)
  accessHeading.textContent="Доступ к PRO"
  accessHeading.after(status)
  fold("Для всех пользователей",note,actions[0])
  fold("Для одного пользователя",user.previousElementSibling,user,actions[1])
  log.setAttribute("role","status")
  const diagnostics=log.previousElementSibling
  diagnostics.textContent="Диагностика"
  actions[2].replaceChildren(refresh,cloud)
  actions[3].replaceChildren(check,reset)
  kpis.after(diagnostics,actions[2],log)
  fold("Журнал запросов",log)
  for(const btn of [refresh,cloud])btn.addEventListener("click",()=>{log.closest("details").open=true})
  const controls=el("div","dt-service-local")
  actions[3].before(controls)
  controls.append(actions[3])
  fold("Действия на устройстве",controls)

  q(".modal-title",db).textContent="Мастер-база рецептов"
  q("#db-modal-status-text").textContent="Обнови базу из файлов NutriX или выбери JSON на устройстве. После загрузки приложение сохранит базу на этом устройстве."
  q(".science-box",db).classList.add("dt-register")
  q(".science-title",db).textContent="В памяти приложения"
  q("label",db).htmlFor="db-file-input"
  q(".btn-submit",db).textContent="Обновить базу"
  q("label",worker).htmlFor="worker-url-input"
  q(".modal-sub",worker).textContent="Этот адрес используется для расчёта КБЖУ и запросов к серверу NutriX."
  q("#worker-url-input").placeholder="https://api.example.org"
  q("#worker-url-input").spellcheck=false
  const header=q(".modal-title",worker)
  header.classList.add("dt-endpoint")
  header.insertAdjacentHTML("beforeend",renderIcon("sliders",{size:26}))
}

export function sharedStates(helpers){
  services(helpers)
  const {observe,el}=helpers
  const toast=q("#nx-toast")
  toast.setAttribute("role","status")
  toast.setAttribute("aria-atomic","true")
  q("#store-undo-text").setAttribute("role","status")
  q("#store-undo-text").setAttribute("aria-atomic","true")
  q("#store-offline-bar").setAttribute("role","status")
  q("#store-offline-bar span").textContent="Нет сети. Синхронизация приостановлена."
  const list=q("#recipes-catalog-list")
  observe(list,()=>{
    const hint=q(":scope > .hint-ref-box",list)
    if(!hint)return
    const retry=q("button",hint)
    const empty=hint.tagName==="P"
    hint.setAttribute("role","status")
    hint.classList.add("dt-result")
    if(empty){
      const reset=el("button","dt-reset-search","Очистить поиск")
      const input=q("#catalog-search-input")
      hint.replaceChildren(el("strong","","Ничего не найдено"),el("span","","Измени запрос или проверь выбранные фильтры и ограничения."))
      if(input.value){
        reset.type="button"
        reset.onclick=()=>{
          input.value=""
          input.dispatchEvent(new Event("input",{bubbles:true}))
          input.focus()
        }
        hint.append(reset)
      }
    }else if(retry){
      hint.replaceChildren(el("strong","","Не удалось загрузить продукты"),el("span","","Проверь подключение к интернету и повтори загрузку."),retry)
    }else hint.classList.add("dt-wait")
  })
  const box=q("#pantry-items-list")
  observe(box,()=>{
    const hint=q(".hint-ref-box",box)
    if(hint)hint.classList.add("dt-result")
  })
  const done=q("#groceries-container")
  observe(done,()=>{
    const hint=q(":scope > .hint-ref-box:only-child:not(.dt-ticket)",done)
    if(hint)nikoTicket(hint,"grocery-check")
  })
}
