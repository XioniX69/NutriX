import {appState,store,saveState} from "./storage.js";
import {getTodayDayIndex,getTodayStr} from "./math.js";
import {getGroceryRangeLabel,previewGroceries} from "./planner.js";
import {isFamilyActive,familyStore,toggleEatingOutApi,setGuestPortionsApi,FAMILY_SLOT_LABELS,isSlotSharedInFamily} from "./family.js";
import {compareGroceries} from "./dayChange.js";
import {add,check,fold} from "./mealControls.js";
import {shortDate,dateOf,preferences} from "./weekActions.js";
import {guestOrder,familyWeek,copyDinner,copySharedMenu,routinePreview,commitRoutine,kitchenPlan,cookingResult,priceReport,gear} from "./weeklyTools.js";

const days=["Пн","Вт","Ср","Чт","Пт","Сб","Вс"];
const label=i=>days[i]+" · "+shortDate(i);
const selected=items=>items.filter(([,el])=>el.checked).map(([id])=>id);
function input(parent,text,type="number"){
    const node=add(add(parent,"label",text),"input");
    node.type=type;
    if(type==="number"){node.min=0;node.step="any";node.inputMode="decimal";}
    else node.maxLength=80;
    return node;
}
export function showWeeklyTool(tool,ui){
    const {root,week,page,button,note,title,select,save,plans}=ui;
    const tools=preferences();
    const familyId=familyStore.family?.id;
    if(familyId)root.closest("dialog").dataset.family="true";
    function current(){
        if(familyId!==familyStore.family?.id)throw Error("Семья изменилась. Откройте меню заново.");
        if(week!==appState.weekStartDate||tools!==appState.weekTools)throw Error("Неделя изменилась. Откройте меню заново.");
    }
    function difference(before){
        const {changes,rub}=compareGroceries(before,previewGroceries(null,null,7));
        if(!changes.length){note("Список покупок не изменился.");return;}
        const detail=fold(root,"Покупки до воскресенья"+(rub==null?" · нет всех цен":" · "+(rub>0?"+":"")+rub+" ₽"));
        for(const c of changes)add(detail,"p",c.name+" · "+(c.grams===0?"фасовка без изменений":(c.grams>0?"+":"")+c.grams+" г"));
    }
    function family(day=getTodayDayIndex(),before){
        current();
        page("Общая неделя");
        const rows=familyWeek();
        if(!rows.length){note("Общих блюд для просмотра пока нет.");return;}
        const date=select(root,"День",days.map((_,i)=>[i,label(i)]),day);
        date.onchange=()=>family(Number(date.value));
        if(before)difference(before);
        const meals=rows.filter(r=>r.day===day);
        if(!meals.length)note("На этот день общих блюд нет.");
        for(const r of meals){
            title(FAMILY_SLOT_LABELS[r.slot]+" · "+r.name);
            note("Едят · "+r.people+(r.grams==null?" · вес неизвестен":" · всего ≈ "+(r.grams+r.extra)+" г")+(r.mine?" · мне ≈ "+r.mine+" г":""));
            if(day>=getTodayDayIndex()){
                const toggle=button(r.out?"Буду есть":"Пропущу этот приём",async()=>{
                    current();
                    const match=familyWeek().find(x=>x.slot===r.slot&&x.day===day);
                    if(match?.id!==r.id||match.out!==r.out){family(day);return;}
                    const prior=previewGroceries(null,null,7);
                    toggle.disabled=true;
                    try{
                        if(!await toggleEatingOutApi(dateOf(day),r.slot))throw Error("Не удалось изменить участие. Проверьте связь.");
                        current();save();family(day,prior);
                    }finally{toggle.disabled=false;}
                });
                if(r.grams!=null||r.extra){
                    const extra=fold(root,"Для гостей"+(r.extra?" · "+r.extra+" г":""));
                    const grams=input(extra,"Дополнительно, г");
                    grams.step=1;grams.max=10000;
                    if(r.extra)grams.value=r.extra;
                    const total=add(extra,"output");
                    grams.oninput=()=>total.textContent=!grams.validity.valid?"От 0 до 10 000 г":r.grams==null?"":"К готовке ≈ "+(r.grams+Number(grams.value))+" г";
                    const apply=button("Обновить общие покупки",async()=>{
                        current();
                        const order=guestOrder(r,grams.valueAsNumber);
                        const prior=previewGroceries(null,null,7);
                        apply.disabled=true;
                        try{
                            if(!await setGuestPortionsApi(order))throw Error("Не удалось сохранить порцию. Обновите общую неделю.");
                            current();save();family(day,store.groceryScope==="family"?prior:null);
                        }finally{apply.disabled=false;}
                    },true,extra);
                    if(r.extra)add(extra,"small","Введите 0, чтобы убрать добавку.");
                }
            }
            if(r.slot==="dinner"&&!isSlotSharedInFamily("lunch")){
                const copy=fold(root,"Повторить на обед");
                const choices=days.map((_,i)=>[i,label(i)]).filter(([i])=>i>=getTodayDayIndex()&&!appState.weekPlan[i].meals.some(m=>!m.isExtra&&m.slotKey==="lunch"));
                if(!choices.length){add(copy,"small","До воскресенья нет свободных обедов.");continue;}
                const target=select(copy,"Личный обед",choices);
                button("Проверить рецепт",()=>{current();preview(copyDinner(r.id,Number(target.value)),()=>family(day));},false,copy);
            }
        }
        button("Скопировать общее меню",()=>{current();preview(copySharedMenu(),()=>family(day));});
    }
    function preview(draft,back){
        page("Что добавится");
        if(draft.missing)note("Без подходящего варианта · "+draft.missing);
        if(!draft.changes.length)note("Нет свободных мест с этими условиями.");
        for(const day of new Set(draft.changes.map(c=>c.day))){
            const group=fold(root,label(day));
            for(const {entry,reason} of draft.changes.filter(x=>x.day===day))
                add(group,"p",entry.name+" · "+entry.dishTitle+" · "+reason+" · "+entry.prepTime);
        }
        if(draft.changes.length)button("Заполнить свободные места",()=>{
            current();
            const before=previewGroceries(null,null,7);
            const undo=commitRoutine(draft);
            save();
            page("Меню дополнено");
            note("Добавлено блюд · "+draft.changes.length);
            difference(before);
            button("Открыть день",()=>ui.go(draft.changes[0].day),true);
            if(!draft.copy&&!draft.rules.sharedOnly){
                const remember=button("Запомнить условия",()=>{
                    current();tools.routine=draft.rules;saveState();
                    remember.textContent="Условия сохранены";remember.disabled=true;
                });
            }
            button("Отменить заполнение",()=>{current();undo();save();page("Изменения отменены");button("К планам",plans);});
        },true);
        button("Назад",back);
    }
    function routine(r=tools.routine||{skip:[],minutes:30,limit:4,usual:[]}){
        page("Моя обычная неделя");
        note("Только свободные места до воскресенья.");
        const minutes=select(root,"Время на блюдо",[10,15,20,30,45,60,90].map(t=>[t,t+" мин"]),r.minutes);
        const limit=select(root,"Новых блюд за один подбор",[0,1,2,3,4,7,14,28,35].map(n=>[n,String(n)]),r.limit);
        const off=fold(root,"Дни без кухни");
        const skip=days.map((d,i)=>[i,check(off,d,r.skip.includes(i))]);
        const usual=fold(root,"Привычные блюда");
        const recipes=new Map();
        for(const d of appState.weekPlan) for(const m of d.meals)
            if(!m.isCustom&&!m.isOffPlan&&!m.foodSource&&m.recipeId) recipes.set(m.recipeId,m.dishTitle);
        for(const id of r.usual){
            const m=store.MASTER_RECIPES_DB.find(x=>x.recipe_id===id);
            if(m) recipes.set(id,m.title_ru);
        }
        const repeats=Array.from(recipes,([id,name])=>[id,check(usual,name,r.usual.includes(id))]);
        if(!repeats.length)add(usual,"small","Здесь появятся рецепты из меню.");
        const shared=isFamilyActive()&&familyStore.family.myRole!=="shopper_only"&&check(root,"Включить согласованные общие блюда",r.shared);
        const read=()=>({minutes:Number(minutes.value),limit:Number(limit.value),skip:selected(skip),usual:selected(repeats),shared:!!shared?.checked});
        button("Проверить неделю",()=>{current();const rules=read();preview(routinePreview(rules),()=>routine(rules));},true);
        button("Запомнить условия",()=>{current();tools.routine=read();saveState();page("Условия сохранены");button("К планам",plans);});
        if(tools.routine)button("Сбросить условия",()=>{current();delete tools.routine;saveState();routine();});
    }
    function kitchen(){
        page("Готовлю дважды");
        const prior=tools.cooking?.week===week?tools.cooking:null;
        const today=getTodayDayIndex();
        const choices=days.map((_,i)=>[i,label(i)]).filter(([i])=>i>=today||prior?.evenings.includes(i));
        if(choices.length<2){note("До конца недели остался один вечер. На следующей неделе можно выбрать два.");return;}
        const first=select(root,"Первый вечер",choices,prior?.evenings[0]??today);
        const last=select(root,"Второй вечер",choices,prior?.evenings[1]??Math.min(6,today+3));
        const gearList=fold(root,"Чего нет на кухне");
        const without=Object.entries(gear).map(([id,[text]])=>[id,check(gearList,text,prior?.without.includes(id))]);
        note("Личные порции. Проверяем технику по тексту рецепта.");
        button("Показать готовку",()=>{
            current();
            const evenings=[Number(first.value),Number(last.value)].sort((a,b)=>a-b);
            const missing=selected(without);
            const plan=kitchenPlan(evenings,missing);
            const progress={week,evenings,without:missing,batches:[]};
            tools.cooking=progress;
            page("Два вечера");
            for(const session of plan.sessions){
                if(session.day<today)continue;
                title(label(session.day)+" · "+session.grams+" г");
                if(!session.dishes.length){note("Нет блюд для этого вечера.");continue;}
                const time=t=>t==null?"нет данных":t+" мин";
                note("Подготовка ≈ "+time(session.active)+" · всего ≈ "+time(session.total));
                note("Контейнеров на другие дни · "+session.containers);
                const key=JSON.stringify([session.day,session.dishes.map(d=>[d.name,d.dates,[...d.items],d.steps.length])]);
                const batch=prior?.batches?.find(b=>b.key===key)||{key,done:[]};
                progress.batches.push(batch);
                for(const [name,item] of session.prep) if(item.dishes.size>1)note("На несколько блюд · "+name+" "+item.grams+" г");
                for(const [index,d] of session.dishes.entries()){
                    const card=fold(root,d.name+" · "+d.grams+" г");
                    add(card,"small","Порций · "+d.portions);
                    for(const [day,grams] of d.dates.map(o=>[o.day,o.grams]))add(card,"small",label(day)+" · "+grams+" г");
                    for(const [name,grams] of d.items)add(card,"p",name+" · "+grams+" г");
                    const tasks=d.steps.length?d.steps:["Подготовить блюдо"];
                    for(const [i,text] of tasks.entries()){
                        const id=index+"."+i;
                        const box=check(card,text,batch.done.includes(id));
                        box.onchange=()=>{
                            if(progress!==appState.weekTools?.cooking||week!==appState.weekStartDate)return;
                            batch.done=batch.done.filter(x=>x!==id);
                            if(box.checked)batch.done.push(id);
                            saveState();
                        };
                    }
                    if(d.finish.length)add(card,"strong","Перед подачей");
                    for(const text of d.finish)add(card,"p",text);
                }
                const breakdown=fold(root,"Вес по дням");
                for(const [day,g] of session.days)add(breakdown,"p",label(day)+" · "+g+" г");
                const actual=fold(root,"Сверить результат");
                const active=input(actual,"Активное время, мин");
                const total=input(actual,"Всего, мин");
                const grams=input(actual,"Выход партии, г");
                const result=add(actual,"output");
                function showResult(r){
                    active.value=r.active;total.value=r.total;grams.value=r.grams;
                    const signed=n=>(n>0?"+":"")+n;
                    result.textContent="Разница с планом · "+signed(r.yieldDiff)+" г"+(r.timeDiff==null?"":" · "+signed(r.timeDiff)+" мин");
                }
                if(batch.actual)showResult(batch.actual);
                actual.oninput=()=>result.textContent="";
                button("Сохранить замер",()=>{
                    current();
                    if(progress!==tools.cooking)throw Error("Откройте готовку заново.");
                    batch.actual=cookingResult(session,active.valueAsNumber,total.valueAsNumber,grams.valueAsNumber);
                    showResult(batch.actual);saveState();
                },false,actual);
            }
            if(plan.unassigned.length){
                const other=fold(root,"Отдельно · "+plan.unassigned.length);
                for(const o of plan.unassigned)add(other,"p",days[o.day]+" · "+o.name+" · "+o.reason);
            }
            note("Оценка по рецептам без параллельной готовки. Галочки сохраняют шаги и не списывают продукты.");
            button("Изменить вечера",kitchen);
            saveState();
        },true);
    }
    function prices(){
        page("Сверить цены");
        const lines=Array.from(previewGroceries(null,null).values()).filter(r=>!r.isChecked&&!r.isDeferred&&r.purchase.neededGrams>0);
        if(!lines.length){note("Нет товаров к покупке.");return;}
        note(getGroceryRangeLabel());
        const source=input(root,"Магазин и город","text");
        const date=input(root,"Дата цены","date");date.max=date.value=getTodayStr();
        note("Ручная проверка. Введите цены на одинаковые товары и фасовки. Чек необязателен.");
        const fields=lines.map(r=>{
            const item=fold(root,r.name+" · "+r.purchase.neededGrams+" г");
            add(item,"small","Сейчас · "+(r.purchase.totalRub==null?"цена неизвестна":r.purchase.totalRub+" ₽"));
            const pack=input(item,"Вес пачки, г");pack.min=1;pack.step=1;
            const price=input(item,"Цена пачки, ₽");price.step=0.01;price.min=0.01;
            const check=input(item,"По чеку, ₽");check.step=0.01;
            const after=input(fold(item,"Проверить замену"),"Нужно после замены, г");
            return [r.id,pack,price,check,after];
        });
        const report=add(root,"section");
        report.setAttribute("aria-live","polite");
        const compare=button("Сравнить",()=>{
            current();
            if(!source.value.trim()||!date.value||!date.validity.valid)throw Error("Укажите магазин и дату цены.");
            for(const [, ...inputs] of fields)for(const el of inputs)if(!el.validity.valid){
                for(let d=el.closest("details");d;d=d.parentElement.closest("details"))d.open=true;
                el.focus();el.reportValidity();return;
            }
            const quotes=Object.fromEntries(fields.map(([id,w,p,c,a])=>[id,{pack:w.valueAsNumber,price:p.valueAsNumber,receipt:c.valueAsNumber,after:a.valueAsNumber}]));
            const r=priceReport(lines,quotes);
            report.replaceChildren();
            add(report,"strong",source.value.trim()+" · "+date.value.split("-").reverse().join("."));
            add(report,"p",r.covered?"По ценам магазина · "+r.covered+" из "+r.rows.length+" · "+r.seller+" ₽":"Нет цен для расчёта");
            if(r.delta!=null)add(report,"p","Изменение по выбранным товарам · "+(r.delta>0?"+":"")+r.delta+" ₽");
            else if(fields.some(([, , , ,a])=>a.value))add(report,"p","Для замены нужны цена и вес каждой изменённой позиции.");
            if(!r.complete){
                const unknown=fold(report,"Нет цен или фасовки · "+(r.rows.length-r.covered));
                for(const row of r.rows)if(!row.units)add(unknown,"p",row.name);
            }
            if(r.compared){
                add(report,"p","Отклонение от чека · строк "+r.compared);
                add(report,"small","NutriX · "+r.baseError+" ₽ · магазин · "+r.sellerError+" ₽");
            }else add(report,"small","Для сравнения нужен итог по товару из чека и обе цены.");
            const detail=fold(report,"Расчёт по пачкам");
            for(const row of r.rows)if(row.units)add(detail,"p",row.name+" · "+row.units+" шт. · "+row.cost+" ₽");
            report.scrollIntoView({block:"center"});
        },true);
        report.before(compare);
        root.oninput=()=>report.replaceChildren();
    }
    ({routine,kitchen,prices,family})[tool]();
}
