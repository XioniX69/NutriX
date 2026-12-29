import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { launchBrowser } from './browser.mjs';

test('mobile Chromium keyboard opens and dismisses a recipe preview without changing meals', { timeout: 25000 }, async () => {
    const server = await createServer({ configFile:false, optimizeDeps:{noDiscovery:true},
        server:{host:'127.0.0.1',port:0,hmr:false,watch:null}, appType:'spa' });
    await server.listen();
    const base = 'http://127.0.0.1:' + server.httpServer.address().port;
    let browser;
    try {
        browser = await launchBrowser();
        const page = await browser.newPage({viewport:{width:320,height:568},isMobile:true,hasTouch:true,serviceWorkers:'block'});
        await page.route(base + '/catalog-fixture', route => route.fulfill({contentType:'text/html',body:
            '<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/src/styles.css"><div id="recipes-catalog-list"></div>'}));
        await page.goto(base + '/catalog-fixture');
        await page.evaluate(async () => {
            const { appState, store } = await import('/src/storage.js');
            const ui = await import('/src/ui.js');
            window.assignCatalogRecipeToSelectedDay = ui.assignCatalogRecipeToSelectedDay;
            appState.weekPlan = [{meals:[{id:'old',recipeId:'old'}]}];
            window.readDay = () => appState.weekPlan;
            store.PRODUCT_CATALOG_LOADED = true;
            store.MASTER_RECIPES_DB = [{ recipe_id:'sample',title_ru:'Vegetable soup',
              ingredients:[{name:'Potato',amount_g:80}],steps_structured:[{instruction:'Cook potato in water.'}],
              nutrition:{serving_kcal:100,serving_protein_g:0} }];
            ui.renderRecipesCatalog();
        });
        const card = page.getByRole('button',{name:/Vegetable soup/});
        await card.focus();
        await card.press('Enter');
        const preview = page.getByRole('dialog',{name:'Vegetable soup'});
        await preview.waitFor();
        assert.match(await preview.innerText(),/Potato: 80/);
        assert.match(await preview.innerText(),/Cook potato in water/);
        assert.deepEqual(await page.evaluate(() => window.readDay()),[{meals:[{id:'old',recipeId:'old'}]}]);
        const size = await preview.boundingBox();
        assert.ok(size.width <= 320 && size.height <= 568);
        await page.keyboard.press('Escape');
        await preview.waitFor({state:'hidden'});
        assert.equal(await card.evaluate(el => el === document.activeElement),true);
    } finally {
        await browser?.close();
        await server.close();
    }
});
