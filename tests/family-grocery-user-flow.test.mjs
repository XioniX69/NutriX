import test from "node:test";
import assert from "node:assert/strict";
import { build, preview } from "vite";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { launchBrowser } from "./browser.mjs";

// Exercise only localhost and the mocked family/Telegram boundaries below.
test("family urgent rows survive offline, text/PDF export, reconnect and mark reset", { timeout: 120000 }, async () => {
    // The first PDF export must work offline from the deployed asset shape.
    // A Vite dev page with its service worker blocked cannot cache a lazy bundle.
    const tempRoot = realpathSync(tmpdir());
    const dist = mkdtempSync(join(tempRoot, "nutrix-family-pdf-test-"));
    let server, browser;
    try {
    await build({ configLoader:"runner", logLevel:"error", build:{ outDir:dist, emptyOutDir:false } });
    server = await preview({ configFile:false, build:{ outDir:dist }, preview:{ host:"127.0.0.1", port:0 } });
    const origin="http://127.0.0.1:"+server.httpServer.address().port;browser=await launchBrowser();
    const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true,serviceWorkers:"allow",acceptDownloads:true});
    const p=await context.newPage();p.setDefaultTimeout(12000);
    const family={id:"test-family",name:"Тестовая семья",inviteCode:"M871HF",ownerTgId:991176,myTgId:991176,myRole:"owner",members:[{tgId:991176,firstName:"Test",role:"owner",groceryContrib:[]}],sharedSlots:[],sharedMeals:{},groceryChecks:{},urgentItems:[],serverTime:Date.now()};
    const reqs=[],errors=[];p.on("pageerror",e=>errors.push(e.message));
    let failFirst=true;const check=(x,m)=>{if(!x)throw Error(m);};
    await p.addInitScript(()=>{const noop=()=>{};const records={};window.__canvasText=[];Object.defineProperty(navigator,"canShare",{value:()=>false}); const blobUrl=URL.createObjectURL.bind(URL);URL.createObjectURL=blob=>{if(blob.type==="application/pdf")blob.slice(0,12).text().then(t=>window.__pdfHeader=t);return blobUrl(blob);};
     const old=CanvasRenderingContext2D.prototype.fillText;CanvasRenderingContext2D.prototype.fillText=function(text,...args){window.__canvasText.push(String(text));return old.call(this,text,...args);};
     window.Telegram={WebApp:{initData:"synthetic",initDataUnsafe:{user:{id:991176,first_name:"Test"}},platform:"android",colorScheme:"light",themeParams:{},safeAreaInset:{top:0,bottom:0,left:0,right:0},ready:noop,expand:noop,onEvent:noop,offEvent:noop,openLink:noop,openTelegramLink:url=>window.__fakeShare=url,HapticFeedback:{impactOccurred:noop,selectionChanged:noop,notificationOccurred:noop},MainButton:{show:noop,hide:noop,setText:noop,onClick:noop,offClick:noop},BackButton:{show:noop,hide:noop,onClick:noop,offClick:noop},CloudStorage:{getItems:(ks,cb)=>cb(null,Object.fromEntries(ks.map(k=>[k,records[k]||""]))),setItem:(k,v,cb)=>{records[k]=v;cb(null,true)},getKeys:cb=>cb(null,Object.keys(records)),removeItems:(ks,cb)=>{for(const k of ks)delete records[k];cb(null,true)}}}};
    });
    await p.route("**/*",r=>{const u=new URL(r.request().url());if(u.origin===origin)return r.continue();if(u.hostname==="telegram.org")return r.fulfill({contentType:"application/javascript",body:""});
     if(u.pathname==="/pro/status")return r.fulfill({json:{ok:true,isPro:true}});
     if(u.pathname==="/family/me"||u.pathname==="/family/profile")return r.fulfill({json:{family}});
     if(u.pathname==="/family/grocery/sync"){
      const x=JSON.parse(r.request().postData()||"{}");reqs.push(x);
      if(x.addUrgent){const id="test-family:991176:"+x.requestId;if(!family.urgentItems.some(u=>u.id===id))family.urgentItems.push({id,name:x.name,note:x.note,addedByName:"Test",addedByTgId:991176,checked:false,createdAt:Date.now()});}
      if(x.toggleUrgentId){const item=family.urgentItems.find(u=>u.id===x.toggleUrgentId);if(item)item.checked=Boolean(x.checked);}
      if(x.toggleCheck)family.groceryChecks[x.itemKey]={checked:Boolean(x.checked)};
      family.serverTime=Date.now();
      if(x.addUrgent&&failFirst){failFirst=false;return r.fulfill({status:503,json:{error:"lost after commit"}});}
      return r.fulfill({json:{family}});
     }
     return r.fulfill({json:{ok:true,logged:2,family}});
    });
    const l=x=>p.locator(x).first(),raw=x=>l(x).tap(),clear=async()=>{for(const x of ["#nx-niko-stage-secondary","#nx-niko-stage-close","#nx-niko-coach-close"])if(await l(x).isVisible())await raw(x);};
    const tap=async x=>{await clear();await raw(x);if(x.startsWith("#nav-"))await p.waitForTimeout(330);await clear();};
     await p.goto(origin,{waitUntil:"domcontentloaded"});await l("#welcome-view").waitFor();await raw("#welcome-view button[onclick='openQuickQuiz()']");
     for(let i=0;i<3;i++)await raw("#nx-quiz-primary-btn");await raw("#nx-c-offer");await raw("#nx-c-pd");await raw("#nx-quiz-primary-btn");
     await l("#main-view").waitFor({state:"visible",timeout:50000});await p.waitForTimeout(500);await clear();
     await tap("#nav-nutrition");await tap("#nut-sub-groceries");
     await tap(".dt-shop-actions summary");
     await tap("#gscope-personal-btn");const personal="Список тест личный";await l("#custom-grocery-input").fill(personal);await l("#custom-grocery-input").press("Enter");
     const appData=()=>p.evaluate(() => JSON.parse(localStorage.getItem("nutrix_v8_state:tg:991176")).customGroceries);
     check((await appData()).some(x=>x.name===personal),"personal fixture not successfully added");
     await tap("#gscope-family-btn");
     const urgent="Список тест дозаказ";const q=l("#custom-grocery-input");
     await p.waitForFunction(() => navigator.serviceWorker.controller !== null);
     await context.setOffline(true);await q.fill(urgent);await q.press("Enter");
     let row=p.locator("#family-urgent-container .grocery-row").filter({hasText:urgent});
     await row.waitFor({state:"visible"});
     check(await row.count()===1,"local urgent not unique");
     check(reqs.length===0,"transmitted offline");
     await tap("#subtab-groceries button[onclick='shareGroceriesToTelegram()']");
     await p.getByRole("button",{name:"Выбрать чат в Telegram"}).tap();
     await p.locator("#nx-meal-editor").getByRole("button",{name:"Закрыть"}).tap();
     const shared=await p.evaluate(()=>new URL(window.__fakeShare).searchParams.get("text"));check(shared.includes(urgent),"text export misses offline urgent");
     await tap("#subtab-groceries button[onclick='exportGroceryListPdf()']");
     await p.waitForFunction(()=>window.__pdfHeader?.startsWith("%PDF-1.4"),null,{timeout:14000});
     check(await p.evaluate(urgent=>window.__canvasText.includes(urgent),urgent),"PDF renderer misses offline urgent");
     await context.setOffline(false);
     const end=Date.now()+12000;while(Date.now()<end && reqs.filter(x=>x.addUrgent).length<2) await p.waitForTimeout(150);
     check(reqs.filter(x=>x.addUrgent).length>=2,"missing online retry");
     check(family.urgentItems.length===1,"server added duplicate");
     check(await row.count()===1,"browser family duplicate after reconnect");
     await row.tap();await p.waitForTimeout(300);
     check((await row.getAttribute("class")).includes("checked"),"urgent not marked bought");
     await tap("#btn-reset-grocery-checks");await p.waitForTimeout(400);
     check(await row.count()===1 && !(await row.getAttribute("class")).includes("checked"),"reset erased or did not uncheck urgent");
     await tap("#gscope-personal-btn");
     const personalData=await appData();
     check(personalData.some(x=>x.name===personal),"family reset removed personal manual data");
     const personalRow=p.locator("#groceries-container .g-title").getByText(personal,{exact:true});
     await personalRow.waitFor({state:"attached"}); await personalRow.scrollIntoViewIfNeeded();
     check(await personalRow.isVisible(),"personal manual row not accessible below fold");
     check(!reqs.some(x=>x.clearChecks),"bulk destructive clear sent");
     assert.deepEqual([...new Set(reqs.map(x=>x.expectedFamilyId))],["test-family"]);
     assert.equal(new Set(reqs.filter(x=>x.addUrgent).map(x=>x.requestId)).size,1);
     assert.deepEqual(errors,[]);
    } finally {
        await browser?.close();
        if (server) await new Promise(resolve => server.httpServer.close(resolve));
        const resolved = realpathSync(dist);
        if (dirname(resolved) !== tempRoot || basename(resolved) !== basename(dist)
            || !basename(resolved).startsWith("nutrix-family-pdf-test-")) throw new Error("Unexpected test temp path");
        rmSync(resolved, { recursive:true, force:true, maxRetries:2 });
    }
});
