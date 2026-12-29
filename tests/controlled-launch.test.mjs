import {test} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync,backup} from "node:sqlite";
import {readFileSync,mkdtempDisposableSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fixtureDb,signedFixture} from "./fixture-db.mjs";
import worker from "../worker/worker.js";

const sql=file=>readFileSync(new URL("../worker/"+file,import.meta.url),"utf8");

test("004 on a populated copy preserves a household and its shopping list, and the previous snapshot can be restored",async t=>{
    const temp=mkdtempDisposableSync(join(tmpdir(),"nutrix-004-"));
    t.after(()=>temp.remove());
    const original=new DatabaseSync(":memory:");
    original.exec(sql("schema.sql"));
    original.exec(sql("migrations/001_pro_access.sql"));
    original.exec(`
      INSERT INTO families(id,name,invite_code,owner_tg_id,created_at) VALUES('sample','Дом','OLD-INVITE',11,1);
      INSERT INTO family_members(family_id,tg_id,first_name,role,joined_at,updated_at) VALUES('sample',11,'A','owner',1,1);
      INSERT INTO family_shared_meals(family_id,day_index,slot_key,recipe_id,dish_title,updated_by,updated_at)
        VALUES('sample',0,'dinner','rice','Рис',11,1);
      INSERT INTO family_grocery_checks(family_id,item_key,actor_tg_id,checked,updated_at) VALUES('sample','rice',11,1,1);`);
    const rows=db=>["families","family_members","family_grocery_checks","family_shared_meals"]
        .map(table=>db.prepare("SELECT * FROM "+table).all());
    const expected=rows(original);
    const copy=join(temp.path,"copy.sqlite"),snapshot=join(temp.path,"before.sqlite");
    await backup(original,copy);
    original.close();
    const working=new DatabaseSync(copy);
    try {
        await backup(working,snapshot);
        const migration=sql("migrations/004_family_access.sql");
        working.exec(migration);
        working.exec(migration);
        assert.deepEqual(rows(working),expected);
        working.exec("INSERT INTO family_check_versions VALUES('sample','rice',1)");
        working.exec("INSERT INTO family_guest_portions VALUES('sample','2026-12-28','dinner','rice',230,'[]')");
        working.exec("UPDATE family_shared_meals SET recipe_id='beans' WHERE family_id='sample'");
        assert.equal(working.prepare("SELECT count(*) AS n FROM family_guest_portions").get().n,0);
        assert.deepEqual(working.prepare("PRAGMA foreign_key_check").all(),[]);
    } finally {working.close();}
    const rescue=new DatabaseSync(snapshot,{readOnly:true});
    try {await backup(rescue,copy);} finally {rescue.close();}
    const restored=new DatabaseSync(copy,{readOnly:true});
    try {
        assert.deepEqual(rows(restored),expected);
        assert.equal(restored.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
        assert.equal(restored.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='family_check_versions'").get().n,0);
    } finally {restored.close();}
});

test("anonymous users cannot access household or support, consent 1.2 does not opt into marketing",async t=>{
    const {db,env}=fixtureDb();
    t.after(()=>db.close());
    t.mock.method(globalThis,"fetch",()=>{throw Error("unexpected network request")});
    const call=(path,init)=>worker.fetch(new Request("https://fixture.invalid"+path,init),env,{waitUntil(){}});
    assert.equal((await call("/family/me")).status,401);
    assert.equal((await call("/support/ticket",{method:"POST",body:"{}"})).status,401);
    assert.equal(db.prepare("SELECT count(*) AS n FROM support_tickets").get().n,0);
    const result=await call("/legal/consent",{method:"POST",
        headers:{"X-Telegram-Init-Data":signedFixture(81012),"Content-Type":"application/json"},
        body:JSON.stringify({document_version:"1.2",consents:["offer","pd_processing"],marketing_consent:false})});
    assert.equal(result.status,200);
    const records=db.prepare(`SELECT consent_type FROM user_consents JOIN user_privacy_settings
        ON user_id=internal_uuid WHERE document_version='1.2' AND tg_id=81012 ORDER BY consent_type`).all();
    assert.deepEqual(records.map(row=>row.consent_type),["offer","pd_processing"]);
    assert.equal(db.prepare("SELECT marketing_consent FROM user_privacy_settings WHERE tg_id=81012").get().marketing_consent,0);
});
