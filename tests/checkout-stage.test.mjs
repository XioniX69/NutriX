import assert from "node:assert/strict";
import test from "node:test";
import { fixtureDb, signedFixture } from "./fixture-db.mjs";
import stage from "../worker/test-stage.js";
import { createPlategaRequest } from "../worker/platega.js";

test("Platega /transaction/process sends stable numeric Telegram identity in metadata, secrets only in headers", async () => {
    const env = { PLATEGA_MERCHANT_ID:"fixture-merchant", PLATEGA_SECRET:"fixture-key" };
    const order = { tgId:980000001, amountRub:150, returnUrl:"https://fixture.invalid/", txId:"one" };
    for (const txId of ["one","two"]) {
        const req = createPlategaRequest(env,{...order,txId});
        assert.equal(new URL(req.url).pathname,"/transaction/process");
        assert.equal(req.method,"POST");
        assert.equal(req.headers.get("X-Secret"),env.PLATEGA_SECRET);
        assert.equal(req.headers.get("X-MerchantId"),env.PLATEGA_MERCHANT_ID);
        const body = await req.json();
        assert.deepEqual(body.metadata,{user_email:"980000001@telegram.org"});
        assert.equal(body.payload,txId);
        assert.equal(body.paymentDetails.amount,150);
        assert.doesNotMatch(JSON.stringify(body), /fixture-key|fixture-merchant/);
    }
    for(const tgId of ["@user","",0,1.1,-1,null]) assert.throws(()=>createPlategaRequest(env,{...order,tgId}));
});

test("test network only: cancel, payer and amount rejection, confirmed grant, replay, failed and successful refunds",async t=>{
    const {db,env} = fixtureDb();
    t.after(()=>db.close());
    Object.assign(env,{ QA_ACCESS:"qa", NUTRIX_STAGE:"test", TESTER_IDS:"101,102", TEST_BOT_TOKEN:env.BOT_TOKEN, TEST_WEBHOOK_SECRET:"secret" });
    const calls = [];
    let failRefund = false;
    t.mock.method(globalThis,"fetch",async(url,opts)=>{
        assert.match(url,/^https:\/\/api\.telegram\.org\/botlocal-fixture-only\/test\//);
        const method = url.split("/").at(-1);
        calls.push([method,JSON.parse(opts.body)]);
        return Response.json({ok:!(failRefund && method==="refundStarPayment"), result:method==="createInvoiceLink"?"https://t.me/$fixture":true});
    });
    const call = (path,body,id=101) => stage.fetch(new Request("https://fixture.invalid/api/"+path,{
        headers:{"X-QA-Access":"qa","X-Telegram-Init-Data":signedFixture(id),"X-Telegram-Bot-Api-Secret-Token":"secret"},
        ...(body && {method:"POST",body:JSON.stringify(body)})
    }),env);
    const status = async () => (await call("pro/status")).json();
    const checkout = async plan => (await call("pro/checkout/stars",{plan})).json();
    assert.equal((await call("pro/status",null,103)).status,403);
    const first = await checkout("monthly");
    assert.equal(calls.at(-1)[1].prices[0].amount,100);
    assert.equal((await call("pro/checkout/stars",{plan:"monthly"})).status,409);
    assert.equal((await (await call("pro/test/cancel",{txId:first.txId})).json()).cancelled,true);
    assert.equal((await status()).isPro,false);
    const {txId}=await checkout("yearly");
    const p={currency:"XTR",total_amount:790,invoice_payload:txId};
    const pre = async (user,total_amount) => (await (await call("bot/webhook",{pre_checkout_query:{...p,id:"query",from:{id:user},total_amount}})).json()).ok;
    assert.equal(await pre(102,790),false);
    assert.equal(await pre(101,1),false);
    assert.equal(await pre(101,790),true);
    assert.equal((await status()).isPro,false);
    const payment = {message:{from:{id:101},successful_payment:{...p,telegram_payment_charge_id:"fixture-charge"}}};
    assert.equal((await call("bot/webhook",payment)).status,200);
    const grant = await status();
    assert.ok(grant.isPro);
    assert.equal(grant.daysLeft,365);
    await call("bot/webhook",payment);
    assert.equal((await status()).proUntil,grant.proUntil);
    failRefund=true;
    assert.equal((await call("pro/test/refund",{})).status,502);
    assert.equal((await status()).isPro,true);
    failRefund=false;
    assert.equal((await call("pro/test/refund",{})).status,200);
    assert.deepEqual(calls.at(-1),["refundStarPayment",{user_id:101,telegram_payment_charge_id:"fixture-charge"}]);
    await call("bot/webhook",payment);
    assert.equal((await status()).isPro,false);
});
