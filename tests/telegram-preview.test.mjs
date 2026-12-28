import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { launchBrowser } from './browser.mjs';

test('isolated Telegram test mode keeps user identity, cloud and backend out of demo', {timeout:90000}, async () => {
  const saved = process.env.VITE_NUTRIX_TEST_MODE;
  process.env.VITE_NUTRIX_TEST_MODE = 'true';
  const server = await createServer({configFile:false, optimizeDeps: { noDiscovery: true }, server:{host:'127.0.0.1', port:0}, appType:'spa'});
  await server.listen();
  const base = `http://127.0.0.1:${server.httpServer.address().port}`;
  let browser;
  try {
    browser = await launchBrowser();
    const context = await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => {
      localStorage.setItem('nutrix_v8_state', JSON.stringify({user:{name:'existing-profile'}}));
      window.__cloudCalls = 0;
      const noop = () => {};
      window.Telegram = {WebApp:{ initData:'sensitive-init-data', initDataUnsafe:{user:{id:123456789,first_name:'real-name'}}, platform:'android',colorScheme:'light', ready:noop,expand:noop,
        HapticFeedback:{impactOccurred:noop,selectionChanged:noop,notificationOccurred:noop},
        BackButton:{show:noop,hide:noop,onClick:noop,offClick:noop},
        CloudStorage:{getItems:()=>{window.__cloudCalls++},setItem:()=>{window.__cloudCalls++}} }};
    });
    await page.route('**/*', route => route.request().url().startsWith(base) ? route.continue() : route.abort());
    await page.goto(base,{waitUntil:'domcontentloaded'});
    await page.locator('#tab-home .dt-settings').waitFor({state:'visible',timeout:30000});
    assert.match(await page.locator('.nx-demo-banner').innerText(),/ТЕСТ/);
    await page.evaluate(() => window.openWaterModal());
    await page.locator('.water-glass-btn').click();
    assert.equal(await page.locator('#wm-cur-l').innerText(), '0.25');
    assert.match(await page.locator('#wm-history-list').innerText(), /стакан/);
    await page.evaluate(() => window.undoLastWater());
    assert.equal(await page.locator('#wm-cur-l').innerText(), '0.00');
    await page.evaluate(() => window.closeModal('water-modal'));
    await page.locator('#nav-nutrition').click();
    await page.locator('.nut-settings-btn').click();
    await page.locator('#pref-favorites').fill('гречка');
    await page.locator('#meal-pref-save').click();
    await page.waitForFunction(() => {
      const state = JSON.parse(localStorage.getItem('nutrix_telegram_test_state'));
      return state?.user.favoriteFoods?.includes('гречка') || document.querySelector('#meal-pref-error')?.textContent;
    }, null, { timeout: 45000 });
    const snapshot = await page.evaluate(async () => {
      const m = await import('/src/storage.js');
      let blockedPost=false, blockedRemote=false;
      try { await fetch('/', {method:'POST',body:'x'}); } catch (_) {blockedPost=true;}
      try { await fetch('https://example.com/'); } catch (_) {blockedRemote=true;}
      await m.CloudSync.push();
      return {testMode:m.TELEGRAM_TEST_MODE, tgId:m.getCurrentTgUserId(), headers:m.getWorkerHeaders(), cloud:m.CloudSync.isSupported(),
        calls:window.__cloudCalls, blockedPost,blockedRemote, state:JSON.parse(localStorage.getItem('nutrix_telegram_test_state')),
        production:JSON.parse(localStorage.getItem('nutrix_v8_state'))};
    });
    assert.equal(snapshot.testMode,true);
    assert.equal(snapshot.tgId,null);
    assert.equal(snapshot.headers['X-Telegram-Init-Data'],'');
    assert.equal(snapshot.cloud,false);
    assert.equal(snapshot.calls,0);
    assert.ok(snapshot.blockedPost && snapshot.blockedRemote);
    assert.equal(snapshot.production.user.name,'existing-profile');
    assert.equal(snapshot.state.user.name,'Демо');
    assert.deepEqual(snapshot.state.user.favoriteFoods,['гречка']);
    assert.deepEqual(errors,[]);
    // Отклонение подтверждения не изменяет настройки, повторное согласие сохраняет съеденное.
    await page.evaluate(async () => {
      const {appState, saveState} = await import('/src/storage.js');
      appState.weekPlan[0].meals.push({id:'test-extra',name:'Перекус',dishTitle:'Кабачок',ingredients:[{name:'Кабачок'}],eaten:true,isExtra:true,isCustom:true,kcal:50,protein:1,fat:1,carbs:9});
      appState.pinnedSlots['Обед'] = {isCustom:true,dishTitle:'Кабачок',kcal:200,protein:10,fat:5,carbs:20};
      saveState();
    });
    await page.locator('#pref-exclusions').fill('кабачок');
    await page.locator('#meal-pref-save').click();
    const confirm = page.locator('dialog.dt-confirm[open]');
    const message = await confirm.innerText();
    await confirm.locator('[value="cancel"]').click();
    assert.match(message, /Съеденных блюд/);
    assert.match(message, /Закреплений/);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('nutrix_telegram_test_state')).user.preferencesText), '');
    const submittedExclusions = await page.locator('#pref-exclusions').inputValue();
    await page.locator('#meal-pref-save').click();
    await confirm.locator('[value="accept"]').click();
    await page.waitForFunction(expected => {
      const state = JSON.parse(localStorage.getItem('nutrix_telegram_test_state'));
      return state?.user.preferencesText === expected || document.querySelector('#meal-pref-error')?.textContent;
    }, submittedExclusions, { timeout: 45000 });
    const afterConflict = await page.evaluate(() => JSON.parse(localStorage.getItem('nutrix_telegram_test_state')));
    assert.equal(afterConflict.user.preferencesText, 'кабачок');
    assert.ok(afterConflict.weekPlan[0].meals.some(m => m.id === 'test-extra' && m.eaten));
    assert.equal(afterConflict.pinnedSlots['Обед'].dishTitle, 'Кабачок');
    assert.ok(!afterConflict.weekPlan.flatMap(day => day.meals).some(m => !m.eaten && m.isPinned && m.dishTitle === 'Кабачок'));
    // Бюджет находится в настройках питания, а не в покупках; используется общий планировщик.
    assert.equal(await page.locator('#tab-meal-settings .nx-budget-launch').count(), 1);
    assert.equal(await page.locator('#subtab-groceries .nx-budget-launch').count(), 0);
    assert.equal(await page.locator('#tab-home [onclick="toggleTrainingDayMode()"]').count(), 0);
    await page.evaluate(async () => {
      const {store} = await import('/src/storage.js'); store.proStatus = {isPro:true};
      document.querySelector('#nx-niko-stage-close')?.click();
      document.querySelector('#nx-niko-coach-close')?.click();
    });
    await page.evaluate(() => window.openBudgetPlannerModal());
    await page.locator('details:has(#nx-budget-save-msg) > summary').click();
    assert.match(await page.locator('#nx-budget-save-msg').innerText(), /не гарантируются/);
    await page.evaluate(() => window.selectBudgetPreset(3500, 5000, true));
    assert.match(await page.locator('#nx-budget-apply-label').innerText(), /3\s?500/);
    await page.evaluate(() => window.applyBudgetMenuPlan());
    assert.ok(await page.locator('#plan-mode-grid [data-mode="budget"]').evaluate(el => el.classList.contains('active')));
    const budgetState = await page.evaluate(() => JSON.parse(localStorage.getItem('nutrix_telegram_test_state')));
    assert.equal(budgetState.weeklyBudgetRub, 3500);
    assert.ok(budgetState.user.planModes.includes('budget'));
    assert.ok(budgetState.weekPlan[0].meals.some(m => m.id === 'test-extra' && m.eaten));
    assert.equal(budgetState.pinnedSlots['Обед'].dishTitle, 'Кабачок');
    const budgetMismatches = await page.evaluate(async () => {
      const {store,appState} = await import('/src/storage.js');
      const {recipeMatchesUserConstraints} = await import('/src/math.js');
      return appState.weekPlan.flatMap(d => d.meals).filter(m => !m.eaten && !m.isCustom).filter(m => {
        const r = store.MASTER_RECIPES_DB.find(item => item.recipe_id === m.recipeId);
        return !r || !recipeMatchesUserConstraints(r, appState.user);
      }).length;
    });
    assert.equal(budgetMismatches, 0);
    // Цель неизменна, отдельное съеденное блюдо учитывается в трекере, но не в меню.
    await page.evaluate(async () => {
      const {appState, store, syncSelectedDayMeals} = await import('/src/storage.js');
      const {getTodayDayIndex} = await import('/src/math.js');
      const ui = await import('/src/ui.js');
      const day = appState.weekPlan[getTodayDayIndex()];
      day.planTarget = {dailyKcal:3649,protein:145,fat:69,carbs:612};
      day.meals = [
        {id:'a',name:'Обед',dishTitle:'Тест',slotKey:'lunch',kcal:2013,protein:150,fat:75,carbs:200,eaten:true,ingredients:[]},
        {id:'b',name:'Перекус',dishTitle:'Тест',slotKey:'snack',kcal:500,protein:23,fat:10,carbs:85,eaten:true,isOffPlan:true,ingredients:[]}
      ];
      ui.renderHomeOverview();
      store.selectedDayIndex = getTodayDayIndex();
      syncSelectedDayMeals();
      window.switchTab('nutrition');
      ui.selectDay(getTodayDayIndex());
      ui.renderNutritionDiary();
    });
    assert.equal((await page.locator('#home-kcal-goal').innerText()).replace(/\s/g,''),'3649');
    assert.equal((await page.locator('#home-kcal-rem').innerText()).replace(/\s/g,''),'1136');
    assert.equal(await page.locator('#home-goal-pct').innerText(),'69% от цели');
    assert.equal(await page.locator('#home-p-of').innerText(),'из 145 г');
    assert.match((await page.locator('#nut-kcal-goal').innerText()).replace(/\s/g,''),/3649ккал/);
    await page.locator('.dt-facts summary').click();
    assert.equal(await page.locator('#nut-p-val').innerText(),'173 / 145 г');
    assert.match(await page.locator('#nut-plan-summary').innerText(), /В меню 2\s013 ккал/);
    // После снятия отметки цель не меняется, отдельно съеденное сохраняется.
    await page.evaluate(async () => {
      const {appState} = await import('/src/storage.js');
      const {getTodayDayIndex} = await import('/src/math.js');
      appState.weekPlan[getTodayDayIndex()].meals[0].eaten = false;
      const ui = await import('/src/ui.js'); ui.renderHomeOverview(); ui.renderNutritionDiary();
    });
    assert.equal((await page.locator('#home-kcal-rem').innerText()).replace(/\s/g,''),'3149');
    assert.match((await page.locator('#nut-kcal-left').innerText()).replace(/\s/g,''),/3149осталось/);
    // Нули при ручном вводе не заменяются вымышленными БЖУ; отдельная еда не меняет план.
    const beforeExtra = await page.evaluate(async () => {
      const {appState,store} = await import('/src/storage.js');
      return JSON.stringify(appState.weekPlan[store.selectedDayIndex].meals);
    });
    await page.evaluate(() => window.openAddMealModal());
    await page.locator('#add-meal-modal details:has(#add-meal-title) > summary').click();
    await page.locator('#add-meal-title').fill('Вода тест');
    await page.locator('#add-meal-weight').fill('100');
    for (const id of ['add-kcal','add-p','add-f','add-c']) await page.locator('#'+id).fill('0');
    await page.evaluate(() => window.submitAddMeal());
    const extra = await page.evaluate(async () => {
      const {appState,store}=await import('/src/storage.js');
      const meals=appState.weekPlan[store.selectedDayIndex].meals;
      return {previous:JSON.stringify(meals.slice(0,-1)),added:meals.at(-1),saved:appState.savedCustomMeals[0]};
    });
    assert.equal(extra.previous,beforeExtra);
    assert.deepEqual([extra.added.kcal,extra.added.protein,extra.added.fat,extra.added.carbs],[0,0,0,0]);
    assert.deepEqual([extra.saved.kcal,extra.saved.protein,extra.saved.fat,extra.saved.carbs],[0,0,0,0]);
    // Имитация ответа OFF: сканер добавляет еду в правильный день и сохраняет источник локально.
    const oldLength = await page.evaluate(async () => {
      const {appState,store}=await import('/src/storage.js');
      const savedFetch=window.fetch;
      window.fetch=async () => new Response(JSON.stringify({status:1,product:{code:'12345678',product_name:'Тест',nutriments:{'energy-kcal_100g':100,proteins_100g:0,fat_100g:2,carbohydrates_100g:5}}}),{status:200,headers:{'content-type':'application/json'}});
      try {
        const len=appState.weekPlan[store.selectedDayIndex].meals.length;
        window.openBarcodeScanner(); await window.runBarcodeLookup('12345678'); await window.commitScannedMealToDiary();
        return len;
      } finally {window.fetch=savedFetch;}
    });
    const editor=page.locator("#nx-meal-editor");
    await editor.getByRole("button",{name:"Проверить изменения"}).click();
    const scannedDay=()=>page.evaluate(async()=>{
      const {appState,store}=await import('/src/storage.js');
      return appState.weekPlan[store.selectedDayIndex].meals;
    });
    assert.equal((await scannedDay()).length,oldLength);
    await editor.getByRole("button",{name:"Применить"}).click();
    await editor.getByRole("button",{name:"Готово",exact:true}).click();
    assert.equal((await scannedDay()).length,oldLength+1);
    const scanned=(await scannedDay()).at(-1);
    assert.equal(scanned.nutritionProvenance.kind,'openfoodfacts');
    assert.equal(scanned.protein,0);
    assert.equal(scanned.kcal,100);
    assert.equal(scanned.eaten,true);
    await page.evaluate(() => window.openAddMealModal());
    await page.locator('#add-meal-modal details:has(#add-meal-title) > summary').click();
    await page.locator('#add-meal-weight').fill('150');
    await page.evaluate(() => window.selectUsdaReference('2512381'));
    assert.equal(await page.locator('#add-kcal').inputValue(),'538');
    assert.match(await page.locator('#add-source-badge').innerText(),/USDA FDC 2512381/);
    for (const width of [320,390]) {
      await page.setViewportSize({width,height:844});
      for (const theme of ['obsidian','daylight']) {
        await page.evaluate(theme => window.applyTheme(theme),theme);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
        assert.ok(await page.locator('#add-meal-modal .modal-sheet').evaluate(el => el.scrollWidth <= el.clientWidth));
      }
    }
    await page.evaluate(() => window.submitAddMeal());
    const reference = await page.evaluate(async () => {
      const {appState,store,CloudSync}=await import('/src/storage.js');
      const meal=appState.weekPlan[store.selectedDayIndex].meals.at(-1);
      const packed=JSON.parse(CloudSync.packState().nx_w);
      const only=Array.from({length:7},()=>[]); only[store.selectedDayIndex]=[packed[store.selectedDayIndex].at(-1)];
      const row=CloudSync.hydrateCompactWeek(only).weekPlan[store.selectedDayIndex].meals[0];
      const saved=appState.savedCustomMeals[0];
      window.openMealDetail(meal.id);
      return {meal,row,saved};
    });
    assert.deepEqual(reference.meal.nutritionProvenance,{kind:'usda',fdcId:'2512381'});
    assert.deepEqual(reference.row.nutritionProvenance,{kind:'usda',fdcId:'2512381'});
    assert.equal(reference.row.rawWeightG,150);
    assert.deepEqual(reference.saved.nutritionProvenance,{kind:'usda',fdcId:'2512381'});
    await page.locator('details:has(#detail-weights) > summary').click();
    assert.match(await page.locator('#detail-weights').innerText(),/готовый вес неизвестен/);
    assert.equal(await page.locator('#detail-fiber').innerText(),'Нет данных');
    await page.evaluate(() => {window.dismissNiko(); window.closeMealDetail(); window.openAddMealModal();});
    await page.locator('#add-meal-modal details:has(#add-meal-title) > summary').click();
    await page.locator('#add-meal-weight').fill('100');
    await page.evaluate(() => window.selectUsdaReference('2512381'));
    await page.locator('#add-p').fill('8');
    assert.ok(await page.locator('#add-source-badge').evaluate(el=>el.classList.contains('hidden')));
    await page.evaluate(() => window.submitAddMeal());
    const changed = await page.evaluate(async () => {const {appState,store}=await import('/src/storage.js'); return appState.weekPlan[store.selectedDayIndex].meals.at(-1);});
    assert.equal(changed.nutritionProvenance,null);
    assert.deepEqual(errors,[]);
    await context.close();
  } finally {
    if (browser) await browser.close();
    await server.close();
    if (saved === undefined) delete process.env.VITE_NUTRIX_TEST_MODE; else process.env.VITE_NUTRIX_TEST_MODE = saved;
  }
});
