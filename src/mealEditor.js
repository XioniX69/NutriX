import {add,action,check,closeButton,fold} from "./mealControls.js";
import {appState, store, getDayNutritionStats} from "./storage.js";
import {saveCustomMealToLibrary, getGroceryRangeLabel, getIncludedDaysForGrocery} from "./planner.js";
import {getDateStrForWeekDay, getTodayStr, MAX_SAVED_CUSTOM_MEALS} from "./math.js";
import {isHeldPlanMeal} from "./family.js";
import {USDA_REFERENCE, scaleUsdaReference} from "./usda-reference.js";
import {recipePortion} from "./homeRecipe.js";
import {changeable, planChange, shoppingDelta} from "./dayChange.js";

function field(parent,label,value="",type="number",min=0,max=10000) {
    const input=add(add(parent,"label",label),"input");
    input.type=type;
    input.required=true;
    if(type==="number"){
        input.inputMode="decimal";
        input.min=min;
        input.max=max;
        input.step=min===1?"1":"any";
    } else input.maxLength=80;
    input.value=value;
    return input;
}

const nutrients=["kcal","protein","fat","carbs"];
function nutrition(parent,values) {
    const group=add(parent,"div","","grid");
    const fields=["Ккал","Белки, г","Жиры, г","Углеводы, г"].map((label,i)=>
        field(group,label,values?.[nutrients[i]]??"","number",0,i?10000:90000));
    return {
        read:()=>Object.fromEntries(nutrients.map((key,i)=>[key,fields[i].valueAsNumber])),
        set:values=>fields.forEach((f,i)=>f.value=values[nutrients[i]])
    };
}

function recipeFields(form,batch,title,first,second) {
    add(first,"h3","Продукты до готовки");
    const suggestions=add(first,"datalist");
    suggestions.id="nx-product-names";
    for(const food of USDA_REFERENCE.records) suggestions.append(new Option(food.nameRu,food.nameRu));
    const list=add(first,"div");
    function row(name="",weight="") {
        const line=add(list,"div","","ingredient");
        const product=field(line,"Продукт",name,"text");
        product.setAttribute("list",suggestions.id);
        field(line,"Вес, г",weight,"number",1);
        action(line,"×",()=>{line.remove();renumber();list.dispatchEvent(new Event("input",{bubbles:true}));});
        function renumber(){
            Array.from(list.children).forEach((el,i)=>{
                const [n,g]=el.querySelectorAll("input");
                n.setAttribute("aria-label","Продукт "+(i+1));
                g.setAttribute("aria-label","Вес "+(i+1)+", г");
                el.lastChild.setAttribute("aria-label","Удалить продукт "+(i+1));
                el.lastChild.disabled=list.childElementCount===1;
            });
        }
        renumber();
        return product;
    }
    for(const item of batch?.items || [["",""]]) row(...item);
    const limit=add(first,"small");
    action(first,"+ Продукт",()=>{
        if(list.childElementCount>=40){limit.textContent="Можно указать до 40 продуктов.";return;}
        row().focus();
        refresh();
    }).className="quiet";
    const group=add(first,"div","","grid");
    const output=field(group,"Готовый вес, г",batch?.output,"number",1);
    const portions=field(group,"Всего порций",batch?.portions||1,"number",1,100);
    const nutritionBlock=batch?fold(second,"Пищевая ценность всего блюда"):second;
    const calculation=batch?nutritionBlock:add(second,"div","","nx-recipe-name");
    if(!batch) add(calculation,"strong","На всё блюдо");
    const macros=nutrition(nutritionBlock,batch);
    const info=add(nutritionBlock,"small");
    function items(){
        return Array.from(list.children,el=>{
            const [n,g]=el.querySelectorAll("input");
            return [n.value.trim(),g.valueAsNumber];
        });
    }
    action(calculation,"Посчитать по USDA",()=>{
        const totals={kcal:0,protein:0,fat:0,carbs:0};
        for(const [name,weight] of items()){
            const food=USDA_REFERENCE.records.find(f=>f.nameRu===name);
            const ref=food && scaleUsdaReference(food.fdcId,weight);
            if(!ref){info.textContent="Проверьте вес и название из справочника или заполните КБЖУ вручную.";return;}
            for(const key of nutrients) totals[key]+=ref[key];
        }
        macros.set(totals);
        info.textContent="Приблизительно по сырым продуктам USDA. Проверьте значения.";
        refresh();
    }).className="quiet";
    const count=field(second,"В меню, порций",batch?.count||1,"number",1,100);
    count.parentElement.className="nx-count";
    const portionInfo=fold(second,"");
    const result=portionInfo.querySelector("summary");
    result.setAttribute("aria-live","polite");
    const breakdown=add(portionInfo,"small");
    const save=check(second,"Сохранить в «Мои блюда»",true);
    if(batch) action(first,"Создать копию",()=>{
        title.value=(batch.title.slice(0,68)+" (копия)");
        save.checked=true;
        title.focus();
        title.select();
    });
    const read=()=>recipePortion({title:title.value.trim(),items:items(),output:output.valueAsNumber,
        portions:portions.valueAsNumber,...macros.read()},count.valueAsNumber);
    function refresh(){
        count.max=portions.value||100;
        try {
            const m=read();
            result.textContent="В меню "+m.cookedWeightG+" г · "+m.kcal+" ккал";
            breakdown.textContent="Белки "+m.protein+" г · Жиры "+m.fat+" г · Углеводы "+m.carbs+" г";
            portionInfo.hidden=false;
        } catch { portionInfo.hidden=true; }
    }
    form.oninput=refresh;
    list.oninput=()=>{
        limit.textContent="";
        if(batch || Object.values(macros.read()).some(Number.isFinite)){
            info.textContent="Состав изменился. Проверьте значения.";
            if(batch) nutritionBlock.open=true;
        }
    };
    refresh();
    return {read,save};
}

function review(parent,idx,current,next,goal) {
    const totals=meals=>meals.reduce((sum,m)=>sum+(m.eaten || (!m.isOffPlan&&!isHeldPlanMeal(m)) ? Number(m.kcal)||0 : 0),0);
    const diff=Math.round(totals(next)-goal.kcal);
    add(parent,"h3",Math.round(totals(current))+" → "+Math.round(totals(next))+" ккал за день");
    add(parent,"small","Цель "+goal.kcal+" ккал · "+(diff===0?"точно по цели":Math.abs(diff)+" ккал "+(diff>0?"сверх цели":"до цели")));
    for(const meal of next){
        const prev=current.find(m=>m.id===meal.id);
        if(!prev || prev.kcal!==meal.kcal || prev.dishTitle!==meal.dishTitle || prev.eaten!==meal.eaten || prev.cookedWeightG!==meal.cookedWeightG){
            const label=m=>m.dishTitle+(m.cookedWeightG?" ("+m.cookedWeightG+" г)":"");
            add(parent,"p",meal.name+" · "+(prev?label(prev)+" → ":"")+label(meal)+" · "+meal.kcal+" ккал");
        }
    }
    add(parent,"h3","Покупки");
    if(!getIncludedDaysForGrocery().some(day=>day.dayIndex===idx)){
        add(parent,"p","Выбранный день вне периода покупок.");
        return;
    }
    const {changes,rub}=shoppingDelta(idx,next);
    add(parent,"p",rub===null?"Известны не все цены":rub?"Изменение суммы ≈ "+(rub>0?"+":"")+rub+" ₽":"Сумма не изменится");
    const details=fold(parent,"Расчёт покупок");
    add(details,"small",getGroceryRangeLabel());
    for(const {name,grams,left,required} of changes)
        add(details,"small",name+" · нужно "+required+" г"+(grams?" · к покупке "+(grams>0?"+":"")+grams+" г":"")+(left!=null?" · останется "+left+" г":""));
}

export function openEditor(mode,saved,mealId,hooks) {
    if(document.getElementById("nx-meal-editor")) return;
    const idx=saved?.dayIndex ?? store.selectedDayIndex, day=appState.weekPlan?.[idx];
    if(!day?.meals) throw new Error("Сначала составьте меню дня.");
    const before=day.meals, original=before.find(m=>m.id===mealId);
    const signature=JSON.stringify(before);
    const recipe=mode==="recipe", batch=saved?.homeRecipe;
    const dialog=add(document.body,"dialog");
    dialog.id="nx-meal-editor";
    dialog.setAttribute("aria-labelledby","nx-editor-heading");
    dialog.onclose=()=>{dialog.remove();hooks.back(Boolean(store.activeDetailMealId));};
    const header=add(dialog,"header");
    const heading=add(header,"h2");
    heading.id="nx-editor-heading";
    heading.tabIndex=-1;
    closeButton(header,()=>dialog.close());
    const date=getDateStrForWeekDay(idx,appState.weekStartDate);
    const form=add(dialog,"form");
    const first=recipe?add(form,"fieldset"):form;
    const title=field(first,"Название блюда",batch?.title||saved?.title||"","text");
    const second=recipe?add(form,"fieldset"):form;
    const summary=recipe&&add(second,"div","","nx-recipe-name");
    const name=recipe&&add(summary,"strong");
    if(recipe) action(summary,"Изменить рецепт",()=>step(true)).className="quiet";
    const target=add(add(second,"label",recipe?"Куда добавить":"Как учесть"),"select");
    target.append(new Option(recipe?"Отдельный приём":"Дополнительно",""));
    for(const m of before.filter(changeable)){
        target.append(new Option("Вместо · "+m.name+" · "+m.dishTitle,m.id));
    }
    if(original && changeable(original)) target.value=original.id;
    if(original && !changeable(original)) add(second,"small","Этот приём защищён. Можно добавить порцию отдельно.");
    const dateLabel=add(header,"small",date.split("-").reverse().join("."));
    heading.after(dateLabel);
    let fields, adjust, home;
    if(recipe) fields=recipeFields(form,batch,title,first,second);
    else {
        add(form,"h3","На порцию"+(saved?.grams?" · "+saved.grams+" г":""));
        fields=nutrition(form,saved);
        const more=fold(form,"Кафе или готовая еда");
        home=add(add(more,"label","Источник еды"),"select");
        home.append(new Option("Кафе или готовая еда","outside"),new Option("Приготовлено дома","home"));
        home.onchange=()=>more.querySelector("summary").textContent=home.selectedOptions[0].textContent;
        add(more,"small","Без состава продукты не спишутся.");
        adjust=check(form,"Подобрать порции на остаток дня",false);
    }
    const error=add(dialog,"p","","error");
    error.setAttribute("role","alert");
    const submit=add(form,"button","","primary");
    target.onchange=()=>{submit.textContent=recipe&&!first.hidden?"Далее":recipe&&!target.value?"Добавить в меню":"Проверить изменения";};
    function step(ingredients){
        if(recipe){
            first.hidden=first.disabled=!ingredients;
            second.hidden=second.disabled=ingredients;
            name.textContent=title.value.trim();
        }
        heading.textContent=recipe?(ingredients?"Свой рецепт":"Порции"):"Уже съедено";
        target.onchange();
        error.textContent="";
        dialog.scrollTop=0;
        if(dialog.open) heading.focus({preventScroll:true});
    }
    step(!batch);
    submit.type="submit";
    const preview=add(dialog,"section");
    const unchanged=()=>appState.weekPlan[idx]===day && JSON.stringify(day.meals)===signature &&
        date===getDateStrForWeekDay(idx,appState.weekStartDate);
    function edit(){
        form.hidden=false;
        preview.replaceChildren();
        step(false);
    }
    function checkChanges(next,entry){
        preview.replaceChildren();
        review(preview,idx,before,next,getDayNutritionStats(idx).goal);
        form.hidden=true;
        heading.textContent="Что изменится";
        const actions=add(preview,"div","","grid");
        action(actions,"Изменить",edit);
        action(actions,"Применить",()=>apply(next,entry),true);
        heading.focus({preventScroll:true});
        dialog.scrollTop=0;
    }
    function apply(next,entry){
        if(!unchanged()){error.textContent="Меню изменилось. Откройте форму заново.";return;}
        if(recipe && fields.save.checked){
            const library=appState.savedCustomMeals||[];
            const key=entry.dishTitle.toLowerCase();
            const match=library.find(m=>m.title.toLowerCase()===key);
            if(!match && library.length>=MAX_SAVED_CUSTOM_MEALS){edit();error.textContent="В библиотеке нет места. Снимите отметку сохранения или освободите место.";fields.save.focus();return;}
            if(match && (!batch || match.homeRecipe?.title!==batch.title) && !confirmReplace.checked){
                edit();
                confirmReplace.parentElement.hidden=false;
                error.textContent="Такое название уже есть. Подтвердите обновление или измените название.";
                confirmReplace.focus();
                return;
            }
            saveCustomMealToLibrary({...entry,title:entry.dishTitle,weight:entry.cookedWeightG});
        }
        day.meals=next;
        hooks.commit(idx);
        if(recipe){dialog.close();return;}
        const applied=JSON.stringify(next);
        preview.replaceChildren();
        heading.textContent="Добавлено в дневник";
        heading.focus();
        action(preview,"Отменить изменение",()=>{
            if(appState.weekPlan[idx]!==day || JSON.stringify(day.meals)!==applied){error.textContent="Меню уже изменилось.";return;}
            day.meals=before;
            hooks.commit(idx);
            dialog.close();
        });
        action(preview,"Готово",()=>dialog.close(),true);
    }
    const confirmReplace=check(second,"Обновить одноимённое блюдо в библиотеке",false);
    confirmReplace.parentElement.hidden=true;
    submit.before(confirmReplace.parentElement);
    title.oninput=()=>{confirmReplace.checked=false;confirmReplace.parentElement.hidden=true;};
    form.onsubmit=event=>{
        event.preventDefault();
        error.textContent="";
        if(recipe&&!first.hidden){
            if(!title.value.trim()){error.textContent="Укажите название блюда.";title.focus();return;}
            step(false);
            return;
        }
        try{
            const selected=before.find(m=>m.id===target.value);
            const id=selected?.id||"own_"+crypto.randomUUID();
            if(recipe){
                const entry={...fields.read(),id,name:selected?.name||document.getElementById("add-meal-slot-name")?.value.trim()||"Перекус",
                    slotKey:selected?.slotKey||"snack",eaten:false,isOffPlan:false,isExtra:selected?Boolean(selected.isExtra):true};
                if(isHeldPlanMeal(entry)) throw new Error("Состав не подходит под текущие ограничения.");
                const next=before.slice();
                if(selected) next[before.indexOf(selected)]=entry;
                else next.push(entry);
                if(selected) checkChanges(next,entry);
                else apply(next,entry);
                return;
            }
            if(date>getTodayStr()) throw new Error("Для записи еды выберите сегодняшний или прошедший день.");
            if(!title.value.trim()) throw new Error("Укажите название блюда.");
            const values=fields.read();
            const sameSource=saved?.title===title.value.trim() && nutrients.every(k=>saved[k]===values[k]);
            const food={...values,id,dishTitle:title.value.trim(),foodSource:home.value,isCustom:true,recipeId:"CUSTOM",
                rawWeightG:saved?.grams,cookedWeightG:saved?.grams,nutritionProvenance:sameSource?saved.nutritionProvenance:null,
                ingredients:[],stepsStructured:[],prepTime:"Своё"};
            const {goal}=getDayNutritionStats(idx);
            const next=planChange(before,food,target.value,goal,adjust.checked);
            checkChanges(next);
        }catch(e){error.textContent=e.message;error.scrollIntoView({block:"nearest"});}
    };
    dialog.showModal();
    hooks.back(true);
}
