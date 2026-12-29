
import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'vite';
import {launchBrowser} from './browser.mjs';

test('Quick Quiz respects Telegram insets and keyboard focus; nested Back closes the sheet first', {timeout:90000}, async () => {
const server=await createServer({configFile:false,optimizeDeps:{noDiscovery:true},server:{host:'127.0.0.1',port:0,hmr:false,watch:null},appType:'spa'});await server.listen();const base='http://127.0.0.1:'+server.httpServer.address().port;
let b;
try {
const browser = b = await launchBrowser();
const c=await browser.newContext({viewport:{width:320,height:568},hasTouch:true,isMobile:true,serviceWorkers:'block'});const p=await c.newPage();p.setDefaultTimeout(15000);
await p.addInitScript(()=>{const n=()=>{};window.__backHandlers=new Set();window.__tapBack=()=>[...window.__backHandlers].forEach(fn=>fn());window.Telegram={WebApp:{initData:'mock',initDataUnsafe:{user:{id:38723,first_name:'QA'}},platform:'android',colorScheme:'light',themeParams:{},ready:n,expand:n,openLink:n,openTelegramLink:n,onEvent:n,offEvent:n,HapticFeedback:{impactOccurred:n,selectionChanged:n,notificationOccurred:n},MainButton:{show:n,hide:n,setText:n,onClick:n,offClick:n},BackButton:{show:n,hide:n,onClick:f=>window.__backHandlers.add(f),offClick:f=>window.__backHandlers.delete(f)},CloudStorage:{getItems:(_k,cb)=>cb(null,{}),setItem:(_k,_v,cb)=>cb(null,true)}}};});
await c.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.request().url().startsWith('https://telegram.org/js/')?r.fulfill({contentType:'application/javascript',body:''}):r.fulfill({json:{ok:true,isPro:false,family:null,logged:2}}));
await p.goto(base,{waitUntil:'domcontentloaded'});
await p.locator('#welcome-view').waitFor({state:'visible'});
const quizLoads = () => p.evaluate(() => performance.getEntriesByType("resource")
    .filter(r => new URL(r.name).pathname === "/src/onboarding.js").length);
assert.equal(await quizLoads(), 0, "Quick Quiz should not ship with the diary");
await p.evaluate(async () => {
    const opening = window.openQuickQuiz();
    window.closeQuickQuiz();
    await opening;
});
assert.equal(await quizLoads(), 1);
assert.equal(await p.locator('#nx-quiz-overlay').isVisible(), false, "late load reopened a cancelled quiz");
await p.evaluate(()=>{const s=document.documentElement.style;for(const [k,v] of Object.entries({'--tg-safe-area-inset-top':'40px','--tg-content-safe-area-inset-top':'42px','--tg-safe-area-inset-bottom':'34px','--tg-content-safe-area-inset-bottom':'11px','--tg-safe-area-inset-left':'12px'}))s.setProperty(k,v);});
const op=p.locator('#welcome-view button[onclick="openQuickQuiz()"]');await op.focus();await p.keyboard.press('Enter');
const quiz=p.locator('#nx-quiz-overlay');await quiz.waitFor({state:'visible'});const backBox=await p.locator('.nx-quiz-back').boundingBox();
const focusOpen=await p.evaluate(()=>({inside:document.getElementById('nx-quiz-overlay').contains(document.activeElement),label:document.getElementById('nx-quiz-overlay').getAttribute('aria-labelledby')}));
let keyboardEscaped=false;for(let i=0;i<8;i++){await p.keyboard.press('Tab');if(!await p.evaluate(()=>document.getElementById('nx-quiz-overlay').contains(document.activeElement)))keyboardEscaped=true;}
await p.keyboard.press('Escape');await p.waitForTimeout(250);const escapeCloses=!(await quiz.isVisible());assert.ok(backBox.y >= 82 && backBox.x >= 30, JSON.stringify(backBox));
assert.equal(focusOpen.inside,true);
assert.equal(focusOpen.label,'nx-quiz-title');
assert.equal(keyboardEscaped,false);
assert.equal(escapeCloses,true);
assert.ok(await op.evaluate(el => el === document.activeElement), 'Escape restores opener focus');
await op.tap();
const q=p.locator('#nx-quiz-primary-btn');
await q.tap();
await p.setViewportSize({width:320,height:420});
await p.locator('#nx-q-weight').fill('72');
await q.tap(); await q.tap();
await p.setViewportSize({width:320,height:568});await p.locator('#nx-c-offer').check();await p.locator('#nx-c-pd').check();await q.tap();await p.locator('#main-view').waitFor({state:'visible',timeout:60000});
const coach=async()=>{await p.waitForTimeout(500);for(const s of ['#nx-niko-stage-secondary','#nx-niko-stage-close','#nx-niko-coach-close'])if(await p.locator(s).isVisible())await p.locator(s).tap();};await coach();await p.locator('#nav-nutrition').tap();await coach();await p.locator('#meals-container [data-act=detail]').first().tap();await coach();await p.locator('button[onclick="openEditFromDetail()"]').tap();
const edit=p.locator('#edit-meal-modal');const detail=p.locator('#tab-meal-detail');await edit.waitFor({state:'visible'});await p.evaluate(()=>window.__tapBack());
assert.equal(await edit.isVisible(),false,'first native Back must close the nested sheet');
assert.equal(await detail.isVisible(),true,'first native Back must preserve the recipe');
assert.equal(await p.evaluate(()=>window.__backHandlers.size),1);
await p.evaluate(()=>window.__tapBack());
assert.equal(await detail.isVisible(),false,'second native Back returns to the diary');
assert.equal(await p.evaluate(()=>window.__backHandlers.size),0);
await p.locator('#nav-profile').tap(); await coach();
const week = () => p.evaluate(async () => JSON.stringify((await import('/src/storage.js')).appState.weekPlan));
const previous = await week();
await p.locator('#prof-target-weight').tap();
const target = p.locator('#wizard-num-input');
await p.getByRole('button',{name:'Увеличить на 0,5 кг'}).tap();
assert.equal(await target.inputValue(),'72.5');
await target.fill('68.5');
assert.match(await p.locator('#onboarding-view .wizard-q-desc').innerText(),/3[,.]5 кг/);
await p.getByRole('button',{name:'Сбросить'}).tap();
assert.equal(await target.inputValue(),'');
await target.fill('68.5');
await p.getByRole('button',{name:'Сохранить изменение',exact:true}).tap();
await p.locator('#prof-target-weight').waitFor({state:'visible'});
assert.match(await p.locator('#prof-target-weight').innerText(),/68[,.]5 кг/);
assert.equal(await week(),previous,'editing a weight goal must not replace meals');
await p.locator('#tab-profile button[onclick="openLegalHubModal()"]').tap();
const sheet = p.locator('#nx-smart-modal .nx-scanner-sheet');
await sheet.waitFor({state:'visible'});
const padding = await sheet.evaluate(el => {
    const s = getComputedStyle(el);
    return [parseFloat(s.paddingBottom), parseFloat(s.paddingLeft)];
});
assert.ok(padding[0] >= 45 && padding[1] >= 30, JSON.stringify(padding));
} finally { await b?.close(); await server.close(); }
});
