import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { launchBrowser } from './browser.mjs';

// No external service is contacted and no real Telegram/user data is used.
test('mocked Telegram: onboarding, core interactions and responsive layouts', { timeout: 120000 }, async () => {
  const server = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { host: '127.0.0.1', port: 0, watch: null, hmr: false }, appType: 'spa' });
  await server.listen();
  const port = server.httpServer.address().port;
  const base = `http://127.0.0.1:${port}`;
  let browser;
  try {
    browser = await launchBrowser();
    {
      const ctx = await browser.newContext({viewport:{width:320,height:700}, serviceWorkers:'block'});
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.route('**/*', route => route.request().url().startsWith(base) ? route.continue() : route.abort());
      await page.goto(`${base}/?demo=1`, {waitUntil:'domcontentloaded'});
      await page.locator('#tab-home .dt-settings').waitFor({state:'visible',timeout:30000});
      {
        await page.locator('#tab-home .dt-settings').click();
        await page.locator('.dt-option input').first().uncheck();
        await page.getByRole('button', {name:'БЖУ выше'}).click();
        await page.locator('.dt-editor .nx-cta-pill').click();
        await page.reload();
        await page.locator('.dt-blocks > .nx-hero-macros:first-child').waitFor();
        assert.ok(await page.locator('.dt-blocks > .nx-ring-card').isHidden());
        await page.locator('#tab-home .dt-settings').click();
        await page.getByRole('button', {name:'По умолчанию',exact:true}).click();
        await page.locator('.dt-editor .nx-cta-pill').click();
      }
      assert.equal(await page.locator('#home-greeting').isVisible(), false);
      const ring = page.getByRole('button', {name:'Переключить вид кольца КБЖУ'});
      assert.equal(await ring.locator('#home-kcal-rem').count(), 0);
      await ring.press('Enter');
      assert.match(await page.locator('#home-kcal-rem').innerText(), /%$/);
      await ring.press('Space');
      assert.doesNotMatch(await page.locator('#home-kcal-rem').innerText(), /%$/);
      assert.equal(await page.locator('#home-plan-summary').count(), 0);
      await page.evaluate(async () => {
        const {getTodayDayIndex} = await import('/src/math.js');
        switchTab('nutrition');
        selectDay(getTodayDayIndex());
      });
      await page.locator('.dt-facts summary').click();
      assert.match(await page.locator('#nut-plan-summary').innerText(), /ккал/);
      const firstMeal = page.locator('#meals-container .nx-meal-card-lg').first();
      const gesture = await firstMeal.evaluate(card => {
        const swipe = (type, clientX) => {
          const event = new Event(type, { bubbles: true });
          Object.defineProperty(event, 'touches', { value: [{ clientX, clientY: 20 }] });
          card.dispatchEvent(event);
        };
        const initialX = card.getBoundingClientRect().left;
        swipe('touchstart', 40);
        swipe('touchmove', 120);
        const intent = card.dataset.swipeIntent;
        const currentX = card.getBoundingClientRect().left;
        swipe('touchcancel', 120);
        return { intent, sameX: initialX === currentX, marked: card.classList.contains('eaten') };
      });
      assert.deepEqual(gesture, { intent: 'eat', sameX: true, marked: false });
      await page.evaluate(() => dismissNiko());

      await page.evaluate(() => openLegalHubModal());
      await page.getByRole('button', {name:'Запросить удаление данных'}).click();
      assert.ok(await page.locator('.nx-sup-chip.is-active').getByText('Персональные данные').isVisible());
      await page.evaluate(() => closeSmartModal());
      await page.locator('.nut-settings-btn').click();
      assert.equal(await page.locator('#tab-meal-settings h1').textContent(), 'Настройки меню');
      assert.ok(await page.locator('#nav-nutrition').evaluate(el => el.classList.contains('active')));
      assert.ok(await page.locator('#pref-favorites').isVisible());
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.evaluate(() => switchTab('nutrition'));
      await page.evaluate(() => openProModal());
      assert.match(await page.locator('#nx-pro-modal').innerText(), /Покупка PRO пока недоступна/);
      assert.equal(await page.locator('#nx-pay-email').count(), 0);
      assert.ok(await page.locator('.nx-pay-docs').getByText('Поддержка').isVisible());
      assert.equal(await page.locator('#nx-pay-stars-btn').isDisabled(), true);
      for (const openScreen of ['openProModal', 'openSubscriptionManageModal']) {
        await page.evaluate(name => window[name](), openScreen);
        const links = await page.locator('.nx-pay-docs a').evaluateAll(items => items.map(item => item.href));
        assert.deepEqual(links.map(url => new URL(url).hash), ['#offer', '#privacy', '#prices']);
        for (const url of links) {
          const response = await page.request.get(url);
          assert.equal(response.ok(), true);
          assert.ok((await response.text()).includes('id="' + new URL(url).hash.slice(1) + '"'));
        }
        await page.locator('.nx-pay-docs').getByRole('button', {name:'Поддержка'}).click();
        assert.ok(await page.locator('.nx-sup-chip.is-active').getByText('Оплата и PRO').isVisible());
        await page.evaluate(() => closeSmartModal());
      }
      assert.deepEqual(errors, []);
      await ctx.close();
    }
    for (const vegan of [false, true]) {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(`pageerror: ${e.stack || e.message}`));
      page.on('response', r => { if (r.status() >= 400) errors.push(`HTTP ${r.status()}: ${r.url()}`); });
      page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
      page.on('requestfailed', r => { if (!r.failure()?.errorText?.includes('ERR_ABORTED')) errors.push(`network: ${r.url()} ${r.failure()?.errorText}`); });
      await page.addInitScript(() => {
        const noop = () => {};
        window.Telegram = { WebApp: {
          initData: 'mock-init-data', initDataUnsafe: { user: { id: 12345, first_name: 'Test' } },
          platform: 'web', colorScheme: 'light', themeParams: {}, safeAreaInset: { top: 0, bottom: 0, left: 0, right: 0 },
          ready: noop, expand: noop, openLink: noop, openTelegramLink: noop,
          HapticFeedback: { impactOccurred: noop, selectionChanged: noop, notificationOccurred: noop },
          MainButton: { show: noop, hide: noop, setText: noop, onClick: noop, offClick: noop },
          BackButton: { show: noop, hide: noop, onClick: noop, offClick: noop },
          CloudStorage: { getItems: (_keys, cb) => cb(null, {}), setItem: (_k, _v, cb) => cb(null, true) }
        } };
      });
      await page.route('**/*', route => {
        if (route.request().url().startsWith(base)) return route.continue();
        if (route.request().url().startsWith('https://telegram.org/js/')) return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, isPro: false, family: null, logged: 2 }) });
      });
      await page.goto(base, { waitUntil: 'domcontentloaded' });
      await page.locator('#welcome-view').waitFor({ state: 'visible' });
      const missing = await page.evaluate(() => {
        const result = new Set();
        for (const el of document.querySelectorAll('[onclick],[onchange],[oninput]')) {
          for (const attr of ['onclick','onchange','oninput']) {
            const code = el.getAttribute(attr) || '';
            for (const match of code.matchAll(/(?:^|[;{}]\s*)([A-Za-z_$][\w$]*)\s*\(/g)) {
              const name = match[1];
              if (!['if','while','for'].includes(name) && typeof window[name] !== 'function') result.add(name);
            }
          }
        }
        return [...result];
      });
      assert.deepEqual(missing, []);
      const escaped = await page.evaluate(async () => {
        const { escapeInlineJsString } = await import('/src/math.js');
        const payload = `x'\\y\n;window.__xss=1;//`;
        window.__captured = null;
        window.captureTest = v => { window.__captured = v; };
        const host = document.createElement('div');
        host.innerHTML = `<button onclick="captureTest('${escapeInlineJsString(payload)}')">test</button>`;
        host.firstChild.click();
        return [window.__captured === payload, window.__xss];
      });
      assert.deepEqual(escaped, [true, undefined]);
      await page.evaluate(() => openQuickQuiz());
      await page.locator('#nx-quiz-primary-btn').click();
      await page.locator('#nx-quiz-primary-btn').click();
      if (vegan) await page.getByRole('button', { name: 'Веганское меню' }).click();
      await page.locator('#nx-quiz-primary-btn').click();
      await page.locator('#nx-c-offer').check();
      await page.locator('#nx-c-pd').check();
      await page.locator('#nx-quiz-primary-btn').click();
      await page.locator('#main-view').waitFor({ state: 'visible', timeout: 30000 });
      // The guide is scheduled after the wizard completes; dismiss it when it actually appears.
      const guide = page.locator('#nx-niko-stage-secondary');
      await guide.waitFor({ state: 'visible', timeout: 4000 }).catch(() => {});
      if (await guide.isVisible()) await guide.click();
      const state = await page.evaluate(() => JSON.parse(localStorage.getItem('nutrix_v8_state:tg:12345')));
      assert.equal(state.user.isVegan, vegan);
      assert.equal(state.weekPlan.length, 7);
      assert.ok(state.weekPlan.every(day => day.meals.length > 0));
      await page.evaluate(() => openStoreMode());
      const bought = await page.evaluate(async () => {
        const { getGroceryPurchaseRow } = await import('/src/planner.js');
        const row = document.querySelector('#store-items-list .store-item-row');
        const name = row.querySelector('.store-item-title').firstChild.textContent;
        const item = getGroceryPurchaseRow(name);
        row.click();
        closeStoreMode();
        const saved = JSON.parse(localStorage.getItem('nutrix_v8_state:tg:12345'));
        return saved.groceryPurchases[`personal:${saved.weekStartDate}`][`i:${item.id}`] === item.purchase.neededGrams;
      });
      assert.equal(bought, true, 'exiting immediately after a tap must preserve the purchase');
      const mismatches = await page.evaluate(async () => {
        const { store, appState } = await import('/src/storage.js');
        const { recipeMatchesUserConstraints } = await import('/src/math.js');
        return appState.weekPlan.flatMap(day => day.meals).filter(meal => {
          const recipe = store.MASTER_RECIPES_DB.find(r => r.recipe_id === meal.recipeId);
          return recipe && !recipeMatchesUserConstraints(recipe, appState.user);
        }).map(meal => meal.recipeId);
      });
      assert.deepEqual(mismatches, []);
      await page.evaluate(() => dismissNiko());
      for (const [width,height] of [[320,568],[375,667],[390,844],[412,915],[768,1024],[1280,800]]) {
        await page.setViewportSize({ width, height });
        for (const theme of ['daylight','obsidian']) {
          await page.evaluate(theme => window.applyTheme(theme, false), theme);
          assert.ok(await page.locator('html').getAttribute('data-theme'));
          for (const tab of ['home','nutrition','groceries','progress','profile']) {
            const button = tab === 'groceries' ? '#nut-sub-groceries' : '#nav-' + tab;
            await page.evaluate(tab => tab === 'groceries' ? switchTab('nutrition','groceries') : switchTab(tab), tab);
            const dim = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth }));
            assert.ok(dim.sw <= dim.iw, `${width}x${height} ${theme} ${tab}: ${dim.sw} > ${dim.iw}`);
            const nav = await page.locator(button).boundingBox();
            assert.ok(nav && nav.x >= -1 && nav.x + nav.width <= width + 1, `navigation outside viewport: ${tab} ${width}`);
          }
        }
      }
      await page.evaluate(() => { switchTab('home'); quickAddWater250(); });
      assert.equal(await page.locator('#home-greeting').innerText(), 'Привет, Test!');
      assert.ok(await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('nutrix_v8_state:tg:12345')).waterLog).some(v => v >= .25)));
      await page.evaluate(() => { switchTab('nutrition'); switchNutritionSubtab('diary'); selectDay(0); });
      await page.evaluate(() => { document.querySelector('#nx-niko-stage-close')?.click(); document.querySelector('#nx-niko-coach-close')?.click(); });
      await page.locator('#meals-container .nx-meal-card-lg [data-act="eat"]').first().click();
      assert.ok(await page.evaluate(() => JSON.parse(localStorage.getItem('nutrix_v8_state:tg:12345')).weekPlan[0].meals.some(m => m.eaten)));
      const eatenBefore = await page.evaluate(() => JSON.parse(localStorage.getItem('nutrix_v8_state:tg:12345')).weekPlan[0].meals.find(m => m.eaten).dishTitle);
      await page.evaluate(() => openMenuSettingsModal());
      await page.locator('#pref-favorites').fill('гречка, яблоко');
      await page.locator('#pref-less').fill('грибы');
      await page.locator('#pref-meal-count').selectOption('3');
      await page.locator('#pref-cook-time').selectOption('30');
      if (!vegan) {
        await page.locator('#pref-exclusions').fill('бананы');
        await page.locator('a[href="#meal-plan-settings-card"]').click();
        const budget = page.locator('#plan-mode-grid [data-mode="budget"]');
        await budget.click();
        await page.waitForFunction(() => document.querySelector('#plan-mode-grid [data-mode="budget"]')?.getAttribute('aria-pressed') === 'true', null, { timeout: 50000 });
        await page.locator('a[href="#meal-preferences-card"]').click();
        assert.equal(await page.locator('#pref-favorites').inputValue(), 'гречка, яблоко');
        assert.equal(await page.locator('#pref-less').inputValue(), 'грибы');
        assert.equal(await page.locator('#pref-exclusions').inputValue(), 'бананы');
        assert.equal(await page.locator('#pref-meal-count').inputValue(), '3');
        assert.equal(await page.locator('#pref-cook-time').inputValue(), '30');
      }
      await page.locator('#meal-pref-save').click();
      await page.waitForFunction(() => {
        const data = JSON.parse(localStorage.getItem('nutrix_v8_state:tg:12345'));
        return data?.user.mealsCount === 3 || document.querySelector('#meal-pref-error')?.textContent;
      }, null, { timeout: 30000 });
      assert.equal(await page.locator('#meal-pref-error').textContent(), '');
      assert.ok(await page.locator('#tab-meal-settings').isVisible());
      const saved = await page.evaluate(async () => {
        const state = JSON.parse(localStorage.getItem('nutrix_v8_state:tg:12345'));
        const { CloudSync } = await import('/src/storage.js');
        return { state, cloud: CloudSync.packState() };
      });
      assert.deepEqual(saved.state.user.favoriteFoods, ['гречка','яблоко']);
      assert.equal(saved.state.user.mealsCount, 3);
      assert.equal(saved.state.user.preferredCookMinutes, 30);
      if (!vegan) assert.equal(saved.state.user.preferencesText, 'бананы');
      assert.ok(saved.state.weekPlan[0].meals.some(m => m.eaten && m.dishTitle === eatenBefore));
      assert.ok(!saved.cloud.nx_p.includes('favoriteFoods'));
      assert.match(await page.locator('#meal-pref-note').textContent(), /Блюд с любимыми продуктами: [1-9]/);
      assert.equal(await page.locator('#tab-progress #menu-regenerate-week').count(), 0);
      assert.equal(await page.locator('#tab-meal-settings #menu-regenerate-week').count(), 1);
      if (!vegan) {
        const goodPreferences = saved.state.user.preferencesText;
        await page.locator('#pref-exclusions').fill('проверь позже ???');
        await page.locator('#meal-pref-save').click();
        assert.match(await page.locator('#meal-pref-error').textContent(), /Не удалось однозначно распознать/);
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('nutrix_v8_state:tg:12345')).user.preferencesText), goodPreferences);
      }
      await page.evaluate(() => openMenuSettingsModal());
      assert.equal(await page.locator('#pref-favorites').inputValue(), 'гречка, яблоко');
      await page.evaluate(() => switchTab('nutrition'));
      await page.locator('#meals-container .nx-meal-card-lg [data-act="swap"]').first().click();
      await page.evaluate(() => { switchNutritionSubtab('recipes'); debouncedCatalogSearch(''); });
      for (const query of ['протеин', 'несуществующийпродукт', '']) {
        await page.evaluate(q => debouncedCatalogSearch(q), query);
        await page.waitForTimeout(300);
      }
      await page.evaluate(() => setCatalogFilter('sport'));
      await page.waitForTimeout(300);
      assert.ok(await page.locator('#recipes-catalog-list .nx-cat-row').count() > 0);
      assert.ok(await page.locator('#recipes-catalog-list .nx-bad-badge').count() > 0);
      if (!vegan) {
        const readProfile = () => page.evaluate(() => JSON.parse(localStorage.getItem('nutrix_v8_state:tg:12345')));
        const before = await readProfile();
        await page.evaluate(() => { openQuickQuiz(); quizSelectGoal('bulk'); });
        for (let step = 0; step < 3; step++) await page.locator('#nx-quiz-primary-btn').click();
        await page.locator('#nx-c-offer').check();
        await page.locator('#nx-c-pd').check();
        await page.locator('#nx-quiz-primary-btn').click();
        await page.locator('#nx-quiz-overlay').waitFor({ state: 'hidden', timeout: 30000 });
        const after = await readProfile();
        assert.equal(after.user.goal, 'bulk');
        assert.ok(after.idealTargets.dailyKcal > before.activeTargets.dailyKcal);
        assert.ok(after.activeTargets.dailyKcal > before.activeTargets.dailyKcal,
          'a regenerated plan cannot keep the unchanged active goal from the old quick quiz');
        assert.equal(after.targets.dailyKcal, after.activeTargets.dailyKcal);
      }
      await page.evaluate(() => { openProModal(); closeProModal(); openFamilyModal(); closeModal('family-modal'); openSupportModal(); closeSmartModal(); openWaterModal(); closeModal('water-modal'); });
      assert.deepEqual(errors, []);
      await ctx.close();
    }
    for (const invalid of ['{broken json', JSON.stringify({ user: 'bad-profile' })]) {
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(value => localStorage.setItem('nutrix_v8_state:web', value), invalid);
      await page.route('**/*', route => {
        if (route.request().url().startsWith(base)) return route.continue();
        if (route.request().url().startsWith('https://telegram.org/js/')) return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
        return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      });
      await page.goto(base, { waitUntil: 'domcontentloaded' });
      await page.locator('#welcome-view').waitFor({ state: 'visible' });
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  } finally { if (browser) await browser.close(); await server.close(); }
});
