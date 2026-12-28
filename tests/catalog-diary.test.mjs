import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { launchBrowser } from "./browser.mjs";

const product = "Творог классический 5% пачка Простоквашино Отборное";

test("catalog product is logged on the selected day and restores locally and from Telegram CloudStorage", { timeout: 120000 }, async () => {
    const server = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { host: "127.0.0.1", port: 0, hmr: false, watch: null }, appType: "spa" });
    await server.listen();
    const base = "http://127.0.0.1:" + server.httpServer.address().port;
    let browser;
    const backup = new Map();
    const errors = [];
    try {
        browser = await launchBrowser();
        async function device() {
            const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: "block" });
            const page = await context.newPage();
            page.on("pageerror", error => errors.push(error.message));
            await page.exposeFunction("testCloudRead", keys => Object.fromEntries(keys.map(key => [key, backup.get(key) || ""])));
            await page.exposeFunction("testCloudWrite", (key, value) => { backup.set(key, value); return true; });
            await page.exposeFunction("testCloudRemove", keys => { for (const key of keys) backup.delete(key); return true; });
            await page.exposeFunction("testCloudKeys", () => [...backup.keys()]);
            await page.addInitScript(() => {
                const noop = () => {};
                window.Telegram = { WebApp: {
                    initData: "catalog-diary-synthetic", initDataUnsafe: { user: { id: 118811, first_name: "Test" } },
                    platform: "android", colorScheme: "light", themeParams: {}, safeAreaInset: { top: 0, bottom: 0, left: 0, right: 0 },
                    ready: noop, expand: noop, onEvent: noop, offEvent: noop, openLink: noop, openTelegramLink: noop,
                    HapticFeedback: { impactOccurred: noop, selectionChanged: noop, notificationOccurred: noop },
                    MainButton: { show: noop, hide: noop, setText: noop, onClick: noop, offClick: noop },
                    BackButton: { show: noop, hide: noop, onClick: noop, offClick: noop },
                    CloudStorage: {
                        getItems: (ks, cb) => window.testCloudRead(ks).then(value => cb(null, value), cb),
                        setItem: (key, value, cb) => window.testCloudWrite(key, value).then(ok => cb(null, ok), cb),
                        removeItems: (ks, cb) => window.testCloudRemove(ks).then(ok => cb(null, ok), cb),
                        getKeys: cb => window.testCloudKeys().then(keys => cb(null, keys), cb)
                    }
                } };
            });
            await page.route("**/*", route => {
                const url = new URL(route.request().url());
                if (url.origin === base) return route.continue();
                if (url.hostname === "telegram.org") return route.fulfill({ contentType: "application/javascript", body: "" });
                return route.fulfill({ json: { ok: true, isPro: false, family: null, logged: 2 } });
            });
            await page.goto(base, { waitUntil: "domcontentloaded" });
            return { context, page };
        }
        async function dismissGuide(page) {
            for (const id of ["nx-niko-stage-secondary", "nx-niko-stage-close", "nx-niko-coach-close"]) {
                const button = page.locator("#" + id);
                if (await button.isVisible()) await button.tap();
            }
        }
        async function goDiary(page, day) {
            await page.locator("#nav-nutrition").tap();
            await page.locator("#nut-sub-diary").tap();
            await page.locator("#week-strip-container button").nth(day).tap();
        }
        const read = page => page.evaluate(() => JSON.parse(localStorage.getItem("nutrix_v8_state:tg:118811")));
        const totals = async page => {
            const facts=page.locator("#subtab-diary .dt-facts:not([open]) > summary");
            if(await facts.isVisible()) await facts.tap();
            return Promise.all(["#nut-kcal-eaten","#nut-p-val","#nut-f-val","#nut-c-val"].map(async id =>
                Number((await page.locator(id).textContent()).split("/")[0].replace(/\D/g,""))));
        };
        const {context, page} = await device();
        await page.locator("#welcome-view button[onclick='openQuickQuiz()']").tap();
        for (let step = 0; step < 3; step++) await page.locator("#nx-quiz-primary-btn").tap();
        await page.locator("#nx-c-offer").tap();
        await page.locator("#nx-c-pd").tap();
        await page.locator("#nx-quiz-primary-btn").tap();
        await page.locator("#main-view").waitFor({state:"visible", timeout:45000});
        await page.waitForTimeout(450);
        await dismissGuide(page);
        await page.locator("#nav-nutrition").tap();
        const tabs = page.locator("#week-strip-container button");
        const today = await tabs.evaluateAll(nodes => nodes.findIndex(node => node.classList.contains("today")));
        assert.ok(today >= 0);
        const day = today === 0 ? 1 : today - 1;
        await tabs.nth(day).tap();
        const before = await totals(page);
        await page.locator("#nut-sub-recipes").tap();
        await page.locator("#catalog-filter-chips [onclick*=retail]").tap();
        const card = page.locator("#recipes-catalog-list .nx-cat-row").filter({ hasText: product }).first();
        await card.scrollIntoViewIfNeeded();
        await card.waitFor({state:"visible"});
        assert.match((await card.innerText()).replace(/\s+/g," "), /242 ккал.*Б 32.*Ж 10.*У 6/s);
        assert.equal(await card.evaluate(el => el.tagName), "BUTTON");
        await card.tap();
        await page.locator("#catalog-item-preview[open]").waitFor();
        assert.ok(!(await read(page)).weekPlan[day].meals.some(m => m.dishTitle.startsWith(product)));
        await page.locator("#catalog-item-preview [data-catalog-close]").tap();
        await card.focus();
        await card.press("Enter");
        await page.locator("#catalog-item-preview [data-catalog-confirm]").tap();
        await page.locator("#nut-sub-diary").tap();
        await page.getByText(product + " (200 г)", {exact:true}).waitFor();
        assert.deepEqual((await totals(page)).map((n,i) => n - before[i]), [242,32,10,6]);

        const local = await read(page);
        const added = local.weekPlan[day].meals.find(m => m.dishTitle === product + " (200 г)");
        assert.ok(added);
        assert.ok(!local.weekPlan[today].meals.some(m => m.id === added.id));
        assert.deepEqual([added.name,added.slotKey,added.eaten,added.rawWeightG,added.cookedWeightG,added.ingredients[0].weight],
            ["Перекус","snack",true,200,200,200]);
        assert.ok(Object.values(local.dateLogs).some(date => date.offPlanMeals?.some(m => m.id === added.id && m.protein === 32)));
        const meal = page.locator("#meals-container .nx-meal-card-lg").filter({hasText:product}).last();
        await meal.locator("[data-act=detail]").tap();
        await page.locator("#detail-ingredients-list .ing-qty-main").getByText("200 г", {exact:true}).waitFor();
        await dismissGuide(page);
        assert.equal(await page.evaluate(async () => (await import("/src/storage.js")).CloudSync.push()), true);
        assert.ok([...backup.keys()].some(key => key.startsWith("nx_commit_v2_")));

        await page.reload({waitUntil:"domcontentloaded"});
        await page.locator("#nav-nutrition").waitFor();
        await dismissGuide(page);
        await goDiary(page,day);
        await page.getByText(product + " (200 г)", {exact:true}).waitFor();
        assert.deepEqual((await totals(page)).map((n,i) => n - before[i]), [242,32,10,6]);
        const second = await device();
        await second.page.locator("#nav-nutrition").waitFor({timeout:20000});
        await dismissGuide(second.page);
        await goDiary(second.page,day);
        await second.page.getByText(product + " (200 г)", {exact:true}).waitFor();
        assert.deepEqual((await totals(second.page)).map((n,i) => n - before[i]), [242,32,10,6]);
        const restored = (await read(second.page)).weekPlan[day].meals.find(m => m.dishTitle === product + " (200 г)");
        assert.deepEqual([restored.slotKey,restored.eaten,restored.rawWeightG,restored.cookedWeightG,restored.ingredients[0].weight],
            ["snack",true,200,200,200]);

        const eaten = page.locator("#meals-container [data-act=eat]").first();
        await eaten.tap();
        const newest = (await read(page)).weekPlan[day].meals[0];
        assert.equal(newest.eaten,true);
        assert.equal(await page.evaluate(async () => (await import("/src/storage.js")).CloudSync.push()),true);
        await second.page.locator("#tab-nutrition button[onclick='regenerateCurrentDay()']").tap();
        await second.page.locator("#nx-global-loader").waitFor({state:"hidden"});
        assert.equal(await second.page.evaluate(async () => (await import("/src/storage.js")).CloudSync.push()),false);
        assert.equal((await read(second.page)).weekPlan[day].meals[0].eaten,false);
        await second.page.locator("#nav-profile").tap();
        assert.match(await second.page.locator("#cloud-sync-title").innerText(),/изменён на другом устройстве/);
        await second.page.locator("#cloud-retry-btn").tap();
        await second.page.locator('.dt-confirm[open] [value="accept"]').tap();
        await second.page.locator("#cloud-local-backup-btn").waitFor({state:"visible"});
        const conflict = await second.page.evaluate(async ()=>JSON.parse((await import("/src/storage.js")).CloudSync.getRecoveryBackup()));
        assert.equal(conflict.at(-1).diary.weekPlan[day].meals[0].eaten,false);
        assert.ok((await read(second.page)).weekPlan[day].meals.some(m=>m.recipeId===newest.recipeId&&m.eaten));
        const itemCard = page.locator("#meals-container .nx-meal-card-lg").filter({hasText:product}).last();
        await itemCard.locator("[data-act=edit]").tap();
        await page.locator('#edit-meal-modal details:has(#edit-meal-input) > summary').tap();
        await page.locator("#edit-meal-input").fill("Release diary revised");
        await page.locator("#edit-meal-brand").fill("");
        await page.locator("#edit-meal-weight").fill("200");
        await page.locator("#manual-kcal").fill("250");
        await page.locator("#manual-p").fill("20.5");
        await page.locator("#manual-f").fill("0");
        await page.locator("#manual-c").fill("6");
        await page.locator("#edit-meal-submit-btn").tap();
        const editedDiary = await read(page);
        const edited = editedDiary.weekPlan[day].meals.find(m => m.id === added.id);
        assert.deepEqual([edited.dishTitle, edited.kcal, edited.protein, edited.fat], ["Release diary revised",250,20.5,0]);
        const dateOfEdit = Object.keys(editedDiary.dateLogs).find(d => editedDiary.dateLogs[d].offPlanMeals?.some(m => m.id === added.id));
        assert.ok(dateOfEdit);
        assert.equal(editedDiary.dateLogs[dateOfEdit].offPlanMeals.find(m => m.id === added.id).kcal, 250);
        assert.ok(editedDiary.dailyHistory[dateOfEdit].eatenKcal >= 250);
        await page.locator("#meals-container .nx-meal-card-lg").filter({hasText:"Release diary revised"}).locator("[data-act=delete]").tap();
        const deletedDiary = await read(page);
        assert.ok(!deletedDiary.weekPlan[day].meals.some(m => m.id === added.id));
        assert.ok(!deletedDiary.dateLogs[dateOfEdit]?.offPlanMeals.some(m => m.id === added.id));
        assert.equal(editedDiary.dailyHistory[dateOfEdit].eatenKcal - deletedDiary.dailyHistory[dateOfEdit].eatenKcal,250);
        await page.evaluate(() => window.openAddMealModal());
        await page.locator('#add-meal-modal details:has(#add-meal-title) > summary').tap();
        await page.locator("#add-meal-title").fill("Release diary manual");
        await page.locator("#add-meal-weight").fill("175.5");
        await page.locator("#add-kcal").fill("200");
        await page.locator("#add-p").fill("20.5");
        await page.locator("#add-f").fill("0");
        await page.locator("#add-c").fill("6.25");
        await page.locator("#add-meal-submit-btn").tap();
        const manual = (await read(page)).weekPlan[day].meals.find(m => m.dishTitle === "Release diary manual");
        assert.deepEqual([manual.rawWeightG, manual.protein, manual.fat, manual.carbs, manual.eaten], [175.5, 20.5, 0, 6.25, false]);
        const manualCard = page.locator("#meals-container .nx-meal-card-lg").filter({ hasText: "Release diary manual" });
        await manualCard.locator("[data-act=eat]").tap();
        const eatenManualDiary = await read(page);
        assert.ok(eatenManualDiary.dateLogs[dateOfEdit].eatenMealIds.includes(manual.id));
        assert.equal(eatenManualDiary.dailyHistory[dateOfEdit].eatenKcal - deletedDiary.dailyHistory[dateOfEdit].eatenKcal, 200);
        await manualCard.locator("[data-act=eat]").tap();
        const undoneManualDiary = await read(page);
        assert.ok(!undoneManualDiary.dateLogs[dateOfEdit]?.eatenMealIds.includes(manual.id));
        assert.equal(undoneManualDiary.dailyHistory[dateOfEdit].eatenKcal, deletedDiary.dailyHistory[dateOfEdit].eatenKcal);
        await context.close();
        await second.context.close();
        assert.deepEqual(errors, []);
    } finally {
        await browser?.close();
        await server.close();
    }
});

test("recognizable local catalog entries migrate without inventing missing values or replacing newer cloud data", async () => {
    let cloud = {};
    const local = new Map();
    globalThis.window = {
        Telegram: { WebApp: { initData: "synthetic", initDataUnsafe: { user: { id: 3 } }, CloudStorage: {
            getItems: (keys, callback) => callback(null,Object.fromEntries(keys.map(key => [key, cloud[key] || ""])))
        } } }
    };
    globalThis.localStorage = { getItem: key => local.get(key) ?? null, setItem: (key, value) => local.set(key, value) };
    const { appState, CloudSync, STORAGE_KEY, loadState, getDayNutritionStats } = await import("../src/storage.js");
    const { getWeekStartDateStr, getDateStrForWeekDay } = await import("../src/math.js");
    const ts = Date.now(), monday = getWeekStartDateStr();
    const bad = {
        id:"prod_1797774409235_pts1", name:"Перекус", title:product + " (200 г)", slot:"snack",
        kcal:242,p:0,f:10,c:6,rawWeightG:200,cookedWeightG:200,eaten:true,isCustom:true,isOffPlan:true,
        ingredients:[{name:product,grams:200,rawGrams:200,cookedGrams:200}]
    };
    const unknown = {...bad, id:"extra_41", eaten:false};
    const missing = {...bad,id:"prod_1797774409236_pts2",eaten:false};
    delete missing.c;
    local.set(STORAGE_KEY,JSON.stringify({
        user:{age:35,height:178,weight:72}, updatedAt:ts,weekStartDate:monday,
        weekPlan:Array.from({length:7},(_,day)=>({meals:day===0?[bad,unknown,missing]:[]}))
    }));
    assert.equal(loadState(),true);
    const normalized = appState.weekPlan[0].meals;
    assert.deepEqual(normalized.map(m=>m.id),[bad.id,unknown.id,missing.id]);
    assert.deepEqual([normalized[0].dishTitle,normalized[0].slotKey,normalized[0].protein,normalized[0].fat,normalized[0].carbs,normalized[0].ingredients[0].weight],
        [bad.title,"snack",0,10,6,200]);
    assert.equal(normalized[1].dishTitle,undefined);
    assert.equal(normalized[2].carbs,undefined);
    assert.equal(appState.updatedAt,ts);
    assert.deepEqual(getDayNutritionStats(0).eaten,{kcal:242,protein:0,fat:10,carbs:6});
    assert.equal(JSON.parse(local.get(STORAGE_KEY)).dailyHistory[getDateStrForWeekDay(0,monday)].f,10);

    const payload = CloudSync.packState(), week = JSON.parse(payload.nx_w);
    week[0] = [[1,"Перекус","",242,null,null,null,1,1,0,200,null]];
    cloud = {...payload,nx_w:JSON.stringify(week)};
    assert.equal(await CloudSync.pull(),false);
    assert.equal(appState.weekPlan[0].meals[0].dishTitle,bad.title);
    const newer = JSON.parse(payload.nx_p);
    newer.ts++;
    const remote = JSON.parse(payload.nx_w);
    remote[0] = [[1,"Перекус","Другая запись",111,1,2,3,1,1,0,50,null]];
    cloud = {...payload,nx_p:JSON.stringify(newer),nx_w:JSON.stringify(remote)};
    assert.equal(await CloudSync.pull(),true);
    assert.equal(appState.weekPlan[0].meals[0].dishTitle,"Другая запись");
});
