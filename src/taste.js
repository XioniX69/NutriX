/* Ingredient-level soft preferences. Recipe titles and other ingredients are not evidence of a match. */
import { stemRussianWord } from './math.js';

const words = value => (String(value ?? '').toLowerCase().replaceAll('ё', 'е').match(/[\p{L}\p{N}]+/gu) || []);
const aliases = new Map([
    ['курица', 'курицы', 'курицу', 'курицей', 'куриный', 'куриное', 'куриная', 'куриные'],
    ['говядина', 'говядины', 'говядину', 'говяжий', 'говяжья', 'говяжье', 'говяжьи'],
    ['свинина', 'свинины', 'свинину', 'свиной', 'свиная', 'свиное', 'свиные'],
    ['индейка', 'индейки', 'индейку', 'индюшиный', 'индюшиная'],
    ['помидор', 'помидоры', 'помидоров', 'томат', 'томаты', 'томатов'],
    ['картошка', 'картошки', 'картошку', 'картофель', 'картофеля', 'картофелем'],
    ['гречка', 'гречки', 'гречку', 'гречневая', 'гречневый', 'гречневое'],
    ['яйцо', 'яйца', 'яиц', 'яйцом', 'яйцами'],
    ['лук', 'лука', 'луком'],
    ['рис', 'риса', 'рисом'],
    ['овсянка', 'овсянки', 'овсяные', 'геркулес', 'геркулеса'],
    ['перловка', 'перловки', 'перловая', 'перловой'],
    ['пшено', 'пшена', 'пшенка', 'пшенку', 'пшенная']
].flatMap(group => group.map(word => [word, group[0]])));
const normalizeWord = word => aliases.get(word) || stemRussianWord(word);
const ingredientWords = new WeakMap();

export function parseTasteList(value) {
    const entries = Array.isArray(value) ? value : String(value || '').split(/[,;\n]+/);
    return [...new Set(entries.map(v => String(v).trim().toLowerCase()).filter(v => words(v).join('').length >= 2).map(v => v.slice(0, 50)))].slice(0, 12);
}

function compileFood(value) {
    const tokens = words(value);
    return tokens.length ? tokens.map(word => [word, normalizeWord(word)]) : null;
}

function ingredientsFor(recipe) {
    const list = recipe?.ingredients;
    if (!Array.isArray(list)) return [];
    if (!ingredientWords.has(list)) ingredientWords.set(list, list.map(item => {
        const tokens = words(item?.name);
        return { tokens: new Set(tokens), normalized: new Set(tokens.map(normalizeWord)) };
    }));
    return ingredientWords.get(list);
}

function matches(recipe, food) {
    return food != null && ingredientsFor(recipe).some(ingredient =>
        food.every(([token, normalized]) => ingredient.tokens.has(token) ||
            (normalized.length >= 3 && ingredient.normalized.has(normalized)))
    );
}

export function recipeMatchesTasteFood(recipe, value) {
    return matches(recipe, compileFood(value));
}

const compiledPrefs = new WeakMap();
function preferences(user) {
    const likes = user?.favoriteFoods;
    const dislikes = user?.lessPreferredFoods;
    if (user == null || typeof user !== 'object') return { likes: [], dislikes: [] };
    const cached = compiledPrefs.get(user);
    if (cached?.likesValue === likes && cached?.dislikesValue === dislikes && cached) return cached;
    const compileList = value => [...new Map(parseTasteList(value).map(text => {
        const food = compileFood(text);
        return [food?.map(([, normalized]) => normalized).join(' '), food];
    })).values()].filter(Boolean);
    const result = { likesValue: likes, dislikesValue: dislikes, likes: compileList(likes), dislikes: compileList(dislikes) };
    compiledPrefs.set(user, result);
    return result;
}

export function favoriteMatchCount(recipe, user) {
    return preferences(user).likes.filter(food => matches(recipe, food)).length;
}

export function getUnresolvedFavoriteFoods(recipes, value) {
    return parseTasteList(value).filter(text => {
        const food = compileFood(text);
        return !recipes.some(recipe => matches(recipe, food));
    });
}

export function scoreTastePreferences(recipe, user) {
    if (!user) return 0;
    const { dislikes } = preferences(user);
    let score = Math.min(300, favoriteMatchCount(recipe, user) * 180);
    score -= Math.min(180, dislikes.filter(food => matches(recipe, food)).length * 120);
    const limit = Number(user.preferredCookMinutes);
    const minutes = Number(recipe?.total_time_min);
    if (Number.isFinite(limit) && limit > 0 && Number.isFinite(minutes) && minutes > 0) {
        score += minutes <= limit ? 24 : -Math.min(70, (minutes - limit) * 2);
    }
    return score;
}
