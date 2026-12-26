import "./intake.css"
import {appState} from "../storage.js"
import {computeWeeklyNikoDigest} from "../smartTools.js"
import {formatDateYmd,pluralRu} from "../math.js"

function photoControl(label){
  // Сохраняем штатный выбор файла и открытие камеры с мобильного устройства.
  label.tabIndex=0
  label.setAttribute("role","button")
  label.onkeydown=event=>{
    if(event.key==="Enter"||event.key===" "){
      event.preventDefault()
      label.click()
    }
  }
}

function scanner(sheet){
  const find=s=>sheet.querySelector(s)
  for(const button of sheet.querySelectorAll(".nx-scanner-tabs button,.nx-scan-w-chip")){
    button.setAttribute("aria-pressed",String(button.classList.contains("is-active")))
  }
  const barcode=find("#nx-barcode-input")
  if(barcode){
    barcode.placeholder="От 6 до 14 цифр"
    barcode.setAttribute("aria-label","Цифры под штрихкодом")
    const action=find(".nx-barcode-actions button")
    if(action){
      action.classList.add("dt-ticket")
      if(action.getAttribute("onclick")==="openPhotoFoodScanner()")action.querySelector("span").textContent="Сфотографировать этикетку"
    }
    const carbs=find(".nx-scan-macros > div:last-child span")
    if(carbs)carbs.textContent="Углеводы"
  }else{
    const upload=find(".nx-photo-drop")
    photoControl(upload)
    const empty=find(".nx-photo-placeholder")
    if(empty){
      upload.classList.add("dt-ticket")
      empty.querySelector("strong").textContent="Фото блюда или этикетки"
      empty.querySelector("span").textContent="Открыть камеру или галерею"
    }
    const hint=find("#nx-photo-hint")
    if(hint){
      hint.placeholder="Уточнение, например 250 г"
      hint.setAttribute("aria-label","Уточнение к фото, необязательно")
    }
    const labels=["Вес, г","Ккал","Белки, г","Жиры, г","Углеводы, г"]
    sheet.querySelectorAll(".nx-scan-edit-grid span").forEach((node,i)=>node.textContent=labels[i])
  }
  find(".nx-scan-loading")?.setAttribute("role","status")
  find(".nx-scan-error")?.setAttribute("role","alert")
}

function voice(sheet){
  const hero=sheet.querySelector(".nx-voice-hero")
  hero.classList.add("dt-ticket")
  hero.querySelector(".nx-voice-status").setAttribute("role","status")
  sheet.querySelector(".nx-scan-edit-field span").textContent="Еда и порция"
  sheet.querySelector("#nx-voice-textarea").placeholder="Омлет из двух яиц, тост и кофе с молоком"
  sheet.querySelector("#nx-voice-analyze-btn span").textContent="Разобрать КБЖУ"
  const mic=hero.querySelector("button")
  new MutationObserver(()=>{
    const on=mic.classList.contains("is-recording")
    mic.setAttribute("aria-label",on?"Остановить запись":"Записать голос")
  }).observe(mic,{attributes:true,attributeFilter:["class"]})
}

function cafe(sheet,fold){
  photoControl(sheet.querySelector(".nx-cafe-upload-box"))
  const badge=sheet.querySelector(".nx-smart-badge")
  badge.textContent=badge.textContent.replace("Остаток дня: ","Для подбора · ").replace(" · Б "," · белок ")
  const copy=sheet.querySelector(".nx-smart-hero-row .nx-smart-copy")
  copy.textContent="Сфотографируй меню. NutriX предложит до трёх блюд с учётом цели на сегодня."
  sheet.querySelector("#nx-cafe-run-btn span").textContent="Подобрать блюда"
  const box=sheet.querySelector("#nx-cafe-picks-box")
  new MutationObserver(()=>{
    if(!box.querySelector(".nx-cafe-pick-card"))return
    const body=box.parentElement
    const form=body.querySelector("details")||fold("Фото меню и повторный подбор",...body.querySelectorAll(":scope > :not(.nx-smart-hero-row,#nx-cafe-picks-box)"))
    form.open=false
    copy.textContent="Оценка на порцию. Выбери блюдо, чтобы записать его как съеденное сегодня."
    for(const card of box.querySelectorAll(".nx-cafe-pick-card")){
      card.querySelector("button span").textContent="Добавить в дневник"
      const match=card.querySelector(".nx-cafe-match")
      match.textContent=match.textContent.replace(" матч"," совпадения")
      const macros=card.querySelector(".nx-cafe-pick-macros")
      macros.textContent=macros.textContent.replace(/([БЖУ] [\d.,]+)/g,"$1 г")
    }
  }).observe(box,{childList:true})
}

function tree(sheet){
  const hero=sheet.querySelector(".nx-tree-modal-hero")
  hero.classList.add("dt-ticket")
  sheet.querySelector(".nx-smart-copy").textContent="Отмечай хотя бы один приём пищи в день. Если сегодня не планируешь вести дневник, в PRO можно заморозить серию на день."
  sheet.querySelectorAll(".nx-tree-stage-row").forEach(row=>{
    const [period,title]=row.querySelector("strong").textContent.split(" · ")
    row.querySelector("strong").textContent=title
    row.querySelector("span").textContent=period
    if(row.classList.contains("is-current"))row.setAttribute("aria-current","step")
  })
}

function week(sheet,fold){
  const find=s=>sheet.querySelector(s)
  const d=computeWeeklyNikoDigest(appState.dailyHistory,appState.weightHistory,appState.targets,appState.user)
  const weights=Array.isArray(appState.weightHistory)?appState.weightHistory:[]
  const weightCount=Math.min(7,weights.filter(w=>Number(w?.weight)>20).length)
  const stats=sheet.querySelectorAll(".nx-scan-macros > div")
  stats[0].querySelector("span").textContent="Ккал в день"
  stats[1].querySelector("span").textContent="Белок в день"
  stats[2].querySelector("span").textContent="Вес · "+weightCount+" "+pluralRu(weightCount,"замер","замера","замеров")
  if(weightCount<2)stats[2].querySelector("strong").textContent="—"
  find(".nx-smart-badge").textContent="Дни с записями · "+d.activeCount+" из 7"
  find(".nx-smart-copy").textContent=d.activeCount
    ?"Совпадение средней калорийности с целью за дни с записями — "+d.kcalAdherencePct+"%."
    :"Отметь первый приём пищи. Здесь появится сводка за последние семь дней."
  const days=document.createElement("div")
  days.className="dt-week-days"
  const today=new Date()
  for(let i=6;i>=0;i--){
    const date=new Date(today.getFullYear(),today.getMonth(),today.getDate()-i)
    const rec=appState.dailyHistory?.[formatDateYmd(date)]
    const day=document.createElement("span")
    day.textContent=date.toLocaleDateString("ru-RU",{weekday:"short"})
    const logged=rec?.eatenKcal>0||rec?.eatenCount>0
    day.classList.toggle("logged",logged)
    day.setAttribute("aria-label",day.textContent+(logged?" — есть записи":" — нет записей"))
    days.append(day)
  }
  find(".nx-smart-hero-row").after(days)
  const details=find(".nx-digest-actions")
  const notes=details.querySelectorAll(".nx-digest-step p")
  if(!d.activeCount)details.remove()
  else{
    notes[0].textContent="Белок в среднем — "+d.avgProtein+" г в день при цели "+d.goalProtein+" г."
    notes[1].textContent=d.hardestDay
      ?d.hardestDay.dayName+" · "+d.hardestDay.reason+"."
      :"Записи есть за все семь дней. Превышений дневной цели более чем на 15% нет."
    fold("Подробности недели",details)
  }
  find(".nx-digest-box .nx-digest-lbl").textContent="Прогноз цели"
  if(!Number(appState.user?.targetWeight)){
    find(".nx-digest-val").textContent=weightCount>=2
      ?"Укажи целевой вес в профиле, чтобы увидеть прогноз."
      :"Для прогноза укажи целевой вес и внеси минимум два замера."
  }
  find(".nx-scan-submit span").textContent="Пересобрать неделю с Автопилотом"
}

function radar(sheet,fold){
  const badge=sheet.querySelector(".nx-smart-badge")
  badge.textContent=badge.textContent.replace("Автопилот PRO · Покрытие","По меню ·")
  sheet.querySelector(".nx-smart-copy").textContent="Примерная оценка по составу блюд в плане. Полосы показывают долю дневного ориентира."
  const actions=sheet.querySelector(".nx-digest-actions")
  if(!appState.proAutopilotLog?.notes?.length){
    const steps=actions.querySelectorAll("p")
    steps[0].textContent="Оценка зависит от того, как часто в меню встречаются продукты с этими веществами."
    steps[1].textContent="Пересборка изменит план питания с учётом твоих ограничений."
  }
  fold("Как работает Автопилот",actions)
  sheet.querySelector(".nx-scan-submit span").textContent="Пересобрать меню с Автопилотом"
}

export function styleIntakeAndProgress(sheet,fold){
  const has=s=>sheet.querySelector(s)
  const tabs=has(".nx-scanner-tabs")
  const mic=has("#nx-voice-mic-btn")
  const menu=has("#nx-cafe-run-btn")
  const streak=has(".nx-tree-modal-hero")
  const digest=has(".nx-digest-box + .nx-digest-actions")
  const micro=has(".nx-micro-list")
  const weight=has('[onclick^="applyAdaptiveTdeeKcal"]')||
    (has(".nx-smart-hero-row .nx-smart-badge")&&has('.nx-smart-hero-row + button[onclick="closeSmartModal()"]'))
  if(!tabs&&!mic&&!menu&&!streak&&!digest&&!micro&&!weight)return
  sheet.classList.add("dt-planning-sheet","dt-insight")
  has(".nx-smart-hero-row")?.classList.add("dt-ticket")
  const title=has(".nx-smart-title span")
  if(tabs)scanner(sheet)
  if(mic){
    title.textContent="Голосовой ввод · PRO"
    voice(sheet)
  }
  if(menu)cafe(sheet,fold)
  if(streak)tree(sheet)
  if(weight){
    title.textContent="Пересчёт по весу · PRO"
    const badge=has(".nx-smart-badge")
    badge.textContent=badge.textContent.replace("Автопилот PRO · ","")
    const copy=has(".nx-smart-copy")
    copy.textContent=copy.textContent.replace(" В NutriX PRO эта поправка автоматически учитывается при расчёте рациона.","")
    const labels=["Сейчас, ккал","Разница, ккал","Цель, ккал"]
    sheet.querySelectorAll(".nx-scan-macros span").forEach((node,i)=>node.textContent=labels[i])
  }
  if(digest){
    title.textContent="Неделя с Нико · PRO"
    week(sheet,fold)
  }
  if(micro){
    title.textContent="Микронутриенты · PRO"
    radar(sheet,fold)
  }
  const results=has("#nx-voice-result-box,#nx-cafe-picks-box")
  if(results){
    results.setAttribute("aria-live","polite")
    new MutationObserver(()=>{
      if(!sheet.isConnected)return
      const rect=sheet.getBoundingClientRect()
      const result=results.getBoundingClientRect()
      if(result.bottom>rect.bottom)sheet.scrollTop+=Math.min(result.bottom-rect.bottom+20,result.top-rect.top-76)
    }).observe(results,{childList:true})
  }
}
