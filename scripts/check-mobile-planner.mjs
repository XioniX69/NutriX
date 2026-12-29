import { createServer } from 'vite';
import { launchBrowser } from '../tests/browser.mjs';
import assert from 'node:assert/strict';
// Optional: --full runs full onboarding, --fallback disables Worker, --pro-budget tests the PRO editor.
const full = process.argv.includes('--full');
const proBudget = process.argv.includes('--pro-budget');
const fallback = process.argv.includes('--fallback');
const s = await createServer({configFile:false,optimizeDeps:{noDiscovery:true},server:{host:'127.0.0.1',port:0,hmr:false},appType:'spa'});
await s.listen();
const base = 'http://127.0.0.1:'+s.httpServer.address().port;
let b;
try {
  b = await launchBrowser();
  const c=await b.newContext({viewport:{width:320,height:640},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const p=await c.newPage();
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('console',m=>{if(m.type()==='error') errors.push(m.text())});
  await p.addInitScript(()=> {
    const noop=()=>{};
    window.Telegram={WebApp:{initData:'mock-init-data',initDataUnsafe:{user:{id:12345,first_name:'QA'}},
    platform:'web',colorScheme:'light',themeParams:{},safeAreaInset:{top:0,bottom:0,left:0,right:0},
    ready:noop,expand:noop,openLink:noop,openTelegramLink:noop,
    HapticFeedback:{impactOccurred:noop,selectionChanged:noop,notificationOccurred:noop},
    MainButton:{show:noop,hide:noop,setText:noop,onClick:noop,offClick:noop},
    BackButton:{show:noop,hide:noop,onClick:noop,offClick:noop},
    CloudStorage:{getItems:(_keys,cb)=>cb(null,{}),setItem:(_k,_v,cb)=>cb(null,true)}}};
  });
  if (fallback) await p.addInitScript(() => { window.Worker = undefined; });
  await c.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.request().url().startsWith('https://telegram.org/js/')?r.fulfill({contentType:'application/javascript',body:''}):r.fulfill({json:{ok:true,isPro:proBudget,family:null,logged:2}}));
  await p.goto(base,{waitUntil:'domcontentloaded'});
  await p.locator('#welcome-view').waitFor();
  const submit = full ? p.locator('#wizard-card-container button[onclick="wizardNextStep()"]') : p.locator('#nx-quiz-primary-btn');
  if (full) {
    await p.locator('button[onclick="startFromWelcome()"]').tap();
    await p.locator('#wb-age').fill('35');
    for (let i=0;i<4;i++) await submit.tap();
    await p.locator('#wizard-agreement').check();
    await p.locator('#wizard-consent').check();
  } else {
    await p.locator('#welcome-view button[onclick="openQuickQuiz()"]').tap();
    for (let i=0;i<3;i++) await submit.tap();
    await p.locator('#nx-c-offer').check();
    await p.locator('#nx-c-pd').check();
  }
  await p.waitForFunction(async()=> (await import('/src/storage.js')).hasFullRecipeCatalog());
  const cdp=await c.newCDPSession(p); if (!fallback) await cdp.send('Emulation.setCPUThrottlingRate',{rate:6});
  await p.evaluate(()=>{window.qaGap=0;let last=performance.now();window.qaTimer=setInterval(()=>{const now=performance.now();window.qaGap=Math.max(window.qaGap,now-last);last=now;},100)});
  const waitWorker=fallback ? null : p.waitForEvent('worker',{timeout:30000});
  const start=performance.now();
  await submit.tap();
  await p.locator('#main-view').waitFor({timeout:100000});
  const wait=performance.now()-start;
  const w=await waitWorker;
  await p.waitForTimeout(150);
  const result=await p.evaluate(()=>{clearInterval(window.qaTimer); return {maxGap:Math.round(window.qaGap),days:JSON.parse(localStorage.getItem('nutrix_v8_state:tg:12345')).weekPlan.map(d=>d.meals.length)}});
  console.log(JSON.stringify({...result,ms:Math.round(wait),worker:w?.url() || null,errors}));
  if (!fallback) assert.ok(result.maxGap<3000, 'UI timer blocked');
  assert.equal(result.days.length,7);
  assert.ok(result.days.every(count=>count>0));
  if (full && !fallback) {
    const stageClose = p.locator('#nx-niko-stage-close');
    await stageClose.waitFor({timeout:8000}).catch(()=>{});
    if (await stageClose.isVisible()) await stageClose.tap();
    await p.locator('#nav-nutrition').tap();
    await p.locator('.nut-settings-btn').tap();
    await p.locator('a[href="#meal-plan-settings-card"]').tap();
    const mode = p.locator('[data-mode="budget"]');
    const nextWorker = p.waitForEvent('worker',{timeout:15000});
    await mode.tap();
    await nextWorker;
    await p.waitForFunction(() => JSON.parse(localStorage.getItem('nutrix_v8_state:tg:12345')).user.planModes.includes('budget'),null,{timeout:90000});
    console.log('Full wizard and budget mode saved');
  }
  if (proBudget && !fallback) {
    const stageClose = p.locator('#nx-niko-stage-close');
    await stageClose.waitFor({ timeout: 8000 }).catch(() => {});
    if (await stageClose.isVisible()) await stageClose.tap();
    await p.locator('#nav-nutrition').tap();
    await p.locator('.nut-settings-btn').tap();
    await p.locator('a[href="#meal-plan-settings-card"]').tap();
    await p.locator('.overlap-toggle-row').tap();
    await p.waitForFunction(() => JSON.parse(localStorage.getItem('nutrix_v8_state:tg:12345')).optimizeOverlap === false);
    await p.locator('.nx-budget-launch').tap();
    const slider = p.locator('#nx-smart-modal input[type="range"]');
    await slider.focus();
    await slider.press('Home');
    await p.evaluate(() => {
      window.qaGap = 0;
      let last = performance.now();
      window.qaTimer = setInterval(() => {
        const now = performance.now();
        window.qaGap = Math.max(window.qaGap, now - last);
        last = now;
      }, 100);
    });
    const budgetWorker = p.waitForEvent('worker', { timeout: 20000 });
    await p.locator('button[onclick="applyBudgetMenuPlan()"]').tap();
    await p.waitForFunction(() => JSON.parse(localStorage.getItem('nutrix_v8_state:tg:12345')).weeklyBudgetRub === 2500, null, { timeout: 90000 });
    await budgetWorker;
    await p.waitForTimeout(150);
    const budget = await p.evaluate(() => {
      clearInterval(window.qaTimer);
      const { user, weeklyBudgetRub, optimizeOverlap, weekPlan } = JSON.parse(localStorage.getItem('nutrix_v8_state:tg:12345'));
      return { weeklyBudgetRub, optimizeOverlap, days: weekPlan.length, modes: user.planModes, maxGap: Math.round(window.qaGap) };
    });
    assert.equal(budget.weeklyBudgetRub, 2500);
    assert.equal(budget.days, 7);
    assert.ok(budget.modes.includes('budget'));
    assert.equal(budget.optimizeOverlap, false);
    assert.ok(budget.maxGap < 3000, 'PRO budget blocked the UI timer');
    console.log(JSON.stringify({ proBudget: budget }));
  }
  assert.deepEqual(errors,[]);
} finally { await b?.close(); await s.close(); }
