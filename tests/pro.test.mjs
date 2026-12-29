import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
if (!globalThis.crypto) globalThis.crypto = crypto.webcrypto;
import worker, { handleAiPhoto, handleAiMenuPick } from "../worker/worker.js";

const BOT_TOKEN = "123456:TEST_BOT_TOKEN_FOR_PRO_SUITE";
const PLATEGA_MERCHANT_ID = "merchant-test-001";
const PLATEGA_SECRET = "platega_super_secret_key_64";

function makeSignedInitData(userObj, authDateSec = Math.floor(Date.now() / 1000)) {
    const params = new URLSearchParams();
    params.set("auth_date", String(authDateSec));
    params.set("query_id", "AAHdF6IQAAAAAN0XohDhrOrc");
    params.set("user", JSON.stringify(userObj));
    const entries = Array.from(params.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join("\n");
    const secretKey = crypto.createHmac("sha256", "WebAppData").update(BOT_TOKEN).digest();
    const hash = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
    params.set("hash", hash);
    return params.toString();
}

function makeStatefulMockDb(seed = {}) {
    const state = {
        families: seed.families || [{ id: "fam-1", name: "Семья", invite_code: "JOIN42", owner_tg_id: 1001 }],
        family_members: seed.family_members || [],
        family_shared_meals: seed.family_shared_meals || [],
        user_subscriptions: new Map(Object.entries(seed.user_subscriptions || {}).map(([k, v]) => [Number(k), v])),
        family_pro_discounts: new Map(Object.entries(seed.family_pro_discounts || {}).map(([k, v]) => [Number(k), v])),
        payment_transactions: new Map(Object.entries(seed.payment_transactions || {})),
        ai_photo_usage: seed.ai_photo_usage || [],
        user_consents: [],
        user_privacy_settings: new Map(),
        subscription_renew_settings: new Map(),
        pro_access_overrides: new Map()
    };

    const db = {
        _state: state,
        prepare(sql) {
            const s = sql.replace(/\s+/g, " ").trim();
            return {
                bind(...args) {
                    return {
                        async first() {
                            if (s.includes("FROM family_invites i JOIN families f")) {
                                return args[0]==="ABCDEF0123456789"?state.families[0]:null;
                            }
                            if (s.includes("JOIN families f") && s.includes("WHERE m.tg_id")) {
                                const m = state.family_members.find(x => Number(x.tg_id) === Number(args[0]));
                                if (!m) return null;
                                const f = state.families.find(x => x.id === m.family_id);
                                return f ? { ...f, my_role: m.role || "member", my_share_wins: 1 } : null;
                            }
                            if (s.includes("SELECT COUNT(*) AS c FROM family_members WHERE family_id")) {
                                return { c: state.family_members.filter(m => m.family_id === args[0]).length };
                            }
                            if (s.includes("SELECT COUNT(*) AS c FROM ai_photo_usage")) {
                                const [tgId, since] = args;
                                return { c: state.ai_photo_usage.filter(x => Number(x.tg_id) === Number(tgId) && x.created_at >= since).length };
                            }
                            if (s.includes("FROM pro_access_overrides WHERE tg_id")) return state.pro_access_overrides.get(Number(args[0])) || null;
                            if (s.includes("FROM user_subscriptions WHERE tg_id")) {
                                return state.user_subscriptions.get(Number(args[0])) || null;
                            }
                            if (s.includes("FROM family_pro_discounts WHERE tg_id")) {
                                return state.family_pro_discounts.get(Number(args[0])) || null;
                            }
                            if (s.includes("FROM family_shared_meals WHERE family_id")) {
                                return state.family_shared_meals.some(x => x.family_id === args[0]) ? { ok: 1 } : null;
                            }
                            if (s.includes("FROM family_grocery_checks") || s.includes("FROM family_grocery_urgent") || s.includes("FROM family_dinner_votes")) {
                                return null;
                            }
                            if (s.includes("FROM payment_transactions WHERE id = ?")) {
                                return state.payment_transactions.get(String(args[0])) || null;
                            }
                            if (s.includes("FROM payment_transactions WHERE external_id = ?")) {
                                return Array.from(state.payment_transactions.values()).find(t => t.external_id === String(args[0])) || null;
                            }
                            if (s.includes("SELECT first_name FROM family_members WHERE tg_id")) {
                                const m = state.family_members.find(x => Number(x.tg_id) === Number(args[0]));
                                return m ? { first_name: m.first_name } : null;
                            }
                            if (s.includes("FROM ai_daily_usage")) {
                                return { cnt: 0 };
                            }
                            if (s.includes("FROM user_privacy_settings WHERE tg_id")) {
                                return state.user_privacy_settings.get(Number(args[0])) || null;
                            }
                            if (s.includes("FROM subscription_renew_settings WHERE tg_id")) {
                                return state.subscription_renew_settings.get(Number(args[0])) || null;
                            }
                            return null;
                        },
                        async all() {
                            if (s.includes("SELECT tg_id, first_name, joined_at FROM family_members")) {
                                const [famId, buyerTgId, cutoff] = args;
                                const results = state.family_members.filter(m =>
                                    m.family_id === famId &&
                                    Number(m.tg_id) !== Number(buyerTgId) &&
                                    Number(m.joined_at) <= Number(cutoff)
                                );
                                return { results };
                            }
                            return { results: [] };
                        },
                        async run() {
                            if (s.startsWith("INSERT INTO pro_access_overrides")) {
                                const [tgId, enabled, updated_at, updated_by] = args;
                                state.pro_access_overrides.set(Number(tgId), { enabled, updated_at, updated_by });
                            } else if (s.startsWith("UPDATE payment_transactions SET status = 'confirmed'")) {
                                const [extId, confirmedAt, txId] = args;
                                const tx = state.payment_transactions.get(String(txId));
                                if (tx) {
                                    tx.status = "confirmed";
                                    tx.external_id = extId;
                                    tx.confirmed_at = confirmedAt;
                                }
                            } else if (s.startsWith("INSERT INTO user_subscriptions")) {
                                const [tgId, proUntil, source, lastTxId, updatedAt] = args;
                                state.user_subscriptions.set(Number(tgId), {
                                    tg_id: Number(tgId),
                                    plan: "pro",
                                    pro_until: Number(proUntil),
                                    source,
                                    last_tx_id: lastTxId,
                                    updated_at: updatedAt
                                });
                            } else if (s.startsWith("INSERT INTO family_pro_discounts")) {
                                const [tgId, famId, grantedBy, grantedByName, pct, expiresAt, , createdAt] = args;
                                const prev = state.family_pro_discounts.get(Number(tgId));
                                state.family_pro_discounts.set(Number(tgId), {
                                    tg_id: Number(tgId),
                                    family_id: famId,
                                    granted_by_tg_id: grantedBy,
                                    granted_by_name: grantedByName,
                                    discount_pct: pct,
                                    expires_at: expiresAt,
                                    used: 0,
                                    last_used_at: prev?.last_used_at || 0,
                                    created_at: createdAt
                                });
                            } else if (s.startsWith("UPDATE family_pro_discounts SET used = 1")) {
                                const [now, tgId] = args;
                                const d = state.family_pro_discounts.get(Number(tgId));
                                if (d) { d.used = 1; d.last_used_at = now; }
                            } else if (s.startsWith("INSERT INTO user_consents")) {
                                state.user_consents.push({ args });
                            } else if (s.startsWith("INSERT INTO user_privacy_settings")) {
                                const [tgId, internalUuid] = args;
                                if (!state.user_privacy_settings.has(Number(tgId))) {
                                    state.user_privacy_settings.set(Number(tgId), {
                                        tg_id: Number(tgId),
                                        internal_uuid: internalUuid,
                                        marketing_consent: 0,
                                        receipt_email: ""
                                    });
                                }
                            } else if (s.startsWith("INSERT INTO subscription_renew_settings")) {
                                const [tgId, autoRenew] = args;
                                state.subscription_renew_settings.set(Number(tgId), {
                                    tg_id: Number(tgId),
                                    auto_renew: Number(autoRenew)
                                });
                            } else if (s.startsWith("DELETE FROM user_subscriptions WHERE tg_id")) {
                                state.user_subscriptions.delete(Number(args[0]));
                            } else if (s.startsWith("DELETE FROM user_privacy_settings WHERE tg_id")) {
                                state.user_privacy_settings.delete(Number(args[0]));
                            } else if (s.startsWith("DELETE FROM family_members WHERE tg_id")) {
                                state.family_members = state.family_members.filter(m => Number(m.tg_id) !== Number(args[0]));
                            }
                            return { success: true };
                        }
                    };
                },
                async first() { return null; },
                async all() { return { results: [] }; },
                async run() { return { success: true }; }
            };
        }
    };
    return db;
}

function makeEnv(db, overrides = {}) {
    return {
        BOT_TOKEN,
        OPENROUTER_API_KEY: "test-openrouter-key",
        PLATEGA_MERCHANT_ID,
        PLATEGA_SECRET,
        DB: db,
        ...overrides
    };
}

test("1. Family member cap is 4: blocks 5th member with 409", async () => {
    const now = Date.now();
    const db = makeStatefulMockDb({
        family_members: [
            { family_id: "fam-1", tg_id: 1001, first_name: "A", role: "owner", joined_at: now - 100000 },
            { family_id: "fam-1", tg_id: 1002, first_name: "B", role: "member", joined_at: now - 90000 },
            { family_id: "fam-1", tg_id: 1003, first_name: "C", role: "member", joined_at: now - 80000 },
            { family_id: "fam-1", tg_id: 1004, first_name: "D", role: "member", joined_at: now - 70000 }
        ]
    });
    const env = makeEnv(db);
    const fifthInit = makeSignedInitData({ id: 1005, first_name: "Fifth" });
    const res = await worker.fetch(new Request("https://nutrix.workers.dev/family/join", {
        method: "POST",
        headers: {
            "Origin": "https://xionix69.github.io",
            "X-Telegram-Init-Data": fifthInit,
            "Content-Type": "application/json"
        },
        body: JSON.stringify({ inviteCode: "ABCDEF0123456789" })
    }), env);
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.ok(body.error.includes("4"));
});

test("2. Server-side PRO pricing: 150 RUB / 100 Stars base vs 90 RUB / 60 Stars with active 40% family discount", async () => {
    const now = Date.now();
    const db = makeStatefulMockDb({
        family_pro_discounts: {
            2002: {
                tg_id: 2002,
                family_id: "fam-1",
                granted_by_tg_id: 1001,
                granted_by_name: "Захар",
                discount_pct: 40,
                expires_at: now + 5 * 24 * 3600 * 1000,
                used: 0,
                last_used_at: 0
            }
        }
    });
    const env = makeEnv(db);

    const resBase = await worker.fetch(new Request("https://nutrix.workers.dev/pro/status", {
        method: "GET",
        headers: { "Origin": "https://xionix69.github.io", "X-Telegram-Init-Data": makeSignedInitData({ id: 2001, first_name: "Base" }) }
    }), env);
    assert.equal(resBase.status, 200);
    const baseData = await resBase.json();
    assert.equal(baseData.priceRub, 150);
    assert.equal(baseData.priceStars, 100);
    assert.equal(baseData.discount, null);

    const resDisc = await worker.fetch(new Request("https://nutrix.workers.dev/pro/status", {
        method: "GET",
        headers: { "Origin": "https://xionix69.github.io", "X-Telegram-Init-Data": makeSignedInitData({ id: 2002, first_name: "Disc" }) }
    }), env);
    assert.equal(resDisc.status, 200);
    const discData = await resDisc.json();
    assert.equal(discData.priceRub, 90);
    assert.equal(discData.priceStars, 60);
    assert.equal(discData.discount?.pct, 40);
});

test("3. Platega webhook: rejects invalid secret (403), activates PRO once, and is idempotent on replay", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({ ok: true }), { status: 200 });
    try {
        const db = makeStatefulMockDb({
            payment_transactions: {
                "tx-1": { id: "tx-1", tg_id: 3001, provider: "platega", external_id: "", amount_rub: 150, amount_stars: 0, discount_pct: 0, status: "pending" }
            }
        });
        const env = makeEnv(db);

        const badRes = await worker.fetch(new Request("https://nutrix.workers.dev/pro/webhook/platega", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-MerchantId": PLATEGA_MERCHANT_ID, "X-Secret": "wrong_secret" },
            body: JSON.stringify({ id: "ext-1", status: "CONFIRMED", amount: 150, payload: "tx-1" })
        }), env);
        assert.equal(badRes.status, 403);

        const okRes1 = await worker.fetch(new Request("https://nutrix.workers.dev/pro/webhook/platega", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-MerchantId": PLATEGA_MERCHANT_ID, "X-Secret": PLATEGA_SECRET },
            body: JSON.stringify({ id: "ext-1", status: "CONFIRMED", amount: 150, payload: "tx-1" })
        }), env);
        assert.equal(okRes1.status, 200);
        const sub1 = db._state.user_subscriptions.get(3001);
        assert.ok(sub1 && sub1.pro_until > Date.now());
        const firstUntil = sub1.pro_until;

        // Replay same CONFIRMED webhook: pro_until must NOT extend again
        const okRes2 = await worker.fetch(new Request("https://nutrix.workers.dev/pro/webhook/platega", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-MerchantId": PLATEGA_MERCHANT_ID, "X-Secret": PLATEGA_SECRET },
            body: JSON.stringify({ id: "ext-1", status: "CONFIRMED", amount: 150, payload: "tx-1" })
        }), env);
        assert.equal(okRes2.status, 200);
        assert.equal(db._state.user_subscriptions.get(3001).pro_until, firstUntil);
    } finally {
        globalThis.fetch = origFetch;
    }
});

test("4. Family 40% anti-abuse: requires >=1 shared action AND pre-purchase membership", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({ ok: true }), { status: 200 });
    try {
        const now = Date.now();
        // Case A: 0 shared actions -> 0 discounts
        const dbNoAction = makeStatefulMockDb({
            family_members: [
                { family_id: "fam-1", tg_id: 4001, first_name: "Buyer", role: "owner", joined_at: now - 3600_000 },
                { family_id: "fam-1", tg_id: 4002, first_name: "OldMember", role: "member", joined_at: now - 3600_000 }
            ],
            family_shared_meals: [],
            payment_transactions: {
                "tx-a": { id: "tx-a", tg_id: 4001, provider: "platega", external_id: "", amount_rub: 150, discount_pct: 0, status: "pending" }
            }
        });
        await worker.fetch(new Request("https://nutrix.workers.dev/pro/webhook/platega", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-MerchantId": PLATEGA_MERCHANT_ID, "X-Secret": PLATEGA_SECRET },
            body: JSON.stringify({ id: "ext-a", status: "CONFIRMED", amount: 150, payload: "tx-a" })
        }), makeEnv(dbNoAction));
        assert.equal(dbNoAction._state.family_pro_discounts.has(4002), false);

        // Case B: >=1 shared action -> discount ONLY for pre-purchase member (4002), NOT late joiner (4003)
        const dbWithAction = makeStatefulMockDb({
            family_members: [
                { family_id: "fam-1", tg_id: 4001, first_name: "Buyer", role: "owner", joined_at: now - 3600_000 },
                { family_id: "fam-1", tg_id: 4002, first_name: "OldMember", role: "member", joined_at: now - 60_000 },
                { family_id: "fam-1", tg_id: 4003, first_name: "LateJoiner", role: "member", joined_at: now + 60_000 }
            ],
            family_shared_meals: [{ family_id: "fam-1", id: "m1" }],
            payment_transactions: {
                "tx-b": { id: "tx-b", tg_id: 4001, provider: "platega", external_id: "", amount_rub: 150, discount_pct: 0, status: "pending" }
            }
        });
        await worker.fetch(new Request("https://nutrix.workers.dev/pro/webhook/platega", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-MerchantId": PLATEGA_MERCHANT_ID, "X-Secret": PLATEGA_SECRET },
            body: JSON.stringify({ id: "ext-b", status: "CONFIRMED", amount: 150, payload: "tx-b" })
        }), makeEnv(dbWithAction));
        assert.equal(dbWithAction._state.family_pro_discounts.get(4002)?.discount_pct, 40);
        assert.equal(dbWithAction._state.family_pro_discounts.has(4003), false);
    } finally {
        globalThis.fetch = origFetch;
    }
});

test("5. Free tier 3-photo/week limit returns 402 pro_required on 4th photo; PRO user bypasses", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ title: "Омлет", grams: 200, kcal: 310, protein: 22, fat: 20, carbs: 4, items: ["яйца"], confidence: "high" }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } });

    // Valid minimal JPEG magic bytes (FF D8 FF E0 ...)
    const validJpeg = "data:image/jpeg;base64," + Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01]), Buffer.alloc(64, 0x00), Buffer.from([0xFF, 0xD9])]).toString("base64");
    const now = Date.now();
    try {
        const db = makeStatefulMockDb({
            ai_photo_usage: [
                { tg_id: 5001, created_at: now - 1000 },
                { tg_id: 5001, created_at: now - 2000 },
                { tg_id: 5001, created_at: now - 3000 },
                { tg_id: 5002, created_at: now - 1000 },
                { tg_id: 5002, created_at: now - 2000 },
                { tg_id: 5002, created_at: now - 3000 }
            ],
            user_subscriptions: {
                5002: { tg_id: 5002, plan: "pro", pro_until: now + 10 * 24 * 3600 * 1000, source: "stars" }
            }
        });
        const env = makeEnv(db);

        const freeRes = await handleAiPhoto(new Request("https://nutrix.workers.dev/ai/photo", {
            method: "POST",
            headers: {
                "Origin": "https://xionix69.github.io",
                "X-Telegram-Init-Data": makeSignedInitData({ id: 5001, first_name: "FreeUser" }),
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ image_base64: validJpeg })
        }), env);
        assert.equal(freeRes.status, 402);
        const freeBody = await freeRes.json();
        assert.equal(freeBody.code, "pro_required");

        const proRes = await handleAiPhoto(new Request("https://nutrix.workers.dev/ai/photo", {
            method: "POST",
            headers: {
                "Origin": "https://xionix69.github.io",
                "X-Telegram-Init-Data": makeSignedInitData({ id: 5002, first_name: "ProUser" }),
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ image_base64: validJpeg })
        }), env);
        assert.equal(proRes.status, 200);
    } finally {
        globalThis.fetch = origFetch;
    }
});

test("6. Streak tree state & PRO freeze: blooms when active, at_risk when today missed, frozen preserves streak", async () => {
    // Minimal window/localStorage shim for storage.js import in Node
    globalThis.window = globalThis.window || { Telegram: {}, location: { hostname: "xionix69.github.io" } };
    globalThis.localStorage = globalThis.localStorage || {
        _m: new Map(),
        getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
        setItem(k, v) { this._m.set(k, String(v)); },
        removeItem(k) { this._m.delete(k); }
    };
    const { appState, getStreakTreeState } = await import("../src/storage.js");

    const fmt = (dt) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
    const today = new Date();
    const yest = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    const todayStr = fmt(today);
    const yestStr = fmt(yest);

    // Case 1: empty -> wilted
    appState.dailyHistory = {};
    appState.streakFreezeDates = [];
    appState.bestStreakDays = 0;
    let st = getStreakTreeState();
    assert.equal(st.status, "wilted");
    assert.equal(st.streak, 0);

    // Case 2: yesterday done, today not done -> at_risk (streak 1)
    appState.dailyHistory = { [yestStr]: { eatenCount: 2, eatenKcal: 1800 } };
    st = getStreakTreeState();
    assert.equal(st.status, "at_risk");
    assert.equal(st.streak, 1);

    // Case 3: PRO freeze on today -> frozen (streak 2, freezesLeft 1)
    appState.streakFreezeDates = [todayStr];
    st = getStreakTreeState();
    assert.equal(st.status, "frozen");
    assert.equal(st.streak, 2);
    assert.equal(st.freezesLeft, 1);

    // Case 4: today completed -> blooming
    appState.streakFreezeDates = [];
    appState.dailyHistory[todayStr] = { eatenCount: 1, eatenKcal: 650 };
    st = getStreakTreeState();
    assert.equal(st.status, "blooming");
    assert.equal(st.streak, 2);
    assert.equal(st.stage, "sprout");
});

test("7. Yearly PRO plan: returns 1190 RUB / 790 Stars savings and grants 365 days on CONFIRMED webhook", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({ ok: true }), { status: 200 });
    try {
        const db = makeStatefulMockDb({
            payment_transactions: {
                "tx-yr": { id: "tx-yr", tg_id: 6001, provider: "platega", external_id: "", amount_rub: 1190, amount_stars: 0, discount_pct: 0, status: "pending" }
            }
        });
        const env = makeEnv(db);

        const stRes = await worker.fetch(new Request("https://nutrix.workers.dev/pro/status", {
            method: "GET",
            headers: { "Origin": "https://xionix69.github.io", "X-Telegram-Init-Data": makeSignedInitData({ id: 6001, first_name: "YearUser" }) }
        }), env);
        assert.equal(stRes.status, 200);
        const stData = await stRes.json();
        assert.equal(stData.yearlyPriceRub, 1190);
        assert.equal(stData.yearlySaveRub, 610);
        assert.equal(stData.yearlyPriceStars, 790);

        const whRes = await worker.fetch(new Request("https://nutrix.workers.dev/pro/webhook/platega", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-MerchantId": PLATEGA_MERCHANT_ID, "X-Secret": PLATEGA_SECRET },
            body: JSON.stringify({ id: "ext-yr", status: "CONFIRMED", amount: 1190, payload: "tx-yr" })
        }), env);
        assert.equal(whRes.status, 200);
        const sub = db._state.user_subscriptions.get(6001);
        const days = Math.round((sub.pro_until - Date.now()) / (24 * 3600 * 1000));
        assert.ok(days >= 364 && days <= 366, `Expected ~365 days, got ${days}`);
    } finally {
        globalThis.fetch = origFetch;
    }
});

test("weekly summary compares logged days to their own targets and ignores missing or future observations",async()=>{
    const {computeWeeklyNikoDigest,weightRecords}=await import("../src/smartTools.js");
    const {formatDateYmd}=await import("../src/math.js");
    const day=i=>{const d=new Date();d.setDate(d.getDate()+i);return formatDateYmd(d)};
    const history={
        [day(-1)]:{eatenKcal:2000,goalKcal:2000,p:80,targetProtein:80},
        [day(-3)]:{eatenKcal:1800,goalKcal:1800,p:110,targetProtein:110}
    };
    const d=computeWeeklyNikoDigest(history,[],{dailyKcal:2600,protein:175},{weight:80,targetWeight:75});
    assert.equal(d.goalKcal,1900);
    assert.equal(d.kcalAdherencePct,100);
    assert.equal(d.proteinGapG,0);
    assert.equal(d.weightDeltaKg,null);
    assert.doesNotMatch(d.etaText,/через|недел|достигнете/);
    const weights=weightRecords({weightHistory:[{date:day(-20),weight:90},{date:day(-1),weight:70}],
        checkIns:[{date:day(-1),weight:80},{date:day(-4),weight:81},{date:day(1),weight:59}]});
    assert.deepEqual(weights.map(w=>w.weight),[90,81,80]);
    const report=computeWeeklyNikoDigest(history,weights);
    assert.equal(report.weightDeltaKg,-1);
    assert.equal(report.weightCount,2);
    const empty=computeWeeklyNikoDigest();
    assert.equal(empty.actions.length,0);
    assert.equal(empty.hardestDay,null);
});

test("8. Weekly Niko Digest computes adherence, protein gap, hardest day & 2 tailored actions", async () => {
    const { computeWeeklyNikoDigest } = await import("../src/smartTools.js");
    const fmt = (dt) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
    const now = new Date();
    const hist = {};
    for (let i = 0; i < 6; i++) {
        const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
        hist[fmt(dt)] = { eatenCount: 3, eatenKcal: i === 2 ? 2600 : 1950, p: 105 };
    }
    const res = computeWeeklyNikoDigest(
        hist,
        [{ weight: 82.0 }, { weight: 81.4 }],
        { dailyKcal: 2000, protein: 140 },
        { weight: 81.4, targetWeight: 76 }
    );
    assert.equal(res.activeCount, 6);
    assert.ok(res.proteinGapG >= 30);
    assert.ok(res.hardestDay && res.hardestDay.reason.includes("перебор"));
    assert.equal(res.actions.length, 2);
    assert.ok(res.etaText.includes("76 кг"));
});

test("9. Budget recipe cost estimator ranks salmon/avocado significantly higher than chicken/buckwheat", async () => {
    const { estimateRecipePortionRub } = await import("../src/smartTools.js");
    const lux = estimateRecipePortionRub({ title: "Стейк из лосося с авокадо и кешью", kcal: 620 });
    const eco = estimateRecipePortionRub({ title: "Гречка с куриной грудкой и огурцом", kcal: 480 });
    assert.ok(lux > eco + 80, `Expected lux (${lux}) > eco (${eco}) + 80`);
});

test("10. Micronutrient Radar scores 6 key nutrients and identifies weakest deficits", async () => {
    const { computeMicronutrientRadar } = await import("../src/smartTools.js");
    const sampleWeek = [
        { meals: [{ title: "Овсянка с творогом и бананом" }, { title: "Гречка с куриной грудкой и брокколи" }] },
        { meals: [{ title: "Яичница со шпинатом" }, { title: "Рис с индейкой" }] }
    ];
    const radar = computeMicronutrientRadar(sampleWeek);
    assert.equal(radar.items.length, 6);
    assert.equal(radar.weakest.length, 2);
    const omega = radar.items.find(x => x.key === "omega3");
    assert.ok(omega && omega.level === "low", "Without fish/flaxseed omega3 should be low");
});

test("11. Cafe menu photo picker (/ai/menu-pick): blocks Free with 402 and returns Top-3 picks for PRO", async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ picks: [
            { title: "Сибас на гриле с овощами", reason: "Высокий белок и ровно в остаток дня", kcal: 420, protein: 38, fat: 16, carbs: 14, matchPct: 96 }
        ] }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } });

    const validJpeg = "data:image/jpeg;base64," + Buffer.concat([
        Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01]),
        Buffer.alloc(64, 0x00),
        Buffer.from([0xFF, 0xD9])
    ]).toString("base64");
    const now = Date.now();
    try {
        const db = makeStatefulMockDb({
            user_subscriptions: {
                7002: { tg_id: 7002, plan: "pro", pro_until: now + 30 * 24 * 3600 * 1000, source: "stars" }
            }
        });
        const env = makeEnv(db);

        const freeRes = await handleAiMenuPick(new Request("https://nutrix.workers.dev/ai/menu-pick", {
            method: "POST",
            headers: {
                "Origin": "https://xionix69.github.io",
                "X-Telegram-Init-Data": makeSignedInitData({ id: 7001, first_name: "FreeUser" }),
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ image_base64: validJpeg, remKcal: 550, remProtein: 42 })
        }), env);
        assert.equal(freeRes.status, 402);

        const proRes = await handleAiMenuPick(new Request("https://nutrix.workers.dev/ai/menu-pick", {
            method: "POST",
            headers: {
                "Origin": "https://xionix69.github.io",
                "X-Telegram-Init-Data": makeSignedInitData({ id: 7002, first_name: "ProUser" }),
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ image_base64: validJpeg, remKcal: 550, remProtein: 42 })
        }), env);
        assert.equal(proRes.status, 200);
        const data = await proRes.json();
        assert.equal(data.picks.length, 1);
        assert.equal(data.picks[0].matchPct, 96);
    } finally {
        globalThis.fetch = origFetch;
    }
});

test("12. Shared Family Pot autopilot splits cooked grams proportionally to each member's dailyKcal", async () => {
    const { computeSharedPotPortions } = await import("../src/smartTools.js");
    const portions = computeSharedPotPortions(
        [{ name: "Захар", dailyKcal: 2400 }, { name: "Аня", dailyKcal: 1600 }],
        1000,
        150,
        15
    );
    assert.equal(portions.length, 2);
    assert.equal(portions[0].grams, 600);
    assert.equal(portions[1].grams, 400);
    assert.equal(portions[0].grams + portions[1].grams, 1000);
});

test("13. Admin PRO toggle (/admin/pro-toggle): 404 for regular user, toggles PRO on/off for verified admin", async () => {
    const db = makeStatefulMockDb();
    const env = makeEnv(db, { ADMIN_TG_IDS: "1696224717" });

    const nonAdminRes = await worker.fetch(new Request("https://nutrix.workers.dev/admin/pro-toggle", {
        method: "POST",
        headers: { "Origin": "https://xionix69.github.io", "X-Telegram-Init-Data": makeSignedInitData({ id: 99999, first_name: "User" }) }
    }), env);
    assert.equal(nonAdminRes.status, 404);

    const adminInit = makeSignedInitData({ id: 1696224717, first_name: "Admin" });
    const onRes = await worker.fetch(new Request("https://nutrix.workers.dev/admin/pro-toggle", {
        method: "POST",
        headers: { "Origin": "https://xionix69.github.io", "X-Telegram-Init-Data": adminInit }
    }), env);
    assert.equal(onRes.status, 200);
    const onData = await onRes.json();
    assert.equal(onData.isPro, true);
    assert.equal(onData.isAdmin, true);

    const offRes = await worker.fetch(new Request("https://nutrix.workers.dev/admin/pro-toggle", {
        method: "POST",
        headers: { "Origin": "https://xionix69.github.io", "X-Telegram-Init-Data": adminInit }
    }), env);
    assert.equal(offRes.status, 200);
    const offData = await offRes.json();
    assert.equal(offData.isPro, false);
});

test("14. Portion balancing preserves recipe proportions and locked meals", async () => {
    const { balanceDayMealPortions } = await import("../src/planner.js");
    const meals = [
        { id: "m1", kcal: 500, protein: 25, fat: 20, carbs: 55, ingredients: [{ name: "Овсянка", weight: 80 }] },
        { id: "m2", kcal: 650, protein: 40, fat: 22, carbs: 70, eaten: true, ingredients: [{ name: "Курица", weight: 150 }] },
        { id: "m3", kcal: 550, protein: 35, fat: 18, carbs: 60, ingredients: [{ name: "Гречка", weight: 100 }] }
    ];
    const before = structuredClone(meals);
    const target = { dailyKcal: 2100, protein: 150, fat: 65, carbs: 228 };
    const out = balanceDayMealPortions(meals, target, {});
    assert.deepEqual(out[1], before[1]);
    for (const i of [0, 2]) {
        const ratio = out[i].kcal / before[i].kcal;
        assert.ok(ratio >= .69 && ratio <= 1.31);
        for (const key of ['protein','fat','carbs']) assert.ok(Math.abs(out[i][key] - before[i][key]*ratio) <= 1);
        assert.ok(Math.abs(out[i].ingredients[0].weight - before[i].ingredients[0].weight * ratio) <= 1);
    }
    // These recipes cannot meet all four targets merely by scaling portions.
    assert.notEqual(out.reduce((sum, meal) => sum + meal.protein, 0), target.protein);
});

test("15. PRO Autopilot auto-compensates yesterday's protein shortfall & calorie surplus", async () => {
    const { computeProAutopilotTargets } = await import("../src/planner.js");
    const yDate = new Date(Date.now() - 86400000);
    const yStr = `${yDate.getFullYear()}-${String(yDate.getMonth() + 1).padStart(2, "0")}-${String(yDate.getDate()).padStart(2, "0")}`;
    const baseT = { dailyKcal: 2000, protein: 140, fat: 65, carbs: 214 };
    const dailyHistory = {
        [yStr]: { eatenKcal: 2350, targetKcal: 2000, eatenProtein: 110, targetProtein: 140 }
    };
    const res = computeProAutopilotTargets(baseT, { goal: "cut" }, dailyHistory, [], true);
    assert.ok(res.targets.protein > baseT.protein, `Expected protein boost > 140, got ${res.targets.protein}`);
    assert.ok(res.targets.dailyKcal < baseT.dailyKcal, `Expected soft kcal trim < 2000, got ${res.targets.dailyKcal}`);
    assert.ok(res.notes.length >= 2, `Expected >=2 autopilot notes, got ${res.notes.length}`);
});

test("16. PRO Autopilot micronutrient bonus prioritizes Omega-3 & Vitamin D recipes when lagging", async () => {
    const { scoreRecipeMicronutrientBonus } = await import("../src/planner.js");
    const salmonDish = { title: "Запечённая форель с брокколи и гречкой", ingredients: [{ name: "Форель" }, { name: "Брокколи" }, { name: "Гречка" }] };
    const plainDish = { title: "Рис отварной", ingredients: [{ name: "Рис белый" }] };
    const bonusSalmon = scoreRecipeMicronutrientBonus(salmonDish, { omega3: 0, vitD: 0, fiber: 0 }, 3);
    const bonusPlain = scoreRecipeMicronutrientBonus(plainDish, { omega3: 0, vitD: 0, fiber: 0 }, 3);
    assert.ok(bonusSalmon > 50, `Expected high micronutrient bonus for salmon+broccoli+buckwheat, got ${bonusSalmon}`);
    assert.equal(bonusPlain, 0, "Plain rice should receive 0 lagging micronutrient bonus");
});

test("17. Vegan opt-in filter: hides vegan/tofu dishes for non-vegans and allows them when isVegan=true", async () => {
    const { recipeMatchesUserConstraints } = await import("../src/math.js");
    const tofuDish = {
        title_ru: "Скрэмбл из тофу с брокколи",
        primary_category_ru: "Высокобелковые веганские блюда",
        dietary_tags_ru: ["Веганское"],
        allergens_ru: ["Соя"],
        ingredients: [{ name: "Тофу" }, { name: "Брокколи" }]
    };
    const chickenDish = {
        title_ru: "Куриная грудка с гречкой",
        primary_category_ru: "Курица с гарнирами",
        dietary_tags_ru: ["Без глютена"],
        allergens_ru: [],
        ingredients: [{ name: "Куриная грудка" }, { name: "Гречка" }]
    };
    assert.equal(recipeMatchesUserConstraints(tofuDish, { isVegan: false }), false, "Non-vegan must not receive vegan dish");
    assert.equal(recipeMatchesUserConstraints(chickenDish, { isVegan: false }), true, "Non-vegan receives chicken dish");
    assert.equal(recipeMatchesUserConstraints(tofuDish, { isVegan: true }), true, "Vegan receives vegan dish");
    assert.equal(recipeMatchesUserConstraints(chickenDish, { isVegan: true }), false, "Vegan must not receive chicken dish");
});

test("18. Support Bot webhook rejects bad secret (403) and accepts valid user ticket", async () => {
    const { default: worker } = await import("../worker/worker.js");
    const reqBad = new Request("https://nutrix.zaharshitov222.workers.dev/support/webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "wrong" },
        body: JSON.stringify({ message: { from: { id: 555, first_name: "Test" }, text: "Помогите" } })
    });
    const resBad = await worker.fetch(reqBad, { SUPPORT_WEBHOOK_SECRET: "sup-secret-123" });
    assert.equal(resBad.status, 403);

    const reqStart = new Request("https://nutrix.zaharshitov222.workers.dev/support/webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "sup-secret-123" },
        body: JSON.stringify({ message: { from: { id: 555, first_name: "Test" }, text: "/start" } })
    });
    const resStart = await worker.fetch(reqStart, { SUPPORT_WEBHOOK_SECRET: "sup-secret-123" });
    assert.equal(resStart.status, 200);
});

test("19. RF Compliance: /legal/consent logs immutable consent records with SHA-256 proof", async () => {
    const db = makeStatefulMockDb();
    const env = makeEnv(db);
    const initData = makeSignedInitData({ id: 77701, first_name: "Ivan" });
    const res = await worker.fetch(new Request("https://nutrix.workers.dev/legal/consent", {
        method: "POST",
        headers: {
            "Origin": "https://xionix69.github.io",
            "Content-Type": "application/json",
            "X-Telegram-Init-Data": initData
        },
        body: JSON.stringify({ consents: ["offer", "pd_processing"], document_version: "1.0.0", marketing_consent: false })
    }), env);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.logged, 2);
    assert.ok(data.user_id && data.accepted_at);
    assert.equal(db._state.user_consents.length, 2);
});

test("20. Cancel-renew fails closed until provider cancellation exists", async () => {
    const now = Date.now();
    const db = makeStatefulMockDb({
        user_subscriptions: {
            77702: { tg_id: 77702, plan: "pro", pro_until: now + 20 * 24 * 3600 * 1000, source: "platega" }
        }
    });
    const env = makeEnv(db);
    const initData = makeSignedInitData({ id: 77702, first_name: "Anna" });
    const res = await worker.fetch(new Request("https://nutrix.workers.dev/pro/cancel-renew", {
        method: "POST",
        headers: {
            "Origin": "https://xionix69.github.io",
            "Content-Type": "application/json",
            "X-Telegram-Init-Data": initData
        }
    }), env);
    assert.equal(res.status, 503);
    const data = await res.json();
    assert.ok(data.error);
    assert.ok(db._state.user_subscriptions.get(77702).pro_until > now, "Paid access must remain active until pro_until");
});

test("21. Account deletion fails closed until complete deletion exists", async () => {
    const db = makeStatefulMockDb({
        family_members: [{ family_id: "fam-1", tg_id: 77703, first_name: "Petr", role: "member", joined_at: Date.now() - 1000 }]
    });
    db._state.user_privacy_settings.set(77703, { tg_id: 77703, internal_uuid: "uuid-77703", marketing_consent: 1, receipt_email: "petr@example.ru" });
    const env = makeEnv(db);
    const initData = makeSignedInitData({ id: 77703, first_name: "Petr" });
    const res = await worker.fetch(new Request("https://nutrix.workers.dev/account/delete", {
        method: "POST",
        headers: {
            "Origin": "https://xionix69.github.io",
            "Content-Type": "application/json",
            "X-Telegram-Init-Data": initData
        }
    }), env);
    assert.equal(res.status, 503);
    const data = await res.json();
    assert.ok(data.error);
    assert.equal(db._state.user_privacy_settings.has(77703), true);
    assert.equal(db._state.family_members.some(m => m.tg_id === 77703), true);
});

test('Admin PRO access: authenticated global and individual grants do not overwrite paid subscriptions', async () => {
    const paidUntil = Date.now() + 86400000;
    const db = makeStatefulMockDb({user_subscriptions: {333: {pro_until: paidUntil, source: 'paid'}}});
    const env = makeEnv(db, { ADMIN_TG_IDS: '1696224717' });
    const headers = id => ({ Origin: 'https://xionix69.github.io', 'X-Telegram-Init-Data': makeSignedInitData({id}), 'Content-Type':'application/json' });
    const set = (id, body) => worker.fetch(new Request('https://nutrix.workers.dev/admin/pro-access', {method:'POST', headers: headers(id), body:JSON.stringify(body)}), env);
    const status = async id => (await worker.fetch(new Request('https://nutrix.workers.dev/pro/status', {headers:headers(id)}), env)).json();
    assert.equal((await set(222, {scope:'global',enabled:true})).status, 404);
    assert.equal((await set(1696224717, {scope:'user',targetTgId:-1,enabled:true})).status, 400);
    assert.equal((await set(1696224717, {scope:'global',enabled:true})).status, 200);
    assert.equal((await status(222)).adminGranted, true);
    assert.equal((await set(1696224717, {scope:'user',targetTgId:222,enabled:true})).status, 200);
    assert.equal((await set(1696224717, {scope:'global',enabled:false})).status, 200);
    assert.equal((await status(222)).isPro, true);
    assert.equal((await status(444)).isPro, false);
    assert.equal((await set(1696224717, {scope:'user',targetTgId:222,enabled:false})).status, 200);
    assert.equal((await status(222)).isPro, false);
    assert.equal((await status(333)).proUntil, paidUntil);
});

test('public AI routes: auth, photo confirmation, safety checks and provider calls', async () => {
    const db = makeStatefulMockDb({ user_subscriptions: { 888: {pro_until: Date.now()+86400000, source:'paid'} } });
    const env = makeEnv(db);
    const init = makeSignedInitData({id:888});
    const headers = {Origin:'https://xionix69.github.io','X-Telegram-Init-Data':init,'Content-Type':'application/json'};
    const jpeg = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0,0,16,0x4a,0x46,0x49,0x46,0,1]), Buffer.alloc(64), Buffer.from([0xff,0xd9])]).toString('base64');
    const req = (path, body, h = headers) => new Request('https://nutrix.workers.dev'+path, {method:'POST',headers:h,body:JSON.stringify(body)});
    const realFetch = globalThis.fetch;
    const sent = [];
    globalThis.fetch = async (_url, options) => {
        const body = JSON.parse(options.body); sent.push(body);
        const text = body.messages[1].content;
        const result = Array.isArray(text) ? (text[0].text.includes('ТОП-3')
            ? {picks:[{title:'Салат',reason:'Подходит',kcal:200,protein:10,fat:8,carbs:20,matchPct:80}]}
            : {title:'Омлет',grams:200,kcal:300,protein:20,fat:10,carbs:5,items:[],confidence:'medium'})
            : {kcal:120,protein:0,fat:0,carbs:30};
        return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(result)}}]}),{status:200});
    };
    try {
        assert.equal((await worker.fetch(req('/', {food_description:'яблоко'}, {'Content-Type':'application/json'}),env)).status,401);
        assert.equal((await worker.fetch(req('/ai/photo', {image_base64:jpeg}),env)).status,400);
        assert.equal((await worker.fetch(req('/', {food_description:'у меня болезнь, назначь диету'}),env)).status,400);
        const text = await worker.fetch(req('/', {food_description:'яблоко 200 г'}),env);
        assert.equal(text.status,200);
        assert.equal((await text.json()).protein,0);
        assert.equal((await worker.fetch(req('/ai/photo', {image_base64:jpeg,external_ai_confirmed:true}),env)).status,200);
        assert.equal((await worker.fetch(req('/ai/menu-pick', {image_base64:jpeg,external_ai_confirmed:true}),env)).status,200);
        assert.equal(sent.length,3);
        assert.ok(sent.every(payload => JSON.stringify(payload).includes('323-ФЗ')));
        assert.ok(sent.every(payload => !JSON.stringify(payload).includes(init)));
    } finally { globalThis.fetch = realFetch; }
});

test('photo estimates preserve small portions and measured zero, reject incomplete or impossible input', async () => {
    const db = makeStatefulMockDb({ user_subscriptions: { 888: {pro_until: Date.now()+86400000, source:'paid'} } });
    const env = makeEnv(db);
    const init = makeSignedInitData({id:888});
    const headers = {Origin:'https://xionix69.github.io','X-Telegram-Init-Data':init,'Content-Type':'application/json'};
    const jpeg = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0,0,16,0x4a,0x46,0x49,0x46,0,1]), Buffer.alloc(64), Buffer.from([0xff,0xd9])]).toString('base64');
    const request = () => new Request('https://nutrix.workers.dev/ai/photo',{method:'POST',headers,body:JSON.stringify({image_base64:jpeg,external_ai_confirmed:true})});
    const realFetch = globalThis.fetch;
    let nutrients;
    globalThis.fetch = async () => new Response(JSON.stringify({ choices:[{message:{content:JSON.stringify(nutrients)}}] }),{status:200});
    const values = row => [row.grams,row.kcal,row.protein,row.fat,row.carbs];
    try {
        nutrients = { grams:7.5,kcal:2.5,protein:0.2,fat:0,carbs:0.4 };
        let response = await worker.fetch(request(),env);
        assert.equal(response.status,200);
        assert.deepEqual(values(await response.json()), values(nutrients));
        nutrients = { grams:15,kcal:0,protein:0,fat:0,carbs:0 };
        response = await worker.fetch(request(),env);
        assert.equal(response.status,200);
        assert.deepEqual(values(await response.json()), values(nutrients));
        for (const bad of [{kcal:false},{protein:null},{protein:2,kcal:0},{grams:5,kcal:50},{grams:10,kcal:30,carbs:12}]) {
            nutrients = { grams:15,kcal:0,protein:0,fat:0,carbs:0,...bad };
            assert.ok((await worker.fetch(request(),env)).status >= 400, JSON.stringify(bad));
        }
    } finally { globalThis.fetch = realFetch; }
});
