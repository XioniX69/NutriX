import "./weekSheet.css";
import {add,action,check,closeButton,fold} from "./mealControls.js";
import {appState,store,tg,saveState,syncSelectedDayMeals} from "./storage.js";
import {showToast,renderApp,selectDay,openMealDetail,closeMealDetail,switchTab,syncTelegramBackButton} from "./ui.js";
import {getTodayDayIndex,formatHouseholdMeasure,toRawStoreGrams} from "./math.js";
import {rebuildGroceryList,buildDetailedCookingSteps,getGroceryPeriod,getGroceryRangeLabel,calculateGroceryPurchase} from "./planner.js";
import {isFamilyActive,isSlotSharedInFamily,isHeldPlanMeal,scheduleFamilyProfileSync} from "./family.js";
import {shortDate,optionsForMeal,applyOption,rememberChoice,repeatBreakfast,repeatNextWeek,preferences,moveServing,shareText,stockAfterCooking} from "./weekActions.js";
import {recipePortion} from "./homeRecipe.js";
import {changeable} from "./dayChange.js";

function select(root,label,options,initial){
    const el=add(add(root,"label",label),"select");
    for(const [key,text] of options) el.add(new Option(text,key));
    if(initial!=null) el.value=initial;
    return el;
}

export function openWeekSheet(view){
    if(document.getElementById("nx-meal-editor")) return;
    const dialog=add(document.body,"dialog","","nx-week");
    dialog.id="nx-meal-editor";
    dialog.setAttribute("aria-labelledby","week-title");
    const header=add(dialog,"header");
    const heading=add(header,"h2");
    heading.id="week-title";
    const close=()=>dialog.close();
    closeButton(header,close);
    const root=add(dialog,"section");
    const error=add(dialog,"p");
    error.setAttribute("role","alert");
    dialog.onclose=()=>{dialog.remove();syncTelegramBackButton(Boolean(store.activeDetailMealId));};
    function page(title){
        heading.textContent=title;
        error.textContent="";
        root.replaceChildren();
        dialog.scrollTop=0;
        heading.tabIndex=-1;
        if(dialog.open) heading.focus({preventScroll:true});
    }
    function failed(e){
        error.textContent=e.message||"Не удалось выполнить действие.";
        error.scrollIntoView({block:"nearest"});
    }
    function button(title,fn,primary=false,parent=root){
        return action(parent,title,async()=>{
            error.textContent="";
            try{await fn();}catch(e){failed(e);}
        },primary);
    }
    const note=text=>add(root,"small",text);
    const title=text=>add(root,"h3",text);
    const idx=store.selectedDayIndex;
    const week=appState.weekStartDate;
    const today=getTodayDayIndex();
    const filters={first:"",without:[]};
    const day=appState.weekPlan?.[idx];
    const meal=day?.meals.find(m=>m.id===store.activeDetailMealId);
    function save(){
        syncSelectedDayMeals();
        rebuildGroceryList();
        saveState();
        if(isFamilyActive())scheduleFamilyProfileSync();
        renderApp();
        if(store.activeDetailMealId && appState.meals.some(m=>m.id===store.activeDetailMealId)) openMealDetail(store.activeDetailMealId);
    }
    function checkCurrent(){
        if(week!==appState.weekStartDate||appState.weekPlan[idx]!==day||!day.meals.includes(meal)) throw Error("Меню изменилось. Откройте блюдо заново.");
    }
    function dateChoice(start,exclude){
        return appState.weekPlan.filter(d=>d.dayIndex>=start&&d.dayIndex!==exclude).map(d=>[d.dayIndex,d.short+" · "+shortDate(d.dayIndex)]);
    }
    function remember(){
        checkCurrent();
        rememberChoice(meal);
        saveState();
        page("Завтрак сохранён");
        note("Выбрать дату или изменить завтрак можно в меню, в разделе «Планы и повторы».");
    }
    function mealPage(){
        page("Варианты и порции");
        if(!meal) return note("Откройте блюдо в меню.");
        title(meal.dishTitle);
        note(shortDate(idx)+" · "+meal.name);
        if(meal.foodSource || meal.isOffPlan) return note("У этой записи нет состава для готовки.");
        if(isSlotSharedInFamily(meal.slotKey)) return note("Общий приём пищи меняется в семейном меню.");
        if(!meal.eaten&&!meal.prepared&&idx>=today) button("Сравнить замены",compare,true);
        if(meal.ingredients?.length && (!meal.isCustom||meal.homeRecipe)) button("Порции и готовка",cooking);
        else note("Для расчёта порции нужен рецепт с ингредиентами.");
        if(meal.slotKey==="breakfast"&&!meal.isExtra&&(!meal.isCustom||meal.homeRecipe)) button("Запомнить завтрак",remember);
    }
    function compare(){
        page("Сравнить замены");
        note(meal.dishTitle+" · "+meal.prepTime);
        const first=add(add(root,"label","Что использовать первым?"),"input");
        first.placeholder="Например, рис";
        first.value=filters.first;
        first.maxLength=80;
        const names=new Set([...Object.keys(appState.groceryInputs||{}),...meal.ingredients.map(i=>i.name)]);
        const hints=add(root,"datalist");
        hints.id="nx-first";
        for(const n of names) hints.append(new Option(n,n));
        first.setAttribute("list",hints.id);
        const equipment=fold(root,"Техника на кухне");
        const fields=[["oven","Без духовки"],["blender","Без блендера"],["microwave","Без микроволновки"],["cooker","Без мультиварки"],["grill","Без гриля"]]
            .map(([key,label])=>[key,check(equipment,label,filters.without.includes(key))]);
        const showFilters=()=>{
            const active=fields.filter(([,el])=>el.checked).map(([,el])=>el.parentElement.textContent);
            equipment.querySelector("summary").textContent=active.join(" · ")||"Техника на кухне";
        };
        equipment.onchange=showFilters;
        showFilters();
        add(equipment,"small","Проверяем текст рецепта. В нём может быть указана не вся техника.");
        button("Подобрать",()=>{
            checkCurrent();
            filters.without=fields.filter(([,el])=>el.checked).map(([key])=>key);
            filters.first=first.value.trim();
            const result=optionsForMeal(idx,meal,filters);
            page("Варианты замены");
            if(!result.inRange) note("Дата вне периода покупок. Выберите период с этим днём для расчёта.");
            if(!result.other) {
                title("Меню сохранено");
                note(first.value.trim()?"Нет подходящих блюд с этим продуктом. Попробуйте убрать его.":"Нет подходящих блюд. Проверьте выбор техники или добавьте свой рецепт.");
            }
            if(result.inRange&&!result.free&&result.other) note("Вариант без докупки не найден.");
            const shown=new Set();
            for(const [label,o] of [["Без докупки",result.free],[parseInt(meal.prepTime)?"Быстрее приготовить":"По времени",result.fast],["Другой вариант",result.other]]){
                if(!o||shown.has(o)||shown.size>=2) continue;
                shown.add(o);
                title(o===result.free && o===result.fast && parseInt(meal.prepTime)?"Быстрее и без докупки":label);
                note(o.entry.prepTime+" · "+o.entry.kcal+" ккал");
                button("Выбрать · "+o.entry.dishTitle,()=>review(o));
            }
            button("Изменить условия",compare);
        },true);
    }
    function review(option){
        page("Проверить замену");
        const entry=option.entry;
        note(meal.dishTitle+" →");
        title(entry.dishTitle);
        note([entry.prepTime,entry.kcal+" ккал",entry.cookedWeightG+" г"].join(" · "));
        const ingredients=fold(root,"Состав");
        for(const i of entry.ingredients) add(ingredients,"small",i.name+" · "+toRawStoreGrams(i)+" г");
        function showPurchaseChange(){
            if(option.delta){
                const {changes,rub}=option.delta;
                const costs=fold(root,rub==null?"Покупки · известны не все цены":rub?"Покупки · ≈ "+(rub>0?"+":"")+rub+" ₽":"Покупки · сумма та же");
                add(costs,"small",getGroceryRangeLabel());
                for(const c of changes) add(costs,"small",c.name+" · к покупке "+(c.grams>0?"+":"")+c.grams+" г"+(c.left!=null?" · останется "+c.left+" г":""));
            }else note("Дата вне периода покупок.");
        }
        showPurchaseChange();
        const avoid=!meal.isCustom&&select(root,"Прежнее блюдо в подборе",[["","Оставить"],["week","Скрыть до конца недели"],["always","Скрыть до сброса"]]);
        button("Применить замену",()=>{
            checkCurrent();
            applyOption(option,avoid?.value);
            save();
            page("Блюдо заменено");
            title(entry.dishTitle);
            showPurchaseChange();
            if(!preferences().quick) button("Сохранить быстрый доступ",()=>{
                preferences().quick=true;
                saveState();
                page("Быстрый доступ сохранён");
                note("Откройте «Планы и повторы» для подбора к ближайшему приёму.");
            });
        },true);
        button("Другие условия",compare);
    }
    function cooking(){
        checkCurrent();
        page("Порции и готовка");
        const batch=meal.homeRecipe;
        title(meal.dishTitle);
        if(meal.prepared) note("Приготовлено · "+meal.cookedWeightG+" г");
        const recipe=meal.prepared?fold(root,"Рецепт и порции"):root;
        const portion=batch&&select(recipe,"Количество для просмотра",[["selected","По меню · "+batch.count],["one","Одна порция"],["all","Всё блюдо · "+batch.portions]]);
        const data=add(recipe,"section");
        function render(){
            const m=portion&&portion.value!=="selected"?recipePortion({...batch,offset:0},portion.value==="one"?1:batch.portions):meal;
            data.replaceChildren();
            add(data,"strong","Готовое блюдо · "+m.cookedWeightG+" г");
            const items=m.ingredients.length>3?fold(data,"Продукты · "+m.rawWeightG+" г"):data;
            for(const ing of m.ingredients){
                const grams=toRawStoreGrams(ing);
                const measure=formatHouseholdMeasure({...ing,weight:grams,state:"сырой"});
                add(items,"small",ing.name+" · "+grams+" г"+(measure.primary&&!measure.primary.endsWith(" г")?" · ≈ "+measure.primary:""));
            }
            if(!m.isCustom||m.stepsStructured?.length){
                const steps=fold(data,"Как приготовить");
                for(const [i,s] of buildDetailedCookingSteps(m).entries()) add(steps,"p",(i+1)+". "+s.instruction);
            }
        }
        if(portion) portion.onchange=render;
        render();
        if(meal.eaten||idx<today||isHeldPlanMeal(meal)) return;
        const toggle=()=>{
            checkCurrent();
            if(meal.eaten||isHeldPlanMeal(meal)) throw Error("Проверьте состояние блюда.");
            meal.prepared=!meal.prepared;
            save();
            cooking();
        };
        if(!meal.prepared){
            button(batch?"Приготовлено · "+meal.cookedWeightG+" г":"Приготовлено",toggle,true);
            return;
        }
        const stock=stockAfterCooking(meal);
        const balance=stock.size>2?fold(root,"Остатки после готовки"):root;
        for(const [name,grams] of stock) add(balance,"small",name+" · осталось "+grams+" г");
        const cancel=button("Отменить приготовление",toggle);
        cancel.className="quiet";
        const dates=dateChoice(today,idx);
        if(!dates.length)return note("В этой неделе больше нет доступных дат.");
        const when=select(root,"Куда отложить порцию",dates,dates.find(([i])=>i>idx)?.[0]);
        button("Перенести порцию",()=>{
            checkCurrent();
            const undo=moveServing(idx,meal,Number(when.value));
            save();
            page("Порция перенесена");
            note(meal.dishTitle+" · "+shortDate(Number(when.value)));
            button("Отменить перенос",()=>{undo();save();close();});
            button("Открыть день",()=>go(Number(when.value)),true);
            dialog.onclose=()=>{
                dialog.remove();
                if(!appState.meals.some(m=>m.id===store.activeDetailMealId)&&store.activeDetailMealId)closeMealDetail();
                syncTelegramBackButton(Boolean(store.activeDetailMealId));
            };
        },true);
        root.append(cancel);
    }
    function go(index){
        close();
        if(store.activeDetailMealId) closeMealDetail();
        switchTab("nutrition","diary");
        selectDay(index);
    }
    async function weekly(tool){
        const {showWeeklyTool}=await import("./weeklyViews.js");
        if(dialog.open) showWeeklyTool(tool,{root,week,page,button,note,title,select,save,plans,go,close});
    }
    function plans(){
        page("Планы и повторы");
        const rules=preferences();
        note("Настройки только на этом устройстве");
        if(rules.quick) button("Подобрать к ближайшему приёму",()=>nextMeal("fast"),true);
        if(idx!==today) button("Вернуться к сегодняшнему меню",()=>go(today));
        if(today<6) button("Выбрать блюда на завтра",()=>go(today+1));
        const breakfasts=appState.weekPlan.flatMap(d=>d.meals.filter(m=>m.slotKey==="breakfast"&&!m.foodSource&&!m.isExtra&&!m.isOffPlan&&(!m.isCustom||m.homeRecipe)));
        const breakfast=rules.breakfast?fold(root,"Привычный завтрак"):root;
        if(rules.breakfast){
            add(breakfast,"strong",rules.breakfast.dishTitle);
            const when=select(breakfast,"На какую дату",dateChoice(today),Math.min(6,today+1));
            button("Заменить завтрак",()=>{repeatBreakfast(Number(when.value));save();go(Number(when.value));},true,breakfast);
            button("Забыть завтрак",()=>{delete rules.breakfast;saveState();plans();},false,breakfast);
        }
        if(breakfasts.length) button(rules.breakfast?"Изменить привычный завтрак":"Выбрать привычный завтрак",()=>{
            page("Выбрать завтрак");
            const seen=new Set();
            for(const m of breakfasts){
                if(seen.has(m.dishTitle)) continue;
                seen.add(m.dishTitle);
                button(m.dishTitle,()=>{rememberChoice(m);saveState();plans();});
            }
        },false,breakfast);
        if(rules.repeat){
            title("Повтор с "+shortDate(7));
            const list=add(root,"details");
            add(list,"summary","Что повторится");
            rules.repeat.days.forEach((meals,i)=>add(list,"p",shortDate(7+i)+" · "+meals.map(m=>m.dishTitle).join(", ")));
            button("Отменить повтор",()=>{delete rules.repeat;saveState();plans();});
        }
        button(rules.repeat?"Обновить повтор из меню":"Повторить на следующей неделе",()=>{
            page("Повтор с "+shortDate(7));
            note("Повторятся основные блюда с составом. Отметки и еда из кафе останутся в дневнике. Закреплённые блюда не изменятся.");
            button("Сохранить повтор",()=>{repeatNextWeek();saveState();plans();},true);
        });
        const hidden=(rules.avoid||[]).filter(rule=>!rule.week||rule.week===week);
        if(hidden.length||rules.quick){
            const settings=fold(root,"Настройки подбора");
            for(const rule of hidden){
                add(settings,"small",rule.title+" · скрыто "+(rule.week?"до конца недели":"до сброса"));
                button(rule.week?"Продлить до сброса":"Только на эту неделю",()=>{rule.week=rule.week?null:week;saveState();plans();},false,settings);
                button("Вернуть · "+rule.title,()=>{rules.avoid=rules.avoid.filter(r=>r!==rule);saveState();plans();},false,settings);
            }
            if(rules.quick) button("Убрать быстрый доступ",()=>{delete rules.quick;saveState();plans();},false,settings);
        }
        button("Моя обычная неделя",()=>weekly("routine"));
        button("Готовлю дважды",()=>weekly("kitchen"));
        button("Напоминания",()=>weekly("reminders"));
        button("Поделиться меню",()=>share("menu"));
    }
    function nextMeal(mode){
        const fast=mode==="fast";
        const m=appState.weekPlan[today]?.meals.find(m=>!m.isExtra&&!isHeldPlanMeal(m)&&
            (fast?changeable(m):!m.eaten&&!m.isOffPlan&&!isSlotSharedInFamily(m.slotKey)&&m.ingredients?.length&&(!m.isCustom||m.homeRecipe)));
        if(!m) throw Error(fast?"Сегодня нет блюд, доступных для замены.":"Сегодня нет личных блюд с рецептом для готовки.");
        go(today);
        openMealDetail(m.id);
        window.dismissNiko?.();
        dialog.addEventListener("close",()=>openWeekSheet(mode),{once:true});
    }
    function todayPage(){
        page("Что нужно сейчас?");
        button("Спешу",()=>nextMeal("fast"));
        button("В кафе",()=>{
            dialog.addEventListener("close",()=>{window.openAddMealModal();document.getElementById("add-eaten-food").click();},{once:true});
            go(today);
        });
        button("Готовлю дома",()=>nextMeal("cook"));
    }
    function share(mode){
        page("Поделиться");
        const kind=select(root,"Что включить",[["shopping","Оставшиеся покупки"],["menu","Меню"],["both","Меню и покупки"]],mode);
        const family=store.groceryScope==="family"&&isFamilyActive();
        const period=select(root,"Период",family?[[7,"До конца недели"]]:[[1,"Один день"],[3,"Три дня"],[7,"До конца недели"]],getGroceryPeriod());
        if(family) note("Меню личное. Покупки общие, включая семейные дозаказы.");
        const pre=add(root,"div","","nx-message");
        pre.tabIndex=0;
        const refresh=()=>pre.textContent=shareText(kind.value,Number(period.value));
        period.onchange=kind.onchange=refresh;
        refresh();
        const copy=async()=>{
            try{await navigator.clipboard.writeText(pre.textContent);status.textContent="Скопировано";}
            catch{
                const range=document.createRange();
                range.selectNodeContents(pre);
                const selection=window.getSelection();
                selection.removeAllRanges();selection.addRange(range);
                status.textContent=document.execCommand("copy")?"Скопировано":"Выделите текст и скопируйте вручную.";
            }
        };
        if(tg?.openTelegramLink) button("Выбрать чат в Telegram",async()=>{
            const url="https://t.me/share/url?url=%20&text="+encodeURIComponent(pre.textContent);
            try{if(pre.textContent.length>4000) throw Error();tg.openTelegramLink(url);}
            catch{await copy();}
        },true);
        button("Скопировать",copy,!tg?.openTelegramLink);
        const status=note("");
        status.setAttribute("role","status");
    }
    async function story(){
        page("Карточка прогресса");
        const mod=await import("./shareCard.js");
        mod.registerShareCardHooks({onShowToast:showToast});
        const personal=check(root,"Включить серию, калории, белок и расходы",false);
        const preview=add(root,"div");
        const send=button("Поделиться или скачать PNG",()=>mod.shareStoryCanvas(preview.firstChild),true);
        let version=0;
        personal.onchange=async()=>{
            const id=++version;
            send.disabled=true;
            const canvas=await mod.renderStoryCard(personal.checked);
            if(id!==version)return;
            canvas.setAttribute("aria-label",personal.checked?"Карточка с личными показателями":"Количество дней и блюд без личных показателей");
            preview.replaceChildren(canvas);
            send.disabled=false;
        };
        await personal.onchange();
    }
    function demo(swapped=false){
        page("Пример на 3 дня");
        note("Пример не меняет ваше меню.");
        const row=calculateGroceryPurchase({name:"Рис",rawGrams:swapped?100:200},{stockGrams:150,packGrams:500,priceRub:90});
        add(root,"strong","Сегодня · "+(swapped?"Обед в кафе":"Рис с овощами"));
        note("Завтра · Рис с курицей");
        note("Послезавтра · Суп из чечевицы");
        button(swapped?"Вернуть домашний обед":"Заменить обед",()=>demo(!swapped));
        title(row.covered?"Риса хватит · 0 ₽":"Рис · "+row.packLabel+" · "+row.totalRub+" ₽");
        note("Дома 150 г · нужно "+row.requiredGrams+" г");
        note("После готовки останется "+row.leftoverGrams+" г.");
        if(appState.user) button("Вернуться к моему меню",()=>{close();window.startFromWelcome();},true);
        else {
            note("Укажите исключения в анкете.");
            button("Короткая анкета",()=>{close();window.openQuickQuiz();},true);
            button("Подробная настройка",()=>{close();window.startFromWelcome();});
        }
    }
    dialog.showModal();
    syncTelegramBackButton(true);
    try{
        const open={meal:mealPage,fast:compare,cook:cooking,plans,today:todayPage,demo,share:()=>share("shopping"),story:()=>story().catch(failed)};
        if(["prices","family","stock","breakfast","reminders"].includes(view)) weekly(view).catch(failed);
        else open[view]();
    }catch(e){failed(e);}
}
