/* NutriX v1.0 — пользовательские вкусовые предпочтения для локального планировщика. */
import { stemRussianWord } from './math.js';

export function parseTasteList(value) {
    const entries = Array.isArray(value) ? value : String(value || '').split(/[,;\n]+/);
    return [...new Set(entries.map(v => String(v).trim().toLowerCase()).filter(v => v.length >= 2).map(v => v.slice(0, 50)))].slice(0, 12);
}

function containsFood(blob, phrase) {
    const words = phrase.split(/\s+/).map(stemRussianWord).filter(w => w.length >= 2);
    return words.length > 0 && words.every(word => blob.includes(word));
}

// Мягкое ранжирование, а не гарантия наличия продукта и не фильтр аллергенов.
export function scoreTastePreferences(recipe, user = {}) {
    const blob = `${recipe?.title_ru || ''} ${(recipe?.ingredients || []).map(i => i.name || '').join(' ')}`.toLowerCase();
    const likes = parseTasteList(user.favoriteFoods);
    const dislikes = parseTasteList(user.lessPreferredFoods);
    let score = Math.min(120, likes.filter(item => containsFood(blob, item)).length * 90);
    score -= Math.min(180, dislikes.filter(item => containsFood(blob, item)).length * 120);
    const limit = Number(user.preferredCookMinutes);
    const minutes = Number(recipe?.total_time_min);
    if (Number.isFinite(limit) && limit > 0 && Number.isFinite(minutes) && minutes > 0) {
        score += minutes <= limit ? 24 : -Math.min(70, (minutes - limit) * 2);
    }
    return score;
}
