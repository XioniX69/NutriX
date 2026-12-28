import { findPlanConflicts } from '../src/plan-conflicts.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUserExclusions, recipeMatchesUserConstraints, validateUserExclusions } from '../src/math.js';

const recipe = name => ({ title_ru: 'Блюдо', ingredients: [{ name }] });
const allows = (ingredient, preferencesText) => recipeMatchesUserConstraints(recipe(ingredient), { preferencesText });

test('MENU-QA-04 recognises tomato aliases and culinary forms in either direction', () => {
    assert.equal(allows('Томаты свежие', 'помидоры'), false);
    assert.equal(allows('Томатная паста', 'без помидоров'), false);
    assert.equal(allows('Помидоры черри', 'томаты'), false);
    assert.equal(allows('Томатилло', 'без томатов'), true);
    assert.equal(allows('Томаты', 'без томатилло'), true);
});

test('MENU-QA-04 retains both the known and custom terms in a compound exclusion', () => {
    const preferences = 'Без орехов и бананов';
    assert.deepEqual(parseUserExclusions(preferences), { ruleKeys: ['nuts'], customStems: ['банан'] });
    assert.equal(allows('Миндаль', preferences), false);
    assert.equal(allows('Банановое пюре', preferences), false);
    assert.equal(allows('Яблоко', preferences), true);
    assert.equal(allows('Баклажан', 'лажан'), true);
    assert.equal(allows('Молоко', 'сырой шпинат'), true);
});

test('MENU-EDGE-02 accepts common Russian forms and rejects incomplete or unknown requests', () => {
    const recipes = [recipe('Банановое пюре'), recipe('Масло сливочное')];
    assert.equal(allows('Яйца куриные', 'без яиц и свинины'), false);
    assert.equal(allows('Соевый соус', 'не ем сою'), false);
    assert.equal(allows('Соя', 'без сои'), false);
    assert.equal(allows('Мёд', 'без меда'), false);
    assert.equal(allows('Репчатый лук', 'без лука'), false);
    assert.equal(allows('Банановое пюре', '• без орехов\n• не ем бананов'), false);
    assert.equal(validateUserExclusions('без ограничений', recipes).ok, true);
    assert.equal(validateUserExclusions('масло сливочное', recipes).ok, true);
    assert.equal(validateUserExclusions('орехи и бананы', recipes).ok, true);
    for (const text of ['без', 'рыба и', 'орехи кроме миндаля', 'совсемнеизвестныйпродукт', 'орехи, ниизвестно']) {
        assert.equal(validateUserExclusions(text, recipes).ok, false, text);
    }
    assert.equal(allows('Яблоко', 'орехи кроме миндаля'), false);
});

test('MENU-EDGE-05 warns about the saved edited ingredients of consumed food', () => {
    const master = { ...recipe('Картофель'), recipe_id: 'saved' };
    const eaten = { recipeId: 'saved', dishTitle: 'Блюдо', eaten: true, ingredients: [{ name: 'Томатная паста' }] };
    const week = [{ meals: [eaten] }];
    const snapshot = structuredClone(week);
    assert.deepEqual(findPlanConflicts(week, {}, [master], { preferencesText: 'без помидоров' }), { eaten: 1, pinned: 0, unknownPins: 0 });
    assert.deepEqual(week, snapshot);
});

test('a gluten-free label cannot hide another wheat ingredient or a gluten allergen', () => {
    const user = { preferencesText: 'без глютена' };
    const dish = {title_ru:'Хлеб с гречкой', dietary_tags_ru:['Без глютена'], ingredients:[{name:'Хлеб без глютена'}, {name:'Гречка'}]};
    assert.equal(recipeMatchesUserConstraints(dish, user), true);
    assert.equal(recipeMatchesUserConstraints({...dish, ingredients:[...dish.ingredients, {name:'Пшеничная мука'}]}, user), false);
    assert.equal(recipeMatchesUserConstraints({...dish, title_ru:'Хлеб без глютена', allergens_ru:['Глютен']}, user), false);
    assert.equal(recipeMatchesUserConstraints({...dish, title_ru:'Хлеб без глютена', ingredients:[{name:'Мука без глютена'}, {name:'Гречка'}]}, user), true);
});
