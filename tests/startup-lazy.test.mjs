import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { launchBrowser } from "./browser.mjs";

test("scanner, legal and story load only on demand; late scanner open is cancelled", {timeout:90000}, async()=>{
  const server=await createServer({configLoader:"runner",optimizeDeps:{noDiscovery:true},server:{host:"127.0.0.1",port:0,hmr:false,watch:null}});
  await server.listen();
  const origin="http://127.0.0.1:"+server.httpServer.address().port;
  let browser;
  try {
    browser=await launchBrowser();
    const context=await browser.newContext({viewport:{width:320,height:680},hasTouch:true,isMobile:true,serviceWorkers:"block",acceptDownloads:true});
    const p=await context.newPage();
    await p.addInitScript(()=>Object.defineProperty(navigator,"canShare",{configurable:true,value:()=>false}));
    const errors=[], requests=[];
    let holdScanner=false, release;
    p.on("pageerror",e=>errors.push(e.message));
    p.on("request",r=>requests.push(new URL(r.url()).pathname));
    await p.route("**/*",async r=>{
      const url=new URL(r.request().url());
      if(url.origin!==origin)return r.abort();
      if(holdScanner&&url.pathname==="/src/scanner.js")await new Promise(resolve=>{release=resolve});
      return r.continue();
    });
    await p.goto(origin+"/?demo=1");
    await p.locator(".nx-demo-banner").waitFor({timeout:30000});
    assert.ok(!requests.includes("/src/scanner.js"),"scanner loaded during startup");
    assert.ok(!requests.includes("/src/legalDocument.js"),"legal document loaded during startup");
    assert.ok(!requests.includes("/src/shareCard.js"),"story generator loaded during startup");

    holdScanner=true;
    await p.evaluate(()=>{window.openBarcodeScanner();window.closeFoodScanner()});
    for(let i=0;i<100&&!release;i++)await new Promise(r=>setTimeout(r,20));
    assert.ok(release,"scanner must request its lazy module");
    const received = p.waitForResponse(r=>new URL(r.url()).pathname==="/src/scanner.js");
    holdScanner=false;release();
    await received;
    await p.evaluate(()=>import("/src/scanner.js").then(()=>{}));
    assert.equal(await p.locator("#nx-scanner-modal:not(.hidden)").count(),0,"cancelled import must not reopen camera");

    await p.evaluate(()=>window.openPhotoFoodScanner());
    await p.locator("#nx-scanner-modal:not(.hidden)").waitFor();
    assert.equal(await p.locator("#nx-photo-ai-confirm").count(),0,"no photo consent until a photo is selected");
    await p.evaluate(()=>window.closeFoodScanner());
    await p.locator("#nx-scanner-modal").waitFor({state:"hidden"});

    await p.evaluate(async()=>{
      const {appState,store}=await import("/src/storage.js");
      const safeFetch=window.fetch;
      window.fetch=async()=>new Response(JSON.stringify({status:1,product:{code:"12345678",product_name:"QA label",nutriments:{"energy-kcal_100g":100,proteins_100g:0,fat_100g:2,carbohydrates_100g:5}}}),{status:200,headers:{"content-type":"application/json"}});
      try{
        window.openBarcodeScanner();
        await window.runBarcodeLookup("12345678");
        await window.commitScannedMealToDiary();
      }finally{window.fetch=safeFetch}
    });
    const editor=p.locator("#nx-meal-editor");
    await editor.getByRole("button",{name:"Проверить изменения"}).click();
    await editor.getByRole("button",{name:"Применить"}).click();
    await editor.getByRole("button",{name:"Готово",exact:true}).click();
    const meal=await p.evaluate(async()=>{
      const {appState,store}=await import("/src/storage.js");
      return appState.weekPlan[store.selectedDayIndex].meals.at(-1);
    });
    assert.equal(meal.kcal,100);
    assert.equal(meal.protein,0);
    assert.equal(meal.nutritionProvenance.kind,"openfoodfacts");
    assert.equal(requests.filter(x=>x==="/src/scanner.js").length,1);

    await p.evaluate(()=>window.openLegalHubModal());
    await p.locator('#nx-smart-modal a[href="./legal.html#privacy"]').click();
    const legal=p.locator('dialog[aria-label="Условия NutriX"][open]');
    await legal.waitFor();
    await legal.frameLocator("iframe").locator("#privacy").waitFor({state:"attached"});
    assert.equal(requests.filter(x=>x==="/src/legalDocument.js").length,1);
    await legal.getByRole("button",{name:"Закрыть документы"}).click();
    await p.locator("#nx-smart-modal:not(.hidden)").waitFor();
    const [download]=await Promise.all([p.waitForEvent("download"),p.evaluate(()=>window.generateAndShareStoryCard())]);
    assert.equal(download.suggestedFilename(),"nutrix-story.png");
    const shared=await p.evaluate(async()=>{
      Object.defineProperty(navigator,"canShare",{configurable:true,value:()=>true});
      let proof;
      Object.defineProperty(navigator,"share",{configurable:true,value:async data=>{proof={name:data.files[0].name,type:data.files[0].type,size:data.files[0].size}}});
      await window.generateAndShareStoryCard();
      return proof;
    });
    assert.equal(shared.name,"nutrix-story.png");
    assert.equal(shared.type,"image/png");
    assert.ok(shared.size>0);
    assert.equal(requests.filter(x=>x==="/src/shareCard.js").length,1);
    assert.deepEqual(errors,[]);
  } finally {await browser?.close();await server.close()}
});
