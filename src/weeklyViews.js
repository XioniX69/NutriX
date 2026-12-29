import {appState,store,saveState} from "./storage.js";
import {getTodayDayIndex,getTodayStr} from "./math.js";
import {getGroceryRangeLabel,previewGroceries} from "./planner.js";
import {isFamilyActive,familyStore,toggleEatingOutApi,setGuestPortionsApi,FAMILY_SLOT_LABELS,isSlotSharedInFamily} from "./family.js";
import {compareGroceries} from "./dayChange.js";
import {add,check,fold} from "./mealControls.js";
import {parseReceipt,verifiedPrices} from "./receiptDraft.js";
import {shortDate,dateOf,preferences,repeatBreakfast,allowed} from "./weekActions.js";
import {dueHint,finishHint,renderWeekHint,stockChoices,tomorrowBreakfast} from "./weekHints.js";
import {guestOrder,familyWeek,sharedCooking,divideDish,copyDinner,copySharedMenu,routinePreview,commitRoutine,kitchenPlan,cookingResult,priceReport,gear} from "./weeklyTools.js";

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
    const {root,week,page,button,note,title,select,save,plans,go,close}=ui;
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
    function cookTogether(row){
        current();
        const dish=sharedCooking(row);
        page("Готовить вместе");
        title(row.name);
        note(label(row.day)+" · на всех ≈ "+(row.grams+row.extra)+" г");
        const base=fold(root,"Продукты и приготовление");
        for(const i of dish.ingredients)add(base,"p",i.name+" · "+i.weight+" г");
        for(const [i,step] of dish.steps.entries())add(base,"p",(i+1)+". "+step);
        const total=input(root,"Вес готового блюда без посуды, г");
        total.value=String(row.grams+row.extra);
        total.min=1;total.step=1;total.inputMode="numeric";
        const edits=fold(root,"Доли и подача");
        add(edits,"small","Вес порций задаёт пропорции. Изменения действуют только для этой подачи.");
        const fields=dish.plates.map(p=>{
            const weight=input(edits,p.name+" · порция по плану, г");
            weight.value=p.grams;weight.min=1;weight.step=1;
            const action=input(edits,p.name+" · как подать","text");
            action.placeholder="Например, соус отдельно";
            return {weight,action};
        });
        const result=add(root,"section");
        result.setAttribute("aria-live","polite");
        const calculate=button("Разделить блюдо",()=>{
            current();
            if(JSON.stringify(sharedCooking(row))!==JSON.stringify(dish))throw Error("Состав изменился. Вернитесь к общей неделе.");
            const portions=divideDish(fields.map(f=>f.weight.valueAsNumber),total.valueAsNumber);
            result.replaceChildren();
            for(const [i,p] of dish.plates.entries()){
                add(result,"strong",p.name+" · "+portions[i]+" г");
                if(fields[i].action.value.trim())add(result,"p",fields[i].action.value.trim());
            }
            for(const step of dish.finish)add(result,"p",step);
            result.scrollIntoView({block:"nearest"});
        },true);
        result.before(calculate);
        edits.oninput=total.oninput=()=>result.replaceChildren();
        button("К общей неделе",()=>family(row.day));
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
                if(r.grams>0&&(r.people>1||r.extra))button("Готовить вместе",()=>cookTogether(r));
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
    function receipt(lines,apply,back){
        page("Черновик чека");
        note("По одному товару в строке, без реквизитов чека.");
        const text=add(add(root,"label","Строки чека"),"textarea");
        text.rows=4;text.maxLength=8000;text.spellcheck=false;text.autocomplete="off";
        text.placeholder="Рис 500 г 2 × 90 = 180\nПаста 0,4 кг 110,50";
        const preview=add(root,"section");
        text.oninput=()=>preview.replaceChildren();
        const parse=button("Проверить строки",()=>{
            preview.replaceChildren();
            const draft=parseReceipt(text.value,lines);
            const options=[["","Пропустить"],...lines.map(r=>[r.id,r.name])];
            const status=add(preview,"small");
            status.setAttribute("role","status");
            const fields=draft.map(r=>{
                const item=fold(preview,r.raw);
                item.open=!r.id||draft.length===1||Math.round(r.price*100)*r.count!==Math.round(r.total*100);
                const pick=select(item,"Товар из покупок",options,r.id);
                const grid=add(item,"div","","grid");
                const inputs=[["grams","Пачка, г"],["count","Пачек, шт."],["price","Цена, ₽"],["total","Сумма, ₽"]].map(([key,label])=>{
                    const el=input(grid,label);
                    if(r[key]!=null)el.value=r[key];
                    el.step=key==="grams"||key==="count"?1:0.01;
                    el.min=el.step;
                    return [key,el];
                });
                const sync=()=>{
                    grid.hidden=!pick.value;
                    item.querySelector("summary").textContent=(pick.value?pick.selectedOptions[0].text+" · ":"Пропустить · ")+r.raw;
                };
                sync();
                pick.onchange=sync;
                return {pick,inputs};
            });
            const update=()=>{
                status.textContent="Выбрано "+fields.filter(f=>f.pick.value).length+" из "+fields.length+". Эти цены заменят ручной ввод в форме сравнения.";
            };
            preview.onchange=update;update();
            button("Подставить цены",()=>{
                const rows=fields.map(({pick,inputs})=>({id:pick.value,
                    ...Object.fromEntries(inputs.map(([key,el])=>[key,el.valueAsNumber]))}));
                apply(verifiedPrices(rows,lines));
            },true,preview);
            status.scrollIntoView({block:"center"});
        },true);
        preview.before(parse);
        button("Отменить",back);
    }
    function prices(){
        page("Сверить цены");
        const pending=()=>Array.from(previewGroceries(null,null).values()).filter(r=>!r.isChecked&&!r.isDeferred&&r.purchase.neededGrams>0);
        const lines=pending();
        if(!lines.length){note("Нет товаров к покупке.");return;}
        const signature=rows=>JSON.stringify([store.groceryScope,getGroceryRangeLabel(),rows.map(r=>[r.id,r.purchase.neededGrams,r.purchase.totalRub])]);
        const before=signature(lines);
        function checkBasket(){
            current();
            if(before!==signature(pending()))throw Error("Покупки изменились. Откройте цены заново.");
        }
        note(getGroceryRangeLabel());
        const source=input(root,"Магазин и город","text");
        const date=input(root,"Дата цены","date");date.max=date.value=getTodayStr();
        const info=note("Введите цены вручную или вставьте текст чека.");
        const counts=new Map();
        button("Вставить чек",()=>{
            checkBasket();
            const previous=[...root.children];
            const restore=()=>{page("Сверить цены");root.append(...previous);};
            receipt(lines,rows=>{
                checkBasket();
                restore();
                report.replaceChildren();
                for(const row of rows){
                    const [,w,p,c]=fields.find(([id])=>id===row.id);
                    w.value=row.grams;p.value=row.price;c.value=row.total;
                    counts.set(row.id,row.count);
                    c.closest("label").firstChild.textContent="По чеку за "+row.count+" шт., ₽";
                    w.closest("details").open=true;
                }
                info.textContent="Подставлено строк из чека · "+rows.length+". Сравните цены для нужного количества пачек.";
            },restore);
        });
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
            checkBasket();
            if(!source.value.trim()||!date.value||!date.validity.valid)throw Error("Укажите магазин и дату цены.");
            for(const [, ...inputs] of fields)for(const el of inputs)if(!el.validity.valid){
                for(let d=el.closest("details");d;d=d.parentElement.closest("details"))d.open=true;
                el.focus();el.reportValidity();return;
            }
            const quotes=Object.fromEntries(fields.map(([id,w,p,c,a])=>[id,{pack:w.valueAsNumber,price:p.valueAsNumber,
                receipt:c.valueAsNumber,count:counts.get(id),after:a.valueAsNumber}]));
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
            }else if(!r.differentCounts.length)add(report,"small","Для сравнения нужен итог по товару из чека и обе цены.");
            if(r.differentCounts.length)add(report,"small","В чеке другое число пачек. Из сравнения сумм исключены товары · "+r.differentCounts.join(", ")+".");
            const detail=fold(report,"Расчёт по пачкам");
            for(const row of r.rows)if(row.units)add(detail,"p",row.name+" · "+row.units+" шт. · "+row.cost+" ₽");
            report.scrollIntoView({block:"center"});
        },true);
        report.before(compare);
        root.oninput=()=>{if(root.contains(source))report.replaceChildren();};
    }
    function reminders(){
        page("Напоминания");
        note("На главной, пока NutriX открыт. Время на этом устройстве.");
        const prefs=tools.reminders||{};
        const fields=[
            ["shopping","К закупке",17],
            ["stock","Сверить запасы дома",18],
            ["breakfast","Завтрак на завтра",20]
        ].map(([key,name,hour])=>{
            const pref=prefs[key]||{};
            const on=check(root,name,!!pref.enabled);
            const options=add(root,"section");
            const evening=key==="breakfast";
            const day=evening?null:select(options,"День недели",days.map((n,i)=>[i,n]),pref.day??getTodayDayIndex());
            const start=evening?18:7;
            const time=select(options,evening?"Вечером с понедельника по субботу":key==="stock"?"Время сверки":"Время закупки",
                Array.from({length:evening?6:15},(_,i)=>[start+i,String(start+i).padStart(2,"0")+":00"]),pref.hour??hour);
            const toggle=()=>{options.hidden=!on.checked;};
            on.onchange=toggle;toggle();
            return {key,pref,on,day,time};
        });
        button("Сохранить напоминания",()=>{
            current();
            for(const {key,pref,on,day,time} of fields){
                if(pref.enabled&&!on.checked)pref.disabled=(pref.disabled||0)+1;
                prefs[key]={...pref,enabled:on.checked,hour:Number(time.value),day:day?Number(day.value):0};
            }
            tools.reminders=prefs;
            saveState();renderWeekHint();
            page("Напоминания");
            note(fields.some(f=>f.on.checked)?"Настройки сохранены. Напоминания появятся на главной.":"Все напоминания выключены.");
            button("К планам",plans);
        },true);
    }
    function active(key){
        current();
        if(dueHint()!==key)throw Error("Задача изменилась. Вернитесь на главную.");
    }
    function stock(){
        page("Сверить запасы");
        active("stock");
        const rows=stockChoices();
        const product=select(root,"Что есть дома",rows.map(r=>[r.id,r.name+" · нужно "+r.weight+" г"]));
        button("Указать запас",()=>{
            active("stock");
            const row=rows.find(r=>r.id===product.value);
            if(!stockChoices().some(r=>r.id===row.id&&r.weight===row.weight))throw Error("Покупки изменились. Откройте запасы заново.");
            close();
            window.openGroceryInputs(encodeURIComponent(row.name),"stock");
        },true);
        button("Настроить напоминания",reminders);
    }
    function breakfast(){
        page("Завтрак на завтра");
        active("breakfast");
        const index=getTodayDayIndex()+1;
        const meal=tomorrowBreakfast();
        const candidates=()=>[tools.breakfast,...appState.weekPlan.flatMap(d=>d.meals)].filter(m=>m?.slotKey==="breakfast"&&
            !m.isOffPlan&&!m.isExtra&&!m.foodSource&&m.ingredients?.length&&(!m.isCustom||m.homeRecipe)&&allowed(m));
        const unique=new Map([[meal.dishTitle,meal]]);
        for(const m of candidates())if(!unique.has(m.dishTitle))unique.set(m.dishTitle,m);
        const list=[...unique.values()];
        const signature=JSON.stringify(list);
        note(shortDate(index)+" · по плану "+meal.dishTitle);
        const choice=select(root,"Блюдо",list.map((m,i)=>[i,m.dishTitle+" · "+Math.round(m.kcal)+" ккал"]));
        const apply=button("Оставить по плану",()=>{
            active("breakfast");
            const selected=list[Number(choice.value)];
            if(meal!==tomorrowBreakfast()||JSON.stringify(list)!==signature||selected!==meal&&!candidates().includes(selected))
                throw Error("Меню изменилось. Выберите завтрак заново.");
            if(selected!==meal){repeatBreakfast(index,selected);save();}
            else{finishHint("breakfast");saveState();renderWeekHint();}
            go(index);
        },true);
        choice.onchange=()=>apply.textContent=choice.value==="0"?"Оставить по плану":"Заменить завтрак";
        button("Настроить напоминания",reminders);
    }
    ({routine,kitchen,prices,family,reminders,stock,breakfast})[tool]();
}
