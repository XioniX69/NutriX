// Amounts in a saved batch are independent of any particular diary entry.
export function recipePortion(batch, count = batch.count) {
    const {title,items,portions,output,kcal,protein,fat,carbs,offset=0} = batch;
    const valid = n => Number.isInteger(n) && n > 0 && n <= 10000;
    if (typeof title !== "string" || !title.trim() || title.length > 80 ||
        !valid(portions) || portions > 100 || !valid(count) || count > portions || !valid(output) || output < portions ||
        !Number.isInteger(offset) || offset<0 || offset+count>portions ||
        !Array.isArray(items) || !items.length || items.length > 40 ||
        ![kcal,protein,fat,carbs].every(n => Number.isFinite(n) && n >= 0) ||
        kcal > output * 9 || protein + fat + carbs > output * 1.05) {
        throw new Error("Проверьте название, выход, число порций и КБЖУ всего блюда.");
    }
    // Consecutive servings must add back up even after cloud hydration.
    const scale = n => Math.round(n * (count+offset) / portions) - Math.round(n * offset / portions);
    const ingredients = items.map(([name, grams]) => {
        if (typeof name !== "string" || !name.trim() || name.length > 80 || !valid(grams) ||
            Object.hasOwn(Object.prototype,name.trim()) || !scale(grams)) {
            throw new Error("Для каждого продукта укажите название и вес от 1 г на выбранное количество.");
        }
        return {name:name.trim(), weight:scale(grams), state:"сырой", yieldFactor:1,dept:"Мои продукты"};
    });
    const macro = n => scale(n * 10) / 10;
    return {
        homeRecipe:{title:title.trim(),items:items.map(([name,g])=>[name.trim(),g]),portions,output,kcal,protein,fat,carbs,count,...(offset&&{offset})},
        dishTitle:title.trim(), recipeId:"CUSTOM", isCustom:true, kcal:scale(kcal),
        protein:macro(protein), fat:macro(fat), carbs:macro(carbs), fiber:null,
        ingredients, cookedWeightG:scale(output), rawWeightG:ingredients.reduce((s,i)=>s+i.weight,0),
        stepsStructured:[], prepTime:"Своё", primaryCategory:"Мои блюда", nutritionProvenance:null
    };
}

export function restoreRecipe(data) {
    if (!data) return {};
    try { return recipePortion(data); }
    catch { return {}; } // Corrupt optional metadata must not discard the legacy diary.
}
