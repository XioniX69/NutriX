import { getUserProState, timingSafeEqualStr } from "./worker.js";

const reply = (data, status = 200) => Response.json(data, { status });
const error = (status, message) => reply({ error: message }, status);
const day = 86400000;

async function telegram(env, method, body) {
    if (!env.TEST_BOT_TOKEN || env.NUTRIX_STAGE !== "test") throw new Error("Test bot missing");
    const res = await fetch("https://api.telegram.org/bot" + env.TEST_BOT_TOKEN + "/test/" + method, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(6500)
    });
    const data = await res.json();
    if (!res.ok || data.ok !== true || !data.result) throw new Error("Test API failed");
    return data.result;
}

async function revoke(db, id, charge) {
    await db.batch([
        db.prepare("UPDATE payment_transactions SET status='refunded' WHERE tg_id=? AND provider='test_stars' AND external_id=? AND status='confirmed'").bind(id, charge),
        db.prepare("DELETE FROM test_pro_grants WHERE tg_id=? AND charge_id=?").bind(id, charge)
    ]);
}

export async function starsWebhook(request, env, allowed) {
    if (request.method !== "POST" || !env.TEST_WEBHOOK_SECRET || !env.TEST_BOT_TOKEN ||
        !timingSafeEqualStr(request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "", env.TEST_WEBHOOK_SECRET)) return error(403, "Forbidden");
    const update = await request.json();
    const msg = update.message;
    if (msg?.chat?.type === "private" && allowed(msg.from?.id) && /^\/(start|terms|paysupport)(?:@\w+)?(?:\s|$)/.test(msg.text || "")) {
        const origin = new URL(request.url).origin;
        await telegram(env, "sendMessage", {
            chat_id:msg.chat.id, text:"NutriX · закрытый стенд. Для проверки оплаты используй только тестовые Stars. Возврат доступен на экране PRO.",
            reply_markup:{inline_keyboard:[
                [{text:"Открыть NutriX",web_app:{url:origin + "/"}}],
                [{text:"Документы",web_app:{url:origin + "/?documents=1"}}]
            ]}
        });
        return reply({ok:true});
    }
    const pre = update.pre_checkout_query;
    const paid = update.message?.successful_payment;
    const refund = update.message?.refunded_payment;
    const p = pre || paid || refund;
    if (!p) return reply({ ok: true });
    const db = env.DB;
    const tx = await db.prepare("SELECT * FROM payment_transactions WHERE id=? AND provider='test_stars'").bind(p.invoice_payload || "").first();
    const user = pre?.from?.id ?? (refund ? update.message.chat?.id : update.message.from?.id);
    const valid = tx && allowed(user) && tx.tg_id === user && p.currency === "XTR" && p.total_amount === tx.amount_stars;
    if (pre) {
        let ok = false;
        if (valid && Date.now() - tx.created_at < 900000) {
            const result = await db.prepare("UPDATE payment_transactions SET status='approved' WHERE id=? AND status='pending'").bind(tx.id).run();
            ok = result.meta.changes === 1;
        }
        await telegram(env, "answerPreCheckoutQuery", { pre_checkout_query_id: pre.id, ok, ...(!ok && { error_message: "Счёт недействителен. Открой новый счёт." }) });
        return reply({ ok });
    }
    const charge = p.telegram_payment_charge_id;
    if (!valid || !charge) return error(400, "Invalid payment");
    if (refund) {
        if (charge !== tx.external_id) return error(409, "Unknown charge");
        await revoke(db, user, charge);
    } else if (tx.status === "approved") {
        const now = Date.now();
        const until = now + (tx.id.startsWith("yearly:") ? 365 : 30) * day;
        await db.batch([
            db.prepare("UPDATE payment_transactions SET status='confirmed', confirmed_at=?, external_id=? WHERE id=? AND status='approved'").bind(now, charge, tx.id),
            db.prepare("INSERT INTO test_pro_grants SELECT tg_id,id,external_id,? FROM payment_transactions WHERE id=? AND status='confirmed' AND external_id=? ON CONFLICT(tg_id) DO UPDATE SET tx_id=excluded.tx_id, charge_id=excluded.charge_id, pro_until=excluded.pro_until WHERE test_pro_grants.pro_until<=?").bind(until, tx.id, charge, now)
        ]);
    } else if (tx.external_id !== charge) return error(409, "Unapproved payment");
    return reply({ ok: true });
}

export async function testPro(path, request, env, id) {
    const db = env.DB;
    const grant = await db.prepare("SELECT * FROM test_pro_grants WHERE tg_id=?").bind(id).first();
    const state = await getUserProState(db, id, env);
    const ready = Boolean(env.TEST_BOT_TOKEN && env.TEST_WEBHOOK_SECRET);
    const active = grant?.pro_until > Date.now();
    if (path === "/pro/status" && request.method === "GET") {
        return reply({ ...state, starsReady: ready, testStars: ready, autoRenew: false,
            ...(active && { isPro: true, source: "test_stars", proUntil: grant.pro_until, daysLeft: Math.ceil((grant.pro_until-Date.now())/day) }) });
    }
    if (!ready || request.method !== "POST") return error(503, "Test bot unavailable");
    const data = await request.json().catch(() => ({}));
    if (path === "/pro/test/refund" && grant) {
        await telegram(env, "refundStarPayment", { user_id: id, telegram_payment_charge_id: grant.charge_id });
        await revoke(db, id, grant.charge_id);
        return reply({ refunded: true });
    }
    if (path === "/pro/test/cancel" && typeof data.txId === "string") {
        const result = await db.prepare("UPDATE payment_transactions SET status='cancelled' WHERE id=? AND tg_id=? AND provider='test_stars' AND status='pending'").bind(data.txId, id).run();
        return reply({ cancelled: result.meta.changes === 1 });
    }
    if (path !== "/pro/checkout/stars" || !["monthly", "yearly"].includes(data.plan)) return error(400, "Invalid plan");
    if (active || state.isPro) return error(409, "PRO active");
    const yearly = data.plan === "yearly";
    const amount = yearly ? state.yearlyPriceStars : state.priceStars;
    const txId = data.plan + ":" + crypto.randomUUID();
    const now = Date.now();
    const [, created] = await db.batch([
        db.prepare("UPDATE payment_transactions SET status='expired' WHERE tg_id=? AND provider='test_stars' AND status='pending' AND created_at<?").bind(id, now-900000),
        db.prepare("INSERT OR IGNORE INTO payment_transactions(id,tg_id,provider,amount_stars,created_at) VALUES(?,?,'test_stars',?,?)").bind(txId, id, amount, now)
    ]);
    if (!created.meta.changes) return error(409, "Pending invoice");
    try {
        const invoice = await telegram(env, "createInvoiceLink", {
            title: "NutriX PRO · Тест", description: yearly ? "365 дней" : "30 дней",
            payload: txId, provider_token: "", currency: "XTR", prices: [{ label: "PRO", amount }]
        });
        return reply({ txId, invoice });
    } catch {
        await db.prepare("UPDATE payment_transactions SET status='failed' WHERE id=? AND status='pending'").bind(txId).run();
        return error(502, "Invoice failed");
    }
}
