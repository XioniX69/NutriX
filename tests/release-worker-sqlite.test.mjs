import test from "node:test";
import assert from "node:assert/strict";
import { fixtureDb, signedFixture } from "./fixture-db.mjs";
import worker from "../worker/worker.js";

function fixture(t) {
    const { db, env } = fixtureDb();
    t.after(() => db.close());
    const messages = [];
    t.mock.method(globalThis, "fetch", async (url, { body }) => {
        assert.equal(new URL(url).origin, "https://api.telegram.org");
        messages.push(JSON.parse(body));
        return Response.json({ ok: true, result: { message_id: messages.length } });
    });
    function req(id, path, body) {
        return worker.fetch(new Request("https://fixture.invalid" + path, {
            method: body === undefined ? "GET" : "POST",
            headers: { "X-Telegram-Init-Data": signedFixture(id) },
            ...(body === undefined ? {} : { body: JSON.stringify(body) })
        }), env);
    }
    return { db, env, messages, req };
}
async function success(response) {
    assert.equal(response.status, 200, response.status === 200 ? "" : await response.clone().text());
    return response.json();
}

test("SQLite schema through Worker: consent, UTC reminder settings, blocked checkout and account deletion", async t => {
    const { req, db } = fixture(t);
    const receipt = await success(await req(81010, "/legal/consent", { document_version: "1.1", consents: ["offer", "pd_processing"], marketing_consent: false }));
    assert.equal(receipt.logged, 2);
    assert.equal(db.prepare("SELECT count(*) AS n FROM user_consents WHERE document_version = '1.1'").get().n, 2);
    await success(await req(81010, "/user/push-prefs", { tzOffsetMin: 0, morningEnabled: false, eveningEnabled: true, sundayEnabled: false }));
    const { prefs } = await success(await req(81010, "/user/push-prefs"));
    assert.deepEqual(prefs, { tzOffsetMin: 0, morningEnabled: false, eveningEnabled: true, sundayEnabled: false });
    assert.equal((await req(81010, "/pro/checkout/stars", {})).status, 503);
    assert.equal((await req(81010, "/pro/checkout/platega", {})).status, 503);
    assert.equal((await req(81010, "/pro/cancel-renew", {})).status, 503);
    assert.equal((await req(81010, "/account/delete", {})).status, 503);
    assert.equal(db.prepare("SELECT count(*) AS n FROM payment_transactions").get().n, 0);
});

test("scheduled Worker does not let inactive timezone rows displace due notifications", async t => {
    const { db, env, messages } = fixture(t);
    const starting = Date.parse("2026-12-20T08:05:00Z");
    const insert = db.prepare("INSERT INTO user_push_prefs (tg_id, first_name, tz_offset_min, morning_enabled, evening_enabled, sunday_enabled, updated_at) VALUES (?, 'Fixture', ?, 1, 0, 0, ?)");
    for (let id = 1; id <= 510; id++) insert.run(id, -300, starting);
    insert.run(9001, 0, starting);
    let pending;
    await worker.scheduled({ scheduledTime: starting }, env, { waitUntil(task) { pending = task; } });
    await pending;
    assert.deepEqual(messages.map(m => m.chat_id), [9001]);
    assert.equal(db.prepare("SELECT last_morning_date FROM user_push_prefs WHERE tg_id = 9001").get().last_morning_date, "2026-12-20");
    await worker.scheduled({ scheduledTime: starting + 3600000 }, env, { waitUntil(task) { pending = task; } });
    await pending;
    assert.equal(messages.length, 1);
});

test("support allocates next number after collision and stores the message in actual SQLite", async t => {
    const { db, req, messages } = fixture(t);
    db.prepare("INSERT INTO support_tickets (code, user_tg_id, created_at, updated_at) VALUES ('NX-0000001234', 81100, 0, 0)").run();
    const numbers = [1234, 1235];
    t.mock.method(globalThis.crypto, "getRandomValues", array => { array[0] = numbers.shift(); return array; });
    const result = await success(await req(81101, "/support/ticket", { topic: "Fixture", message: "Synthetic support question" }));
    assert.equal(result.code, "NX-0000001235");
    assert.equal(db.prepare("SELECT text FROM support_ticket_messages").get().text, "Synthetic support question");
    assert.equal(db.prepare("SELECT admin_msg_id FROM support_tickets WHERE code = ?").get(result.code).admin_msg_id, 1);
    assert.equal(messages.length, 1);
});

test("actual schema family: invite, grocery retry idempotence, ownership transfer, last member leaves", async t => {
    const { req, db } = fixture(t);
    const { family } = await success(await req(81200, "/family/create", { name: "Fixture" }));
    assert.equal(family.members.length, 1);
    const { family: invited } = await success(await req(81200, "/family/invite", { role: "member" }));
    const joined = await success(await req(81201, "/family/join", { inviteCode: invited.invites[0].inviteCode }));
    assert.equal(joined.family.members.length, 2);
    const payload = { addUrgent: true, name: "Rice", expectedFamilyId: family.id, requestId: "c6fda649-3929-4d14-85f1-1d53abb951e8" };
    for (let i = 0; i < 2; i++) assert.equal((await success(await req(81201, "/family/grocery/sync", payload))).family.urgentItems.length, 1);
    const vote = (await success(await req(81200, "/family/vote/start", { dayIndex: 0, slotKey: "dinner", candidates: [
        { recipe_id: "meal-a", title_ru: "Fixture A" }, { recipe_id: "meal-b", title_ru: "Fixture B" }
    ] }))).family.activeVote;
    const choose = recipeId => req(81200, "/family/vote/apply", { voteId: vote.id, recipeId });
    assert.equal((await choose("meal-a")).status,409);
    assert.equal((await req(81200,"/family/vote/start",{dayIndex:0,candidates:[{recipe_id:"same"},{recipe_id:"same"}]})).status,400);
    for (const id of [81200, 81201]) {
        await success(await req(id, "/family/vote/cast", { voteId: vote.id, recipeId: "meal-b", score: 2 }));
    }
    const readVote = (await success(await req(81200, "/family/me"))).family.activeVote;
    assert.deepEqual(readVote.votes, { 81200: { "meal-b": 2 }, 81201: { "meal-b": 2 } });
    assert.equal((await choose("meal-a")).status,409);
    await success(await req(81200, "/family/vote/apply", { voteId: vote.id, recipeId: "meal-b" }));
    assert.equal(db.prepare("SELECT recipe_id FROM family_shared_meals WHERE day_index = 0 AND slot_key = 'dinner'").get().recipe_id, "meal-b");
    assert.equal((await req(81200, "/family/vote/apply", { voteId: vote.id, recipeId: "meal-a" })).status, 409);
    await success(await req(81200, "/family/leave", {}));
    assert.equal((await success(await req(81201, "/family/me"))).family.ownerTgId, 81201);
    await success(await req(81201, "/family/leave", {}));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM families").get().n, 0);
});

test("family access, versioned checks and dated portions", async t => {
    const { req, db, messages } = fixture(t);
    const post = async (id, name, body = {}) => (await success(await req(id, "/family/" + name, body))).family;
    const owner = 83001, buyer = 83002, member = 83003;
    const { id } = await post(owner, "create");
    const invite = async role => (await post(owner, "invite", { role })).invites.find(i => i.role === role).inviteCode;
    const inviteCode = await invite("shopper_only");
    const limited = await post(buyer, "join", { inviteCode, role: "owner" });
    assert.equal(limited.myRole, "shopper_only");
    assert.equal(limited.members, undefined);
    assert.equal(limited.invites, undefined);
    assert.equal((await req(member, "/family/join", { inviteCode })).status, 404);
    for (const route of ["settings", "sync-profile", "invite", "vote/start", "guest-portions", "shared-meals"]) {
        assert.equal((await req(buyer, "/family/" + route, { myRole: "member" })).status, 403);
    }
    const token = await invite("member");
    await post(owner, "revoke-invite", { inviteCode: token });
    assert.equal((await req(member, "/family/join", { inviteCode: token })).status, 404);
    const participant = await post(member, "join", { inviteCode: await invite("member") });
    assert.equal(participant.invites,undefined);
    for (const person of participant.members) {
        assert.equal(person.portionWeight>0,person.role!=="shopper_only");
        for (const field of ["username","dailyKcal","preferencesText","groceryContrib","mealsCount"]) assert.equal(person[field],undefined);
    }
    const check = { expectedFamilyId: id, toggleCheck: true, checked: true, itemKey: "nx2|2026-12-28|abc123|rice|500", expectedVersion: 0, requestId: crypto.randomUUID() };
    const sync = "grocery/sync";
    for (let i = 0; i < 2; i++) assert.equal((await post(buyer, sync, check)).groceryVersions["nx2|2026-12-28|abc123|rice|"], 1);
    assert.equal((await req(member, "/family/" + sync, { ...check, itemKey: "nx2|2026-12-28|abc123|rice|700", requestId: crypto.randomUUID() })).status, 409);
    const dateStr = new Date().toISOString().slice(0, 10);
    const portion = { dateStr, slotKey: "dinner", grams: 300, recipeId: "rice", items: [{ n: "Rice", d: "Rice", g: 100, w: 0, u: 0 }] };
    const dayIndex = (new Date(dateStr).getUTCDay() + 6) % 7;
    assert.equal((await req(member, "/family/guest-portions", portion)).status, 409);
    await post(owner, "shared-meals", { dayIndex, slotKey: "dinner", recipeId: "rice", dishTitle: "Rice" });
    await post(member, "sync-profile", { groceryContrib: [{ ...portion.items[0], w: new Date(Date.parse(dateStr) - dayIndex * 86400000).toISOString().slice(0, 10) }] });
    assert.equal((await post(member, "guest-portions", portion)).guestPortions[dateStr].dinner, 300);
    const list = (await success(await req(buyer, "/family/me"))).family;
    assert.equal(list.groceryChecks[check.itemKey].actorName, undefined);
    for (const route of ["sync-profile", "notify/dinner-ready", "notify/achievement", "vote/start"]) {
        assert.equal((await req(buyer, "/family/" + route, {})).status, 403);
    }
    const before = messages.length;
    await post(owner, "notify/dinner-ready", { portions: [{ tgId: buyer, grams: 100 }] });
    assert.equal(messages.length, before);
    assert.equal(list.groceryContrib[0].g, 200);
    assert.equal(list.groceryContrib.length, 1);
    assert.equal(list.groceryChecks[check.itemKey].actorTgId, undefined);
    const changed = await post(member, sync, { ...check, itemKey: "nx2|2026-12-28|abc123|rice|700", expectedVersion: 1, requestId: crypto.randomUUID() });
    assert.equal(changed.groceryChecks[check.itemKey], undefined);
    assert.equal(changed.groceryVersions["nx2|2026-12-28|abc123|rice|"], 2);
    const retried = await post(buyer, sync, check);
    assert.equal(retried.groceryChecks[check.itemKey], undefined);
    assert.equal(retried.groceryVersions["nx2|2026-12-28|abc123|rice|"], 2);
    const unchecked = await post(member, sync, { ...check, checked: false, expectedVersion: 2, requestId: crypto.randomUUID() });
    assert.equal(unchecked.groceryChecks["nx2|2026-12-28|abc123|rice|700"].checked, true);
    assert.equal((await req(owner, "/family/" + sync, { ...check, expectedVersion: undefined })).status, 400);
    const added = await post(owner, sync, { addUrgent: true, name: "Rice", requestId: crypto.randomUUID() });
    const urgent = { toggleUrgentId: added.urgentItems[0].id, expectedFamilyId: id, checked: true, expectedVersion: 0, requestId: crypto.randomUUID() };
    const publicId=(await success(await req(buyer,"/family/me"))).family.urgentItems[0].id;
    assert.ok(!publicId.includes(":"+owner+":"));
    const bought=await post(buyer,sync,{...urgent,toggleUrgentId:publicId});
    assert.equal(bought.urgentItems[0].version,1);
    assert.ok(!JSON.stringify(bought).includes(":"+owner+":"));
    assert.equal((await req(owner, "/family/" + sync, { ...urgent, requestId: crypto.randomUUID() })).status, 409);
    assert.equal((await req(buyer, "/family/" + sync, { ...check, clearChecks: true })).status, 403);
    const expired = await invite("member");
    db.prepare("UPDATE family_invites SET expires_at=1 WHERE code=?").run(expired);
    assert.equal((await req(83004, "/family/join", { inviteCode: expired })).status, 404);
    const replaced = await post(member, "shared-meals", { dayIndex, slotKey: "dinner", recipeId: "peas", dishTitle: "Peas" });
    assert.deepEqual(replaced.guestGroceries, []);
    assert.equal((await req(member, "/family/guest-portions", portion)).status, 409);
    assert.equal((await req(member, "/family/guest-portions", { ...portion, grams: 0 })).status, 409);
    await post(owner, "remove-member", { targetTgId: buyer });
    assert.equal((await success(await req(buyer, "/family/me"))).family, null);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM family_members").get().n, 2);
});
