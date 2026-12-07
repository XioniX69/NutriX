import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium as playwright } from 'playwright-core';
import chromium, { inflate } from '@sparticuz/chromium';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

test('isolated Telegram test mode keeps user identity, cloud and backend out of demo', {timeout:90000}, async () => {
  const saved = process.env.VITE_NUTRIX_TEST_MODE;
  process.env.VITE_NUTRIX_TEST_MODE = 'true';
  const server = await createServer({configFile:false, server:{host:'127.0.0.1', port:0}, appType:'spa'});
  await server.listen();
  const base = `http://127.0.0.1:${server.httpServer.address().port}`;
  let browser;
  try {
    const bin = await chromium.executablePath();
    if (!existsSync('/tmp/al2023/lib/libnss3.so')) await inflate(resolve('node_modules/@sparticuz/chromium/bin/al2023.tar.br'));
    browser = await playwright.launch({executablePath:bin,args:chromium.args,headless:true,env:{...process.env,LD_LIBRARY_PATH:`/tmp/al2023/lib:${process.env.LD_LIBRARY_PATH || ''}`}});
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
    await page.locator('#nav-meal-settings').waitFor({state:'visible',timeout:30000});
    assert.match(await page.locator('.nx-demo-banner').innerText(),/ТЕСТ/);
    await page.evaluate(() => window.openWaterModal());
    await page.locator('.water-glass-btn').click();
    assert.equal(await page.locator('#wm-cur-l').innerText(), '0.25');
    assert.match(await page.locator('#wm-history-list').innerText(), /стакан/);
    await page.evaluate(() => window.undoLastWater());
    assert.equal(await page.locator('#wm-cur-l').innerText(), '0.00');
    await page.evaluate(() => window.closeModal('water-modal'));
    await page.locator('#nav-meal-settings').click();
    await page.locator('#pref-favorites').fill('гречка');
    await page.locator('#meal-pref-save').click();
    await page.waitForTimeout(1200);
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
    let message = '';
    page.once('dialog', async dialog => { message = dialog.message(); await dialog.dismiss(); });
    await page.locator('#meal-pref-save').click();
    assert.match(message, /Съеденных блюд/);
    assert.match(message, /Закреплений/);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('nutrix_telegram_test_state')).user.preferencesText), '');
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#meal-pref-save').click();
    await page.waitForTimeout(1200);
    const afterConflict = await page.evaluate(() => JSON.parse(localStorage.getItem('nutrix_telegram_test_state')));
    assert.equal(afterConflict.user.preferencesText, 'кабачок');
    assert.ok(afterConflict.weekPlan[0].meals.some(m => m.id === 'test-extra' && m.eaten));
    assert.equal(afterConflict.pinnedSlots['Обед'].dishTitle, 'Кабачок');
    assert.ok(!afterConflict.weekPlan.flatMap(day => day.meals).some(m => !m.eaten && m.isPinned && m.dishTitle === 'Кабачок'));
    await context.close();
  } finally {
    if (browser) await browser.close();
    await server.close();
    if (saved === undefined) delete process.env.VITE_NUTRIX_TEST_MODE; else process.env.VITE_NUTRIX_TEST_MODE = saved;
  }
});
