import { USDA_REFERENCE } from "./usda-reference.js";
import { computeMealWeightsFromIngredients } from "./math.js";

const rice = USDA_REFERENCE.records.find(food => food.fdcId === "2512381");
const nutrientKeys = {
    serving_kcal: "kcal",
    serving_protein_g: "protein",
    serving_fat_g: "fat",
    serving_carbs_g: "carbs"
};

function canServeWithRice(recipe) {
    return ["Обед", "Ужин"].includes(recipe?.meal_type) && !recipe.sideDish && recipe.recipe_id
        && /боул|чечевичный суп|рагу|гуляш|сыр на гриле|яичница/i.test(recipe.title_ru)
        && Array.isArray(recipe.ingredients) && recipe.ingredients.length > 0
        && recipe.ingredients.every(i => i?.name && Number.isFinite(i.amount_g) && i.amount_g > 0
            && !/рис|лапша|паста/i.test(i.name))
        && Object.keys(nutrientKeys).every(key => Number.isFinite(recipe.nutrition?.[key]) && recipe.nutrition[key] >= 0)
        && recipe.nutrition.serving_kcal > 0;
}

function addRice(recipe, weightG) {
    const ingredients = [...recipe.ingredients, {
        name: "Рис белый длиннозёрный, сухой",
        dept: "Бакалея и крупы",
        amount_g: weightG,
        state: rice.state,
        yieldFactor: 2.5
    }];
    const weights = computeMealWeightsFromIngredients(ingredients);
    const nutrition = {
        raw_total_weight_g: weights.rawWeightG,
        cooked_total_weight_g: weights.cookedWeightG,
        serving_weight_g: weights.cookedWeightG,
        serving_fiber_g: null
    };
    for (const [key, nutrient] of Object.entries(nutrientKeys)) {
        nutrition[key] = recipe.nutrition[key] + rice.nutrients[nutrient].value * weightG / 100;
    }
    // Fixed gram amounts in the source instructions refer to one unscaled serving.
    // The ingredient list provides the actual weights for the selected portion.
    const withoutBaseWeight = text => text?.replace(/,\s*\d+(?:[.,]\d+)?\s*г(?=\))/g, "");
    const steps = (recipe.steps_structured || []).map(step => ({
        ...step,
        stage_name: withoutBaseWeight(step.stage_name),
        instruction: withoutBaseWeight(step.instruction)
    }));
    return {
        ...recipe,
        recipe_id: `${recipe.recipe_id}+rice${weightG}`,
        title_ru: `${recipe.title_ru} и рис`,
        sideDish: { baseRecipeId: recipe.recipe_id, fdcId: rice.fdcId, weightG },
        ingredients,
        nutrition,
        micro_portion: null,
        cost_rub: null,
        steps_structured: [...steps, {
            step_number: steps.length + 1,
            stage_name: "Рис на гарнир",
            instruction: "Отвари рис отдельно по инструкции на упаковке и подай с основным блюдом."
        }]
    };
}

export function withRiceSides(recipes) {
    if (!Array.isArray(recipes) || !rice) return recipes;
    const existing = new Set(recipes.map(r => r?.recipe_id));
    const variants = [];
    for (const recipe of recipes) {
        if (!canServeWithRice(recipe)) continue;
        for (const grams of [35, 55, 75, 90]) {
            const id = `${recipe.recipe_id}+rice${grams}`;
            if (existing.has(id)) continue;
            variants.push(addRice(recipe, grams));
            existing.add(id);
        }
    }
    return variants.length ? recipes.concat(variants) : recipes;
}
