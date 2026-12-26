import {nikoTicket} from "./family-profile.js"
import {getProState} from "../pro.js"

const q=(selector,root=document)=>root.querySelector(selector)

// Раскрываем пояснения в исходном порядке, оставляем доступными все ссылки и действия.
function disclosure(row,icon,title,copy){
  const details=document.createElement("details")
  const summary=document.createElement("summary")
  summary.append(icon,title)
  details.className="dt-intro-row"
  details.append(summary,copy)
  row.replaceWith(details)
}

export function intro(observe){
  const shell=q(".welcome-shell")
  const title=q(".welcome-headline")
  const ticket=document.createElement("header")
  title.before(ticket)
  ticket.append(title)
  nikoTicket(ticket,"shop")
  const brand=q(".welcome-logo-box")
  brand.append("NutriX")
  const features=q(".welcome-pillars")
  for(const item of features.querySelectorAll(".welcome-pillar")){
    disclosure(item,q(".wp-icon",item),q(".wp-title",item),q(".wp-desc",item))
  }
  q(".welcome-lead").after(features)
  shell.append(q(".nx-legal-disclaimer"),q(".welcome-footnote"))
  nikoTicket(q("#nx-global-loader .nx-loader-card"),"thinking")
  const message=q("#nx-loader-text")
  observe(message,()=>{
    const text=message.textContent
    if(text.endsWith(":"))message.textContent=text.slice(0,-1)+"…"
  })
}

export function stylePro(root){
  const sheet=q(".nx-pro-sheet",root)
  if(!sheet)return
  sheet.setAttribute("role","dialog")
  sheet.setAttribute("aria-label",q(".nx-pro-title-row",sheet)?"NutriX PRO":"Управление подпиской")
  const features=q(".nx-pro-features",sheet)
  if(!features){
    const status=q(".nx-pay-legal-info",sheet)
    nikoTicket(status,"guide")
    const response=q("#nx-sub-mgmt-status",sheet)
    response.setAttribute("role","status")
    // При успешном ответе клиент обновляет состояние без перерисовки окна.
    const cancel=q("#nx-sub-cancel-btn",sheet)
    if(cancel){
      const changed=new MutationObserver(()=>{
        if(cancel.classList.contains("hidden")&&!getProState().autoRenew){
          const line=q("div:last-of-type",status)
          line.replaceChildren(q("strong",line)," Отключено")
          changed.disconnect()
        }
      })
      changed.observe(cancel,{attributes:true,attributeFilter:["class"]})
    }
    return
  }

  const plans=q(".nx-pro-plans",sheet)
  if(plans){
    plans.setAttribute("role","group")
    for(const button of plans.children)button.setAttribute("aria-pressed",String(button.classList.contains("is-selected")))
    q("#nx-pro-pay-err",sheet).setAttribute("role","alert")
  }else{
    nikoTicket(q(".nx-pro-active-box",sheet),"celebrate")
  }
  const names=["Ввод по фото и голосом","Коррекция рациона","Итоги недели и расход энергии","Заморозка серии","Отчёты и покупки в PDF","Семейная скидка"]
  features.querySelectorAll(".nx-pro-feat").forEach((item,i)=>{
    const label=q("strong",item)
    const copy=q(".nx-pro-feat-copy span",item)
    label.textContent=names[i]
    if(i===0)copy.textContent="Опиши еду голосом или сделай фото. Проверь продукты и порции перед записью в дневник."
    if(i===1)copy.textContent="Если съедено больше цели, можно рассчитать поправку на следующие дни."
    if(i===2)copy.textContent="Нико покажет итоги недели. По динамике веса можно уточнить расход калорий."
    if(i===4)copy.textContent="Можно скачать отчёт за 30 дней и список покупок."
    if(i===5)copy.textContent="Скидка 40% на первый месяц для участников семьи при действующем предложении."
    disclosure(item,q(".nx-pro-feat-ico",item),label,copy)
  })
  const heading=document.createElement("h3")
  heading.textContent="Что входит в PRO"
  features.before(heading)
  const pay=q(".nx-pro-pay-stack",sheet)
  heading.before(pay)
}

export function styleQuiz(root){
  const hero=q(".nx-quiz-hero",root)
  if(!hero)return
  hero.classList.add("dt-ticket")
  if(q(".nx-quiz-step-num",root).textContent==="1/4"){
    q(".nx-quiz-title",root).textContent="Какая у тебя цель?"
    q(".nx-quiz-subtitle",root).textContent="От цели зависят дневная норма калорий и размер порций."
  }
  for(const b of root.querySelectorAll(".nx-quiz-option,.nx-quiz-seg-btn,.nx-quiz-chip")){
    b.setAttribute("aria-pressed",String(b.classList.contains("is-selected")))
  }
  const target=q("#nx-q-target-weight",root)
  if(target)target.placeholder="По желанию"
  const custom=q("#nx-q-custom-excl",root)
  if(custom)custom.placeholder="Например, кинза, лук"
}

export function styleTour(root,observe){
  const stage=q("#nx-niko-stage-dots",root)
  const coach=q("#nx-niko-coach-dots",root)
  observe(stage,()=>{
    if(stage.children.length===4)q("#nx-niko-stage-text",root).textContent="Меню на неделю и список покупок готовы. Покажу, как отмечать еду и менять блюда."
  })
  const steps=[
    ["Баланс дня","Сколько осталось на сегодня","Отмечай съеденное. Здесь обновится остаток калорий, белков, жиров и углеводов."],
    ["Дневник","Еда вне меню","Открой «Ввод и подбор еды», чтобы записать блюдо, которого нет в плане."],
    ["Меню","Как заменить блюдо","Выбери день в меню и открой замену у нужного блюда. Список продуктов находится в «Покупках»."]
  ]
  observe(coach,()=>{
    if(coach.children.length!==4)return
    const index=[...coach.children].findIndex(dot=>dot.classList.contains("is-active"))
    if(!steps[index-1])return
    const [badge,title,text]=steps[index-1]
    q("#nx-niko-coach-badge",root).textContent=badge
    q("#nx-niko-coach-title",root).textContent=title
    q("#nx-niko-coach-text",root).textContent=text
  })
}
