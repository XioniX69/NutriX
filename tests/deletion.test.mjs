import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handleTestDeletion } from "../worker/deletion.js";

test("test account deletion requires a request and verifies related data in SQLite", async t => {
    const db = new DatabaseSync(":memory:");
    t.after(() => db.close());
    db.exec("PRAGMA foreign_keys = ON");
    for (const file of ["schema.sql", "migrations/003_deletion.sql", "migrations/004_family_access.sql"]) {
        db.exec(readFileSync(new URL(`../worker/${file}`, import.meta.url), "utf8"));
    }
    db.exec(`
        CREATE TABLE test_pro_grants (tg_id INTEGER PRIMARY KEY);
        INSERT INTO test_pro_grants VALUES (81), (82);
        INSERT INTO payment_transactions (id,tg_id,provider,created_at) VALUES ('fixture',81,'test',1);
        INSERT INTO user_privacy_settings (tg_id,internal_uuid,updated_at) VALUES (81,'synthetic',1);
        INSERT INTO user_consents (user_id,consent_type,accepted_at,telegram_init_data_hash) VALUES ('synthetic','offer','fixture','fixture');
        INSERT INTO support_tickets (id,code,user_tg_id,created_at,updated_at) VALUES (1,'fixture',81,1,1);
        INSERT INTO support_ticket_messages (ticket_id,sender_role,text,created_at) VALUES (1,'user','fixture',1);
        INSERT INTO families (id,name,invite_code,owner_tg_id,created_at) VALUES ('f','Fixture','f',81,1), ('g','Solo','g',81,1);
        INSERT INTO family_members (family_id,tg_id,first_name,role,joined_at,updated_at)
        VALUES ('f',81,'Fixture','owner',1,1), ('f',82,'Other','member',2,1), ('g',81,'Fixture','owner',1,1);
        INSERT INTO family_eating_out VALUES ('g','date','dinner',81,1);
        INSERT INTO family_invites VALUES ('f','test-invite','member',999);
        INSERT INTO family_check_requests VALUES ('f',81,'first','check'),('f',82,'second','check');
        INSERT INTO family_guest_portions VALUES ('g','2026-12-28','dinner','rice',100,'[]');
        INSERT INTO family_check_versions VALUES ('f','rice',4),('g','oats',2);
        INSERT INTO family_dinner_votes (id,family_id,day_index,candidates_json,votes_json,created_by,created_at,updated_at)
        VALUES ('v','f',0,'[]','{"81":{},"82":{}}',82,1,1);
    `);
    const env = {
        NUTRIX_STAGE: "test",
        TESTER_IDS: "81, 82",
        DB: {
            prepare: sql => ({
                bind: id => {
                    const statement = db.prepare(sql.replaceAll("?1", "$id"));
                    return { first: () => statement.get({ id }), run: () => statement.run({ id }), sql, statement, id };
                }
            }),
            batch(commands) {
                db.exec("BEGIN");
                try {
                    const results = commands.map(({ sql, statement, id }) => sql.startsWith("SELECT")
                        ? { results: statement.all({ id }) }
                        : statement.run({ id }));
                    db.exec("COMMIT");
                    return results;
                } catch (error) {
                    db.exec("ROLLBACK");
                    throw error;
                }
            }
        }
    };
    const call = (method, suffix = "", stage = "test", id = 81) =>
        handleTestDeletion("/account/delete" + suffix, method, { ...env, NUTRIX_STAGE: stage }, id, (body, status = 200) => Response.json(body, { status }));
    assert.equal((await call("POST", "", "production")).status, 503);
    assert.equal((await call("POST", "", "test", "81")).status, 401);
    assert.equal((await call("POST", "", "test", 83)).status, 403);
    assert.equal((await call("POST")).status, 409);
    assert.equal((await (await call("GET")).json()).status, "ready");
    await call("POST", "/request");
    assert.equal((await (await call("GET")).json()).status, "requested");
    assert.equal((await call("POST", "", "test", 82)).status, 409);
    assert.deepEqual(await (await call("POST")).json(), { status: "empty", remaining: 0 });
    assert.deepEqual(await (await call("GET")).json(), { status: "empty", remaining: 0 });
    for (const table of ["support_ticket_messages", "support_tickets", "user_consents", "user_privacy_settings", "test_deletion_requests", "payment_transactions", "family_eating_out"]) {
        assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, 0, table);
    }
    assert.equal(db.prepare("SELECT owner_tg_id FROM families").get().owner_tg_id, 82);
    assert.equal(db.prepare("SELECT count(*) n FROM family_invites").get().n,0);
    assert.deepEqual(db.prepare("SELECT tg_id FROM family_check_requests").all().map(row=>row.tg_id),[82]);
    assert.equal(db.prepare("SELECT count(*) n FROM family_guest_portions").get().n,0);
    assert.deepEqual(db.prepare("SELECT version FROM family_check_versions").all().map(row=>row.version),[4]);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(),[]);
    assert.equal(db.prepare("SELECT role FROM family_members").get().role, "owner");
    assert.equal(db.prepare("SELECT votes_json FROM family_dinner_votes").get().votes_json, '{"82":{}}');
    assert.equal(db.prepare("SELECT tg_id FROM test_pro_grants").get().tg_id, 82);
    assert.equal((await call("POST")).status, 200);
});

test("client verifies removal of scoped local and Telegram CloudStorage data", async t => {
    t.after(() => { delete globalThis.window; delete globalThis.localStorage; });
    globalThis.window = { Telegram: { WebApp: {
        initData: "synthetic", initDataUnsafe: { user: { id: 81 } }
    } } };
    const values = { "nutrix_v8_state:tg:81": "fixture", "nutrix_v8_state:tg:82": "other" };
    Object.defineProperty(values, "removeItem", { value: key => delete values[key] });
    Object.defineProperty(globalThis, "localStorage", { value: values, configurable: true });
    const cloudKeys = new Set(["nx_p", "nx_commit_v2_fixture", "nx_part_v2_fixture_0", "other"]);
    const cloud = {
        getKeys: callback => callback(null, [...cloudKeys]),
        removeItems: (_keys, callback) => callback(null, true)
    };
    const { eraseTestClientData } = await import("../src/accountDeletion.js");
    await assert.rejects(eraseTestClientData(cloud), /CloudStorage data remains/);
    assert.equal(values["nutrix_v8_state:tg:81"], "fixture");
    cloud.removeItems = (keys, callback) => {
        keys.forEach(key => cloudKeys.delete(key));
        callback(null, true);
    };
    await eraseTestClientData(cloud);
    assert.deepEqual(Object.keys(values), ["nutrix_v8_state:tg:82"]);
    assert.deepEqual([...cloudKeys], ["other"]);
});
