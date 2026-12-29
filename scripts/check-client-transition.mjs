// Usage: node scripts/check-client-transition.mjs <previous dist> <candidate dist>
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFileSync,statSync} from "node:fs";
import {resolve,sep,extname} from "node:path";
import {launchBrowser} from "../tests/browser.mjs";
import {getTodayStr,getWeekStartDateStr,calculateTargets} from "../src/math.js";

const builds=process.argv.slice(2).map(dir=>resolve(dir));
assert.equal(builds.length,2,"Supply the two built clients");
const html=builds.map(dir=>readFileSync(resolve(dir,"index.html"),"utf8"));
const entries=html.map(text=>text.match(/assets\/index-[\w-]+\.js/)[0]);
assert.notEqual(entries[0],entries[1],"Expected two releases");
const types={".html":"text/html; charset=utf-8",".json":"application/json",".js":"text/javascript",".css":"text/css",".svg":"image/svg+xml",".webp":"image/webp",".png":"image/png",".woff2":"font/woff2"};
let current=0;
const server=createServer((req,res)=>{
    const dir=builds[current],path=req.url.split("?")[0];
    const file=resolve(dir,path.slice("/NutriX/".length)||"index.html");
    const type=types[extname(file)];
    if(!path.startsWith("/NutriX/")||!file.startsWith(dir+sep)||!type||!statSync(file,{throwIfNoEntry:false})?.isFile()){
        res.writeHead(404);res.end();return;
    }
    res.writeHead(200,{"Content-Type":type,"Cache-Control":"no-store"});res.end(readFileSync(file));
});
await new Promise(ok=>server.listen(0,"127.0.0.1",ok));
const browser=await launchBrowser();
try{
    const context=await browser.newContext({viewport:{width:360,height:720},isMobile:true,hasTouch:true});
    const p=await context.newPage();
    p.setDefaultTimeout(12000);
    await context.route(/^https:/,route=>route.abort());
    const errors=[];
    p.on("pageerror",e=>errors.push(e.message));
    p.on("response",response=>{
        if(response.status()>=400&&/\.(js|css)$/.test(response.url()))console.warn(response.status(),new URL(response.url()).pathname);
    });
    await p.goto("http://127.0.0.1:"+server.address().port+"/NutriX/");
    const ready=async()=>{
        await p.locator("#welcome-view").waitFor();
        await p.waitForFunction(()=>navigator.serviceWorker.controller);
        assert.ok((await p.locator('script[src*="assets/index-"]').first().getAttribute("src")).endsWith(entries[current]));
    };
    await ready();
    const account=await browser.newContext({viewport:{width:360,height:720},isMobile:true,hasTouch:true});
    await account.route(/^https:/,route=>route.abort());
    const profile=await account.newPage();
    profile.setDefaultTimeout(11000);
    profile.on("pageerror",e=>errors.push(e.message));
    const today=getTodayStr(),week=getWeekStartDateStr();
    const user={name:"Pilot",gender:"female",age:30,height:170,weight:65,goal:"maintain",activityScore:4,mealsCount:4};
    const fixture={user,weekStartDate:week,targets:calculateTargets(user),waterLog:{[today]:0.25},
        weekPlan:Array.from({length:7},(_,dayIndex)=>({dayIndex,meals:[]})),
        customGroceries:[{name:"Гречка",weight:321}],mascot:{seenTours:{},muted:true}};
    await profile.goto(p.url());
    await profile.locator("#welcome-view").waitFor();
    await profile.waitForFunction(()=>navigator.serviceWorker.controller);
    await profile.evaluate(value=>localStorage.setItem("nutrix_v8_state:web",JSON.stringify(value)),fixture);
    const verifyAccount=async()=>{
        await profile.reload();
        await profile.locator("#bottom-nav").waitFor();
        assert.ok((await profile.locator('script[src*="assets/index-"]').first().getAttribute("src")).endsWith(entries[current]));
        await profile.evaluate(()=>window.openWeekSheet("prices"));
        await profile.locator("#nx-meal-editor summary").filter({hasText:/Гречка.*321 г/}).waitFor();
        const stored=await profile.evaluate(()=>JSON.parse(localStorage.getItem("nutrix_v8_state:web")));
        assert.equal(stored.waterLog[today],0.25);
        assert.equal(stored.user.name,"Pilot");
    };
    await verifyAccount();
    const update=async index=>{
        current=index;
        await p.evaluate(async()=>{
            const reg=await navigator.serviceWorker.ready;
            const changed=new Promise(resolve=>navigator.serviceWorker.addEventListener("controllerchange",resolve,{once:true}));
            await reg.update();
            await Promise.race([changed,new Promise((_,reject)=>setTimeout(()=>reject(Error("No new service worker")),15000))]);
        });
    };
    const example=async()=>{
        await p.locator("#welcome-view .nx-week-link").click();
        const dialog=p.locator("#nx-meal-editor");
        await dialog.getByRole("button",{name:"Заменить обед"}).waitFor({timeout:4000});
        await dialog.getByRole("button",{name:"Закрыть"}).click();
        await dialog.waitFor({state:"detached"});
    };
    const offline=async()=>{
        await context.setOffline(true);
        await p.reload();await ready();await example();
        await context.setOffline(false);
    };
    await update(1);
    // Initial tab still refers to the previous hashed files, no longer on the server.
    await example();
    await verifyAccount();
    await p.reload();await ready();await offline();
    await p.evaluate(()=>window.openWeekSheet("reminders"));
    await p.getByRole("button",{name:"Сохранить напоминания"}).waitFor();
    assert.equal(await p.locator("#nx-meal-editor input:checked").count(),0);
    await p.locator("#nx-meal-editor").getByRole("button",{name:"Закрыть"}).click();
    await update(0);
    await verifyAccount();await account.close();
    await p.reload();await ready();await offline();
    assert.deepEqual(errors,[]);
    console.log("Open tab, offline start and rollback passed. Profile, water and 321 g grocery retained.");
}finally{await browser.close();server.close();}
