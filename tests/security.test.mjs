import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
if (!globalThis.crypto) globalThis.crypto = crypto.webcrypto;
import worker, { handleAiPhoto } from "../worker/worker.js";

const BOT_TOKEN = "123456:TEST_BOT_TOKEN_FOR_SECURITY_SUITE";
const WEBHOOK_SECRET = "super_secret_webhook_token_32bytes";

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

function makeMockEnv(overrides = {}) {
    return {
        BOT_TOKEN,
        OPENROUTER_API_KEY: "test-key",
        TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
        ADMIN_TG_IDS: "1696224717",
        DB: {
            prepare(sql) {
                return {
                    bind(...args) {
                        return {
                            async first() {
                                if (sql.includes("JOIN families f")) return { id: "fam-1", owner_tg_id: 1001, my_role: "owner", my_share_wins: 1 };
                                if (sql.includes("FROM families WHERE invite_code")) return null;
                                if (sql.includes("COUNT(*)")) return { c: 1 };
                                return null;
                            },
                            async all() {
                                if (sql.includes("SELECT tg_id FROM family_members")) {
                                    return { results: [{ tg_id: 1001 }, { tg_id: 1002 }] };
                                }
                                return { results: [] };
                            },
                            async run() { return { success: true }; }
                        };
                    },
                    async first() { return { c: 1, s: 5 }; },
                    async all() { return { results: [] }; },
                    async run() { return { success: true }; }
                };
            }
        },
        ...overrides
    };
}

test("1. Blocks spoofed Origin (evil domain & localhost in prod) + sets security headers", async () => {
    const env = makeMockEnv();
    const evilReq = new Request("https://nutrix.workers.dev/", {
        method: "POST",
        headers: { "Origin": "https://evil-attacker.example", "Content-Type": "application/json" },
        body: JSON.stringify({ food_description: "яблоко" })
    });
    const res1 = await worker.fetch(evilReq, env);
    assert.equal(res1.status, 403);
    assert.equal(res1.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(res1.headers.get("X-Frame-Options"), "DENY");
    assert.ok(res1.headers.get("Strict-Transport-Security")?.includes("max-age=31536000"));

    const localSpoofReq = new Request("https://nutrix.workers.dev/", {
        method: "POST",
        headers: { "Origin": "http://localhost:5173", "Content-Type": "application/json" },
        body: JSON.stringify({ food_description: "яблоко" })
    });
    const res2 = await worker.fetch(localSpoofReq, env);
    assert.equal(res2.status, 403);
});

test("2. Rejects forged and expired (>24h) Telegram initData", async () => {
    const env = makeMockEnv();
    const expiredInit = makeSignedInitData({ id: 1001, first_name: "Test" }, Math.floor(Date.now() / 1000) - 90000);
    const resExpired = await worker.fetch(new Request("https://nutrix.workers.dev/ping", {
        method: "POST",
        headers: {
            "Origin": "https://xionix69.github.io",
            "X-Telegram-Init-Data": expiredInit,
            "Content-Type": "application/json"
        },
        body: JSON.stringify({ platform: "ios" })
    }), env);
    assert.equal(resExpired.status, 401);

    const forgedInit = makeSignedInitData({ id: 1001, first_name: "Test" }).replace(/hash=[0-9a-f]+/, "hash=" + "a".repeat(64));
    const resForged = await worker.fetch(new Request("https://nutrix.workers.dev/ping", {
        method: "POST",
        headers: {
            "Origin": "https://xionix69.github.io",
            "X-Telegram-Init-Data": forgedInit,
            "Content-Type": "application/json"
        },
        body: JSON.stringify({ platform: "ios" })
    }), env);
    assert.equal(resForged.status, 401);
});

test("3. Rejects unauthenticated /bot/webhook and /ping telemetry spoofing", async () => {
    const env = makeMockEnv();
    const badWebhook = await worker.fetch(new Request("https://nutrix.workers.dev/bot/webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callback_query: { id: "1", from: { id: 999 }, data: "hf:1001:streak" } })
    }), env);
    assert.equal(badWebhook.status, 403);

    const badPing = await worker.fetch(new Request("https://nutrix.workers.dev/ping", {
        method: "POST",
        headers: { "Origin": "https://xionix69.github.io", "Content-Type": "application/json" },
        body: JSON.stringify({ tg_id: 9999999, platform: "spoof" })
    }), env);
    assert.equal(badPing.status, 401);
});

test("4. Hides /admin/stats behind 404 for non-admins and allows verified admin", async () => {
    const env = makeMockEnv();
    const userInit = makeSignedInitData({ id: 55555, first_name: "User" });
    const resNonAdmin = await worker.fetch(new Request("https://nutrix.workers.dev/admin/stats", {
        method: "GET",
        headers: { "Origin": "https://xionix69.github.io", "X-Telegram-Init-Data": userInit }
    }), env);
    assert.equal(resNonAdmin.status, 404);

    const adminInit = makeSignedInitData({ id: 1696224717, first_name: "Owner" });
    const resAdmin = await worker.fetch(new Request("https://nutrix.workers.dev/admin/stats", {
        method: "GET",
        headers: { "Origin": "https://xionix69.github.io", "X-Telegram-Init-Data": adminInit }
    }), env);
    assert.equal(resAdmin.status, 200);
});

test("5. Rejects SVG, fake JPEG magic bytes, and oversized uploads on /ai/photo", async () => {
    const env = makeMockEnv();
    const validInit = makeSignedInitData({ id: 2001, first_name: "Alice" });

    const svgPayload = "data:image/svg+xml;base64," + Buffer.from("<svg onload=alert(1)></svg>").toString("base64");
    const resSvg = await handleAiPhoto(new Request("https://nutrix.workers.dev/ai/photo", {
        method: "POST",
        headers: { "Origin": "https://xionix69.github.io", "X-Telegram-Init-Data": validInit, "Content-Type": "application/json" },
        body: JSON.stringify({ image_base64: svgPayload })
    }), env);
    assert.equal(resSvg.status, 400);

    const fakeJpg = "data:image/jpeg;base64," + Buffer.from("THIS_IS_NOT_A_JPEG_FILE_AT_ALL_1234567890").toString("base64");
    const resFake = await handleAiPhoto(new Request("https://nutrix.workers.dev/ai/photo", {
        method: "POST",
        headers: { "Origin": "https://xionix69.github.io", "X-Telegram-Init-Data": validInit, "Content-Type": "application/json" },
        body: JSON.stringify({ image_base64: fakeJpg })
    }), env);
    assert.equal(resFake.status, 400);

    const bigJpg = "data:image/jpeg;base64," + Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(650 * 1024)]).toString("base64");
    const resBig = await handleAiPhoto(new Request("https://nutrix.workers.dev/ai/photo", {
        method: "POST",
        headers: { "Origin": "https://xionix69.github.io", "X-Telegram-Init-Data": validInit, "Content-Type": "application/json" },
        body: JSON.stringify({ image_base64: bigJpg })
    }), env);
    assert.equal(resBig.status, 413);
});

test("6. Rate-limits brute-force attempts on /family/join", async () => {
    const env = makeMockEnv();
    const validInit = makeSignedInitData({ id: 3001, first_name: "Bob" });
    let lastStatus = 200;
    for (let i = 0; i < 6; i++) {
        const res = await worker.fetch(new Request("https://nutrix.workers.dev/family/join", {
            method: "POST",
            headers: {
                "Origin": "https://xionix69.github.io",
                "X-Telegram-Init-Data": validInit,
                "CF-Connecting-IP": "198.51.100.77",
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ inviteCode: `FAKE0${i}` })
        }), env);
        lastStatus = res.status;
    }
    assert.equal(lastStatus, 429);
});

test("7. Blocks IDOR targetTgId in /family/notify/dinner-ready", async () => {
    const env = makeMockEnv();
    const validInit = makeSignedInitData({ id: 1001, first_name: "Owner" });
    const res = await worker.fetch(new Request("https://nutrix.workers.dev/family/notify/dinner-ready", {
        method: "POST",
        headers: { "Origin": "https://xionix69.github.io", "X-Telegram-Init-Data": validInit, "Content-Type": "application/json" },
        body: JSON.stringify({
            dishTitle: "Ужин",
            portions: [{ tgId: 999999999, grams: 350, pct: 50 }]
        })
    }), env);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.sent, 0);
});

test("8. Static SQL injection check: all D1 .prepare() calls use parameterized queries only", () => {
    const src = fs.readFileSync(new URL("../worker/worker.js", import.meta.url), "utf8");
    const prepareCalls = src.match(/\.prepare\(`[\s\S]*?`\)/g) || [];
    assert.ok(prepareCalls.length >= 25, "Expected at least 25 D1 prepare statements");
    for (const q of prepareCalls) {
        assert.ok(!q.includes("${"), `Unparameterized template interpolation in SQL: ${q.slice(0, 80)}`);
    }
});
