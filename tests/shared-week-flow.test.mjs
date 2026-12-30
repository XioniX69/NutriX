import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "vite";
import {launchBrowser} from "./browser.mjs";

test("two isolated clients agree on dinner, buy once and cook while text copy stays unchanged",{timeout:100000},async()=>{
 const server=await createServer({configFile:false,optimizeDeps:{noDiscovery:true},server:{host:"127.0.0.1",port:0,watch:null,hmr:false}});
 await server.listen();
 const base="http://127.0.0.1:"+server.httpServer.address().port;
 const family={id:"synthetic",name:"Тест",ownerTgId:167,inviteCode:"DEMO12",sharedSlots:["dinner"],
   members:[{tgId:167,firstName:"Один",role:"owner"},{tgId:168,firstName:"Два"}],
   sharedMeals:{},groceryChecks:{},urgentItems:[],eatingOut:{}};
 const errors=[],ready=[],writes=[],joins=[];
 const inviteCode="1234567890ABCDEF";
 const inviteLink="https://t.me/XioniXNutritionBot?startapp=fam_"+inviteCode;
 let restricted=false;
 let browser;
 async function client(actor){
  const p=await browser.newPage({viewport:{width:360,height:720},hasTouch:true,isMobile:true,serviceWorkers:"block",reducedMotion:"reduce"});
  p.setDefaultTimeout(10000);
  p.on("pageerror",e=>errors.push(e.message));
  await p.clock.setFixedTime(new Date("2026-12-21T11:00:00"));
  await p.addInitScript(id=>{
    const noop=()=>{};
    Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>{window.copied=text}}});
    window.Telegram={WebApp:{initData:"synthetic",initDataUnsafe:{user:{id},start_param:id===169?"fam_1234567890ABCDEF":""},
     openTelegramLink:url=>{window.shareUrl=url},ready:noop,expand:noop,onEvent:noop,offEvent:noop,
     themeParams:{},platform:"android",HapticFeedback:{impactOccurred:noop,selectionChanged:noop,notificationOccurred:noop},
     BackButton:{show:noop,hide:noop,onClick:noop,offClick:noop}}};
  },actor);
  await p.route("**/*",route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin===base)return route.continue();
    if(u.hostname==="telegram.org")return route.fulfill({contentType:"application/javascript",body:""});
    if(u.pathname==="/pro/status")return route.fulfill({json:{ok:true,isPro:true}});
    if(u.pathname==="/legal/consent")return route.fulfill({json:{ok:true,logged:2}});
    if(!u.pathname.startsWith("/family/"))return route.fulfill({json:{ok:true}});
    if(actor===169){
      if(u.pathname==="/family/join")joins.push(req.postDataJSON());
      return route.fulfill({json:{family:joins.length?{id:"synthetic",myRole:"shopper_only",groceryChecks:{},urgentItems:[],groceryContrib:[]}:null}});
    }
    if(restricted&&actor===167){
      return route.fulfill({json:{family:{id:family.id,myRole:"shopper_only",groceryChecks:{},urgentItems:[],
        groceryContrib:[{n:"Огурцы",d:"Овощи",g:333,w:"2026-12-21",u:0}]}}});
    }
    const x=JSON.parse(req.postData()||"{}");
    const slot="0:dinner";
    switch(u.pathname){
      case "/family/invite":family.invites=[{role:x.role,inviteCode:"1234567890ABCDEF",expiresAt:Date.UTC(2026,11,22)}];break;
      case "/family/revoke-invite":family.invites=[];break;
      case "/family/vote/start":family.activeVote={...x,id:"demo",votes:{},status:"open"};break;
      case "/family/vote/cast":family.activeVote.votes[actor]={[x.recipeId]:x.score};break;
      case "/family/vote/apply":family.sharedMeals[slot]={...x,dayIndex:0,slotKey:"dinner"};family.activeVote=null;break;
      case "/family/eating-out":family.eatingOut[x.dateStr+":"+x.slotKey]=x.isOut?[actor]:[];break;
      case "/family/guest-portions":family.guestPortions={[x.dateStr]:{[x.slotKey]:x.grams}};family.guestGroceries=x.items;break;
      case "/family/grocery/sync":writes.push(actor);family.groceryChecks[x.itemKey]={checked:x.checked,actorTgId:actor};break;
      case "/family/shared-meals":family.sharedMeals[slot].cookTgId=x.setCook?actor:null;break;
      case "/family/notify/dinner-ready":ready.push({actor,portions:x.portions});break;
    }
    return route.fulfill({json:{ok:true,sent:1,family:{...family,myTgId:actor}}});
  });
  await p.goto(base,{waitUntil:"domcontentloaded"});
  await p.locator("#welcome-view button[onclick='openQuickQuiz()']").click();
  for(let i=0;i<3;i++)await p.locator("#nx-quiz-primary-btn").click();
  await p.locator("#nx-c-offer").click();await p.locator("#nx-c-pd").click();await p.locator("#nx-quiz-primary-btn").click();
  await p.locator("#main-view").waitFor({timeout:40000});
  await p.evaluate(async()=>{
    const {appState,store}=await import("/src/storage.js");
    window.dismissNiko();appState.mascot.muted=true;store.selectedDayIndex=0;
    await (await import("/src/family.js")).fetchFamilyState(true);
    store.groceryScope="family";
  });
  return p;
 }
 const refresh=p=>p.evaluate(async()=>(await import("/src/family.js")).fetchFamilyState(true));
 const text=p=>p.evaluate(async()=>(await import("/src/weekActions.js")).shareText("shopping",7));
 try{
  browser=await launchBrowser();
  const [buyer,cook]=await Promise.all([client(167),client(168)]);
  const initial=await buyer.evaluate(async()=>(await import("/src/storage.js")).appState.weekPlan);
  await cook.evaluate(async plan=>{(await import("/src/storage.js")).appState.weekPlan=plan;},initial);
  const old=await text(buyer);
  await buyer.evaluate(()=>openFamilyModal());
  const invites=buyer.locator("#family-invitations");
  await invites.locator("summary").click();
  await invites.getByRole("button",{name:"Только покупки"}).click();
  await invites.getByText("1234567890ABCDEF").waitFor();
  await invites.getByRole("button",{name:"Копировать ссылку"}).click();
  assert.equal(await buyer.evaluate(()=>window.copied),inviteLink);
  await invites.getByRole("button",{name:"Отправить ссылку"}).click();
  assert.equal(new URL(await buyer.evaluate(()=>window.shareUrl)).searchParams.get("url"),inviteLink);
  await invites.getByRole("button",{name:"Копировать код"}).click();
  assert.equal(await buyer.evaluate(()=>window.copied),inviteCode);
  const guest=await client(169);
  const prompt=guest.locator("#family-join-prompt-modal");
  await prompt.waitFor({state:"visible"});
  assert.deepEqual(joins,[]);
  await prompt.locator("#family-join-prompt-btn").click();
  await prompt.waitFor({state:"hidden"});
  assert.deepEqual(joins,[{inviteCode}]);
  await guest.close();
  await invites.getByRole("button",{name:"Отозвать"}).click();
  await invites.getByText("1234567890ABCDEF").waitFor({state:"detached"});
  await buyer.evaluate(()=>closeModal("family-modal"));
  await buyer.evaluate(()=>openDinnerVoteModal());
  await buyer.getByRole("button",{name:"Новые варианты"}).click();
  await buyer.locator(".vote-option-card").first().waitFor();
  assert.equal(await buyer.locator(".vote-option-card").count(),2);
  assert.equal(await buyer.locator("#family-vote-apply-btn").isVisible(),false);
  await refresh(cook);
  await cook.evaluate(()=>openDinnerVoteModal());
  await cook.getByRole("button",{name:"Хочу",exact:true}).first().click();
  await cook.locator("#family-vote-apply-btn").waitFor();
  assert.equal(await text(buyer),old);
  assert.deepEqual(family.sharedMeals,{});
  await cook.locator("#family-vote-apply-btn").click();
  await cook.locator("#family-vote-modal").waitFor({state:"hidden"});
  await refresh(buyer);
  const chosen=family.sharedMeals["0:dinner"];
  assert.ok(chosen.recipeId);
  await buyer.evaluate(()=>closeModal("family-vote-modal"));
  await buyer.evaluate(()=>openWeekSheet("family"));
  const dialog=buyer.locator("#nx-meal-editor");
  await dialog.getByText("Для гостей",{exact:true}).click();
  await dialog.getByLabel("Дополнительно, г").fill("200");
  await dialog.getByRole("button",{name:"Обновить общие покупки"}).click();
  await dialog.getByText("Для гостей · 200 г",{exact:true}).waitFor();
  assert.ok(family.guestGroceries.length>0);
  await refresh(cook);
  const weights=await cook.evaluate(async()=>{
    const {appState,store}=await import("/src/storage.js");
    const {computeFamilyPortionSplit}=await import("/src/family.js");
    const {getDetailCookingBatch}=await import("/src/ui.js");
    const m=appState.weekPlan[0].meals.find(m=>m.slotKey==="dinner");
    store.detailFamilyMode=true;
    return [getDetailCookingBatch(m).cookedW,computeFamilyPortionSplit(m,0).totalCookedG];
  });
  assert.equal(weights[0],weights[1]+200);
  await dialog.getByRole("button",{name:"Пропущу этот приём"}).click();
  await dialog.getByRole("button",{name:"Буду есть"}).waitFor();
  assert.deepEqual(family.eatingOut,{"2026-12-21:dinner":[167]});
  await dialog.getByRole("button",{name:"Буду есть"}).click();
  await dialog.getByRole("button",{name:"Пропущу этот приём"}).waitFor();
  await dialog.getByRole("button",{name:"Закрыть"}).click();
  const copy=await text(buyer);
  assert.doesNotMatch(copy,/DEMO12|tgId|https?:|Дневник|Профиль/);
  const item=await buyer.evaluate(async()=>{
    const {previewGroceries}=await import("/src/planner.js");
    const row=[...previewGroceries(null,null,7).values()].find(x=>!x.isChecked&&x.purchase.neededGrams>0);
    toggleGroceryItem(encodeURIComponent(row.name));
    await (await import("/src/storeMode.js")).flushStoreOfflineQueue();
    return row.name;
  });
  await buyer.waitForFunction(async()=>!((await import("/src/family.js")).familyStore.pendingGroceryChecks||[]).length);
  assert.deepEqual(writes,[167]);
  await refresh(cook);
  assert.ok(copy.includes("• "+item+" — "));
  assert.ok(!(await text(cook)).includes("• "+item+" — "));
  await cook.evaluate(async()=>{
    const {appState}=await import("/src/storage.js");
    openMealDetail(appState.weekPlan[0].meals.find(m=>m.slotKey==="dinner").id);
    await toggleDetailCookDuty();await notifyDetailDinnerReady();
  });
  assert.equal(chosen.cookTgId,168);
  assert.equal(ready[0].actor,168);
  assert.equal(ready[0].portions.length,2);
  restricted=true;
  await refresh(buyer);
  await buyer.evaluate(()=>openFamilyModal());
  await buyer.locator("#family-modal-title").filter({hasText:"Только покупки"}).waitFor();
  assert.equal(await buyer.locator("#family-member-controls").isVisible(),false);
  const limited=await text(buyer);
  assert.match(limited,/Огурцы/);
  assert.equal(limited.split("• ").length,2);
  assert.deepEqual(errors,[]);
 }finally{await browser?.close();await server.close()}
});
