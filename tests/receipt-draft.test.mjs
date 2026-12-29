import test from "node:test";
import assert from "node:assert/strict";
import {parseReceipt,verifiedPrices} from "../src/receiptDraft.js";
const lines=[{id:"r",name:"Рис"},{id:"p",name:"Паста"}];
test("receipt needs review, supports decimal kg, counts and unresolved names",()=>{
    const draft=parseReceipt("РИС 500 г 2 × 90,10 = 180,20 ₽\nПаста 0,4 кг 110,50\nРисовые хлопья 350 г 90\nИтого 380,70",lines);
    assert.deepEqual(draft.map(r=>[r.id,r.grams,r.count,r.price,r.total]),[
        ["r",500,2,90.1,180.2],["p",400,1,110.5,110.5],["",350,1,90,90]]);
    assert.equal(verifiedPrices(draft,lines).length,2);
    assert.equal(parseReceipt("Рис 100 г 30",[...lines,...lines])[0].id,"");
    assert.equal(parseReceipt("Рис 100 г 1.999",lines)[0].id,"");
});
test("a mismatch blocks the entire import until corrected, duplicate products need a choice",()=>{
    const rows=parseReceipt("Рис 500 г 2 x 99 = 180\nПаста 400 г 50",lines);
    assert.throws(()=>verifiedPrices(rows,lines));
    rows[0].price=90;
    assert.equal(verifiedPrices(rows,lines).length,2);
    assert.throws(()=>verifiedPrices([...rows,rows[0]],lines));
    assert.throws(()=>verifiedPrices(rows,[]));
    assert.throws(()=>verifiedPrices([{...rows[0],price:90.009}],lines));
    assert.throws(()=>verifiedPrices([],lines));
});
