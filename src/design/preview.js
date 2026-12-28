import "./preview.css"
import "./shape.css"
import "./intro.css"
import "./states.css"
import "./polish.css"
import {sharedStates} from "./states.js"
import {intro,stylePro,styleQuiz,styleTour} from "./intro.js"
import {familyAndProfile,styleFamilyTools} from "./family-profile.js"
import {renderIcon} from "../icons.js"
import {appState,store,getDayNutritionStats,STORAGE_KEY} from "../storage.js"
import {getGroceryPurchaseRow,groceryPriceLabel} from "../planner.js"
import {getTodayDayIndex,getDateStrForWeekDay,getTodayStr,pluralRu} from "../math.js"
import {isHeldPlanMeal} from "../family.js"
import {fronds,ingredients,sunset,waves,motif} from "./decorations.js"

const q=(s,root=document)=>root.querySelector(s)
const el=(tag,cls,text)=>{
  const node=document.createElement(tag)
  node.className=cls
  if(text)node.textContent=text
  return node
}
function fold(title,...nodes){
  const box=el("details","dt-fold")
  box.append(el("summary","",title))
  nodes[0].before(box)
  box.append(...nodes)
  return box
}
function observe(target,fn,options={childList:true}){
  new MutationObserver(fn).observe(target,options)
  fn()
}
function setupNav(){
  const cart=q("#nut-sub-groceries"),menu=q("#nav-nutrition"),screen=q("#tab-nutrition")
  const settings=q("#tab-meal-settings")
  cart.className="nav-item"
  cart.innerHTML=renderIcon("cart",{size:22})+"<span>Покупки</span>"
  cart.onclick=()=>window.switchTab("nutrition","groceries")
  menu.onclick=()=>window.switchTab("nutrition","diary")
  q("#nav-meal-settings").replaceWith(cart)
  const tools=q("#btn-hide-checked")
  q(".nut-head-actions").append(tools)
  function sync(){
    const visible=!screen.classList.contains("hidden")
    const shopping=!q("#subtab-groceries").classList.contains("hidden")
    screen.classList.toggle("dt-shopping",shopping)
    q(".nx-h1",screen).textContent=shopping?"Покупки":"Меню"
    for(const tab of [cart,menu]){
      const active=visible ? shopping===(tab===cart) : tab===menu&&!settings.classList.contains("hidden")
      tab.classList.toggle("active",active)
      if(active)tab.setAttribute("aria-current","page")
      else tab.removeAttribute("aria-current")
    }
  }
  // При повторном нажатии «Покупки» базовый switchTab активирует «Меню»,
  // хотя видимость разделов остаётся прежней.
  for(const node of [screen,settings,q("#subtab-groceries"),menu,cart])observe(node,sync,{attributes:true,attributeFilter:["class"]})
}

function layoutEditor(blocks,controls){
  const dialog=el("dialog","dt-editor")
  dialog.setAttribute("aria-label","Настроить главную")
  document.body.append(dialog)
  const trigger=el("button","dt-settings")
  trigger.setAttribute("aria-label","Настроить главную")
  trigger.innerHTML=renderIcon("sliders",{size:21})
  q(".nx-home-head").append(trigger)
  const profile=el("button","dt-customize","Настроить главную")
  profile.insertAdjacentHTML("afterbegin",renderIcon("sliders",{size:16}))
  q("#tab-profile .nx-screen-head").append(profile)
  const root=el("div","dt-blocks")
  blocks[0][2].before(root)
  const key=STORAGE_KEY+":home-layout"
  const defaults=blocks.map(([id,label,node])=>({id,label,node,show:true}))
  let current=defaults
  try{
    const saved=JSON.parse(localStorage.getItem(key))
    if(Array.isArray(saved)){
      const byId=new Map(defaults.map(item=>[item.id,item]))
      const restored=[]
      for(const row of saved){
        if(!byId.has(row?.id)||typeof row.show!=="boolean")continue
        restored.push({...byId.get(row.id),show:row.show})
        byId.delete(row.id)
      }
      restored.push(...byId.values())
      if(restored.some(item=>item.show))current=restored
    }
  }catch{}
  function display(){
    for(const item of current){
      item.node.hidden=!item.show
      root.append(item.node)
      if(item.node.classList.contains("nx-next-meal"))root.append(controls)
    }
  }
  display()
  trigger.onclick=profile.onclick=()=>{
    let draft=current.map(item=>({...item}))
    const rows=el("div","dt-order")
    const save=el("button","nx-cta-pill","Сохранить")
    const reset=el("button","text-btn","По умолчанию")
    const cancel=el("button","text-btn","Отмена")
    const valid=()=>{save.disabled=!draft.some(item=>item.show)}
    function draw(){
      rows.replaceChildren()
      draft.forEach((item,i)=>{
        const row=el("div","dt-option"),label=el("label",""),input=el("input","")
        input.type="checkbox"
        input.checked=item.show
        input.onchange=()=>{item.show=input.checked;valid()}
        label.append(input,item.label)
        row.append(label)
        for(const dir of [-1,1]){
          const btn=el("button","",dir<0?"↑":"↓")
          btn.setAttribute("aria-label",item.label+(dir<0?" выше":" ниже"))
          btn.disabled=!draft[i+dir]
          btn.onclick=()=>{
            draft.splice(i+dir,0,...draft.splice(i,1))
            draw()
            const buttons=rows.children[i+dir].querySelectorAll("button")
            const same=buttons[dir<0?0:1]
            ;(same.disabled?buttons[dir<0?1:0]:same).focus()
          }
          row.append(btn)
        }
        rows.append(row)
      })
      valid()
    }
    save.onclick=()=>{
      current=draft
      display()
      try{localStorage.setItem(key,JSON.stringify(current.map(({id,show})=>({id,show}))))}catch{}
      dialog.close()
    }
    reset.onclick=()=>{draft=defaults.map(item=>({...item}));draw()}
    cancel.onclick=()=>dialog.close()
    const actions=el("div","dt-between")
    actions.append(reset,cancel)
    dialog.replaceChildren(el("h2","","Настроить главную"),rows,save,actions)
    draw()
    dialog.showModal()
  }
}

function home(){
  const balance=q(".nx-ring-card"),macros=q(".nx-hero-macros"),meal=q(".nx-next-meal")
  const water=q(".nx-bento-tile--water"),activity=q(".nx-bento-tile--act")
  balance.after(macros)
  balance.insertAdjacentHTML("afterbegin",fronds)
  ;[...macros.children].forEach((col,i)=>col.insertAdjacentHTML("afterbegin",ingredients[i]))
  meal.insertAdjacentHTML("afterbegin",sunset)
  observe(q("#home-meals-preview"),()=>{
    const card=q("#home-meals-preview .nx-meal-card-lg")
    if(card)formatMeal(card,true)
  })
  water.insertAdjacentHTML("afterbegin",waves)
  q(".nx-bento-chip",water).insertAdjacentHTML("afterbegin",renderIcon("droplet",{size:16}))
  const ring=q(".nx-ring-svg")
  for(const circle of ring.querySelectorAll("circle")){
    const arc=document.createElementNS(ring.namespaceURI,"path")
    for(const attr of ["id","class","stroke-dashoffset","stroke-dasharray","pathLength"]){
      if(circle.hasAttribute(attr))arc.setAttribute(attr,circle.getAttribute(attr))
    }
    arc.setAttribute("d","M40 156a82 82 0 1 1 116 0")
    if(circle.id)arc.setAttribute("pathLength","515.22")
    circle.replaceWith(arc)
  }
  const controls=fold("Ввод и подбор еды",...document.querySelectorAll("#tab-home .nx-tools-group, #tab-home .nx-action-strip"))
  controls.classList.add("dt-food-tools")
  const pair=q(".nx-bento-pair")
  pair.before(water,activity)
  pair.remove()
  layoutEditor([["balance","Баланс калорий",balance],["macros","БЖУ",macros],["meal","Ближайшее блюдо",meal],["water","Вода",water],["activity","Активность",activity],["streak","Серия дней",q("#home-streak-tree-card")]],controls)
}

function formatMeal(card,primary){
  const title=q(".mc-dish-title",card)
  const detail=q('[data-act="detail"]',card)
  detail.className="mc-dish-title"
  detail.textContent=title.textContent
  detail.setAttribute("aria-label","Открыть рецепт · "+title.textContent)
  title.replaceWith(detail)
  const slot=q(".mc-slot-label",card)
  const mark=q(".mc-eat-toggle",card)
  mark.setAttribute("aria-label",(card.classList.contains("eaten")?"Снять отметку":"Отметить")+" · "+slot.textContent)
  const meta=q(".mc-meta-right",card)
  meta.textContent=q(".mc-kcal-pill",card).textContent+" · "+meta.textContent
  q(".mc-header-info",card).append(meta)
  if(!primary&&!card.querySelector('[data-act="delete"]')){
    card.classList.add("dt-compact")
    q(".mc-top",card).prepend(mark)
    q(".mc-top",card).append(q(".mc-icon-actions",card))
    if(!card.classList.contains("eaten"))q(".mc-eat-check-dot",card).innerHTML=renderIcon("plus",{size:16})
  }
}

function diary(){
  const full=q(".nx-day-energy-compact")
  const facts=fold("БЖУ за день",q(".day-macros-inline",full),q("#nut-plan-summary"))
  facts.classList.add("dt-facts")
  const plan=el("div","dt-plan")
  q(".nx-bento-metric",full).append(plan)
  const meals=q("#meals-container")
  observe(meals,()=>{
    if(!appState.user)return
    const stats=getDayNutritionStats(store.selectedDayIndex)
    const held=appState.meals?.some(isHeldPlanMeal)
    plan.hidden=!!held
    if(held)facts.open=true
    else plan.textContent="В меню "+stats.planned.kcal.toLocaleString("ru-RU")+" ккал"
    const next=store.selectedDayIndex===getTodayDayIndex()?q(".nx-meal-card-lg:not(.eaten)",meals):null
    for(const card of meals.querySelectorAll(".nx-meal-card-lg")){
      formatMeal(card,card===next)
      const slot=q(".meal-slot-icon",card)
      const i=["breakfast","lunch","dinner","snack"].findIndex(cls=>slot?.classList.contains(cls))
      if(i>=0)card.insertAdjacentHTML("afterbegin",motif(i))
      if(card===next){
        card.classList.add("dt-next")
        const label=q(".mc-slot-label",card)
        label.textContent=label.textContent.split(" · ")[0]
        label.append(el("span","dt-next-tag","Следующий приём"))
        const niko=el("img","dt-niko")
        niko.alt=""
        niko.src="./assets/niko/guide.webp"
        q(".mc-top",card).append(niko)
      }
    }
  })
}

let departmentArt

function shopping(){
  const hero=q(".grocery-hero-v10")
  hero.before(q(".period-switch",hero))
  q(".grocery-top-line",hero).append(q("#btn-reset-grocery-checks",hero))
  const niko=el("img","dt-niko")
  niko.src="./assets/niko/shop.webp"
  niko.alt=""
  hero.append(niko)
  const extra=fold("Действия",q(".grocery-toolbar"),q("#subtab-groceries .nx-delivery-card"))
  const bar=el("div","dt-shop-actions")
  hero.after(bar)
  bar.append(q("#subtab-groceries .store-launch-cta"),extra)
  q("summary",extra).after(q("#subtab-groceries .grocery-add-bar"))
  q("#family-instore-banner button").addEventListener("click",()=>{extra.open=true},{capture:true})
  const container=q("#groceries-container")
  observe(container,()=>{
    const budget=q("#grocery-budget",container)
    if(budget){
      const note=q(".nx-smart-sub",budget)
      const details=fold("Как рассчитана стоимость",note)
      details.classList.add("dt-cost")
    }
    if(departmentArt)container.querySelectorAll(".dept-header").forEach(departmentArt)
    for(const row of container.querySelectorAll(".grocery-dept-card .grocery-row")){
      const actions=q(".g-inline-actions",row)
      const missing=q(".g-missing",row)
      if(missing)missing.hidden=false
      const btn=el("button","dt-more")
      btn.setAttribute("aria-expanded","false")
      btn.setAttribute("aria-label","Действия с товаром · "+q(".g-title",row).textContent)
      btn.innerHTML=renderIcon("chevronDown",{size:18})
      actions.append(q(".grocery-edit",row))
      row.append(btn,actions)
      actions.addEventListener("click",e=>e.stopPropagation())
      btn.onclick=e=>{
        e.stopPropagation()
        btn.setAttribute("aria-expanded",String(row.classList.toggle("dt-open")))
      }
    }
  })
}
function progress(){
  const screen=q("#tab-progress")
  const chart=q("#prog-bar-chart")
  chart.parentElement.classList.add("dt-chart")
  q(".nx-kicker",screen).textContent="Калории по дням"
  q(".nx-bento-chip",screen).textContent="Динамика веса"
  const columns=q(".prog-macro-cols",screen)
  columns.parentElement.classList.add("dt-ratios")
  ;[...columns.children].forEach((col,i)=>col.insertAdjacentHTML("afterbegin",ingredients[i]))
  for(const group of screen.querySelectorAll(".nx-tools-group")){
    const label=q(".nx-tools-label",group)
    screen.append(fold(label.textContent,group))
    label.hidden=true
  }
}

function profile(){
  const screen=q("#tab-profile")
  const precision=q(".nx-card.tint",screen)
  const goal=el("section","dt-goal")
  const niko=el("img","dt-niko")
  niko.alt=""
  niko.src="./assets/niko/guide.webp"
  precision.before(goal)
  goal.append(q("#prof-goal-title"),q("#prof-target-kcal").parentElement,niko)
  q("#prof-formula-sub").before(el("div","section-title","Данные для расчёта"))

  const [basic,extra]=screen.querySelectorAll(".bio-grid")
  const food=el("div","bio-grid")
  for(const id of ["pal","sport","meals-count","appetite","prefs-short","vegan"]){
    food.append(q("#prof-"+id).closest(".bio-item"))
  }
  basic.after(food)
  fold("Активность и питание",food)
  const optional=extra.previousElementSibling
  extra.before(precision)
  const advanced=fold(q(".section-title",optional).textContent,precision,extra)
  q("summary",advanced).append(q(".section-meta",optional))
  optional.hidden=true
  const science=q(".science-box",screen)
  const title=q(".science-title",science)
  fold(title.textContent,science)
  title.hidden=true
}

function recipe(){
  const screen=q("#tab-meal-detail")
  const banner=q(".recipe-hero-banner",screen)
  const slot=q("#detail-slot-badge")
  const status=q("#detail-status-tag")
  status.previousElementSibling.remove()
  slot.after(status)
  const name=el("div","dt-dish-name")
  const title=q("#detail-dish-title")
  title.before(name)
  name.append(title)
  const description=q("#detail-short-desc")
  const facts=el("div","dt-dish-facts")
  const energy=q("#detail-kcal").parentElement
  const time=q("#detail-time-breakdown").parentElement
  q(".passport-lbl",time).textContent="Готовка"
  facts.append(energy,time,q("#detail-fiber").parentElement)
  banner.append(facts)
  const macros=q(".recipe-macros-5",screen)
  macros.classList.add("prog-macro-cols")
  ;[...macros.children].forEach((col,i)=>col.insertAdjacentHTML("afterbegin",ingredients[i]))
  const details=fold("Вес, температура и хранение",q(".passport-grid",screen))
  details.append(description)
  const actions=q(".meal-actions-3",screen)
  actions.after(details)
  const swap=q('[onclick="swapMealFromDetail()"]',actions)
  q("span",swap).textContent="Автозамена"
  swap.before(q('[onclick="openEditFromDetail()"]',actions))
  observe(slot,()=>{
    const meal=appState.meals?.find(item=>item.id===store.activeDetailMealId)
    const index=["breakfast","lunch","dinner"].indexOf(meal?.slotKey)
    q(".mn-art",banner)?.remove()
    if(meal&&!meal.isOffPlan)name.insertAdjacentHTML("beforeend",motif(index<0?3:index))
  })
  const head=q(".detail-ing-head",screen)
  const list=el("section","dt-ingredients")
  head.before(list)
  list.append(head,q("#detail-yield-hint"),q("#detail-ingredients-list"))
}

function mealSheetHeader(sheet){
  const title=q(".modal-title",sheet)
  const heading=el("div","dt-edit-head")
  title.before(heading)
  heading.append(title,q(".btn-cancel",sheet))
}

function manualEntry(sheet,input){
  input.previousElementSibling.textContent="Название блюда или продукта"
  input.previousElementSibling.htmlFor=input.id
  input.placeholder="Например, сырники"
  const [brand,weight]=sheet.querySelectorAll(".brand-weight-grid input")
  for(const [field,text] of [[brand,"Производитель"],[weight,"Вес порции, г"]]){
    const label=el("label","form-label",text)
    field.before(label)
    label.append(field)
  }
  brand.placeholder="Необязательно"
  const nutrition=q(".manual-macros-grid",sheet).parentElement
  q(".form-label",nutrition).textContent="КБЖУ порции"
  for(const wrap of nutrition.querySelectorAll(".mini-inp-wrap")){
    const label=q("label",wrap)
    label.htmlFor=q("input",wrap).id
    if(!label.htmlFor.endsWith("-kcal"))label.append(", г")
  }
  return fold("Своё блюдо и КБЖУ",input.closest(".form-group"),nutrition,q(".nx-check-row",sheet),q(".modal-btns",sheet))
}

function replacement(){
  const modal=q("#edit-meal-modal")
  const sheet=q(".modal-sheet",modal)
  mealSheetHeader(sheet)
  q(".modal-title",sheet).textContent="Заменить блюдо"
  const current=q(".modal-sub",sheet)
  const quick=q('[onclick="quickSwapFromModal()"]',sheet)
  quick.classList.add("dt-quick")
  q("span",quick).textContent="Подобрать автоматически"
  const niko=el("img","dt-niko")
  niko.alt=""
  niko.src="./assets/niko/recipe-choice.webp"
  quick.append(niko)
  q("#saved-custom-meals-section label").textContent="Мои блюда"
  const search=q("#db-recipe-search-input")
  search.previousElementSibling.htmlFor=search.id
  search.placeholder="Блюдо или ингредиент"
  const manual=manualEntry(sheet,q("#edit-meal-input"))
  observe(modal,()=>{
    if(modal.classList.contains("hidden"))return
    const meal=appState.meals?.find(item=>item.id===q("#edit-meal-id").value)
    current.textContent=meal?.dishTitle||""
    manual.open=false
    sheet.scrollTop=0
  },{attributes:true,attributeFilter:["class"]})
}

function catalog(){
  const input=q("#catalog-search-input")
  input.type="search"
  input.placeholder="Блюдо или продукт"
  const label=el("label","","Поиск по каталогу")
  label.htmlFor=input.id
  const search=el("div","dt-search dt-ticket")
  input.parentElement.before(search)
  search.append(label,input.parentElement)
  const chips=q("#catalog-filter-chips")
  const filters=el("div","dt-filters")
  const expand=el("button","dt-settings")
  expand.type="button"
  expand.innerHTML=renderIcon("sliders",{size:19})
  expand.setAttribute("aria-label","Все фильтры")
  expand.setAttribute("aria-controls",chips.id)
  expand.setAttribute("aria-expanded","false")
  expand.onclick=()=>{
    const open=filters.classList.toggle("dt-expanded")
    expand.setAttribute("aria-expanded",String(open))
    if(!open)q(".active",chips)?.scrollIntoView({block:"nearest",inline:"nearest"})
  }
  chips.before(filters)
  filters.append(expand,chips)
  observe(chips,()=>{
    for(const chip of chips.querySelectorAll("button"))chip.setAttribute("aria-pressed",String(chip.classList.contains("active")))
  },{attributes:true,attributeFilter:["class"],subtree:true})
}

function showTicketDate(date,value){
  date.dateTime=value
  const day=new Date(value+"T12:00:00")
  const [number,month]=day.toLocaleDateString("ru-RU",{month:"short",day:"numeric"}).split(/\s+/)
  date.replaceChildren(el("strong","",number),el("span","",month))
}

function addMeal(){
  const modal=q("#add-meal-modal")
  const sheet=q(".modal-sheet",modal)
  mealSheetHeader(sheet)
  const slot=q("#add-meal-slot-name")
  const presets=q("#add-meal-slot-chips")
  const group=slot.parentElement
  const label=q("label",group)
  label.htmlFor=slot.id
  const ticket=el("div","dt-slot dt-ticket")
  const date=el("time","dt-day")
  group.prepend(ticket)
  ticket.append(label,slot,date)
  const note=group.nextElementSibling
  q(".modal-sub",sheet).remove()
  note.remove()
  const choices=fold("Выбрать название",presets)
  function syncPresets(){
    for(const chip of presets.querySelectorAll("button")){
      const active=chip.textContent===slot.value.trim()
      chip.classList.toggle("active",active)
      chip.setAttribute("aria-pressed",String(active))
    }
  }
  slot.addEventListener("input",syncPresets)
  presets.addEventListener("click",e=>{
    if(!e.target.closest("button"))return
    syncPresets()
    choices.open=false
    q("summary",choices).focus()
  })
  const search=q("#add-recipe-search-input")
  search.previousElementSibling.htmlFor=search.id
  search.previousElementSibling.textContent="Найти рецепт"
  search.placeholder="Блюдо или ингредиент"
  q("#add-saved-meals-section label span").textContent="Мои блюда"
  const input=q("#add-meal-title")
  const manual=manualEntry(sheet,input)
  const caption=el("span","","Ввести КБЖУ или найти продукт")
  q("summary",manual).replaceChildren(caption)
  const reference=q("#usda-reference-list").parentElement
  const usda=fold(q("label",reference).textContent,reference)
  q("label",reference).hidden=true
  const instructions=q(".meal-pref-hint",reference)
  instructions.textContent="Укажите вес сырого продукта в граммах и выберите его из списка. Это средние значения по США без соусов и масла. Состав конкретного бренда и вес после готовки могут отличаться."
  const fields=q(".brand-weight-grid",manual)
  fields.after(usda,input.nextElementSibling)
  observe(modal,()=>{
    if(modal.classList.contains("hidden"))return
    showTicketDate(date,getDateStrForWeekDay(store.selectedDayIndex,appState.weekStartDate))
    syncPresets()
    manual.open=usda.open=choices.open=false
    sheet.scrollTop=0
  },{attributes:true,attributeFilter:["class"]})
}

function waterJournal(){
  const modal=q("#water-modal")
  const summary=q(".water-summary-box",modal)
  const percentage=q("#wm-pct-badge")
  summary.classList.add("dt-ticket")
  summary.append(percentage)
  summary.insertAdjacentHTML("beforeend",waves)
  observe(percentage,()=>percentage.style.setProperty("--water-progress",percentage.textContent))

  const history=q("#wm-history-list")
  history.before(el("h3","dt-log-heading","Записи за сегодня"))
  const calculation=fold("Как рассчитана цель",q("#wm-norm-breakdown"))
  history.after(calculation)
  observe(modal,()=>{
    if(!modal.open)return
    calculation.open=false
    history.scrollTop=0
    q(".modal-sheet",modal).scrollTop=0
  },{attributes:true,attributeFilter:["open"]})
}

function checkIn(){
  const modal=q("#checkin-modal")
  const sheet=q(".modal-sheet",modal)
  const weight=q("#ci-weight-input").parentElement
  const date=el("time","dt-day")
  weight.classList.add("dt-ticket")
  weight.append(date)
  for(const [id,title] of [["ci-weight-input","Вес, кг"],["ci-waist-input","Талия, см"],["ci-bf-input","Жир тела, %"]]){
    const input=q("#"+id)
    const label=input.previousElementSibling
    label.htmlFor=id
    label.textContent=title
    input.inputMode="decimal"
    if(input.parentElement!==weight)input.placeholder="—"
  }
  const optional=q(".brand-weight-grid",sheet)
  optional.before(el("h3","dt-log-heading","Дополнительно"))
  const hint=q(".hint-ref-box",sheet)
  const details=fold("Как замеры влияют на цель",hint)
  const note=q(".modal-sub",sheet)
  observe(modal,()=>{
    if(modal.classList.contains("hidden"))return
    const today=getTodayStr()
    showTicketDate(date,today)
    const recorded=appState.checkIns?.some(entry=>entry.date===today)
    note.textContent=recorded?"Сохранение обновит сегодняшний замер.":"Взвесься утром натощак."
    hint.textContent=appState.user?.goal==="healthy"
      ?"В режиме здорового питания NutriX сохраняет вес без автоматической коррекции калорий."
      :"NutriX сглаживает колебания веса методом EMA и проверяет питание за 7–14 дней. Для коррекции цели по калориям нужны записи о съеденном хотя бы за 70% дней. Средняя калорийность в эти дни должна отличаться от цели не больше чем на 15%."
    details.open=false
    sheet.scrollTop=0
  },{attributes:true,attributeFilter:["class"]})
}

function menuSettings(){
  const screen=q("#tab-meal-settings")
  const links=[...screen.querySelectorAll(".nx-settings-jumps a")]
  function showPanel(hash){
    for(const link of links){
      const selected=link.hash===hash
      q(link.hash,screen).hidden=!selected
      if(selected)link.setAttribute("aria-current","true")
      else link.removeAttribute("aria-current")
    }
  }
  for(const link of links){
    link.setAttribute("aria-controls",link.hash.slice(1))
    link.onclick=event=>{
      if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return
      event.preventDefault()
      showPanel(link.hash)
    }
  }
  showPanel(location.hash===links[1].hash?links[1].hash:links[0].hash)
  const prefs=q("#meal-preferences-card")
  const portion=q(".meal-pref-grid",prefs)
  const hint=portion.nextElementSibling
  const vegan=q(".meal-pref-vegan",prefs)
  const diet=el("div","dt-diet")
  const heading=q(".meal-card-heading",prefs)
  heading.hidden=true
  prefs.prepend(diet)
  diet.append(portion,vegan)
  diet.after(hint)
  hint.textContent="Время готовки учитывается по возможности. Вкусы и время сохраняются только на этом устройстве."
  for(const id of ["pref-favorites","pref-less","pref-exclusions"]){
    const field=q("#"+id)
    const label=field.previousElementSibling
    const group=el("div","dt-preference")
    label.before(group)
    group.append(label,field,field.nextElementSibling)
  }
  q("#pref-less").nextElementSibling.textContent="Эти продукты иногда могут появляться в меню."
  const plan=q("#meal-plan-settings-card")
  q(".meal-card-heading h2",plan).hidden=true
  const regenerate=q("#menu-regenerate-week")
  const niko=el("img","dt-niko")
  niko.src="./assets/niko/thinking.webp"
  niko.alt=""
  regenerate.append(niko)
  plan.prepend(regenerate)
}

function storeSheets(){
  const add=q("#store-quick-add-modal")
  const item=q("#store-item-actions-modal")
  const order=q("#store-dept-order-modal")
  for(const modal of [add,item,order]) {
    modal.classList.add("dt-store-sheet")
    modal.querySelectorAll(".form-group").forEach(group=>{
      q("label",group).htmlFor=q("input",group).id
    })
  }
  q(".modal-sub",add).textContent="Товар появится в текущем списке покупок."
  const name=q("#store-quick-add-name")
  name.placeholder="Например, кофе"
  name.parentElement.classList.add("dt-ticket")
  const niko=q(".grocery-hero-v10 .dt-niko").cloneNode()
  name.after(niko)
  const comment=q("#store-quick-add-note")
  comment.previousElementSibling.textContent="Заметка (необязательно)"
  comment.placeholder="Количество, марка или вкус"
  q(".nx-check-row span",add).textContent="Сразу в тележку"

  const title=q("#store-action-item-title")
  const ticket=el("div","dt-ticket")
  const department=q(".modal-sub",item)
  title.before(ticket)
  ticket.append(department,title)
  const price=el("span","dt-item-price")
  q("#store-act-inputs-btn").append(price)
  q(".form-label",item).textContent="Заметка к товару"
  q("#store-item-note-input").placeholder="Марка, сорт или вес"
  q('[onclick="deferActiveStoreItem()"] .nx-row span',item).textContent="Купить позже"
  observe(item,()=>{
    if(item.classList.contains("hidden"))return
    const row=getGroceryPurchaseRow(title.textContent)
    department.textContent=row?.dept || "Покупки"
    departmentArt?.(department)
    ticket.classList.toggle("dt-no-art",!q("svg",department))
    price.textContent=row?.purchase?.requiredGrams ? groceryPriceLabel(row.purchase) : ""
    q(".modal-sheet",item).scrollTop=0
  },{attributes:true,attributeFilter:["class"]})
  q(".modal-sub",order).textContent="Изменения сохраняются сразу."
}

function storeScreen(){
  const head=q(".store-head-top")
  const track=q("#store-progress-bar").parentElement
  const counter=q("#store-progress-counter")
  const line=el("div","dt-store-line")
  counter.before(line)
  line.append(q(".store-head-title"),counter)
  line.after(track)
  head.append(q("#store-wakelock-pill"))
  const items=q("#store-items-list")
  observe(items,()=>departmentArt&&items.querySelectorAll(".store-dept-heading").forEach(departmentArt))
  storeSheets()
  const done=q("#store-done-sub")
  const meter=el("div","dt-trip-meter")
  meter.setAttribute("aria-hidden","true")
  done.after(meter)
  observe(done,()=>meter.style.setProperty("--trip",q("#store-progress-bar").style.width||"0%"))
}

function countedTicket(node,list,forms){
  const ticket=el("div","dt-ticket dt-counted")
  const total=el("span","dt-total")
  node.before(ticket)
  ticket.append(node,total)
  observe(list,()=>{
    const count=list.querySelectorAll(".saved-meal-row,.sub-option-card").length
    total.replaceChildren(el("strong","",String(count)),el("span","",pluralRu(count,...forms)))
  })
}

function planningSheets(){
  const pantry=q("#pantry-modal")
  const swap=q("#substitution-modal")
  const day=q("#day-type-modal")
  const extra=q("#zero-guilt-modal")
  for(const modal of [pantry,swap,day,extra]){
    modal.classList.add("dt-planning-sheet")
    observe(modal,()=>{
      if(!modal.classList.contains("hidden"))q(".modal-sheet",modal).scrollTop=0
    },{attributes:true,attributeFilter:["class"]})
  }
  countedTicket(q(".modal-title",pantry),q("#pantry-items-list"),["позиция","позиции","позиций"])
  q(".modal-sub",pantry).textContent="Эти продукты остаются в рецептах. В список покупок они не входят."
  q(".modal-title",swap).textContent="Замена продукта"
  countedTicket(q("#sub-modal-source-label"),q("#sub-options-container"),["замена","замены","замен"])
  q(".modal-sub",day).textContent="Выбери нагрузку. NutriX скорректирует жиры и углеводы на этот день."
  const options=q("#day-type-options-list")
  observe(options,()=>{
    for(const card of options.children){
      card.tabIndex=0
      card.setAttribute("role","button")
      card.setAttribute("aria-pressed",String(card.classList.contains("active")))
      card.onkeydown=e=>{
        if(e.key==="Enter"||e.key===" "){e.preventDefault();card.click()}
      }
      if(card.classList.contains("active"))card.classList.add("dt-ticket")
    }
  })
  q(".modal-title",extra).textContent="Еда вне плана"
  q(".modal-sub",extra).textContent="Укажи вес порции. Для приблизительной оценки оставь поля КБЖУ пустыми и сверь результат с упаковкой."
  const food=q("#zg-food-input")
  food.placeholder="Капучино"
  const label=food.previousElementSibling
  label.htmlFor=food.id
  label.textContent="Продукт или блюдо"
  const ticket=el("div","dt-ticket")
  const date=el("time","dt-day")
  label.before(ticket)
  ticket.append(label,food,date)
  observe(extra,()=>{
    if(extra.classList.contains("hidden"))return
    showTicketDate(date,getTodayStr())
  },{attributes:true,attributeFilter:["class"]})
  for(const [id,text,placeholder] of [["zg-brand-input","Бренд или кафе","Необязательно"],["zg-weight-input","Вес, г","250"]]){
    const input=q("#"+id)
    const field=el("label","form-label",text)
    input.before(field)
    field.append(input)
    input.placeholder=placeholder
  }
  q(".brand-weight-grid",extra).after(q(".meal-pref-hint",extra))
  q(".manual-macros-grid",extra).previousElementSibling.textContent="КБЖУ порции вручную"
  for(const field of extra.querySelectorAll(".mini-inp-wrap")){
    const input=q("input",field)
    q("label",field).htmlFor=input.id
    input.inputMode="decimal"
  }

  // Окна создаются по требованию, при смене инструмента заменяется вся панель.
  for(const [selector,style] of [["#nx-smart-modal",styleTool],["#nx-scanner-modal",styleTool],
    ["#nx-pro-modal",stylePro],["#nx-quiz-overlay",styleQuiz],["#nx-niko-root",styleTour]]){
    const attach=modal=>{
      if(style===styleTour)styleTour(modal,observe)
      else observe(modal,()=>style(modal))
    }
    if(q(selector)){
      attach(q(selector))
      continue
    }
    const created=new MutationObserver(()=>{
      const modal=q(selector)
      if(!modal)return
      created.disconnect()
      attach(modal)
    })
    created.observe(document.body,{childList:true})
  }
}

function styleTool(modal){
  const sheet=q(".nx-scanner-sheet",modal)
  if(!sheet)return
  if(styleFamilyTools(sheet))return
  const has=s=>q(s,sheet)
  const groceries=has("#grocery-inputs")
  const strip=has(".nx-budget-strip")
  const fridge=has("#nx-fridge-add-input")
  const exclude=has("#nx-excl-textarea")
  const rebalance=has('[onclick^="applyZeroGuiltRebalance"],.nx-scanner-body > .nx-smart-empty:only-child')
  if(!groceries&&!strip&&!fridge&&!exclude&&!rebalance){
    // Leave the original scanner controls usable if its visual layer is unavailable.
    return import("./intake.js").then(({styleIntakeAndProgress})=>{
      if(sheet.isConnected)styleIntakeAndProgress(sheet,fold)
    },()=>{})
  }
  sheet.classList.add("dt-planning-sheet")
  const title=has(".nx-smart-title span")
  if(groceries){
    has(".grocery-input-grid").append(has('[for="grocery-price"]'))
    has("#grocery-preview").classList.add("dt-receipt")
    for(const input of groceries.querySelectorAll('input[type="number"]'))input.placeholder="—"
  }
  if(strip){
    strip.classList.add("dt-ticket")
    if(has(".nx-deliv-tabs"))title.textContent="Доставка и экспорт"
    else{
      fold("Почему сумма может отличаться",has(".nx-digest-box"))
      const range=has('input[type="range"]')
      range.addEventListener("input",()=>{
        const target=has("#nx-budget-target-val").textContent
        sheet.querySelectorAll(".nx-budget-preset").forEach(btn=>{
          btn.classList.toggle("is-selected",q("strong",btn).textContent===target)
        })
      })
    }
  }
  if(exclude){
    has(".nx-smart-sub").textContent="Отметь продукты, которые нужно исключить из меню, или впиши их ниже."
    exclude.previousElementSibling.textContent="Исключения через запятую"
    exclude.placeholder="Например, брокколи, печень"
  }
  if(fridge){
    fridge.placeholder="Яйца, рис, молоко"
    fridge.setAttribute("aria-label","Добавить продукты из холодильника")
    const results=has(".nx-fridge-list")
    const chips=has(".nx-quiz-chips")
    if(results){
      title.textContent="Что приготовить дома"
      results.previousElementSibling.textContent="Блюда по твоим продуктам"
    }
    if(!q(".is-selected",chips))chips.previousElementSibling.textContent="Выбери продукты или введи их через запятую."
    else chips.previousElementSibling.textContent="Дома ("+chips.childElementCount+") · Нажми, чтобы убрать"
    const empty=has(".nx-smart-empty")
    if(empty&&!q(".is-selected",chips)){
      q("h4",empty).textContent="Что приготовить?"
      q("p",empty).textContent="Добавь продукты, и здесь появятся подходящие рецепты."
    }
  }
  if(rebalance){
    title.textContent="Коррекция рациона"
    const hero=has(".nx-smart-hero-row")
    if(hero){
      hero.classList.add("dt-ticket")
      has(".nx-smart-copy").textContent="Можно временно снизить дневную цель по калориям. Подтверди, если хочешь применить расчёт."
      const labels=sheet.querySelectorAll(".nx-scan-macros span")
      labels[0].textContent="В день, ккал"
      labels[1].textContent="Срок"
      labels[2].textContent="Цель, ккал"
    }else{
      const {eaten,goal}=getDayNutritionStats(getTodayDayIndex())
      has(".nx-smart-empty h4").textContent="Коррекция не нужна"
      has(".nx-smart-empty p").textContent="Сегодня съедено "+Math.round(eaten.kcal)+" ккал. Цель на день — "+Math.round(goal.kcal)+" ккал."
    }
  }
}

// renderApp also fills hidden tabs. Only opening a screen should request its assets.
function prepareScreens(showToast){
  const views="#onboarding-view,#store-mode-view,#main-view > [id^=tab-]:not(#tab-home),.modal-overlay,.nx-pro-overlay,.nx-scanner-modal"
  const visible=node=>node.matches(views)&&!node.classList.contains("hidden")
  let pending
  const watch=new MutationObserver(records=>{
    for(const record of records){
      if(record.type==="attributes"&&visible(record.target))return load()
      for(const node of record.addedNodes){
        if(node.nodeType!==1||!node.matches(views))continue
        if(visible(node))return load()
        track(node)
      }
    }
  })
  const track=node=>watch.observe(node,{attributes:true,attributeFilter:["class"]})
  const intent=event=>{
    if(event.target.closest('#bottom-nav button:not(#nav-home),#main-view [data-act=detail],#tab-home [onclick^="open"],#welcome-view [onclick="startFromWelcome()"]'))load()
  }
  function load(){
    if(pending)return
    pending=import("./screens.js").then(module=>{
      departmentArt=module.departmentArt
      module.installArtwork()
      watch.disconnect()
      document.removeEventListener("pointerdown",intent,true)
    }).catch(()=>{
      pending=null
      showToast("Не удалось загрузить оформление. Проверь сеть и открой раздел ещё раз.")
    })
  }
  document.querySelectorAll(views).forEach(track)
  watch.observe(document.body,{childList:true})
  document.addEventListener("pointerdown",intent,true)
}

export function mountDesign(showToast){
  document.documentElement.classList.add("dt-preview")
  prepareScreens(showToast)
  setupNav()
  home()
  diary()
  shopping()
  progress()
  profile()
  recipe()
  replacement()
  catalog()
  addMeal()
  waterJournal()
  checkIn()
  menuSettings()
  storeScreen()
  planningSheets()
  familyAndProfile(observe)
  intro(observe)
  sharedStates({observe,fold,el})
}
