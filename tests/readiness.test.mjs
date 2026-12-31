import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { launchBrowser } from './browser.mjs';

let server, browser, base;
test.before(async () => {
    server = await createServer({configFile:false, optimizeDeps:{noDiscovery:true},
        server:{host:'127.0.0.1', port:0, hmr:false, watch:null}});
    await server.listen();
    base = 'http://127.0.0.1:' + server.httpServer.address().port;
    browser = await launchBrowser();
});
test.after(async () => { await browser?.close(); await server?.close(); });

async function start(t, date = '2026-12-30') {
    const p = await browser.newPage({viewport:{width:320,height:568}, hasTouch:true,
        isMobile:true, serviceWorkers:'block', reducedMotion:'reduce'});
    t.after(() => p.close());
    p.setDefaultTimeout(10000);
    await p.clock.setFixedTime(new Date(date + 'T11:00:00'));
    await p.addInitScript(() => {
        const noop = () => {};
        window.Telegram = {WebApp:{initData:'fixture', initDataUnsafe:{user:{id:4132}},
            ready:noop, expand:noop, onEvent:noop, offEvent:noop, platform:'android', themeParams:{},
            BackButton:{show:noop,hide:noop,onClick:fn=>{window.goBack=fn},offClick:()=>{window.goBack=null}}}};
    });
    await p.route('**/*', r => r.request().url().startsWith(base) ? r.continue() :
        r.request().url().startsWith('https://telegram.org/js/') ?
            r.fulfill({contentType:'application/javascript',body:''}) :
            r.fulfill({json:{ok:true,logged:2,isPro:false,family:null}}));
    await p.goto(base,{waitUntil:'domcontentloaded'});
    await p.locator('#welcome-view').waitFor();
    return p;
}
const next = p => p.locator('#nx-quiz-primary-btn').tap();
async function toParams(p) {
    await p.locator('#welcome-view [onclick="openQuickQuiz()"]').tap();
    await next(p);
}
async function finish(p) {
    await p.locator('#nx-c-offer').check();
    await p.locator('#nx-c-pd').check();
    await next(p);
    await p.locator('#main-view').waitFor({timeout:40000});
    await p.evaluate(() => window.dismissNiko?.());
}

test('Both ways to set up a menu are visible before scrolling on a small phone', async t => {
    const p = await start(t);
    for (const selector of ['.nx-cta-pill','[onclick="openQuickQuiz()"]']) {
        const box = await p.locator('#welcome-view ' + selector).boundingBox();
        assert.ok(box.y + box.height <= 568);
    }
});

test('First-time user can go back from the full wizard and switch to the short quiz', async t => {
    const p = await start(t);
    await p.locator('#welcome-view [onclick="startFromWelcome()"]').tap();
    assert.equal(await p.locator('#wizard-back-btn').isVisible(),true);
    await p.locator('#wb-weight').fill('');
    await p.locator('.wizard-gender-btn').last().tap();
    assert.equal(await p.locator('#wb-weight').inputValue(),'');
    await p.locator('#wb-weight').fill('64');
    await p.locator('#wizard-card-container .nx-cta-pill').tap();
    assert.ok((await p.locator('#wizard-back-btn').boundingBox()).y >= 0);
    await p.evaluate(()=>window.goBack());
    assert.equal(await p.locator('#wb-weight').inputValue(),'64');
    await p.locator('#wizard-back-btn').tap();
    await p.locator('#welcome-view').waitFor();
    await p.reload({waitUntil:'domcontentloaded'});
    await toParams(p);
    assert.ok(await p.locator('#nx-q-age').isVisible());
    assert.equal(await p.locator('#main-view').isVisible(),false);
});

test('Quiz keeps invalid input on screen, accepts comma decimals and preserves exclusions', async t => {
    const p = await start(t);
    await toParams(p);
    for (const [field,bad,good] of [['weight','','72,3'],['age','91','28'],['height','129','172'],['target-weight','221','70,5']]) {
        const input = p.locator('#nx-q-' + field);
        await input.fill(bad);
        await next(p);
        assert.equal(await input.isVisible(),true,field);
        assert.equal(await input.getAttribute('aria-invalid'),'true');
        assert.equal(await input.evaluate(el=>document.activeElement===el),true);
        await input.fill(good);
    }
    await next(p);
    await p.locator('#nx-q-custom-excl').fill('лук');
    const chip = p.getByRole('button',{name:'Грибы',exact:true});
    await chip.tap();
    assert.equal(await chip.getAttribute('aria-pressed'),'true');
    assert.ok(await chip.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight && el.getBoundingClientRect().top >= 0));
    await next(p);
    await finish(p);
    const user = await p.evaluate(async ()=>(await import('/src/storage.js')).appState.user);
    assert.deepEqual([user.age,user.height,user.weight,user.targetWeight],[28,172,72.3,70.5]);
    assert.match(user.preferencesText,/Грибы, лук/);
});

test('The selected goal is the same in quiz, profile and full editor', async t => {
    const p = await start(t);
    await p.locator('#welcome-view [onclick="openQuickQuiz()"]').tap();
    await p.getByRole('button',{name:/Подтянуть тело/}).tap();
    for (let i=0;i<3;i++) await next(p);
    await finish(p);
    await p.locator('#nx-niko-stage-secondary').tap();
    await p.locator('#nav-profile').tap();
    for (const id of ['#prof-goal-title','#prof-goal-short']) {
        assert.equal(await p.locator(id).innerText(),'Подтянуть тело');
    }
    await p.locator('#prof-goal-short').tap();
    assert.match(await p.locator('#wizard-card-container .choice-card.active').innerText(),/Подтянуть тело/);
});

test('Lost connection at confirmation keeps the form and permits a single retry', async t => {
    const p = await start(t);
    await toParams(p);
    await next(p);
    await next(p);
    let requests = 0;
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    await p.route('**/legal/consent', async r => {
        requests++;
        if (requests === 1) return r.abort('internetdisconnected');
        await pending;
        await r.fulfill({json:{ok:true,logged:2}});
    });
    await p.locator('#nx-c-offer').check();
    await p.locator('#nx-c-pd').check();
    await next(p);
    await p.locator('#nx-quiz-primary-btn:enabled').waitFor();
    assert.match(await p.locator('#nx-quiz-overlay').innerText(),/соединение/);
    assert.equal(await p.locator('#main-view').isVisible(),false);
    assert.ok(await p.locator('#nx-c-pd').isChecked());
    await next(p);
    try {
        assert.ok(await p.locator('#nx-c-pd').isDisabled());
        assert.ok(await p.locator('#nx-quiz-primary-btn').isDisabled());
    } finally { release(); }
    await p.locator('#main-view').waitFor({timeout:40000});
    assert.equal(requests,2);
});

for (const date of ['2026-12-30','2026-12-31']) {
    test('Quiz calories and all three macros agree with the first diary on ' + date, async t => {
        const p = await start(t,date);
        await toParams(p);
        await next(p);
        await next(p);
        const shown = await p.locator('.nx-quiz-kcal-num,.nx-quiz-macro-row strong')
            .evaluateAll(els => els.map(el=>parseInt(el.textContent,10)));
        await finish(p);
        const actual = await p.evaluate(async () => {
            const { getDayNutritionStats } = await import('/src/storage.js');
            const { getTodayDayIndex } = await import('/src/math.js');
            const g = getDayNutritionStats(getTodayDayIndex()).goal;
            return [g.kcal,g.protein,g.fat,g.carbs];
        });
        assert.deepEqual(shown,actual);
    });
}

test('Small phone shows the next meal action above navigation, and a logged meal survives reopening', async t => {
    const p = await start(t);
    await toParams(p);
    await next(p);
    await next(p);
    await finish(p);
    await p.locator('#nx-niko-stage-secondary').tap();
    const eat = p.locator('#home-meals-preview .mc-eat-toggle').first();
    const nav = await p.locator('#bottom-nav').boundingBox();
    const action = await eat.boundingBox();
    assert.ok(action.y >= 0 && action.y + action.height <= nav.y,
        'bottom of action ' + (action.y + action.height) + ', navigation ' + nav.y);
    await eat.tap();
    const count = () => p.evaluate(async () => {
        const { getDayNutritionStats } = await import('/src/storage.js');
        const { getTodayDayIndex } = await import('/src/math.js');
        return getDayNutritionStats(getTodayDayIndex()).eatenCount;
    });
    assert.equal(await count(),1);
    await p.reload({waitUntil:'domcontentloaded'});
    await p.locator('#main-view').waitFor();
    assert.equal(await count(),1);
});

test('Failed diary write stays visible and retry saves the latest water entries exactly once', async t => {
    const p = await start(t);
    await toParams(p);
    await next(p);
    await next(p);
    await p.evaluate(async () => {
        const { STORAGE_KEY } = await import('/src/storage.js');
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function(key,value) {
            if (key === STORAGE_KEY && !window.allowSave) throw new DOMException('Full','QuotaExceededError');
            return write.call(this,key,value);
        };
    });
    await finish(p);
    await p.locator('#nx-quiz-overlay').waitFor({state:'hidden'});
    assert.equal(await p.evaluate(()=>startNikoOnboardingTour(false,true)),false);
    await p.evaluate(() => {
        quickAddWater250();
        quickAddWater250();
    });
    assert.ok(await p.evaluate(() => {
        const toast = document.querySelector('#nx-toast').getBoundingClientRect();
        return toast.top >= document.querySelector('#local-save-warning').getBoundingClientRect().bottom;
    }), 'feedback must leave the retry control and warning readable');
    await p.evaluate(()=>switchTab('profile'));
    const retry = p.locator('#local-save-warning button');
    assert.equal(await retry.isVisible(),true);
    assert.doesNotMatch(await p.locator('#cloud-sync-title').textContent(),/Сохранено на этом устройстве/);
    await retry.tap();
    assert.equal(await retry.isVisible(),true);
    await p.evaluate(()=>{window.allowSave=true});
    await retry.tap();
    assert.equal(await retry.isVisible(),false);
    await p.reload({waitUntil:'domcontentloaded'});
    await p.locator('#main-view').waitFor();
    const water = await p.evaluate(async () => {
        const {appState} = await import('/src/storage.js');
        return [appState.waterLog['2026-12-30'],appState.waterHistory['2026-12-30'].length];
    });
    assert.deepEqual(water,[0.5,2]);
});
