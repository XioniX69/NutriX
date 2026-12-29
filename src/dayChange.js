import { balanceDayMealPortions, isSlotPinned, previewGroceries } from "./planner.js";
import { isSlotSharedInFamily, isHeldPlanMeal } from "./family.js";

export function changeable(meal) {
    return !meal.eaten && !meal.prepared && !meal.isOffPlan && !meal.isPinned &&
        !isSlotPinned(meal.name) && !isSlotSharedInFamily(meal.slotKey);
}

// Preview never writes to the diary. Leave fixed meals and past entries intact.
export function planChange(meals, food, replaceId, goal, adjust) {
    const index = replaceId ? meals.findIndex(m => m.id === replaceId) : -1;
    const original = meals[index];
    if (replaceId && (!original || !changeable(original))) throw new Error("Этот приём уже изменён или закреплён.");
    const next = meals.slice();
    const entry = {...food, name:original?.name || food.name || "Дополнительно", slotKey:original?.slotKey || "snack",
        eaten:true, isExtra:!original || Boolean(original.isExtra), isOffPlan:!original && food.foodSource!=="home",
        foodSource:food.foodSource || "outside"};
    if (original) next[index] = entry;
    else next.push(entry);
    if (!adjust) return next;
    return balanceEditableMeals(next, goal);
}

export function balanceEditableMeals(meals, goal) {
    const next = meals.slice();
    const fixed = [], flexible = [];
    next.forEach((meal,i) => {
        if (!meal.eaten && (meal.isOffPlan || isHeldPlanMeal(meal))) return;
        if (changeable(meal) && !meal.isExtra && !meal.isCustom && !meal.portionStep && meal.ingredients?.length &&
            !meal.ingredients.some(item => item.originalSnapshot || item.catalogSubstitution)) {
            next[i] = {...meal};
            flexible.push(next[i]);
        } else fixed.push(meal);
    });
    const distance = () => Math.abs([...fixed,...flexible].reduce((n,m)=>n+m.kcal,0)-goal.kcal);
    const initial=distance();
    balanceDayMealPortions(flexible,{...goal,dailyKcal:goal.kcal},{},fixed);
    if(distance()>initial) return meals;
    return next;
}

export function shoppingDelta(dayIndex, meals) {
    const before = previewGroceries(dayIndex);
    const after = previewGroceries(dayIndex, meals);
    return compareGroceries(before,after);
}
export function compareGroceries(before,after) {
    const changes = [];
    const due = r => r && !r.isDeferred && !r.isChecked && !r.purchase.covered;
    for (const id of new Set([...before.keys(), ...after.keys()])) {
        const a = before.get(id), b = after.get(id);
        const grams = (due(b)?b.purchase.purchasedGrams:0) - (due(a)?a.purchase.purchasedGrams:0);
        const left = b ? b.purchase.leftoverGrams : a.purchase.boughtGrams + a.purchase.stockGrams;
        if (grams || a?.weight!==b?.weight || left!==a?.purchase.leftoverGrams)
            changes.push({name:(b || a).name, grams, left, required:b?.weight || 0});
    }
    const sum = rows => [...rows.values()].filter(due).reduce((s,r)=>s+(r.purchase.totalRub ?? NaN),0);
    const diff = sum(after) - sum(before);
    return {changes,rub:Number.isFinite(diff) ? Math.round(diff*100)/100 : null};
}
