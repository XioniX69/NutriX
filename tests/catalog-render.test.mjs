import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.window ||= {};
const { store, appState } = await import('../src/storage.js');
const { debouncedCatalogSearch } = await import('../src/ui.js');

test('catalog search folds Russian yo and whitespace; renders real zeros, unknowns and result counts', async () => {
    let next;
    const box = { innerHTML: '', querySelector: () => ({ addEventListener: (_event, callback) => { next = callback; } }),
        querySelectorAll: () => [] };
    globalThis.document = { getElementById: id => id === 'recipes-catalog-list' ? box : null };
    appState.user = null;
    store.PRODUCT_CATALOG_LOADED = true;
    store.MASTER_RECIPES_DB = Array.from({length: 45}, (_, i) => ({
        recipe_id: String(i), title_ru: 'Овощной салат', primary_category_ru: 'Салаты',
        ingredients: [{name: 'Свёкла'}], nutrition: {serving_kcal: 20, serving_protein_g: 0, serving_fat_g: null, serving_carbs_g: 1}
    }));
    debouncedCatalogSearch('  СВЕКЛА   салаты ');
    await new Promise(resolve => setTimeout(resolve, 240));
    assert.equal((box.innerHTML.match(/data-item-id=/g) || []).length, 35);
    assert.match(box.innerHTML, /35 из 45/);
    assert.ok(box.innerHTML.includes("Б 0 / Ж — / У 1"));
    assert.match(box.innerHTML, /<button type="button" class="nx-cat-row"/);
    next();
    assert.equal((box.innerHTML.match(/data-item-id=/g) || []).length, 45);
    assert.match(box.innerHTML, /45 из 45/);
    delete globalThis.document;
});

test('opening a recipe preview shows ingredients and steps without changing the selected day', async () => {
    const { assignCatalogRecipeToSelectedDay } = await import('../src/ui.js');
    const button = {};
    const dialog = {
        dataset: {}, setAttribute(){}, addEventListener(){}, querySelector: () => button,
        showModal() { this.open = true; }
    };
    globalThis.document = { getElementById: () => null, createElement: () => dialog, body: { append() {} } };
    store.MASTER_RECIPES_DB = [{
        recipe_id: 'preview', title_ru: 'Суп', nutrition: {serving_kcal: 100},
        ingredients: [{name: 'Картофель', amount_g: 80}], steps_structured: [{instruction: 'Сварите картофель.'}]
    }];
    appState.weekPlan = [{meals:[{id:'existing',recipeId:'old'}]}];
    const before = structuredClone(appState.weekPlan);
    assignCatalogRecipeToSelectedDay('preview');
    assert.equal(dialog.open, true);
    assert.match(dialog.innerHTML,/Картофель: 80 г/);
    assert.match(dialog.innerHTML,/Сварите картофель/);
    assert.match(dialog.innerHTML,/Выбрать приём пищи/);
    assert.deepEqual(appState.weekPlan, before);
    delete globalThis.document;
});

test('product catalog parser preserves zero and does not invent absent portions or nutrition', async () => {
    const { loadProductCatalog } = await import('../src/storage.js');
    const fakeFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({depts:['Groceries'],items:[
        ['zero','Tea','',0,0,100,0,0,0,0,0],
        ['unknown','Drink','',0,0,null,0,200,null,0,0]
    ]}));
    store.PRODUCT_CATALOG_LOADED = false;
    try {
        const [zero, unknown] = await loadProductCatalog();
        assert.deepEqual([zero.serving_g,zero.kcal100,zero.p100,zero.f100,zero.c100],[100,0,0,0,0]);
        assert.deepEqual([unknown.serving_g,unknown.kcal100,unknown.p100,unknown.f100,unknown.c100],[null,200,null,0,0]);
        assert.match(zero._search,/groceries/);
    } finally { globalThis.fetch = fakeFetch; }
});

test('catalog chooser disables eaten slots, keeps the pending recipe after refusing a dated change, and offers an empty-day action', async () => {
    const { assignCatalogRecipeToSelectedDay, handleMealChoiceClick, openChooseMealSheet } = await import('../src/ui.js');
    const controls = { '[data-catalog-close]': {}, '[data-catalog-confirm]': {} };
    const dialog = { dataset:{}, setAttribute(){},addEventListener(){},querySelector:s=>controls[s],close(){},showModal(){} };
    const elements = new Map();
    globalThis.document = { documentElement:{classList:{contains:()=>false}}, getElementById(id) {
        if (id === 'catalog-item-preview') return null;
        if (!elements.has(id)) elements.set(id,{classList:{add(){},remove(){}}});
        return elements.get(id);
    },createElement:()=>dialog,body:{append(){}} };
    appState.user = { planModes: [] };
    appState.weekStartDate = '2026-12-14';
    appState.pinnedSlots = { Lunch:{recipeId:'old'} };
    appState.weekPlan = [{ meals:[
        { id:'old',name:'Lunch',slotKey:'lunch',recipeId:'old',dishTitle:'Old soup' },
        { id:'eaten',name:'Dinner',slotKey:'dinner',recipeId:'old',dishTitle:'Eaten',eaten:true }
    ] }];
    store.selectedDayIndex = 0;
    store.MASTER_RECIPES_DB = [{ recipe_id:'new',title_ru:'New soup',ingredients:[{name:'Potato',amount_g:100}] }];
    let confirmation = '';
    window.confirm = message => { confirmation = message; return false; };
    assignCatalogRecipeToSelectedDay('new');
    controls['[data-catalog-confirm]'].onclick();
    assert.match(elements.get('choose-meal-list').innerHTML, /disabled[^>]*eaten/);
    assert.match(elements.get('choose-meal-list').innerHTML,/Уже съедено/);
    assert.match(elements.get('choose-meal-list').innerHTML,/Замена только на выбранную дату/);
    handleMealChoiceClick('old');
    assert.match(confirmation,/2026-12-14/);
    assert.equal(appState.weekPlan[0].meals[0].recipeId,'old');
    assert.equal(appState.pinnedSlots.Lunch.dateOverrides,undefined);
    appState.weekPlan[0].meals = [];
    openChooseMealSheet(true);
    assert.match(elements.get('choose-meal-list').innerHTML,/К настройкам меню/);
    delete globalThis.document;
    delete window.confirm;
});
