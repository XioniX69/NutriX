import { applyCheck, checkPrefix, groceryRows, savePortion, shoppingList, weekStart } from "./family-access.js";
import { createPlategaRequest } from "./platega.js";
/* =========================================================================
   NUTRIX — Cloudflare Worker (worker/worker.js)
   • AI-расчёт КБЖУ через OpenRouter (openai/gpt-4o-mini)
   • Телеметрия и админ-статистика (X-Telegram-Init-Data HMAC-SHA256)
   • Полный API режима «Семья» на Cloudflare D1 (только реальные юзеры NutriX)
   • Telegram Bot уведомления от маскота Нико (достижения с анти-спамом 1/день,
     «Ужин готов», срочный дозаказ в магазине, inline-кнопка «Отбить пять»)
   ========================================================================= */

const PROD_ALLOWED_ORIGINS = [
    "https://xionix69.github.io"
];
const DEV_LOCAL_ORIGINS = [
    "http://localhost:5173",
    "http://localhost:4173",
    "http://127.0.0.1:5173",
    "http://127.0.0.1:4173"
];
const VALID_SLOTS = new Set(["breakfast", "lunch", "snack", "dinner"]);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Cache-Control": "no-store"
};

let _activeCorsHeaders = {
    "Access-Control-Allow-Origin": "https://xionix69.github.io",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Init-Data",
    "Vary": "Origin"
};

function getAllowedOriginsSet(env) {
    const custom = String(env?.ALLOWED_ORIGINS || "")
        .split(",")
        .map(s => s.trim())
        .filter(Boolean);
    const list = [...PROD_ALLOWED_ORIGINS, ...custom];
    if (String(env?.ALLOW_DEV_LOCAL || "") === "true") {
        list.push(...DEV_LOCAL_ORIGINS);
    }
    return new Set(list);
}

function isOriginAllowed(request, env) {
    const origin = (request.headers.get("Origin") || "").trim();
    if (!origin) return true; // non-browser / server-to-server (e.g. Telegram webhook)
    return getAllowedOriginsSet(env).has(origin);
}

function buildCorsHeaders(request, env) {
    const origin = (request.headers.get("Origin") || "").trim();
    const allowed = getAllowedOriginsSet(env);
    const allowOrigin = (origin && allowed.has(origin))
        ? origin
        : PROD_ALLOWED_ORIGINS[0];
    return {
        "Access-Control-Allow-Origin": allowOrigin,
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Init-Data",
        "Vary": "Origin"
    };
}

function catalogUnavailable() {
    return jsonRes({ error: "Каталог временно недоступен. Повторите поиск позже." }, 503);
}

function jsonRes(data, status = 200, cors = _activeCorsHeaders, extraHeaders = {}) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            ...SECURITY_HEADERS,
            ...cors,
            ...extraHeaders,
            "Content-Type": "application/json; charset=utf-8"
        }
    });
}

/* Sliding-window in-isolate rate limiter */
const _rateBuckets = new Map();
function checkRateLimit(bucketKey, maxReqs, windowMs) {
    const now = Date.now();
    let arr = _rateBuckets.get(bucketKey);
    if (!arr) {
        arr = [];
        _rateBuckets.set(bucketKey, arr);
    }
    const cutoff = now - windowMs;
    while (arr.length && arr[0] <= cutoff) arr.shift();
    if (arr.length >= maxReqs) {
        const retrySec = Math.max(1, Math.ceil((arr[0] + windowMs - now) / 1000));
        return { allowed: false, retryAfter: retrySec };
    }
    arr.push(now);
    if (_rateBuckets.size > 4000) {
        const firstKey = _rateBuckets.keys().next().value;
        _rateBuckets.delete(firstKey);
    }
    return { allowed: true, retryAfter: 0 };
}

export function timingSafeEqualStr(a, b) {
    const sa = String(a || "");
    const sb = String(b || "");
    if (!sa || sa.length !== sb.length) return false;
    let diff = 0;
    for (let i = 0; i < sa.length; i++) {
        diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
    }
    return diff === 0;
}

function validateImageDataUrl(dataUrl, maxBytes = 600 * 1024) {
    const m = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(String(dataUrl || "").trim());
    if (!m) return { ok: false, error: "Разрешены только изображения JPEG, PNG или WebP" };
    const mimeSub = m[1].toLowerCase();
    const b64 = m[2];
    const approxBytes = Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);
    if (approxBytes < 32 || approxBytes > maxBytes) {
        return { ok: false, error: "Недопустимый размер изображения (макс. 600 КБ)" };
    }
    try {
        const headRaw = atob(b64.slice(0, 24));
        const b = Array.from(headRaw, ch => ch.charCodeAt(0));
        const isJpeg = b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF;
        const isPng = b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47;
        const isWebp = b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
                       b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50;
        if ((mimeSub === "jpeg" || mimeSub === "jpg") && !isJpeg) return { ok: false, error: "Повреждённый JPEG-файл" };
        if (mimeSub === "png" && !isPng) return { ok: false, error: "Повреждённый PNG-файл" };
        if (mimeSub === "webp" && !isWebp) return { ok: false, error: "Повреждённый WebP-файл" };
        return { ok: true, mimeSub, approxBytes };
    } catch (e) {
        return { ok: false, error: "Некорректные данные изображения" };
    }
}

async function sha256Hex(str) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
    return toHex(new Uint8Array(buf));
}

function getTodayDateStr() {
    return new Date().toISOString().slice(0, 10);
}

function randomCode(len = 6) {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const arr = new Uint8Array(len);
    crypto.getRandomValues(arr);
    return Array.from(arr, b => chars[b % chars.length]).join("");
}

/* =========================================================================
   ВЕРИФИКАЦИЯ TELEGRAM INIT DATA (HMAC-SHA256)
   ========================================================================= */
async function hmacSha256(keyBytes, dataStr) {
    const key = await crypto.subtle.importKey(
        "raw",
        keyBytes,
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
    );
    const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(dataStr));
    return new Uint8Array(sig);
}

function toHex(bytes) {
    return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

export async function verifyTelegramInitData(initData, botToken, maxAgeSec = 86400) {
    if (!initData || !botToken) return null;
    try {
        const params = new URLSearchParams(initData);
        const hash = params.get("hash");
        if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) return null;
        params.delete("hash");

        const authDate = Number(params.get("auth_date") || 0);
        const nowSec = Math.floor(Date.now() / 1000);
        if (!authDate || authDate > nowSec + 300 || (nowSec - authDate) > maxAgeSec) {
            return null;
        }

        const entries = Array.from(params.entries()).sort((a, b) => a[0].localeCompare(b[0]));
        const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join("\n");

        const secretKey = await hmacSha256(new TextEncoder().encode("WebAppData"), botToken);
        const computed = toHex(await hmacSha256(secretKey, dataCheckString));
        if (!timingSafeEqualStr(computed, hash.toLowerCase())) return null;

        const userStr = params.get("user");
        if (!userStr) return null;
        const user = JSON.parse(userStr);
        if (!user?.id) return null;
        return {
            id: Number(user.id),
            first_name: String(user.first_name || "Участник").slice(0, 40),
            username: String(user.username || "").slice(0, 40)
        };
    } catch (e) {
        return null;
    }
}

/* =========================================================================
   TELEGRAM BOT API (УВЕДОМЛЕНИЯ ОТ МАСКОТА НИКО)
   ========================================================================= */
async function sendTelegramMessage(env, chatId, text, replyMarkup = null) {
    if (!(env.TELEGRAM_BOT_TOKEN || env.BOT_TOKEN) || !chatId) return false;
    try {
        const body = {
            chat_id: chatId,
            text,
            parse_mode: "HTML",
            disable_web_page_preview: true
        };
        if (replyMarkup) body.reply_markup = replyMarkup;
        const res = await fetch(`https://api.telegram.org/bot${(env.TELEGRAM_BOT_TOKEN || env.BOT_TOKEN)}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body)
        });
        return res.ok;
    } catch (e) {
        return false;
    }
}

async function answerCallbackQuery(env, callbackQueryId, text = "") {
    if (!(env.TELEGRAM_BOT_TOKEN || env.BOT_TOKEN) || !callbackQueryId) return;
    try {
        await fetch(`https://api.telegram.org/bot${(env.TELEGRAM_BOT_TOKEN || env.BOT_TOKEN)}/answerCallbackQuery`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ callback_query_id: callbackQueryId, text })
        });
    } catch (e) {}
}

function escapeHtml(s) {
    return String(s || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/* =========================================================================
   ХЕЛПЕРЫ ДЛЯ D1 СЕМЬИ
   ========================================================================= */
async function getUserFamilyRow(db, tgId) {
    return await db.prepare(`
        SELECT f.*, m.role AS my_role, m.share_wins AS my_share_wins
        FROM family_members m
        JOIN families f ON f.id = m.family_id
        WHERE m.tg_id = ?
        LIMIT 1
    `).bind(tgId).first();
}

async function buildFamilySnapshot(db, familyId, myTgId, botUsername = "") {
    const fam = await db.prepare(`SELECT * FROM families WHERE id = ?`).bind(familyId).first();
    if (!fam) return null;

    const [membersRes, sharedRes, eatOutRes, voteRes, checksRes, urgentRes] = await Promise.all([
        db.prepare(`
            SELECT tg_id, first_name, username, role, daily_kcal, meals_count,
                   preferences_text, streak_days, share_wins, grocery_contrib_json,
                   in_store_since, last_day_done_date, joined_at
            FROM family_members WHERE family_id = ? ORDER BY joined_at ASC
        `).bind(familyId).all(),
        db.prepare(`
            SELECT day_index, slot_key, recipe_id, dish_title, cook_tg_id, cook_name, updated_at
            FROM family_shared_meals WHERE family_id = ?
        `).bind(familyId).all(),
        db.prepare(`
            SELECT date_str, slot_key, tg_id FROM family_eating_out
            WHERE family_id = ? AND date_str >= ?
        `).bind(familyId, new Date(Date.now() - 86400000).toISOString().slice(0, 10)).all(),
        db.prepare(`
            SELECT * FROM family_dinner_votes
            WHERE family_id = ? AND status = 'open'
            ORDER BY created_at DESC LIMIT 1
        `).bind(familyId).first(),
        db.prepare(`
            SELECT item_key, checked, actor_tg_id, actor_name, updated_at
            FROM family_grocery_checks WHERE family_id = ?
        `).bind(familyId).all(),
        db.prepare(`
            SELECT rowid AS row_no, id, name, note, added_by_tg_id, added_by_name, checked, created_at, updated_at
            FROM family_grocery_urgent WHERE family_id = ? ORDER BY created_at DESC LIMIT 40
        `).bind(familyId).all()
    ]);

    const now = Date.now();
    const members = (membersRes.results || []).map(m => ({
        tgId: m.tg_id,
        firstName: m.first_name,
        username: m.username || "",
        role: m.role,
        dailyKcal: m.daily_kcal,
        mealsCount: m.meals_count,
        preferencesText: m.preferences_text || "",
        streakDays: m.streak_days || 0,
        shareWins: Boolean(m.share_wins),
        inStore: Boolean(m.in_store_since && (now - m.in_store_since) < 3 * 3600 * 1000),
        lastDayDoneDate: m.last_day_done_date || "",
        groceryContrib: safeJsonParse(m.grocery_contrib_json, [])
    }));

    const sharedMeals = {};
    (sharedRes.results || []).forEach(r => {
        sharedMeals[`${r.day_index}:${r.slot_key}`] = {
            dayIndex: r.day_index,
            slotKey: r.slot_key,
            recipeId: r.recipe_id,
            dishTitle: r.dish_title,
            cookTgId: r.cook_tg_id || null,
            cookName: r.cook_name || "",
            updatedAt: r.updated_at
        };
    });

    const eatingOut = {};
    (eatOutRes.results || []).forEach(r => {
        const k = `${r.date_str}:${r.slot_key}`;
        if (!eatingOut[k]) eatingOut[k] = [];
        eatingOut[k].push(r.tg_id);
    });

    const groceryChecks = Object.create(null);
    (checksRes.results || []).forEach(r => {
        if (r.checked) {
            groceryChecks[r.item_key] = {
                checked: true,
                actorTgId: r.actor_tg_id,
                actorName: r.actor_name,
                updatedAt: r.updated_at
            };
        }
    });

    const activeVote = voteRes ? {
        id: voteRes.id,
        dayIndex: voteRes.day_index,
        slotKey: voteRes.slot_key,
        status: voteRes.status,
        candidates: safeJsonParse(voteRes.candidates_json, []),
        votes: safeJsonParse(voteRes.votes_json, {}),
        createdBy: voteRes.created_by,
        createdAt: voteRes.created_at
    } : null;

    const myRole = members.find(m => m.tgId === myTgId)?.role;
    if (!myRole) return null;
    const start = weekStart(now);
    const [guestRows, versions, tokens] = await Promise.all([
        db.prepare("SELECT * FROM family_guest_portions WHERE family_id=? AND date_str>=? AND date_str<date(?, '+7 days')")
            .bind(familyId, start, start).all(),
        db.prepare("SELECT prefix,version FROM family_check_versions WHERE family_id=?").bind(familyId).all(),
        myRole === "owner" ? db.prepare("SELECT code,role,expires_at FROM family_invites WHERE family_id=? AND expires_at>?")
            .bind(familyId, now).all() : null
    ]);
    const guestPortions = {};
    const guestGroceries = [];
    for (const row of guestRows.results) {
        (guestPortions[row.date_str] ||= {})[row.slot_key] = row.grams;
        guestGroceries.push(...safeJsonParse(row.items_json, []));
    }
    const groceryVersions = Object.fromEntries(versions.results.map(r => [r.prefix, r.version]));
    const urgentItems = urgentRes.results.map(u => ({
        id: u.id, name: u.name, note: u.note || "", checked: Boolean(u.checked),
        version: groceryVersions["urgent:" + u.id] || 0, createdAt: u.created_at,
        ...(myRole === "shopper_only" ? {} : { addedByTgId: u.added_by_tg_id, addedByName: u.added_by_name })
    }));
    for (const [key, info] of Object.entries(groceryChecks)) {
        info.version = groceryVersions[checkPrefix(key)] || 0;
        if (myRole === "shopper_only") {
            delete info.actorName;
            delete info.actorTgId;
        }
    }
    const common = { id: fam.id, myRole, groceryVersions, groceryChecks, urgentItems, serverTime: now };
    if (myRole === "shopper_only") {
        // Legacy urgent IDs contain the author's Telegram ID. Keep those internal.
        for(const key of Object.keys(groceryVersions))if(key.startsWith("urgent:"))delete groceryVersions[key];
        urgentItems.forEach((item,i)=>{
            item.id="u_"+urgentRes.results[i].row_no+"_"+item.createdAt;
            groceryVersions["urgent:"+item.id]=item.version;
        });
        return { ...common, groceryContrib: shoppingList(members, guestGroceries) };
    }
    const invites = tokens?.results.map(i => ({ inviteCode: i.code, role: i.role, expiresAt: i.expires_at }));
    const others=members.filter(m=>m.tgId!==myTgId&&m.role!=="shopper_only");
    const weight=m=>m.role==="shopper_only"?0:Math.max(1000,Number(m.dailyKcal)||2000);
    const total=members.reduce((sum,m)=>sum+weight(m),0);
    return {
        ...common, guestPortions, guestGroceries,
        name: fam.name,
        ...(invites ? { invites, botUsername: botUsername.replace(/^@/, "") } : {}),
        ownerTgId: fam.owner_tg_id,
        myTgId,
        sharedSlots: safeJsonParse(fam.shared_slots_json, ["dinner"]),
        coopStreak: fam.coop_streak || 0,
        lastCoopDate: fam.last_coop_date || null,
        members: members.map(m=>({
            tgId:m.tgId,firstName:m.firstName,role:m.role,inStore:m.inStore,
            portionWeight:total?weight(m)/total:0,
            ...(m.tgId===myTgId?{shareWins:m.shareWins}:{}),
            ...(m.shareWins?{streakDays:m.streakDays,lastDayDoneDate:m.lastDayDoneDate}:{})
        })),
        otherGroceries:shoppingList(others,[]),
        sharedExclusions:[...new Set(others.map(m=>m.preferencesText.trim()).filter(Boolean))].join(", "),
        sharedMeals,
        eatingOut,
        activeVote
    };
}

function safeJsonParse(str, fallback) {
    try { return JSON.parse(str); } catch (e) { return fallback; }
}

/* =========================================================================
   УВЕДОМЛЕНИЯ НИКО О ДОСТИЖЕНИЯХ СЕМЬИ (С ЛИМИТОМ 1/ДЕНЬ НА ПОЛУЧАТЕЛЯ)
   ========================================================================= */
async function dispatchNikoAchievement(env, db, fam, actor, eventType, payload = {}) {
    const today = getTodayDateStr();
    const others = await db.prepare(`
        SELECT tg_id, first_name FROM family_members
        WHERE family_id = ? AND role != 'shopper_only' AND tg_id != ?
    `).bind(fam.id, actor.id).all();

    const recipients = others.results || [];
    if (!recipients.length) return 0;

    let text = "";
    let btnLabel = "Отбить пять";
    let cbData = `hf:${actor.id}:${eventType}`;

    if (eventType === "streak") {
        const days = Number(payload.days) || 3;
        text = `<b>Нико · NutriX</b>\n${escapeHtml(actor.first_name)} держит ритм уже <b>${days} дн. подряд</b>. Отличная стабильность в семье «${escapeHtml(fam.name)}»!`;
    } else if (eventType === "grocery_done") {
        const periodLbl = payload.periodLabel || "ближайшие дни";
        text = `<b>Нико · NutriX</b>\n${escapeHtml(actor.first_name)} закрыл(а) семейную закупку на ${escapeHtml(periodLbl)} — на кухне снова полный комплект.`;
        btnLabel = "Сказать спасибо";
        cbData = `thx:${actor.id}:grocery`;
    } else if (eventType === "coop_day") {
        const streak = Number(payload.coopStreak) || 1;
        text = `<b>Нико · NutriX</b>\nВся семья «${escapeHtml(fam.name)}» сегодня на 100% в плане! Общая серия: <b>${streak} дн.</b>`;
    } else if (eventType === "day_done") {
        text = `<b>Нико · NutriX</b>\n${escapeHtml(actor.first_name)} закрыл(а) сегодняшний план питания на 100%.`;
    } else {
        return 0;
    }

    let sent = 0;
    for (const r of recipients) {
        // Жёсткий анти-спам: максимум 1 пуш о чужом достижении в сутки на получателя
        const already = await db.prepare(`
            SELECT id FROM family_achievement_pushes
            WHERE recipient_tg_id = ? AND date_str = ? AND event_type != 'dinner_ready' LIMIT 1
        `).bind(r.tg_id, today).first();
        if (already) continue;

        const ok = await sendTelegramMessage(env, r.tg_id, text, {
            inline_keyboard: [[{ text: btnLabel, callback_data: cbData }]]
        });
        if (ok) {
            await db.prepare(`
                INSERT INTO family_achievement_pushes (id, family_id, actor_tg_id, recipient_tg_id, event_type, date_str, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            `).bind(crypto.randomUUID(), fam.id, actor.id, r.tg_id, eventType, today, Date.now()).run();
            sent++;
        }
    }
    return sent;
}

/* =========================================================================
   AI-РАСЧЁТ КБЖУ (OPENROUTER): ТЕКСТ + ФОТО + КЭШ И КВОТЫ В D1
   ========================================================================= */
async function resolveAiUserKey(request, env) {
    const initData = request.headers.get("X-Telegram-Init-Data");
    const botToken = env.TELEGRAM_BOT_TOKEN || env.BOT_TOKEN;
    if (!botToken) return { key: null, tgUser: null };
    const maxAge = Math.max(300, Number(env.INIT_DATA_MAX_AGE_SEC) || 86400);
    const tgUser = await verifyTelegramInitData(initData, botToken, maxAge);
    if (tgUser) return { key: `tg:${tgUser.id}`, tgUser };
    if (String(env.ALLOW_DEV_LOCAL || "") === "true") {
        const origin = request.headers.get("Origin") || "";
        if (DEV_LOCAL_ORIGINS.includes(origin)) {
            return { key: "dev:local", tgUser: null };
        }
    }
    return { key: null, tgUser: null };
}

async function checkAndIncrementAiQuota(db, userKey, env, cost = 1) {
    const limit = Math.max(5, Number(env?.AI_DAILY_LIMIT) || 25);
    if (!db || !userKey) return { allowed: true, used: 0, limit };
    const today = getTodayDateStr();
    const row = await db.prepare(
        `SELECT req_count FROM ai_usage_daily WHERE user_key = ? AND date_str = ?`
    ).bind(userKey, today).first();
    const used = Number(row?.req_count || 0);
    if (used + cost > limit) {
        return { allowed: false, used, limit };
    }
    await db.prepare(`
        INSERT INTO ai_usage_daily (user_key, date_str, req_count, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(user_key, date_str) DO UPDATE SET
            req_count = req_count + excluded.req_count,
            updated_at = excluded.updated_at
    `).bind(userKey, today, cost, Date.now()).run();
    return { allowed: true, used: used + cost, limit };
}

// Техническая фильтрация помогает сократить риск, но не гарантирует обезличивание.
function unsafeAiText(text) {
    return /(?:@|https?:\/\/|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|(?:\+?\d[\s()-]*){10,}|диагноз|заболеван|болезн|беремен|лактац|лекарств|препарат|анализ крови|симптом|боли|аллерги)/i.test(text);
}

async function fetchAiUpstream(url, options, timeoutMs = 12000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try { return await fetch(url, { ...options, signal: controller.signal }); }
    finally { clearTimeout(timer); }
}

async function handleAiNutrition(request, env) {
    const { key: userKey } = await resolveAiUserKey(request, env);
    if (!userKey) return jsonRes({ error: "Требуется запуск внутри Telegram Mini App" }, 401);
    if (!env.DB) return jsonRes({ error: "AI временно недоступен: база не настроена" }, 503);
    const rl = checkRateLimit(`ai:${userKey}`, 8, 60 * 1000);
    if (!rl.allowed) return jsonRes({ error: "Слишком частые запросы. Подожди минуту." }, 429, _activeCorsHeaders, { "Retry-After": String(rl.retryAfter) });

    const body = await request.json().catch(() => ({}));
    const desc = String(body.food_description || "").trim().slice(0, 280);
    if (!desc) return jsonRes({ error: "food_description required" }, 400);
    if (unsafeAiText(desc)) return jsonRes({ error: "Введите только название и порцию еды без личных и медицинских данных. При вопросах о здоровье обратитесь к врачу." }, 400);
    if (!env.OPENROUTER_API_KEY) return jsonRes({ error: "OPENROUTER_API_KEY missing" }, 503);

    // 2. Проверяем дневную квоту в D1
    const quota = await checkAndIncrementAiQuota(env.DB, userKey, env, 1);
    if (!quota.allowed) {
        return jsonRes({ error: `Дневной лимит AI-расчётов исчерпан (${quota.limit}/день). Попробуй завтра.`, quota }, 429);
    }

    let res;
    try { res = await fetchAiUpstream("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
            "Authorization": `Bearer ${env.OPENROUTER_API_KEY}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            model: "openai/gpt-4o-mini",
            temperature: 0.1,
            response_format: { type: "json_object" },
            messages: [
                {
                    role: "system",
                    content: RF_MEDICAL_GUARDRAIL + " Верни строго JSON без пояснений: {\"kcal\": number, \"protein\": number, \"fat\": number, \"carbs\": number} для указанного блюда/продукта с учётом бренда и веса."
                },
                { role: "user", content: desc }
            ]
        })
    }); } catch (_) { return jsonRes({ error: "AI-сервис не ответил. Попробуйте позже." }, 502); }

    if (!res.ok) return jsonRes({ error: "AI upstream error" }, 502);
    const data = await res.json();
    const raw = data?.choices?.[0]?.message?.content || "{}";
    const parsed = safeJsonParse(raw, {});
    const fields = ["kcal", "protein", "fat", "carbs"];
    if (fields.some(k => parsed[k] === null || parsed[k] === "" || !Number.isFinite(Number(parsed[k])) || Number(parsed[k]) < 0 || Number(parsed[k]) > 10000) || Number(parsed.kcal) <= 0) {
        return jsonRes({ error: "Не удалось получить корректную оценку КБЖУ. Попробуйте ещё раз." }, 502);
    }
    const result = Object.fromEntries(fields.map(k => [k, Math.round(Number(parsed[k]))]));
    return jsonRes({ ...result, cached: false, quota });
}

function extractJsonObject(rawText) {
    const s = String(rawText || "").trim();
    const direct = safeJsonParse(s, null);
    if (direct && typeof direct === "object") return direct;
    const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) {
        const parsed = safeJsonParse(fenced[1].trim(), null);
        if (parsed && typeof parsed === "object") return parsed;
    }
    const brace = s.match(/\{[\s\S]*\}/);
    if (brace) {
        const parsed = safeJsonParse(brace[0], null);
        if (parsed && typeof parsed === "object") return parsed;
    }
    return {};
}


/* =========================================================================
   NUTRIX PRO v17 — ПОДПИСКА (PLATEGA СБП + TELEGRAM STARS + СЕМЬЯ -40%)
   ========================================================================= */
const PRO_BASE_PRICE_RUB = 150;
const PRO_BASE_PRICE_STARS = 100;
const PRO_YEARLY_PRICE_RUB = 1190;
const PRO_YEARLY_BASE_RUB = PRO_BASE_PRICE_RUB * 12;
const PRO_YEARLY_PRICE_STARS = 790;
const PRO_YEARLY_BASE_STARS = PRO_BASE_PRICE_STARS * 12;
const PRO_FAMILY_DISCOUNT_PCT = 40;
const PRO_DURATION_MS = 30 * 24 * 3600 * 1000;
const PRO_YEARLY_DURATION_MS = 365 * 24 * 3600 * 1000;
const FAMILY_DISCOUNT_TTL_MS = 7 * 24 * 3600 * 1000;
const FAMILY_DISCOUNT_COOLDOWN_MS = 90 * 24 * 3600 * 1000;
const FREE_WEEKLY_PHOTO_LIMIT = 3;

async function getWeeklyPhotoCount(db, tgId) {
    if (!db || !tgId) return 0;
    const since = Date.now() - 7 * 24 * 3600 * 1000;
    const row = await db.prepare(
        `SELECT COUNT(*) AS c FROM ai_photo_usage WHERE tg_id = ? AND created_at >= ?`
    ).bind(tgId, since).first().catch(() => ({ c: 0 }));
    return Number(row?.c || 0);
}


async function createSupportTicket(db, { id, first_name, username }, topic, now) {
    for (let attempt = 0; attempt < 4; attempt++) {
        const number = crypto.getRandomValues(new Uint32Array(1))[0];
        const code = `NX-${String(number).padStart(10, "0")}`;
        const result = await db.prepare(
            `INSERT INTO support_tickets (code, user_tg_id, user_name, user_username, topic, status, admin_msg_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'open', 0, ?, ?) ON CONFLICT(code) DO NOTHING`
        ).bind(code, id, first_name || "Пользователь", username || "", topic, now, now).run();
        if (result?.meta?.changes !== 0) return { code, id: Number(result?.meta?.last_row_id || 0) };
    }
    throw new Error("Unable to allocate a support ticket number");
}

async function sendSupportBotMessage(env, chatId, text, replyMarkup = null) {
    const token = env.SUPPORT_BOT_TOKEN || env.TELEGRAM_BOT_TOKEN || env.BOT_TOKEN;
    if (!token || !chatId) return null;
    try {
        const payload = { chat_id: chatId, text };
        if (replyMarkup) payload.reply_markup = replyMarkup;
        const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });
        const j = await r.json().catch(() => null);
        return j?.result || null;
    } catch (e) {
        return null;
    }
}

function getPrimaryAdminTgId(env) {
    const admins = String(env?.ADMIN_TG_IDS || "1696224717")
        .split(",")
        .map(s => Number(s.trim()))
        .filter(Boolean);
    return admins[0] || 1696224717;
}


const RF_MEDICAL_GUARDRAIL = "СТРОГОЕ ЮРИДИЧЕСКОЕ ПРАВИЛО (323-ФЗ РФ): Ты — информационно-справочный сервис расчёта КБЖУ, а НЕ врач и НЕ диетолог. ЗАПРЕЩЕНО ставить диагнозы, расшифровывать анализы, назначать БАДы/лекарства, составлять лечебные диеты (стол №5/№9, при диабете, гастрите, беременности/лактации). Если пользователь упоминает болезнь, боль, симптомы или лекарства — вежливо откажи и порекомендуй обратиться к врачу. Никогда не запрашивай и не выводи ФИО или личные контакты.";

async function getOrCreatePrivacyRow(db, tgId) {
    const now = Date.now();
    let row = await db.prepare(`SELECT * FROM user_privacy_settings WHERE tg_id = ?`).bind(tgId).first().catch(() => null);
    if (!row) {
        const uuid = crypto.randomUUID();
        await db.prepare(
            `INSERT OR IGNORE INTO user_privacy_settings (tg_id, internal_uuid, marketing_consent, receipt_email, updated_at) VALUES (?, ?, 0, '', ?)`
        ).bind(tgId, uuid, now).run().catch(() => {});
        row = { tg_id: tgId, internal_uuid: uuid, marketing_consent: 0, receipt_email: "", updated_at: now };
    }
    return row;
}

function isAdminTgUser(tgId, env) {
    const id = Number(tgId);
    if (!id) return false;
    const admins = String(env?.ADMIN_TG_IDS || "1696224717")
        .split(",")
        .map(s => Number(s.trim()))
        .filter(Boolean);
    return admins.includes(id);
}

export async function getUserProState(db, tgId, env) {
    const now = Date.now();
    let proUntil = 0;
    let source = "";
    let discountRow = null;
    let photoUsedWeek = 0;
    let renewRow = null;
    let privRow = null;
    let globalPro = false;
    let individualPro = false;

    if (db && tgId) {
        const [sub, disc, pCount, ren, prv] = await Promise.all([
            db.prepare(`SELECT pro_until, source FROM user_subscriptions WHERE tg_id = ?`).bind(tgId).first().catch(() => null),
            db.prepare(`SELECT * FROM family_pro_discounts WHERE tg_id = ?`).bind(tgId).first().catch(() => null),
            getWeeklyPhotoCount(db, tgId),
            db.prepare(`SELECT auto_renew FROM subscription_renew_settings WHERE tg_id = ?`).bind(tgId).first().catch(() => null),
            db.prepare(`SELECT marketing_consent, receipt_email FROM user_privacy_settings WHERE tg_id = ?`).bind(tgId).first().catch(() => null)
        ]);
        proUntil = Number(sub?.pro_until || 0);
        source = String(sub?.source || "");
        discountRow = disc;
        photoUsedWeek = pCount;
        renewRow = ren;
        privRow = prv;
        // Старые базы продолжают работать до применения отдельной миграции.
        const [globalRow, userRow] = await Promise.all([
            db.prepare(`SELECT enabled FROM pro_access_overrides WHERE tg_id = ?`).bind(0).first().catch(() => null),
            db.prepare(`SELECT enabled FROM pro_access_overrides WHERE tg_id = ?`).bind(tgId).first().catch(() => null)
        ]);
        globalPro = Number(globalRow?.enabled) === 1;
        individualPro = Number(userRow?.enabled) === 1;
    }

    const paidPro = proUntil > now;
    const isPro = paidPro || globalPro || individualPro;
    if (!paidPro && isPro) source = individualPro ? "admin_grant" : "admin_global";
    const daysLeft = paidPro ? Math.max(1, Math.ceil((proUntil - now) / (24 * 3600 * 1000))) : 0;

    const hasActiveDiscount = Boolean(
        !isPro &&
        discountRow &&
        !discountRow.used &&
        Number(discountRow.expires_at) > now &&
        (!discountRow.last_used_at || (now - Number(discountRow.last_used_at)) >= FAMILY_DISCOUNT_COOLDOWN_MS)
    );
    const discountPct = hasActiveDiscount ? (Number(discountRow.discount_pct) || PRO_FAMILY_DISCOUNT_PCT) : 0;
    const priceRub = hasActiveDiscount
        ? Math.round(PRO_BASE_PRICE_RUB * (100 - discountPct) / 100)
        : PRO_BASE_PRICE_RUB;
    const priceStars = hasActiveDiscount
        ? Math.round(PRO_BASE_PRICE_STARS * (100 - discountPct) / 100)
        : PRO_BASE_PRICE_STARS;

    return {
        isPro,
        proUntil: paidPro ? proUntil : 0,
        adminGranted: !paidPro && isPro,
        daysLeft,
        source,
        basePriceRub: PRO_BASE_PRICE_RUB,
        basePriceStars: PRO_BASE_PRICE_STARS,
        priceRub,
        priceStars,
        yearlyPriceRub: PRO_YEARLY_PRICE_RUB,
        yearlyBaseRub: PRO_YEARLY_BASE_RUB,
        yearlySaveRub: PRO_YEARLY_BASE_RUB - PRO_YEARLY_PRICE_RUB,
        yearlySavePct: Math.round((1 - PRO_YEARLY_PRICE_RUB / PRO_YEARLY_BASE_RUB) * 100),
        yearlyPriceStars: PRO_YEARLY_PRICE_STARS,
        yearlyBaseStars: PRO_YEARLY_BASE_STARS,
        discount: hasActiveDiscount ? {
            active: true,
            pct: discountPct,
            expiresAt: Number(discountRow.expires_at),
            daysLeft: Math.max(1, Math.ceil((Number(discountRow.expires_at) - now) / (24 * 3600 * 1000))),
            grantedByName: String(discountRow.granted_by_name || "Участник семьи")
        } : null,
        photoUsedWeek,
        photoFreeLimit: FREE_WEEKLY_PHOTO_LIMIT,
        plategaReady: Boolean(env?.PLATEGA_MERCHANT_ID && env?.PLATEGA_SECRET),
        starsReady: Boolean(env?.TELEGRAM_BOT_TOKEN || env?.BOT_TOKEN),
        paymentProvider: String(env?.PAYMENT_PROVIDER || "both"),
        autoRenew: paidPro && Boolean(renewRow ? renewRow.auto_renew : 1),
        marketingConsent: Boolean(privRow?.marketing_consent),
        receiptEmail: String(privRow?.receipt_email || ""),
        isAdmin: isAdminTgUser(tgId, env)
    };
}

async function hasFamilySharedAction(db, familyId) {
    const [m, c, u, v] = await Promise.all([
        db.prepare(`SELECT 1 AS ok FROM family_shared_meals WHERE family_id = ? LIMIT 1`).bind(familyId).first().catch(() => null),
        db.prepare(`SELECT 1 AS ok FROM family_grocery_checks WHERE family_id = ? LIMIT 1`).bind(familyId).first().catch(() => null),
        db.prepare(`SELECT 1 AS ok FROM family_grocery_urgent WHERE family_id = ? LIMIT 1`).bind(familyId).first().catch(() => null),
        db.prepare(`SELECT 1 AS ok FROM family_dinner_votes WHERE family_id = ? LIMIT 1`).bind(familyId).first().catch(() => null)
    ]);
    return Boolean(m || c || u || v);
}

async function grantFamilyProDiscounts(env, db, buyerTgId, buyerName, purchaseTimeMs) {
    if (!db || !buyerTgId) return 0;
    const fam = await getUserFamilyRow(db, buyerTgId);
    if (!fam) return 0;

    // Анти-абуз 1: у семьи должно быть минимум 1 реальное совместное действие
    const hasActivity = await hasFamilySharedAction(db, fam.id);
    if (!hasActivity) return 0;

    // Анти-абуз 2: скидку получают ТОЛЬКО те, кто уже состоял в семье ДО момента покупки
    const minTenureMs = Math.max(1000, (Number(env?.FAMILY_DISCOUNT_MIN_HOURS) || 0) * 3600 * 1000);
    const joinedBeforeCutoff = purchaseTimeMs - minTenureMs;

    const othersRes = await db.prepare(`
        SELECT tg_id, first_name, joined_at FROM family_members
        WHERE family_id = ? AND role != 'shopper_only' AND tg_id != ? AND joined_at <= ?
    `).bind(fam.id, buyerTgId, joinedBeforeCutoff).all();

    const members = othersRes.results || [];
    if (!members.length) return 0;

    const now = purchaseTimeMs;
    const expiresAt = now + FAMILY_DISCOUNT_TTL_MS;
    const appUrl = env.BOT_USERNAME ? `https://t.me/${env.BOT_USERNAME}` : "https://xionix69.github.io/NutriX/";
    let granted = 0;

    for (const m of members) {
        const sub = await db.prepare(`SELECT pro_until FROM user_subscriptions WHERE tg_id = ?`).bind(m.tg_id).first().catch(() => null);
        if (sub && Number(sub.pro_until) > now) continue;

        // Анти-абуз 3: кулдаун 90 дней на аккаунт (нельзя прыгать по семьям ради скидки)
        const prevDisc = await db.prepare(`SELECT last_used_at FROM family_pro_discounts WHERE tg_id = ?`).bind(m.tg_id).first().catch(() => null);
        if (prevDisc && Number(prevDisc.last_used_at) > 0 && (now - Number(prevDisc.last_used_at)) < FAMILY_DISCOUNT_COOLDOWN_MS) {
            continue;
        }

        await db.prepare(`
            INSERT INTO family_pro_discounts (tg_id, family_id, granted_by_tg_id, granted_by_name, discount_pct, expires_at, used, last_used_at, created_at)
            VALUES (?, ?, ?, ?, ?, ?, 0, COALESCE((SELECT last_used_at FROM family_pro_discounts WHERE tg_id = ?), 0), ?)
            ON CONFLICT(tg_id) DO UPDATE SET
                family_id = excluded.family_id,
                granted_by_tg_id = excluded.granted_by_tg_id,
                granted_by_name = excluded.granted_by_name,
                discount_pct = excluded.discount_pct,
                expires_at = excluded.expires_at,
                used = 0,
                created_at = excluded.created_at
        `).bind(m.tg_id, fam.id, buyerTgId, String(buyerName || "Участник семьи").slice(0, 40), PRO_FAMILY_DISCOUNT_PCT, expiresAt, m.tg_id, now).run();

        await sendTelegramMessage(
            env,
            m.tg_id,
            `<b>Нико · Семейная скидка 40%</b>\n${escapeHtml(buyerName || "Участник семьи")} подключил(а) <b>NutriX PRO</b>!\nДля тебя как участника семьи «${escapeHtml(fam.name)}» открыта скидка <b>40%</b> на первый месяц (<b>90 ₽</b> вместо 150 ₽) на 7 дней.`,
            { inline_keyboard: [[{ text: "Забрать скидку 40% в NutriX", url: appUrl }]] }
        );
        granted++;
    }
    return granted;
}

async function activateProForUser(env, db, tgId, buyerName, provider, txId, usedDiscount = false, durationMs = PRO_DURATION_MS) {
    const now = Date.now();
    const existing = await db.prepare(`SELECT pro_until FROM user_subscriptions WHERE tg_id = ?`).bind(tgId).first().catch(() => null);
    const baseTime = Math.max(now, Number(existing?.pro_until || 0));
    const nextUntil = baseTime + (Number(durationMs) || PRO_DURATION_MS);

    await db.prepare(`
        INSERT INTO user_subscriptions (tg_id, plan, pro_until, source, last_tx_id, updated_at)
        VALUES (?, 'pro', ?, ?, ?, ?)
        ON CONFLICT(tg_id) DO UPDATE SET
            pro_until = excluded.pro_until,
            source = excluded.source,
            last_tx_id = excluded.last_tx_id,
            updated_at = excluded.updated_at
    `).bind(tgId, nextUntil, provider, String(txId || ""), now).run();

    if (usedDiscount) {
        await db.prepare(`
            UPDATE family_pro_discounts SET used = 1, last_used_at = ? WHERE tg_id = ?
        `).bind(now, tgId).run().catch(() => {});
    }

    const grantedCount = await grantFamilyProDiscounts(env, db, tgId, buyerName, now);
    return { proUntil: nextUntil, familyDiscountsGranted: grantedCount };
}

async function answerPreCheckoutQuery(env, preCheckoutQueryId, ok = true, errorMessage = "") {
    const token = env.TELEGRAM_BOT_TOKEN || env.BOT_TOKEN;
    if (!token || !preCheckoutQueryId) return;
    const body = { pre_checkout_query_id: preCheckoutQueryId, ok };
    if (!ok && errorMessage) body.error_message = errorMessage;
    await fetch(`https://api.telegram.org/bot${token}/answerPreCheckoutQuery`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
    }).catch(() => {});
}

export async function handleAiPhoto(request, env) {
    const { key: userKey } = await resolveAiUserKey(request, env);
    if (!userKey) return jsonRes({ error: "Требуется запуск внутри Telegram Mini App" }, 401);
    if (!env.DB) return jsonRes({ error: "AI временно недоступен: база не настроена" }, 503);
    const apiKey = env.OPENROUTER_API_KEY || env.OPENROUTER_KEY || "";
    if (!apiKey) return jsonRes({ error: "OPENROUTER_API_KEY missing" }, 503);

    const rl = checkRateLimit(`ai:${userKey}`, 8, 60 * 1000);
    if (!rl.allowed) return jsonRes({ error: "Слишком частые запросы. Подожди минуту." }, 429, _activeCorsHeaders, { "Retry-After": String(rl.retryAfter) });

    const body = await request.json().catch(() => ({}));
    const imgB64 = String(body.image_base64 || "").trim();
    const hint = String(body.hint || "").trim().slice(0, 160);
    if (unsafeAiText(hint)) return jsonRes({ error: "Укажите только описание еды, без личных и медицинских данных." }, 400);
    const imgCheck = validateImageDataUrl(imgB64, 600 * 1024);
    if (!imgCheck.ok) {
        return jsonRes({ error: imgCheck.error }, imgCheck.error.includes("размер") ? 413 : 400);
    }

    const tgIdNum = Number(String(userKey).startsWith("tg:") ? String(userKey).slice(3) : 0);
    if (env.DB && tgIdNum) {
        const proState = await getUserProState(env.DB, tgIdNum, env);
        if (!proState.isPro && proState.photoUsedWeek >= FREE_WEEKLY_PHOTO_LIMIT) {
            return jsonRes({
                error: `Бесплатный лимит (${FREE_WEEKLY_PHOTO_LIMIT} фото еды в неделю) исчерпан. Подключи NutriX PRO для безлимитного сканера.`,
                code: "pro_required",
                photoUsedWeek: proState.photoUsedWeek,
                photoFreeLimit: FREE_WEEKLY_PHOTO_LIMIT
            }, 402);
        }
    }

    const quota = await checkAndIncrementAiQuota(env.DB, userKey, env, 2);
    if (!quota.allowed) {
        return jsonRes({ error: `Дневной лимит AI-расчётов исчерпан (${quota.limit}/день).`, quota }, 429);
    }

    const userParts = [
        {
            type: "text",
            text: `Определи блюдо на фото (или прочитай таблицу КБЖУ, если это этикетка), оцени вес порции в граммах и КБЖУ.${hint ? ` Комментарий: ${hint}.` : ""} Верни строго один JSON-объект без лишнего текста: {"title": "название на русском", "grams": number, "kcal": number, "protein": number, "fat": number, "carbs": number, "items": ["ингредиент 1", "ингредиент 2"], "confidence": "high|medium|low"}`
        },
        {
            type: "image_url",
            image_url: { url: imgB64 }
        }
    ];

    const models = [
        env.AI_VISION_MODEL,
        "google/gemini-2.0-flash-001",
        "openai/gpt-4o-mini"
    ].filter(Boolean);

    let lastStatus = 502;
    let lastErrMsg = "unknown";

    for (const model of models) {
        let res;
        try { res = await fetchAiUpstream("https://openrouter.ai/api/v1/chat/completions", {
            method: "POST",
            headers: {
                "Authorization": `Bearer ${apiKey}`,
                "Content-Type": "application/json",
                "HTTP-Referer": "https://xionix69.github.io/NutriX/",
                "X-Title": "NutriX"
            },
            body: JSON.stringify({
                model,
                temperature: 0.15,
                max_tokens: 450,
                messages: [
                    {
                        role: "system",
                        content: RF_MEDICAL_GUARDRAIL + " Оцениваешь порцию и КБЖУ по фото тарелки или этикетки. Отвечай строго валидным JSON на русском языке."
                    },
                    { role: "user", content: userParts }
                ]
            })
        }, 6000); } catch (_) { lastStatus = 502; lastErrMsg = "timeout"; continue; }

        if (res.ok) {
            const data = await res.json().catch(() => ({}));
            const raw = data?.choices?.[0]?.message?.content || "{}";
            const parsed = extractJsonObject(raw);
            const values = ["grams", "kcal", "protein", "fat", "carbs"].map(key => {
                const value = parsed?.[key];
                return typeof value === "number" || (typeof value === "string" && value.trim()) ? Number(value) : NaN;
            });
            const [grams, kcal, protein, fat, carbs] = values;
            const macroMass = protein + fat + carbs;
            if (values.some(value => !Number.isFinite(value) || value < 0 || value > 10000) ||
                grams <= 0 || kcal > grams * 9 || macroMass > grams * 1.05 || (kcal === 0 && macroMass > 0)) continue;
            if (env.DB && tgIdNum) {
                await env.DB.prepare(`INSERT INTO ai_photo_usage (id, tg_id, created_at) VALUES (?, ?, ?)`)
                    .bind(crypto.randomUUID(), tgIdNum, Date.now()).run().catch(() => {});
            }
            return jsonRes({
                title: String(parsed.title || "Блюдо по фото").slice(0, 80),
                grams,
                kcal,
                protein,
                fat,
                carbs,
                items: Array.isArray(parsed.items) ? parsed.items.slice(0, 8).map(s => String(s).slice(0, 48)) : [],
                confidence: ["high", "medium", "low"].includes(parsed.confidence) ? parsed.confidence : "medium",
                model,
                quota
            });
        }

        lastStatus = res.status;
        const errBody = await res.json().catch(() => ({}));
        lastErrMsg = errBody?.error?.message || (await res.text().catch(() => "")) || `HTTP ${res.status}`;
        // Если ключ невалидный (401) или нет баланса (402) — нет смысла пробовать вторую модель
        if (res.status === 401 || res.status === 402) break;
    }

    if (String(env.DEBUG_MODE || "") === "true") {
        return jsonRes({ error: `OpenRouter (${lastStatus}): ${String(lastErrMsg).slice(0, 140)}` }, 502);
    }
    return jsonRes({ error: "Сервис распознавания фото временно недоступен. Попробуй позже." }, 502);
}

/* =========================================================================
   УМНЫЕ CRON-УВЕДОМЛЕНИЯ НИКО (УТРО / ВЕЧЕР / ВОСКРЕСЕНЬЕ)
   ========================================================================= */
async function runScheduledNikoPushes(env, nowMs = Date.now()) {
    if (!env.DB || !(env.TELEGRAM_BOT_TOKEN || env.BOT_TOKEN)) return;
    const appUrl = env.BOT_USERNAME ? `https://t.me/${env.BOT_USERNAME}` : "https://xionix69.github.io/NutriX/";

    const rows = await env.DB.prepare(`
        SELECT * FROM (
            SELECT p.*, datetime(? / 1000 + p.tz_offset_min * 60, 'unixepoch') AS local_time
            FROM user_push_prefs p
            WHERE p.morning_enabled = 1 OR p.evening_enabled = 1 OR p.sunday_enabled = 1
        )
        WHERE (morning_enabled = 1 AND strftime('%H', local_time) BETWEEN '08' AND '09'
            AND COALESCE(last_morning_date, '') <> date(local_time))
          OR (evening_enabled = 1 AND strftime('%H', local_time) BETWEEN '20' AND '21'
            AND COALESCE(last_evening_date, '') <> date(local_time) AND COALESCE(last_day_done_date, '') <> date(local_time))
          OR (sunday_enabled = 1 AND strftime('%w', local_time) = '0'
            AND strftime('%H', local_time) BETWEEN '17' AND '18' AND COALESCE(last_sunday_date, '') <> date(local_time))
        ORDER BY tg_id LIMIT 500
    `).bind(nowMs).all();

    for (const u of (rows.results || [])) {
        const offsetMin = Number.isFinite(Number(u.tz_offset_min)) ? Number(u.tz_offset_min) : 180;
        const local = new Date(nowMs + offsetMin * 60000);
        const hour = local.getUTCHours();
        const dow = local.getUTCDay(); // 0 = Sunday
        const localDate = local.toISOString().slice(0, 10);
        const name = escapeHtml(u.first_name || "Привет");
        const replyMarkup = {
            inline_keyboard: [[{ text: "Открыть NutriX", url: appUrl }]]
        };

        // 1. Утро (08:00–09:59): план дня
        if (u.morning_enabled && hour >= 8 && hour <= 9 && u.last_morning_date !== localDate) {
            const ok = await sendTelegramMessage(
                env,
                u.tg_id,
                `<b>Нико · Доброе утро, ${name}</b>
Меню на сегодня уже ждёт в NutriX. Дневная цель: <b>${u.daily_kcal || 2000} ккал</b> — начнём с завтрака?`,
                replyMarkup
            );
            if (ok) {
                await env.DB.prepare(`UPDATE user_push_prefs SET last_morning_date = ? WHERE tg_id = ?`)
                    .bind(localDate, u.tg_id).run().catch(() => {});
            }
            continue;
        }

        // 2. Вечер (20:00–21:59): сохранение серии, если день ещё не закрыт
        if (u.evening_enabled && hour >= 20 && hour <= 21 && u.last_evening_date !== localDate && u.last_day_done_date !== localDate) {
            const streakLine = (u.streak_days || 0) >= 2
                ? `Не дай сгореть серии в <b>${u.streak_days} дн.</b> — отметь оставшиеся приёмы пищи.`
                : `Отметь ужин за 10 секунд, чтобы закрепить результат дня.`;
            const ok = await sendTelegramMessage(
                env,
                u.tg_id,
                `<b>Нико · Итог дня</b>
${streakLine}`,
                replyMarkup
            );
            if (ok) {
                await env.DB.prepare(`UPDATE user_push_prefs SET last_evening_date = ? WHERE tg_id = ?`)
                    .bind(localDate, u.tg_id).run().catch(() => {});
            }
            continue;
        }

        // 3. Воскресенье (17:00–18:59): закупка на новую неделю
        if (u.sunday_enabled && dow === 0 && hour >= 17 && hour <= 18 && u.last_sunday_date !== localDate) {
            const ok = await sendTelegramMessage(
                env,
                u.tg_id,
                `<b>Нико · План на неделю</b>
Воскресенье — лучшее время собрать рацион на 7 дней и список покупок в 1 клик. Заглянем в корзину?`,
                replyMarkup
            );
            if (ok) {
                await env.DB.prepare(`UPDATE user_push_prefs SET last_sunday_date = ? WHERE tg_id = ?`)
                    .bind(localDate, u.tg_id).run().catch(() => {});
            }
        }
    }
}

/* =========================================================================
   ГЛАВНЫЙ ROUTER WORKER
   ========================================================================= */

export async function handleAiMenuPick(request, env) {
    const { key: userKey } = await resolveAiUserKey(request, env);
    if (!userKey) return jsonRes({ error: "Требуется запуск внутри Telegram Mini App" }, 401);
    if (!env.DB) return jsonRes({ error: "AI временно недоступен: база не настроена" }, 503);
    const apiKey = env.OPENROUTER_API_KEY || env.OPENROUTER_KEY || "";
    if (!apiKey) return jsonRes({ error: "OPENROUTER_API_KEY missing" }, 503);

    const rl = checkRateLimit(`ai:${userKey}`, 8, 60 * 1000);
    if (!rl.allowed) return jsonRes({ error: "Слишком частые запросы. Подожди минуту." }, 429, _activeCorsHeaders, { "Retry-After": String(rl.retryAfter) });

    const tgIdNum = Number(String(userKey).startsWith("tg:") ? String(userKey).slice(3) : 0);
    if (env.DB && tgIdNum) {
        const proState = await getUserProState(env.DB, tgIdNum, env);
        if (!proState.isPro) {
            return jsonRes({
                error: "Подбор блюд по фото меню кафе («Что заказать?») доступен в NutriX PRO.",
                code: "pro_required"
            }, 402);
        }
    }

    const body = await request.json().catch(() => ({}));
    const imgB64 = String(body.image_base64 || "").trim();
    const imgCheck = validateImageDataUrl(imgB64, 600 * 1024);
    if (!imgCheck.ok) {
        return jsonRes({ error: imgCheck.error }, imgCheck.error.includes("размер") ? 413 : 400);
    }

    const remKcal = Math.max(150, Math.min(4000, Number(body.remKcal) || 650));
    const remProtein = Math.max(10, Math.min(300, Number(body.remProtein) || 45));
    const remFat = Math.max(5, Math.min(200, Number(body.remFat) || 22));
    const remCarbs = Math.max(10, Math.min(450, Number(body.remCarbs) || 65));

    const quota = await checkAndIncrementAiQuota(env.DB, userKey, env, 2);
    if (!quota.allowed) {
        return jsonRes({ error: `Дневной лимит AI-расчётов исчерпан (${quota.limit}/день).`, quota }, 429);
    }

    const userParts = [
        {
            type: "text",
            text: `Прочитай меню ресторана/кафе на фото и выбери ТОП-3 лучших блюда, которые идеально впишутся в остаток КБЖУ пользователя на сегодня: ${remKcal} ккал (Белки ${remProtein} г, Жиры ${remFat} г, Углеводы ${remCarbs} г). Верни строго один JSON-объект без лишнего текста: {"picks":[{"title":"название блюда из меню","reason":"коротко почему подходит (1 предложение)","kcal":number,"protein":number,"fat":number,"carbs":number,"matchPct":number}]}`
        },
        {
            type: "image_url",
            image_url: { url: imgB64 }
        }
    ];

    const models = ["google/gemini-2.5-flash", "google/gemini-2.0-flash-001", "openai/gpt-4o-mini"];
    for (const model of models) {
        try {
            const resp = await fetchAiUpstream("https://openrouter.ai/api/v1/chat/completions", {
                method: "POST",
                headers: {
                    "Authorization": `Bearer ${apiKey}`,
                    "Content-Type": "application/json",
                    "HTTP-Referer": "https://xionix69.github.io/NutriX/",
                    "X-Title": "NutriX Cafe Menu Picker"
                },
                body: JSON.stringify({
                    model,
                    messages: [{ role: "system", content: RF_MEDICAL_GUARDRAIL }, { role: "user", content: userParts }],
                    temperature: 0.25,
                    max_tokens: 650
                })
            });
            if (!resp.ok) continue;
            const data = await resp.json().catch(() => null);
            const raw = String(data?.choices?.[0]?.message?.content || "").trim();
            const m = raw.match(/\{[\s\S]*\}/);
            if (!m) continue;
            const parsed = JSON.parse(m[0]);
            const validPick = p => p && typeof p.title === "string" && p.title.trim()
                && ["kcal", "protein", "fat", "carbs"].every(k => p[k] !== null && p[k] !== "" && Number.isFinite(Number(p[k])) && Number(p[k]) >= 0 && Number(p[k]) <= 10000)
                && Number(p.kcal) > 0;
            const picks = Array.isArray(parsed?.picks) ? parsed.picks.filter(validPick).slice(0, 3).map(p => ({
                title: String(p.title).slice(0, 80),
                reason: String(p.reason || "Проверь состав и порцию").slice(0, 140),
                kcal: Math.round(Number(p.kcal)),
                protein: Math.round(Number(p.protein)),
                fat: Math.round(Number(p.fat)),
                carbs: Math.round(Number(p.carbs)),
                matchPct: Math.max(0, Math.min(100, Math.round(Number(p.matchPct) || 0)))
            })) : [];
            if (picks.length) return jsonRes({ picks });
        } catch (e) {}
    }
    return jsonRes({ error: "Не удалось распознать меню на фото. Попробуй снять крупнее и чётче." }, 502);
}

export default {
    async scheduled(event, env, ctx) {
        ctx.waitUntil(runScheduledNikoPushes(env, event?.scheduledTime ?? Date.now()));
    },

    async fetch(request, env) {
        _activeCorsHeaders = buildCorsHeaders(request, env);
        const url = new URL(request.url);
        const path = url.pathname.replace(/\/+$/, "") || "/";

        if (request.method === "OPTIONS") {
            if (!isOriginAllowed(request, env)) {
                return new Response(null, { status: 403, headers: SECURITY_HEADERS });
            }
            return new Response(null, { status: 204, headers: { ...SECURITY_HEADERS, ..._activeCorsHeaders } });
        }

        const isServerWebhook = path === "/bot/webhook" || path === "/pro/webhook/platega";
        if (!isServerWebhook && !isOriginAllowed(request, env)) {
            return jsonRes({ error: "Origin not allowed" }, 403);
        }

        // Приём новых платежей нельзя включать до внедрения выдачи чеков НПД.
        if (request.method === "POST" && ["/pro/checkout/platega", "/pro/checkout/stars"].includes(path)) {
            return jsonRes({ error: "Оплата временно недоступна." }, 503);
        }

        const clientIp = request.headers.get("CF-Connecting-IP") || "unknown";

        // 1. Telegram Bot Webhook (строго с проверкой X-Telegram-Bot-Api-Secret-Token)
        if (path === "/bot/webhook" && request.method === "POST") {
            const expectedSecret = String(env.TELEGRAM_WEBHOOK_SECRET || "");
            const gotSecret = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
            if (!expectedSecret || !timingSafeEqualStr(gotSecret, expectedSecret)) {
                return jsonRes({ error: "Forbidden" }, 403);
            }
            const update = await request.json().catch(() => ({}));
            const command = update.message?.text?.trim() || "";
            if (/^(?:\/terms(?:@\w+)?|\/start legal)$/.test(command)) {
                const legalUrl = "https://xionix69.github.io/NutriX/legal.html";
                const delivered = await sendTelegramMessage(env, update.message.chat.id, "Документы и поддержка NutriX", {
                    inline_keyboard: [
                        [{ text: "Пользовательское соглашение", url: legalUrl + "#offer" }],
                        [{ text: "Политика конфиденциальности", url: legalUrl + "#privacy" }],
                        [{ text: "Тарифы", url: legalUrl + "#prices" }],
                        [{ text: "Поддержка", url: legalUrl + "#support" }]
                    ]
                });
                return jsonRes({ ok: delivered }, delivered ? 200 : 503);
            }
            if (/^(?:\/paysupport(?:@\w+)?|\/start paysupport)$/.test(command)) {
                const username = String(env.SUPPORT_BOT_USERNAME || "").replace(/^@/, "");
                const contact = /^[a-zA-Z0-9_]{5,32}$/.test(username) ? `Напишите @${username}.` : "Откройте NutriX → Профиль → Поддержка и выберите «Оплата и PRO».";
                const delivered = await sendTelegramMessage(env, update.message.chat.id, contact + " Укажите дату и сумму списания.");
                return jsonRes({ ok: delivered }, delivered ? 200 : 503);
            }
            const cq = update?.callback_query;
            if (cq?.data) {
                const fromName = cq.from?.first_name || "Участник семьи";
                const parts = String(cq.data).split(":");
                const action = parts[0];
                const targetTgId = Number(parts[1]);
                if (targetTgId && targetTgId !== cq.from?.id) {
                    const replyText = action === "thx"
                        ? `<b>Нико · NutriX</b>\n${escapeHtml(fromName)} передал(а) тебе спасибо за семейную закупку!`
                        : `<b>Нико · NutriX</b>\n${escapeHtml(fromName)} отбил(а) тебе пять за отличный результат!`;
                    await sendTelegramMessage(env, targetTgId, replyText);
                }
                await answerCallbackQuery(env, cq.id, action === "thx" ? "Спасибо отправлено!" : "Пять передано!");
            }

            // Telegram Stars: pre_checkout_query (ответ < 10 сек)
            if (update?.pre_checkout_query?.id) {
                const pq = update.pre_checkout_query;
                await answerPreCheckoutQuery(env, pq.id, false, "Покупка PRO пока закрыта");
            }

            // Telegram Stars: successful_payment
            const sp = update?.message?.successful_payment;
            if (sp && sp.currency === "XTR" && env.DB) {
                const payloadParts = String(sp.invoice_payload || "").split(":");
                const txId = payloadParts[2] || "";
                const chargeId = String(sp.telegram_payment_charge_id || "");
                const payerId = Number(update.message?.from?.id || payloadParts[1] || 0);
                const payerName = String(update.message?.from?.first_name || "Участник семьи");
                if (payerId && txId && chargeId) {
                    const tx = await env.DB.prepare(`SELECT * FROM payment_transactions WHERE id = ?`).bind(txId).first().catch(() => null);
                    if (tx && tx.status !== "confirmed" && Number(tx.tg_id) === payerId && Number(sp.total_amount) >= Number(tx.amount_stars)) {
                        await env.DB.prepare(`
                            UPDATE payment_transactions SET status = 'confirmed', external_id = ?, confirmed_at = ? WHERE id = ?
                        `).bind(chargeId, Date.now(), txId).run();
                        const isYearlyStars = Number(tx.amount_stars) >= PRO_YEARLY_PRICE_STARS;
                        await activateProForUser(env, env.DB, payerId, payerName, "stars", txId, Number(tx.discount_pct) > 0, isYearlyStars ? PRO_YEARLY_DURATION_MS : PRO_DURATION_MS);
                    }
                }
            }
            return jsonRes({ ok: true });
        }

        // 1b. Platega.io Webhook (серверное подтверждение оплаты СБП/картой)
        if (path === "/pro/webhook/platega" && request.method === "POST") {
            if (!env.DB) return jsonRes({ error: "DB not configured" }, 503);
            const expectedSecret = String(env.PLATEGA_SECRET || "");
            const expectedMerchant = String(env.PLATEGA_MERCHANT_ID || "");
            const gotSecret = request.headers.get("X-Secret") || "";
            const gotMerchant = request.headers.get("X-MerchantId") || "";
            if (!expectedSecret || !expectedMerchant || !timingSafeEqualStr(gotSecret, expectedSecret) || !timingSafeEqualStr(gotMerchant, expectedMerchant)) {
                return jsonRes({ error: "Forbidden" }, 403);
            }
            const cb = await request.json().catch(() => ({}));
            const status = String(cb.status || "").toUpperCase();
            const extId = String(cb.id || cb.transactionId || "");
            const payloadTxId = String(cb.payload || "");
            if (status === "CONFIRMED" && (payloadTxId || extId)) {
                const tx = payloadTxId
                    ? await env.DB.prepare(`SELECT * FROM payment_transactions WHERE id = ?`).bind(payloadTxId).first()
                    : await env.DB.prepare(`SELECT * FROM payment_transactions WHERE external_id = ?`).bind(extId).first();
                if (tx && tx.status !== "confirmed") {
                    const paidAmount = Number(cb.amount || tx.amount_rub);
                    if (paidAmount >= Number(tx.amount_rub)) {
                        await env.DB.prepare(`
                            UPDATE payment_transactions SET status = 'confirmed', external_id = ?, confirmed_at = ? WHERE id = ?
                        `).bind(extId || tx.external_id, Date.now(), tx.id).run();
                        const mem = await env.DB.prepare(`SELECT first_name FROM family_members WHERE tg_id = ? LIMIT 1`).bind(tx.tg_id).first().catch(() => null);
                        const isYearlyPl = Number(tx.amount_rub) >= PRO_YEARLY_PRICE_RUB;
                        await activateProForUser(env, env.DB, Number(tx.tg_id), mem?.first_name || "Участник семьи", "platega", tx.id, Number(tx.discount_pct) > 0, isYearlyPl ? PRO_YEARLY_DURATION_MS : PRO_DURATION_MS);
                    }
                }
            }
            return jsonRes({ ok: true });
        }

        // 1c. NutriX PRO API (/pro/status, /pro/checkout/platega, /pro/checkout/stars)
        if (path.startsWith("/pro/")) {
            if (!env.DB) return jsonRes({ error: "DB not configured" }, 503);
            const tgUser = await verifyTelegramInitData(request.headers.get("X-Telegram-Init-Data"), (env.TELEGRAM_BOT_TOKEN || env.BOT_TOKEN));
            if (!tgUser) return jsonRes({ error: "Unauthorized" }, 401);

            if (path === "/pro/status" && request.method === "GET") {
                const st = await getUserProState(env.DB, tgUser.id, env);
                return jsonRes(st);
            }

            if (path === "/pro/cancel-renew" && request.method === "POST") {
                // Локальная запись не отменяет подписку у провайдера и не отвязывает карту.
                return jsonRes({ error: "Проверка и отключение автопродления у платёжного провайдера пока недоступны. Обратитесь в поддержку." }, 503);
            }

            if (path === "/pro/checkout/platega" && request.method === "POST") {
                const rl = checkRateLimit(`pay:${tgUser.id}`, 6, 5 * 60 * 1000);
                if (!rl.allowed) return jsonRes({ error: "Слишком много попыток оплаты. Подожди немного." }, 429, _activeCorsHeaders, { "Retry-After": String(rl.retryAfter) });
                if (!env.PLATEGA_MERCHANT_ID || !env.PLATEGA_SECRET) {
                    return jsonRes({ error: "Оплата через Platega скоро заработает — пока можно оплатить Telegram Stars." }, 503);
                }
                const reqBody = await request.json().catch(() => ({}));
                const isYearly = reqBody?.plan === "yearly";
                const st = await getUserProState(env.DB, tgUser.id, env);
                const txId = crypto.randomUUID();
                const discountPct = (!isYearly && st.discount) ? st.discount.pct : 0;
                const amountRub = isYearly ? PRO_YEARLY_PRICE_RUB : st.priceRub;

                await env.DB.prepare(`
                    INSERT INTO payment_transactions (id, tg_id, provider, external_id, amount_rub, amount_stars, discount_pct, status, created_at, confirmed_at)
                    VALUES (?, ?, 'platega', '', ?, 0, ?, 'pending', ?, 0)
                `).bind(txId, tgUser.id, amountRub, discountPct, Date.now()).run();

                const returnUrl = env.BOT_USERNAME ? `https://t.me/${env.BOT_USERNAME}` : "https://xionix69.github.io/NutriX/";
                const pRes = await fetch(createPlategaRequest(env, {
                    tgId: tgUser.id, txId, amountRub, isYearly, returnUrl
                }));
                if (!pRes.ok) {
                    return jsonRes({ error: "Платёжный шлюз Platega временно недоступен. Попробуй позже." }, 502);
                }
                const pData = await pRes.json().catch(() => ({}));
                const redirectUrl = pData.redirect || pData.paymentUrl || "";
                const extId = String(pData.transactionId || pData.id || "");
                if (!redirectUrl) return jsonRes({ error: "Не удалось создать ссылку на оплату." }, 502);

                await env.DB.prepare(`UPDATE payment_transactions SET external_id = ? WHERE id = ?`).bind(extId, txId).run();
                return jsonRes({ redirectUrl, transactionId: txId, amountRub, discountPct });
            }

            if (path === "/pro/checkout/stars" && request.method === "POST") {
                const rl = checkRateLimit(`pay:${tgUser.id}`, 6, 5 * 60 * 1000);
                if (!rl.allowed) return jsonRes({ error: "Слишком много попыток оплаты. Подожди немного." }, 429, _activeCorsHeaders, { "Retry-After": String(rl.retryAfter) });
                const botToken = env.TELEGRAM_BOT_TOKEN || env.BOT_TOKEN;
                if (!botToken) return jsonRes({ error: "Telegram Stars временно недоступны" }, 503);

                const reqBody = await request.json().catch(() => ({}));
                const isYearly = reqBody?.plan === "yearly";
                const st = await getUserProState(env.DB, tgUser.id, env);
                const txId = crypto.randomUUID();
                const discountPct = (!isYearly && st.discount) ? st.discount.pct : 0;
                const amountStars = isYearly ? PRO_YEARLY_PRICE_STARS : st.priceStars;

                await env.DB.prepare(`
                    INSERT INTO payment_transactions (id, tg_id, provider, external_id, amount_rub, amount_stars, discount_pct, status, created_at, confirmed_at)
                    VALUES (?, ?, 'stars', '', 0, ?, ?, 'pending', ?, 0)
                `).bind(txId, tgUser.id, amountStars, discountPct, Date.now()).run();

                const invRes = await fetch(`https://api.telegram.org/bot${botToken}/createInvoiceLink`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        title: isYearly ? "NutriX PRO — 1 год (−34%)" : "NutriX PRO — 30 дней",
                        description: discountPct
                            ? "Безлимит AI-фото еды, Zero-Guilt «Переел?», адаптивный TDEE и семейная скидка 40%."
                            : "Безлимит AI-фото еды, Zero-Guilt «Переел?», адаптивный TDEE и скидка 40% для семьи.",
                        payload: `pro:${tgUser.id}:${txId}`,
                        provider_token: "",
                        currency: "XTR",
                        prices: [{ label: isYearly ? "NutriX PRO (365 дней)" : "NutriX PRO (30 дней)", amount: amountStars }]
                    })
                });
                const invData = await invRes.json().catch(() => ({}));
                if (!invRes.ok || !invData?.ok || !invData?.result) {
                    return jsonRes({ error: "Не удалось создать счёт Telegram Stars." }, 502);
                }
                return jsonRes({ invoiceLink: invData.result, transactionId: txId, amountStars, discountPct });
            }

            return jsonRes({ error: "Unknown pro endpoint" }, 404);
        }

        // 2. Корневой AI-расчёт КБЖУ (текст) и AI-фото тарелки
        if (path === "/" && request.method === "POST") {
            return handleAiNutrition(request, env);
        }
        if (["/ai/photo", "/ai/menu-pick"].includes(path) && request.method === "POST") {
            const { key } = await resolveAiUserKey(request, env);
            if (!key) return jsonRes({ error: "Требуется запуск внутри Telegram Mini App" }, 401);
            if (Number(request.headers.get("content-length") || 0) > 850000) return jsonRes({ error: "Фото превышает допустимый размер" }, 413);
            const body = await request.clone().json().catch(() => null);
            if (body?.external_ai_confirmed !== true) return jsonRes({ error: "Подтвердите отправку фото внешнему AI-сервису" }, 400);
            return path === "/ai/photo" ? handleAiPhoto(request, env) : handleAiMenuPick(request, env);
        }

        // 2b. Настройки умных уведомлений Нико (/user/push-prefs)
        if (path === "/user/push-prefs") {
            if (!env.DB) return jsonRes({ error: "DB not configured" }, 503);
            const tgUser = await verifyTelegramInitData(request.headers.get("X-Telegram-Init-Data"), (env.TELEGRAM_BOT_TOKEN || env.BOT_TOKEN));
            if (!tgUser) return jsonRes({ error: "Unauthorized" }, 401);
            if (request.method === "GET") {
                const row = await env.DB.prepare(`SELECT * FROM user_push_prefs WHERE tg_id = ?`).bind(tgUser.id).first();
                return jsonRes({
                    prefs: row ? {
                        morningEnabled: Boolean(row.morning_enabled),
                        eveningEnabled: Boolean(row.evening_enabled),
                        sundayEnabled: Boolean(row.sunday_enabled),
                        tzOffsetMin: row.tz_offset_min == null ? 180 : Number(row.tz_offset_min)
                    } : { morningEnabled: true, eveningEnabled: true, sundayEnabled: true, tzOffsetMin: 180 }
                });
            }
            if (request.method === "POST") {
                const b = await request.json().catch(() => ({}));
                await env.DB.prepare(`
                    INSERT INTO user_push_prefs (
                        tg_id, first_name, tz_offset_min, morning_enabled, evening_enabled, sunday_enabled,
                        daily_kcal, streak_days, last_day_done_date, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(tg_id) DO UPDATE SET
                        first_name = excluded.first_name,
                        tz_offset_min = excluded.tz_offset_min,
                        morning_enabled = excluded.morning_enabled,
                        evening_enabled = excluded.evening_enabled,
                        sunday_enabled = excluded.sunday_enabled,
                        daily_kcal = excluded.daily_kcal,
                        streak_days = excluded.streak_days,
                        last_day_done_date = CASE WHEN excluded.last_day_done_date != '' THEN excluded.last_day_done_date ELSE user_push_prefs.last_day_done_date END,
                        updated_at = excluded.updated_at
                `).bind(
                    tgUser.id,
                    tgUser.first_name,
                    Number.isFinite(Number(b.tzOffsetMin ?? 180)) ? Math.max(-720, Math.min(840, Math.round(Number(b.tzOffsetMin ?? 180)))) : 180,
                    b.morningEnabled === false ? 0 : 1,
                    b.eveningEnabled === false ? 0 : 1,
                    b.sundayEnabled === false ? 0 : 1,
                    Math.max(1000, Math.min(6000, Number(b.dailyKcal) || 2000)),
                    Math.max(0, Number(b.streakDays) || 0),
                    String(b.lastDayDoneDate || "").slice(0, 10),
                    Date.now()
                ).run();
                return jsonRes({ ok: true });
            }
        }

        // 3. Телеметрия /ping (только для авторизованных пользователей + rate limit)
        if (path === "/ping" && request.method === "POST") {
            const rl = checkRateLimit(`ping:${clientIp}`, 10, 60 * 1000);
            if (!rl.allowed) return jsonRes({ error: "Too many requests" }, 429, _activeCorsHeaders, { "Retry-After": String(rl.retryAfter) });
            const tgUser = await verifyTelegramInitData(request.headers.get("X-Telegram-Init-Data"), (env.TELEGRAM_BOT_TOKEN || env.BOT_TOKEN));
            if (!tgUser) return jsonRes({ error: "Unauthorized" }, 401);
            const body = await request.json().catch(() => ({}));
            const platform = String(body.platform || "web").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "web";
            const dbCount = Math.max(0, Math.min(500000, Math.round(Number(body.db_count) || 0)));
            if (env.DB) {
                await env.DB.prepare(`
                    INSERT INTO telemetry_users (tg_id, platform, db_count, last_seen)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(tg_id) DO UPDATE SET platform=excluded.platform, db_count=excluded.db_count, last_seen=excluded.last_seen
                `).bind(tgUser.id, platform, dbCount, Date.now()).run();
            }
            return jsonRes({ ok: true });
        }

        // 3.6 Каталог 6 500 продуктов РФ, кафе и спортпита (D1)
        if (path === "/catalog/search" && request.method === "GET") {
            const rl = checkRateLimit(`cat:${clientIp}`, 60, 60 * 1000);
            if (!rl.allowed) return jsonRes({ error: "Слишком частые запросы" }, 429);
            if (!env.DB) return catalogUnavailable();
            const q = String(url.searchParams.get("q") || "").trim().toLowerCase().slice(0, 80);
            const type = String(url.searchParams.get("type") || "all").trim();
            const limit = Math.max(1, Math.min(50, Number(url.searchParams.get("limit")) || 25));
            const likeQ = `%${q}%`;
            let rows;
            if (type !== "all" && ["retail", "cafe", "sport"].includes(type)) {
                rows = await env.DB.prepare(
                    `SELECT id, name, brand, category, type, barcode, serving_g, price_rub, kcal, p, f, c, fiber, micro_json
                     FROM catalog_products
                     WHERE type = ? AND (? = '' OR search_text LIKE ?)
                     LIMIT ?`
                ).bind(type, q, likeQ, limit).all().catch(() => null);
            } else {
                rows = await env.DB.prepare(
                    `SELECT id, name, brand, category, type, barcode, serving_g, price_rub, kcal, p, f, c, fiber, micro_json
                     FROM catalog_products
                     WHERE (? = '' OR search_text LIKE ?)
                     LIMIT ?`
                ).bind(q, likeQ, limit).all().catch(() => null);
            }
            return Array.isArray(rows?.results) ? jsonRes({ items: rows.results }) : catalogUnavailable();
        }

        if (path === "/catalog/barcode" && request.method === "GET") {
            const rl = checkRateLimit(`cat:${clientIp}`, 60, 60 * 1000);
            if (!rl.allowed) return jsonRes({ error: "Слишком частые запросы" }, 429);
            if (!env.DB) return catalogUnavailable();
            const code = String(url.searchParams.get("code") || "").replace(/[^0-9]/g, "").slice(0, 20);
            if (!code) return jsonRes({ item: null });
            const item = await env.DB.prepare(
                `SELECT id, name, brand, category, type, barcode, serving_g, price_rub, kcal, p, f, c, fiber, micro_json
                 FROM catalog_products WHERE barcode = ? LIMIT 1`
            ).bind(code).first().catch(() => undefined);
            return item === undefined ? catalogUnavailable() : jsonRes({ item });
        }

        // 3.7 Тикет-система бота «NutriX Поддержка» (/support/ticket и /support/webhook)
        if (path === "/support/ticket" && request.method === "POST") {
            if (!env.DB) return jsonRes({ error: "DB not configured" }, 503);
            const tgUser = await verifyTelegramInitData(request.headers.get("X-Telegram-Init-Data"), (env.TELEGRAM_BOT_TOKEN || env.BOT_TOKEN));
            if (!tgUser) return jsonRes({ error: "Unauthorized" }, 401);
            const rl = checkRateLimit(`sup:${tgUser.id}`, 5, 10 * 60 * 1000);
            if (!rl.allowed) return jsonRes({ error: "Слишком много заявок. Подожди немного." }, 429);

            const body = await request.json().catch(() => ({}));
            const topic = String(body.topic || "Общий вопрос").trim().slice(0, 60) || "Общий вопрос";
            const text = String(body.message || "").trim().slice(0, 1500);
            if (text.length < 5) return jsonRes({ error: "Опиши вопрос подробнее (минимум 5 символов)." }, 400);

            const now = Date.now();
            const { code, id: ticketId } = await createSupportTicket(env.DB, tgUser, topic, now);

            if (ticketId) {
                await env.DB.prepare(
                    `INSERT INTO support_ticket_messages (ticket_id, sender_role, text, created_at) VALUES (?, 'user', ?, ?)`
                ).bind(ticketId, text, now).run().catch(() => {});
            }

            const adminId = getPrimaryAdminTgId(env);
            const uTag = tgUser.username ? `@${tgUser.username}` : `ID ${tgUser.id}`;
            const adminText = `Новая заявка #${code} (из приложения)
От: ${tgUser.first_name || "Пользователь"} (${uTag})
Тема: ${topic}

${text}

Чтобы ответить пользователю — просто сделай Reply на это сообщение.`;
            const sent = await sendSupportBotMessage(env, adminId, adminText, {
                inline_keyboard: [[{ text: `Закрыть #${code}`, callback_data: `close_ticket:${code}` }]]
            });
            if (sent?.message_id) {
                await env.DB.prepare(`UPDATE support_tickets SET admin_msg_id = ? WHERE code = ?`)
                    .bind(Number(sent.message_id), code).run().catch(() => {});
            }

            return jsonRes({
                ok: true,
                code,
                supportBotUsername: env.SUPPORT_BOT_USERNAME || ""
            });
        }

        if (path === "/support/webhook" && request.method === "POST") {
            const expectedSecret = env.SUPPORT_WEBHOOK_SECRET || env.TELEGRAM_WEBHOOK_SECRET;
            const providedSecret = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
            if (!expectedSecret || providedSecret !== expectedSecret) {
                return jsonRes({ error: "Forbidden" }, 403);
            }
            if (!env.DB) return jsonRes({ ok: true });
            const update = await request.json().catch(() => ({}));
            const now = Date.now();
            const adminId = getPrimaryAdminTgId(env);

            // 1) Callback-кнопка «Закрыть тикет»
            if (update.callback_query) {
                const cq = update.callback_query;
                const fromId = Number(cq.from?.id || 0);
                const data = String(cq.data || "");
                if (data.startsWith("close_ticket:") && isAdminTgUser(fromId, env)) {
                    const code = data.slice("close_ticket:".length).trim();
                    const tk = await env.DB.prepare(`SELECT * FROM support_tickets WHERE code = ?`).bind(code).first().catch(() => null);
                    if (tk && tk.status === "open") {
                        await env.DB.prepare(`UPDATE support_tickets SET status = 'closed', updated_at = ? WHERE code = ?`).bind(now, code).run();
                        await sendSupportBotMessage(env, tk.user_tg_id, `Заявка #${code} закрыта. Если появятся новые вопросы — просто напиши сюда снова.`);
                        await sendSupportBotMessage(env, adminId, `Заявка #${code} закрыта.`);
                    }
                }
                return jsonRes({ ok: true });
            }

            const msg = update.message;
            if (!msg || !msg.from) return jsonRes({ ok: true });
            const fromId = Number(msg.from.id);
            const text = String(msg.text || msg.caption || "").trim();
            if (!text) return jsonRes({ ok: true });

            // 2) Сообщения от менеджера (админа)
            if (isAdminTgUser(fromId, env)) {
                if (text === "/tickets") {
                    const rows = await env.DB.prepare(`SELECT code, user_name, topic FROM support_tickets WHERE status = 'open' ORDER BY updated_at DESC LIMIT 15`).all().catch(() => ({ results: [] }));
                    const list = (rows?.results || []).map(r => `• #${r.code} — ${r.user_name} (${r.topic})`).join("\n");
                    await sendSupportBotMessage(env, adminId, list ? `Открытые заявки:
${list}` : "Открытых заявок сейчас нет.");
                    return jsonRes({ ok: true });
                }

                const closeMatch = text.match(/^\/close\s+#?(NX-\d+)/i);
                if (closeMatch) {
                    const code = closeMatch[1].toUpperCase();
                    const tk = await env.DB.prepare(`SELECT * FROM support_tickets WHERE code = ?`).bind(code).first().catch(() => null);
                    if (tk) {
                        await env.DB.prepare(`UPDATE support_tickets SET status = 'closed', updated_at = ? WHERE code = ?`).bind(now, code).run();
                        await sendSupportBotMessage(env, tk.user_tg_id, `Заявка #${code} закрыта. Спасибо за обращение в NutriX!`);
                        await sendSupportBotMessage(env, adminId, `Заявка #${code} закрыта.`);
                    }
                    return jsonRes({ ok: true });
                }

                // Reply на карточку тикета или команда /reply NX-1234 Текст
                let targetTicket = null;
                let replyText = text;
                const replyCmd = text.match(/^\/reply\s+#?(NX-\d+)\s+([\s\S]+)/i);
                if (replyCmd) {
                    targetTicket = await env.DB.prepare(`SELECT * FROM support_tickets WHERE code = ?`).bind(replyCmd[1].toUpperCase()).first().catch(() => null);
                    replyText = replyCmd[2].trim();
                } else if (msg.reply_to_message?.message_id) {
                    targetTicket = await env.DB.prepare(`SELECT * FROM support_tickets WHERE admin_msg_id = ? ORDER BY updated_at DESC LIMIT 1`)
                        .bind(Number(msg.reply_to_message.message_id)).first().catch(() => null);
                }

                if (targetTicket) {
                    await env.DB.prepare(`INSERT INTO support_ticket_messages (ticket_id, sender_role, text, created_at) VALUES (?, 'admin', ?, ?)`)
                        .bind(targetTicket.id, replyText, now).run().catch(() => {});
                    await env.DB.prepare(`UPDATE support_tickets SET updated_at = ? WHERE id = ?`).bind(now, targetTicket.id).run().catch(() => {});
                    await sendSupportBotMessage(env, targetTicket.user_tg_id, `Менеджер NutriX (#${targetTicket.code}):

${replyText}`);
                    await sendSupportBotMessage(env, adminId, `Ответ отправлен по заявке #${targetTicket.code}.`);
                } else {
                    await sendSupportBotMessage(env, adminId, "Чтобы ответить клиенту, сделай Reply на сообщение заявки или напиши /reply NX-0000 Текст. Список открытых: /tickets");
                }
                return jsonRes({ ok: true });
            }

            // 3) Сообщения от пользователя
            if (text.startsWith("/start")) {
                await sendSupportBotMessage(
                    env,
                    fromId,
                    "Привет! Это служба поддержки NutriX.\n\nОпиши свой вопрос одним сообщением — я сразу оформлю заявку, и к диалогу подключится менеджер."
                );
                return jsonRes({ ok: true });
            }

            let openTk = await env.DB.prepare(`SELECT * FROM support_tickets WHERE user_tg_id = ? AND status = 'open' ORDER BY updated_at DESC LIMIT 1`)
                .bind(fromId).first().catch(() => null);
            let isNew = false;
            if (!openTk) {
                isNew = true;
                const uName = msg.from.first_name || "Пользователь";
                const uUser = msg.from.username || "";
                const ticket = await createSupportTicket(env.DB, { id: fromId, first_name: uName, username: uUser }, "Чат бота", now);
                openTk = { ...ticket, user_tg_id: fromId, user_name: uName, user_username: uUser };
            }

            if (openTk.id) {
                await env.DB.prepare(`INSERT INTO support_ticket_messages (ticket_id, sender_role, text, created_at) VALUES (?, 'user', ?, ?)`)
                    .bind(openTk.id, text, now).run().catch(() => {});
            }

            const uTag = openTk.user_username ? `@${openTk.user_username}` : `ID ${fromId}`;
            const header = isNew ? `Новая заявка #${openTk.code}` : `Новое сообщение по заявке #${openTk.code}`;
            const sent = await sendSupportBotMessage(
                env,
                adminId,
                `${header}
От: ${openTk.user_name} (${uTag})

${text}

Сделай Reply на это сообщение, чтобы ответить.`,
                { inline_keyboard: [[{ text: `Закрыть #${openTk.code}`, callback_data: `close_ticket:${openTk.code}` }]] }
            );
            if (sent?.message_id) {
                await env.DB.prepare(`UPDATE support_tickets SET admin_msg_id = ?, updated_at = ? WHERE code = ?`)
                    .bind(Number(sent.message_id), now, openTk.code).run().catch(() => {});
            }

            if (isNew) {
                await sendSupportBotMessage(env, fromId, `Заявка #${openTk.code} принята! Менеджер скоро подключится и ответит прямо сюда.`);
            }
            return jsonRes({ ok: true, code: openTk.code });
        }

        // 3.8 Комплаенс РФ: аудит согласий (152-ФЗ), отмена автопродления (ЗоЗПП) и удаление аккаунта
        if (path === "/legal/consent" && request.method === "POST") {
            if (!env.DB) return jsonRes({ error: "DB not configured" }, 503);
            const rawInit = request.headers.get("X-Telegram-Init-Data") || "";
            const tgUser = await verifyTelegramInitData(rawInit, (env.TELEGRAM_BOT_TOKEN || env.BOT_TOKEN));
            if (!tgUser) return jsonRes({ error: "Unauthorized" }, 401);
            const body = await request.json().catch(() => ({}));
            const allowedTypes = new Set(["pd_processing", "offer", "marketing", "recurring_payment"]);
            const consents = Array.isArray(body.consents) ? body.consents.filter(c => allowedTypes.has(c)) : [];
            if (!consents.length) return jsonRes({ error: "Нет согласий для записи" }, 400);

            const docVer = String(body.document_version || "1.0.0").slice(0, 20);
            const proofHash = await sha256Hex(rawInit || `tg:${tgUser.id}:${Date.now()}`);
            const priv = await getOrCreatePrivacyRow(env.DB, tgUser.id);
            const acceptedAt = new Date().toISOString();

            for (const cType of consents) {
                await env.DB.prepare(
                    `INSERT INTO user_consents (user_id, consent_type, document_version, accepted_at, telegram_init_data_hash)
                     VALUES (?, ?, ?, ?, ?)`
                ).bind(priv.internal_uuid, cType, docVer, acceptedAt, proofHash).run();
            }

            if (typeof body.marketing_consent === "boolean") {
                await env.DB.prepare(`UPDATE user_privacy_settings SET marketing_consent = ?, updated_at = ? WHERE tg_id = ?`)
                    .bind(body.marketing_consent ? 1 : 0, Date.now(), tgUser.id).run().catch(() => {});
            }
            if (body.receipt_email) {
                const email = String(body.receipt_email).trim().slice(0, 120);
                await env.DB.prepare(`UPDATE user_privacy_settings SET receipt_email = ?, updated_at = ? WHERE tg_id = ?`)
                    .bind(email, Date.now(), tgUser.id).run().catch(() => {});
            }
            return jsonRes({ ok: true, user_id: priv.internal_uuid, accepted_at: acceptedAt, logged: consents.length });
        }

        if (path === "/legal/marketing" && request.method === "POST") {
            if (!env.DB) return jsonRes({ error: "DB not configured" }, 503);
            const rawInit = request.headers.get("X-Telegram-Init-Data") || "";
            const tgUser = await verifyTelegramInitData(rawInit, (env.TELEGRAM_BOT_TOKEN || env.BOT_TOKEN));
            if (!tgUser) return jsonRes({ error: "Unauthorized" }, 401);
            const body = await request.json().catch(() => ({}));
            const enabled = Boolean(body.enabled);
            const priv = await getOrCreatePrivacyRow(env.DB, tgUser.id);
            await env.DB.prepare(`UPDATE user_privacy_settings SET marketing_consent = ?, updated_at = ? WHERE tg_id = ?`)
                .bind(enabled ? 1 : 0, Date.now(), tgUser.id).run();
            if (enabled) {
                const proofHash = await sha256Hex(rawInit || `tg:${tgUser.id}:${Date.now()}`);
                await env.DB.prepare(
                    `INSERT INTO user_consents (user_id, consent_type, document_version, accepted_at, telegram_init_data_hash)
                     VALUES (?, 'marketing', '1.0.0', ?, ?)`
                ).bind(priv.internal_uuid, new Date().toISOString(), proofHash).run().catch(() => {});
            }
            return jsonRes({ ok: true, marketingConsent: enabled });
        }

        if (path === "/account/delete" && request.method === "POST") {
            if (!env.DB) return jsonRes({ error: "DB not configured" }, 503);
            const tgUser = await verifyTelegramInitData(request.headers.get("X-Telegram-Init-Data"), (env.TELEGRAM_BOT_TOKEN || env.BOT_TOKEN));
            if (!tgUser) return jsonRes({ error: "Unauthorized" }, 401);
            // Существующие семейные данные, история платежей и сообщения тикетов
            // содержат связанные идентификаторы. Частичное удаление не является
            // удалением аккаунта; до реализации полной процедуры не подтверждаем его.
            return jsonRes({ error: "Автоматическое удаление временно недоступно. Обратитесь в поддержку." }, 503);
        }

        // 4. Админ-статистика (скрыта под 404 для посторонних + HMAC initData + rate limit)
        if (path === "/admin/pro-access" && ["GET", "POST"].includes(request.method)) {
            const actor = await verifyTelegramInitData(request.headers.get("X-Telegram-Init-Data"), (env.TELEGRAM_BOT_TOKEN || env.BOT_TOKEN));
            if (!actor || !isAdminTgUser(actor.id, env)) return jsonRes({ error: "Not Found" }, 404);
            if (!env.DB) return jsonRes({ error: "DB not configured" }, 503);
            try {
                if (request.method === "POST") {
                    const body = await request.json().catch(() => null);
                    if (!body || typeof body.enabled !== "boolean" || !["global", "user"].includes(body.scope)) return jsonRes({ error: "Некорректные параметры" }, 400);
                    const id = body.scope === "global" ? 0 : Number(body.targetTgId);
                    if (body.scope === "user" && (!Number.isSafeInteger(id) || id <= 0)) return jsonRes({ error: "Некорректный Telegram ID" }, 400);
                    await env.DB.prepare(`INSERT INTO pro_access_overrides (tg_id, enabled, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(tg_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
                        .bind(id, body.enabled ? 1 : 0, Date.now(), actor.id).run();
                }
                const row = await env.DB.prepare(`SELECT enabled FROM pro_access_overrides WHERE tg_id = ?`).bind(0).first();
                return jsonRes({ globalEnabled: Number(row?.enabled) === 1 });
            } catch (e) { return jsonRes({ error: "Хранилище PRO недоступно; примените миграцию на сервере" }, 503); }
        }

        if (path === "/admin/pro-toggle" && request.method === "POST") {
            if (!env.DB) return jsonRes({ error: "DB not configured" }, 503);
            const tgUser = await verifyTelegramInitData(request.headers.get("X-Telegram-Init-Data"), (env.TELEGRAM_BOT_TOKEN || env.BOT_TOKEN));
            if (!tgUser || !isAdminTgUser(tgUser.id, env)) {
                return jsonRes({ error: "Not Found" }, 404);
            }
            try {
                const cur = await env.DB.prepare(`SELECT enabled FROM pro_access_overrides WHERE tg_id = ?`).bind(tgUser.id).first();
                await env.DB.prepare(`INSERT INTO pro_access_overrides (tg_id, enabled, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(tg_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
                    .bind(tgUser.id, Number(cur?.enabled) === 1 ? 0 : 1, Date.now(), tgUser.id).run();
            } catch (_) { return jsonRes({ error: "Хранилище PRO недоступно; примените миграцию на сервере" }, 503); }
            const updatedState = await getUserProState(env.DB, tgUser.id, env);
            return jsonRes(updatedState);
        }

        if (path === "/admin/stats" && request.method === "GET") {
            const rl = checkRateLimit(`admin:${clientIp}`, 10, 5 * 60 * 1000);
            if (!rl.allowed) return jsonRes({ error: "Not found" }, 404);
            const tgUser = await verifyTelegramInitData(request.headers.get("X-Telegram-Init-Data"), (env.TELEGRAM_BOT_TOKEN || env.BOT_TOKEN));
            const admins = String(env.ADMIN_TG_IDS || "1696224717").split(",").map(s => Number(s.trim())).filter(Boolean);
            if (!tgUser || !admins.includes(tgUser.id)) {
                return jsonRes({ error: "Not found" }, 404);
            }
            if (!env.DB) return jsonRes({ online_5m: 1, total_users: 1, ai_requests: 0 });
            const fiveMinAgo = Date.now() - 5 * 60 * 1000;
            const online = await env.DB.prepare(`SELECT COUNT(*) AS c FROM telemetry_users WHERE last_seen >= ?`).bind(fiveMinAgo).first();
            const total = await env.DB.prepare(`SELECT COUNT(*) AS c FROM telemetry_users`).first();
            const aiSum = await env.DB.prepare(`SELECT COALESCE(SUM(req_count), 0) AS s FROM ai_usage_daily`).first().catch(() => ({ s: 0 }));
            const nowTs = Date.now();
            const proActive = await env.DB.prepare(`SELECT COUNT(*) AS c FROM user_subscriptions WHERE pro_until > ?`).bind(nowTs).first().catch(() => ({ c: 0 }));
            const txStats = await env.DB.prepare(`SELECT COUNT(*) AS c, COALESCE(SUM(amount_rub), 0) AS rub, COALESCE(SUM(amount_stars), 0) AS stars FROM payment_transactions WHERE status = 'confirmed'`).first().catch(() => ({ c: 0, rub: 0, stars: 0 }));
            const openTickets = await env.DB.prepare(`SELECT COUNT(*) AS c FROM support_tickets WHERE status = 'open'`).first().catch(() => ({ c: 0 }));
            return jsonRes({
                online_5m: online?.c || 1,
                total_users: total?.c || 1,
                ai_requests: Number(aiSum?.s || 0),
                pro_active: Number(proActive?.c || 0),
                tx_confirmed: Number(txStats?.c || 0),
                revenue_rub: Number(txStats?.rub || 0),
                revenue_stars: Number(txStats?.stars || 0),
                open_tickets: Number(openTickets?.c || 0)
            });
        }

        // 5. Все эндпоинты /family/* требуют реального авторизованного пользователя Telegram NutriX
        if (path.startsWith("/family/")) {
            if (!env.DB) return jsonRes({ error: "D1 database (DB) is not configured" }, 503);

            const tgUser = await verifyTelegramInitData(request.headers.get("X-Telegram-Init-Data"), (env.TELEGRAM_BOT_TOKEN || env.BOT_TOKEN));
            if (!tgUser) {
                return jsonRes({ error: "Требуется авторизация через Telegram Mini App" }, 401);
            }

            const db = env.DB;
            const botUser = env.BOT_USERNAME || "";
            const body = request.method === "POST" ? await request.json().catch(() => ({})) : {};
            const now = Date.now();

            // GET /family/me
            if (path === "/family/me" && request.method === "GET") {
                const row = await getUserFamilyRow(db, tgUser.id);
                if (!row) return jsonRes({ family: null, botUsername: botUser });
                const snapshot = await buildFamilySnapshot(db, row.id, tgUser.id, botUser);
                return jsonRes({ family: snapshot, botUsername: botUser });
            }

            // POST /family/create
            if (path === "/family/create" && request.method === "POST") {
                const existing = await getUserFamilyRow(db, tgUser.id);
                if (existing) {
                    const snap = await buildFamilySnapshot(db, existing.id, tgUser.id, botUser);
                    return jsonRes({ family: snap });
                }
                const name = String(body.name || "Моя семья").trim().slice(0, 32) || "Моя семья";
                const sharedSlots = Array.isArray(body.sharedSlots) && body.sharedSlots.length
                    ? body.sharedSlots.filter(s => ["breakfast", "lunch", "snack", "dinner"].includes(s))
                    : ["dinner"];
                const famId = crypto.randomUUID();
                const code = crypto.randomUUID();

                await db.prepare(`
                    INSERT INTO families (id, name, invite_code, owner_tg_id, shared_slots_json, coop_streak, created_at)
                    VALUES (?, ?, ?, ?, ?, 0, ?)
                `).bind(famId, name, code, tgUser.id, JSON.stringify(sharedSlots), now).run();

                await db.prepare(`
                    INSERT INTO family_members (family_id, tg_id, first_name, username, role, daily_kcal, meals_count, preferences_text, streak_days, share_wins, joined_at, updated_at)
                    VALUES (?, ?, ?, ?, 'owner', ?, ?, ?, ?, 1, ?, ?)
                `).bind(
                    famId, tgUser.id, tgUser.first_name, tgUser.username,
                    Math.max(1000, Math.min(6000, Number(body.dailyKcal) || 2000)),
                    Number(body.mealsCount) || 4,
                    String(body.preferencesText || "").slice(0, 200),
                    Number(body.streakDays) || 0,
                    now, now
                ).run();

                const snap = await buildFamilySnapshot(db, famId, tgUser.id, botUser);
                return jsonRes({ family: snap });
            }

            // POST /family/join (только реальный Telegram-пользователь NutriX + защита от перебора кодов)
            if (path === "/family/join" && request.method === "POST") {
                const rl = checkRateLimit(`join:${tgUser.id}:${clientIp}`, 5, 5 * 60 * 1000);
                if (!rl.allowed) {
                    return jsonRes({ error: "Слишком много попыток ввода кода. Попробуй через 5 минут." }, 429, _activeCorsHeaders, { "Retry-After": String(rl.retryAfter) });
                }
                const code = String(body.inviteCode || "").trim().toUpperCase().replace(/^FAM_/, "");
                if (!/^[0-9A-F]{16}$/.test(code)) return jsonRes({ error: "Неверный код приглашения" }, 400);

                const fam = await db.prepare(`SELECT f.* FROM family_invites i JOIN families f ON f.id=i.family_id
                    WHERE i.code=? AND i.expires_at>?`).bind(code, now).first();
                if (!fam) return jsonRes({ error: "Приглашение недействительно" }, 404);
                const countRow = await db.prepare("SELECT COUNT(*) AS c FROM family_members WHERE family_id = ?").bind(fam.id).first();
                if (countRow.c >= 4) return jsonRes({ error: "В семье уже 4 человека" }, 409);
                const [joined] = await db.batch([
                    db.prepare(`INSERT INTO family_members(family_id,tg_id,first_name,username,role,joined_at,updated_at)
                        SELECT family_id,?,?,?,role,?,? FROM family_invites WHERE code=? AND expires_at>?
                        AND NOT EXISTS (SELECT 1 FROM family_members WHERE tg_id=?)
                        AND (SELECT COUNT(*) FROM family_members WHERE family_id=?)<4`)
                        .bind(tgUser.id, tgUser.first_name, tgUser.username, now, now, code, now, tgUser.id, fam.id),
                    db.prepare("DELETE FROM family_invites WHERE code=? AND changes()=1").bind(code)
                ]);
                if (!joined.meta.changes) return jsonRes({ error: "Не удалось вступить в семью. Проверь приглашение и состав семьи." }, 409);
                {
                    // Нико уведомляет владельца о новом участнике
                    await sendTelegramMessage(
                        env,
                        fam.owner_tg_id,
                        `<b>Нико · NutriX</b>\n${escapeHtml(tgUser.first_name)} присоединился(ась) к семье «${escapeHtml(fam.name)}». Общие блюда и корзина уже синхронизируются!`
                    );
                }

                const snap = await buildFamilySnapshot(db, fam.id, tgUser.id, botUser);
                return jsonRes({ family: snap });
            }

            // Для остальных роутов пользователь должен уже состоять в семье
            const myFam = await getUserFamilyRow(db, tgUser.id);
            if (!myFam) return jsonRes({ error: "Ты не состоишь в семье" }, 404);

            if (myFam.my_role === "shopper_only" && path !== "/family/leave" && path !== "/family/grocery/sync") {
                return jsonRes({ error: "Доступен только список покупок" }, 403);
            }
            if (path === "/family/invite" || path === "/family/revoke-invite") {
                if (request.method !== "POST" || myFam.owner_tg_id !== tgUser.id) return jsonRes({ error: "Только владелец семьи" }, 403);
                if (path === "/family/invite") {
                    if (!["shopper_only", "member"].includes(body.role)) return jsonRes({ error: "Выбери роль" }, 400);
                    const code = crypto.randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase();
                    await db.prepare(`INSERT INTO family_invites(family_id,code,role,expires_at)
                        SELECT id,?,?,? FROM families WHERE id=? AND owner_tg_id=?
                        ON CONFLICT(family_id,role) DO UPDATE SET code=excluded.code, expires_at=excluded.expires_at`)
                        .bind(code, body.role, now + 86400000, myFam.id, tgUser.id).run();
                } else {
                    await db.prepare("DELETE FROM family_invites WHERE family_id=? AND code=?")
                        .bind(myFam.id, String(body.inviteCode || "")).run();
                }
                return jsonRes({ family: await buildFamilySnapshot(db, myFam.id, tgUser.id, botUser) });
            }
            if (path === "/family/guest-portions" && request.method === "POST") {
                const saved = await savePortion(db, myFam.id, tgUser.id, body, now);
                if (saved === null) return jsonRes({ code: "meal_changed", error: "Блюдо изменилось. Обнови меню." }, 409);
                if (!saved) return jsonRes({ error: "Проверь дату, блюдо и вес порции" }, 400);
                return jsonRes({ family: await buildFamilySnapshot(db, myFam.id, tgUser.id, botUser) });
            }
            if (path === "/family/leave" && request.method === "POST") {
                await db.batch([
                    db.prepare("DELETE FROM family_members WHERE family_id=? AND tg_id=?").bind(myFam.id, tgUser.id),
                    db.prepare(`UPDATE families SET owner_tg_id=(SELECT tg_id FROM family_members WHERE family_id=? AND role='member'
                        ORDER BY joined_at,tg_id LIMIT 1) WHERE id=? AND owner_tg_id=?
                        AND EXISTS (SELECT 1 FROM family_members WHERE family_id=? AND role='member')`)
                        .bind(myFam.id, myFam.id, tgUser.id, myFam.id),
                    db.prepare("UPDATE family_members SET role='owner' WHERE family_id=? AND tg_id=(SELECT owner_tg_id FROM families WHERE id=?)")
                        .bind(myFam.id, myFam.id),
                    db.prepare("DELETE FROM families WHERE id=? AND owner_tg_id=?").bind(myFam.id, tgUser.id)
                ]);
                return jsonRes({ family: null });
            }

            // POST /family/remove-member (только владелец)
            if (path === "/family/remove-member" && request.method === "POST") {
                if (myFam.owner_tg_id !== tgUser.id) return jsonRes({ error: "Только создатель семьи может удалять участников" }, 403);
                const targetId = Number(body.targetTgId);
                if (!targetId || targetId === tgUser.id) return jsonRes({ error: "Некорректный участник" }, 400);
                await db.prepare(`DELETE FROM family_members WHERE family_id = ? AND tg_id = ?`).bind(myFam.id, targetId).run();
                const snap = await buildFamilySnapshot(db, myFam.id, tgUser.id, botUser);
                return jsonRes({ family: snap });
            }

            // POST /family/settings
            if (path === "/family/settings" && request.method === "POST") {
                if (body.myRole != null || ((body.name || body.sharedSlots) && myFam.owner_tg_id !== tgUser.id)) {
                    return jsonRes({ error: "Изменить состав семьи может владелец" }, 403);
                }
                if (body.name && myFam.owner_tg_id === tgUser.id) {
                    await db.prepare(`UPDATE families SET name = ? WHERE id = ?`).bind(String(body.name).trim().slice(0, 32), myFam.id).run();
                }
                if (Array.isArray(body.sharedSlots)) {
                    const cleanSlots = body.sharedSlots.filter(s => ["breakfast", "lunch", "snack", "dinner"].includes(s));
                    await db.prepare(`UPDATE families SET shared_slots_json = ? WHERE id = ?`).bind(JSON.stringify(cleanSlots), myFam.id).run();
                }
                if (typeof body.shareWins === "boolean") {
                    await db.prepare(`UPDATE family_members SET share_wins = ?, updated_at = ? WHERE family_id = ? AND tg_id = ?`)
                        .bind(body.shareWins ? 1 : 0, now, myFam.id, tgUser.id).run();
                }
                const snap = await buildFamilySnapshot(db, myFam.id, tgUser.id, botUser);
                return jsonRes({ family: snap });
            }

            // POST /family/sync-profile (строго без веса/BF%/талии!)
            if (path === "/family/sync-profile" && request.method === "POST") {
                const kcal = Math.max(1000, Math.min(6000, Number(body.dailyKcal) || 2000));
                const mealsCount = Number(body.mealsCount) || 4;
                const prefs = String(body.preferencesText || "").slice(0, 200);
                const streak = Number(body.streakDays) || 0;
                const contrib = groceryRows(body.groceryContrib).slice(0, 120);
                const dayDoneDate = body.todayCompleted ? getTodayDateStr() : "";

                await db.prepare(`
                    UPDATE family_members
                    SET first_name = ?, daily_kcal = ?, meals_count = ?, preferences_text = ?,
                        streak_days = ?, grocery_contrib_json = ?, last_day_done_date = CASE WHEN ? != '' THEN ? ELSE last_day_done_date END,
                        updated_at = ?
                    WHERE family_id = ? AND tg_id = ?
                `).bind(
                    tgUser.first_name, kcal, mealsCount, prefs, streak,
                    JSON.stringify(contrib), dayDoneDate, dayDoneDate, now, myFam.id, tgUser.id
                ).run();

                // Проверяем общий Co-op Streak (все активные участники закрыли сегодняшний день)
                if (dayDoneDate) {
                    const active = await db.prepare(`
                        SELECT tg_id, last_day_done_date FROM family_members
                        WHERE family_id = ? AND role != 'shopper_only'
                    `).bind(myFam.id).all();
                    const list = active.results || [];
                    if (list.length >= 2 && list.every(m => m.last_day_done_date === dayDoneDate) && myFam.last_coop_date !== dayDoneDate) {
                        const nextStreak = (myFam.coop_streak || 0) + 1;
                        await db.prepare(`UPDATE families SET coop_streak = ?, last_coop_date = ? WHERE id = ?`)
                            .bind(nextStreak, dayDoneDate, myFam.id).run();
                        await dispatchNikoAchievement(env, db, myFam, tgUser, "coop_day", { coopStreak: nextStreak });
                    }
                }

                const snap = await buildFamilySnapshot(db, myFam.id, tgUser.id, botUser);
                return jsonRes({ family: snap });
            }

            // POST /family/shared-meals (синхронизация общего рецепта или дежурного повара)
            if (path === "/family/shared-meals" && request.method === "POST") {
                const dayIndex = Math.max(0, Math.min(6, Math.round(Number(body.dayIndex) || 0)));
                const slotKey = VALID_SLOTS.has(body.slotKey) ? body.slotKey : "dinner";
                const recipeId = String(body.recipeId || "");
                const dishTitle = String(body.dishTitle || "").slice(0, 140);
                const cookTgId = body.toggleCook ? (body.setCook ? tgUser.id : null) : (body.cookTgId ?? null);
                const cookName = body.toggleCook ? (body.setCook ? tgUser.first_name : "") : String(body.cookName || "");

                if (recipeId && dishTitle) {
                    await db.prepare(`
                        INSERT INTO family_shared_meals (family_id, day_index, slot_key, recipe_id, dish_title, cook_tg_id, cook_name, updated_by, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(family_id, day_index, slot_key) DO UPDATE SET
                            recipe_id = excluded.recipe_id,
                            dish_title = excluded.dish_title,
                            cook_tg_id = COALESCE(excluded.cook_tg_id, family_shared_meals.cook_tg_id),
                            cook_name = CASE WHEN excluded.cook_tg_id IS NOT NULL THEN excluded.cook_name ELSE family_shared_meals.cook_name END,
                            updated_by = excluded.updated_by,
                            updated_at = excluded.updated_at
                    `).bind(myFam.id, dayIndex, slotKey, recipeId, dishTitle, cookTgId, cookName, tgUser.id, now).run();
                } else if (body.toggleCook) {
                    await db.prepare(`
                        UPDATE family_shared_meals SET cook_tg_id = ?, cook_name = ?, updated_at = ?
                        WHERE family_id = ? AND day_index = ? AND slot_key = ?
                    `).bind(cookTgId, cookName, now, myFam.id, dayIndex, slotKey).run();
                }

                const snap = await buildFamilySnapshot(db, myFam.id, tgUser.id, botUser);
                return jsonRes({ family: snap });
            }

            // POST /family/eating-out
            if (path === "/family/eating-out" && request.method === "POST") {
                const rawDate = String(body.dateStr || getTodayDateStr()).slice(0, 10);
                const dateStr = ISO_DATE_RE.test(rawDate) ? rawDate : getTodayDateStr();
                const slotKey = VALID_SLOTS.has(body.slotKey) ? body.slotKey : "dinner";
                const isOut = Boolean(body.isOut);

                if (isOut) {
                    await db.prepare(`
                        INSERT OR REPLACE INTO family_eating_out (family_id, date_str, slot_key, tg_id, created_at)
                        VALUES (?, ?, ?, ?, ?)
                    `).bind(myFam.id, dateStr, slotKey, tgUser.id, now).run();
                } else {
                    await db.prepare(`
                        DELETE FROM family_eating_out WHERE family_id = ? AND date_str = ? AND slot_key = ? AND tg_id = ?
                    `).bind(myFam.id, dateStr, slotKey, tgUser.id).run();
                }
                const snap = await buildFamilySnapshot(db, myFam.id, tgUser.id, botUser);
                return jsonRes({ family: snap });
            }

            // POST /family/vote/start
            if (path === "/family/vote/start" && request.method === "POST") {
                const dayIndex = body.dayIndex;
                const slotKey = String(body.slotKey || "dinner");
                const candidates = body.candidates;
                if (!Number.isInteger(dayIndex)||dayIndex<0||dayIndex>6||slotKey!=="dinner"||
                    !safeJsonParse(myFam.shared_slots_json,[]).includes(slotKey)||
                    !Array.isArray(candidates)||candidates.length!==2||
                    candidates.some(c=>typeof c?.recipe_id!=="string"||!c.recipe_id.trim()||c.recipe_id.length>120||
                        typeof c.title_ru!=="string"||!c.title_ru.trim()||c.title_ru.length>140)||
                    candidates[0].recipe_id===candidates[1].recipe_id) {
                    return jsonRes({error:"Нужны два разных блюда для общего ужина"},400);
                }

                await db.prepare(`UPDATE family_dinner_votes SET status = 'applied' WHERE family_id = ? AND status = 'open'`).bind(myFam.id).run();
                const voteId = crypto.randomUUID();
                await db.prepare(`
                    INSERT INTO family_dinner_votes (id, family_id, day_index, slot_key, status, candidates_json, votes_json, created_by, created_at, updated_at)
                    VALUES (?, ?, ?, ?, 'open', ?, '{}', ?, ?, ?)
                `).bind(voteId, myFam.id, dayIndex, slotKey, JSON.stringify(candidates), tgUser.id, now, now).run();

                const others = await db.prepare(`SELECT tg_id FROM family_members WHERE family_id = ? AND role != 'shopper_only' AND tg_id != ?`).bind(myFam.id, tgUser.id).all();
                for (const r of (others.results || [])) {
                    await sendTelegramMessage(
                        env,
                        r.tg_id,
                        `<b>Нико · Голосование за ужин</b>\n${escapeHtml(tgUser.first_name)} предложил(а) выбрать общее блюдо в NutriX (${candidates.length} варианта). Зайди проголосовать!`
                    );
                }

                const snap = await buildFamilySnapshot(db, myFam.id, tgUser.id, botUser);
                return jsonRes({ family: snap });
            }

            // POST /family/vote/cast
            if (path === "/family/vote/cast" && request.method === "POST") {
                const voteId = String(body.voteId || "");
                const recipeId = String(body.recipeId || "");
                const score = Number(body.score);
                if(![-1,1,2].includes(score))return jsonRes({error:"Проверьте оценку"},400);

                const voteRow = await db.prepare(`SELECT * FROM family_dinner_votes WHERE id = ? AND family_id = ?`).bind(voteId, myFam.id).first();
                if (!voteRow) return jsonRes({ error: "Голосование не найдено" }, 404);

                const candidates = safeJsonParse(voteRow.candidates_json, []);
                if (!candidates.some(c => (c.recipe_id ?? c.recipeId) === recipeId)) {
                    return jsonRes({ error: "Такого блюда нет в голосовании" }, 400);
                }
                // JSON patch обновляет голос одного участника, сохраняя параллельные голоса.
                const update = await db.prepare(`
                    UPDATE family_dinner_votes SET votes_json = json_patch(votes_json, ?), updated_at = ?
                    WHERE id = ? AND family_id = ? AND status = 'open'
                `).bind(JSON.stringify({ [tgUser.id]: { [recipeId]: score } }), now, voteId, myFam.id).run();
                if (!update.meta.changes) return jsonRes({ error: "Голосование завершено" }, 409);

                const snap = await buildFamilySnapshot(db, myFam.id, tgUser.id, botUser);
                return jsonRes({ family: snap });
            }

            // POST /family/vote/apply
            if (path === "/family/vote/apply" && request.method === "POST") {
                const voteId = String(body.voteId || "");
                const winnerRecipeId = String(body.recipeId || "");

                const voteRow = await db.prepare(`SELECT * FROM family_dinner_votes WHERE id = ? AND family_id = ?`).bind(voteId, myFam.id).first();
                if (!voteRow) return jsonRes({ error: "Голосование не найдено" }, 404);

                if (voteRow.status !== "open") return jsonRes({ error: "Голосование завершено" }, 409);
                const candidates = safeJsonParse(voteRow.candidates_json, []);
                const winner = candidates.find(c => (c.recipe_id ?? c.recipeId) === winnerRecipeId);
                if (!winner) return jsonRes({ error: "Такого блюда нет в голосовании" }, 400);
                const ballots=Object.values(safeJsonParse(voteRow.votes_json,{}));
                const points=c=>ballots.reduce((sum,b)=>sum+(Number(b?.[c.recipe_id??c.recipeId])||0),0);
                const best=points(winner);
                if(best<=0||candidates.some(c=>c!==winner&&points(c)>=best)||
                    !safeJsonParse(myFam.shared_slots_json,[]).includes(voteRow.slot_key)){
                    return jsonRes({error:"Проверьте результат голосования"},409);
                }
                const winnerTitle = String(winner.title_ru || winner.dishTitle || "").slice(0, 140);

                // D1 выполняет batch одной транзакцией. Повтор не меняет уже выбранный ужин.
                const [, closed] = await db.batch([
                    db.prepare(`
                        INSERT INTO family_shared_meals (family_id, day_index, slot_key, recipe_id, dish_title, updated_by, updated_at)
                        SELECT family_id, day_index, slot_key, ?, ?, ?, ? FROM family_dinner_votes
                        WHERE id = ? AND family_id = ? AND status = 'open' AND votes_json = ?
                        ON CONFLICT(family_id, day_index, slot_key) DO UPDATE SET
                            recipe_id = excluded.recipe_id, dish_title = excluded.dish_title,
                            updated_by = excluded.updated_by, updated_at = excluded.updated_at
                    `).bind(winnerRecipeId, winnerTitle, tgUser.id, now, voteId, myFam.id, voteRow.votes_json),
                    db.prepare(`
                        UPDATE family_dinner_votes SET status = 'applied', updated_at = ?
                        WHERE id = ? AND family_id = ? AND status = 'open' AND votes_json = ?
                    `).bind(now, voteId, myFam.id, voteRow.votes_json)
                ]);
                if (!closed.meta.changes) return jsonRes({ error: "Голосование изменилось. Обновите результаты." }, 409);

                const snap = await buildFamilySnapshot(db, myFam.id, tgUser.id, botUser);
                return jsonRes({ family: snap });
            }

            // POST /family/grocery/sync (галочки, срочные товары, статус «Я в магазине»)
            if (path === "/family/grocery/sync" && request.method === "POST") {
                if (body.expectedFamilyId != null && String(body.expectedFamilyId) !== String(myFam.id)) {
                    return jsonRes({ code: "family_scope_changed", error: "Семейный список изменился. Обнови его и повтори." }, 409);
                }
                if ((body.toggleCheck || body.toggleUrgentId) && body.expectedFamilyId !== myFam.id) {
                    return jsonRes({ code: "family_scope_changed", error: "Обнови семейный список" }, 409);
                }
                const actions = [body.toggleCheck, body.toggleUrgentId, body.clearChecks, body.addUrgent, typeof body.inStore === "boolean"];
                if ((myFam.my_role === "shopper_only" && (!(body.toggleCheck || body.toggleUrgentId) || body.addUrgent || body.clearChecks || body.inStore != null))
                    || (body.clearChecks && myFam.owner_tg_id !== tgUser.id)) return jsonRes({ error: "Нет доступа" }, 403);
                if (actions.filter(Boolean).length !== 1) return jsonRes({ error: "Выбери одно действие" }, 400);
                if (typeof body.inStore === "boolean") {
                    const ts = body.inStore ? now : 0;
                    await db.prepare(`UPDATE family_members SET in_store_since = ?, updated_at = ? WHERE family_id = ? AND tg_id = ?`)
                        .bind(ts, now, myFam.id, tgUser.id).run();
                    if (body.inStore) {
                        const others = await db.prepare(`SELECT tg_id FROM family_members WHERE family_id = ? AND role != 'shopper_only' AND tg_id != ?`).bind(myFam.id, tgUser.id).all();
                        for (const r of (others.results || [])) {
                            await sendTelegramMessage(
                                env,
                                r.tg_id,
                                `<b>Нико · NutriX</b>\n${escapeHtml(tgUser.first_name)} сейчас в магазине. Нужно что-то захватить? Добавь товар в семейную корзину — он сразу появится сверху.`
                            );
                        }
                    }
                }

                if (body.toggleCheck || body.toggleUrgentId) {
                    if(myFam.my_role==="shopper_only"&&body.toggleUrgentId){
                        const alias=/^u_(\d+)_(\d+)$/.exec(body.toggleUrgentId);
                        const row=alias&&await db.prepare("SELECT id FROM family_grocery_urgent WHERE family_id=? AND rowid=? AND created_at=?")
                            .bind(myFam.id,alias[1],alias[2]).first();
                        if(!row)return jsonRes({code:"grocery_conflict",error:"Товар больше не доступен"},409);
                        body.toggleUrgentId=row.id;
                    }
                    const status = await applyCheck(db, myFam.id, tgUser, body, now);
                    if (status === 400) return jsonRes({ error: "Проверь товар и версию списка" }, 400);
                    if (status === 409) return jsonRes({ code: "grocery_conflict", error: "Отметка изменилась. Обнови список.",
                        family: await buildFamilySnapshot(db, myFam.id, tgUser.id, botUser) }, 409);
                }
                if (body.clearChecks) {
                    await db.batch([
                        db.prepare("UPDATE family_check_versions SET version=version+1 WHERE family_id=?").bind(myFam.id),
                        db.prepare("DELETE FROM family_grocery_checks WHERE family_id=?").bind(myFam.id),
                        db.prepare("DELETE FROM family_grocery_urgent WHERE family_id=? AND checked=1").bind(myFam.id)
                    ]);
                }

                if (body.addUrgent && body.name) {
                    const name = String(body.name).trim().slice(0, 80);
                    const note = String(body.note || "").trim().slice(0, 100);
                    const itemId = /^[0-9a-f-]{36}$/i.test(body.requestId || "")
                        ? `${myFam.id}:${tgUser.id}:${body.requestId}` : crypto.randomUUID();
                    const inserted = await db.prepare(`
                        INSERT INTO family_grocery_urgent (id, family_id, name, note, added_by_tg_id, added_by_name, checked, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?) ON CONFLICT(id) DO NOTHING
                    `).bind(itemId, myFam.id, name, note, tgUser.id, tgUser.first_name, now, now).run();

                    const shoppers = inserted.meta?.changes === 0 ? { results: [] } : await db.prepare(`
                        SELECT tg_id FROM family_members
                        WHERE family_id = ? AND tg_id != ? AND in_store_since > ?
                    `).bind(myFam.id, tgUser.id, now - 3 * 3600 * 1000).all();
                    for (const s of (shoppers.results || [])) {
                        await sendTelegramMessage(
                            env,
                            s.tg_id,
                            `<b>Нико · Дозаказ в корзину</b>\n${escapeHtml(tgUser.first_name)} просит захватить: <b>${escapeHtml(name)}</b>${note ? ` (${escapeHtml(note)})` : ""}`
                        );
                    }
                }

                const snap = await buildFamilySnapshot(db, myFam.id, tgUser.id, botUser);
                return jsonRes({ family: snap });
            }

            // POST /family/notify/dinner-ready (IDOR-защита: отправка ТОЛЬКО участникам своей семьи)
            if (path === "/family/notify/dinner-ready" && request.method === "POST") {
                const dishTitle = String(body.dishTitle || "Общий ужин").slice(0, 140);
                const portions = Array.isArray(body.portions) ? body.portions.slice(0, 6) : [];
                const famMembersRes = await db.prepare(`SELECT tg_id FROM family_members WHERE family_id = ? AND role != 'shopper_only'`).bind(myFam.id).all();
                const allowedMemberIds = new Set((famMembersRes.results || []).map(r => Number(r.tg_id)));
                let sent = 0;

                let duplicate = false;
                let failed = false;
                const day = getTodayDateStr();
                const dishKey = await sha256Hex(dishTitle);
                for (const p of portions) {
                    const targetId = Number(p.tgId);
                    if (!targetId || targetId === tgUser.id || !allowedMemberIds.has(targetId)) continue;
                    const id = `dinner:${myFam.id}:${tgUser.id}:${targetId}:${day}:${dishKey}`;
                    const claim = await db.prepare(`
                        INSERT OR IGNORE INTO family_achievement_pushes
                            (id, family_id, actor_tg_id, recipient_tg_id, event_type, date_str, created_at)
                        VALUES (?, ?, ?, ?, 'dinner_ready', ?, ?)
                    `).bind(id, myFam.id, tgUser.id, targetId, day, now).run();
                    if (!claim.meta.changes) {
                        duplicate = true;
                        continue;
                    }
                    const safeGrams = Math.max(0, Math.min(3000, Math.round(Number(p.grams) || 0)));
                    const safePct = Math.max(0, Math.min(100, Math.round(Number(p.pct) || 0)));
                    const portionText = safeGrams ? `Твоя порция — <b>${safeGrams} г</b> (${safePct}%).` : "";
                    const ok = await sendTelegramMessage(
                        env,
                        targetId,
                        `<b>Нико · Ужин готов</b>\n${escapeHtml(tgUser.first_name)} приготовил(а): <b>${escapeHtml(dishTitle)}</b>.\n${portionText}`,
                        { inline_keyboard: [[{ text: "Сказать спасибо", callback_data: `thx:${tgUser.id}:dinner` }]] }
                    );
                    if (ok) sent++;
                    else {
                        failed = true;
                        await db.prepare(`DELETE FROM family_achievement_pushes WHERE id = ?`).bind(id).run();
                    }
                }
                if (failed) return jsonRes({ error: "Не все получили уведомление. Повторите отправку." }, 503);
                return jsonRes({ ok: true, sent, duplicate });
            }

            // POST /family/notify/achievement
            if (path === "/family/notify/achievement" && request.method === "POST") {
                if (!myFam.my_share_wins) return jsonRes({ ok: true, sent: 0, skipped: "share_wins_off" });
                const sent = await dispatchNikoAchievement(env, db, myFam, tgUser, String(body.eventType || ""), body);
                return jsonRes({ ok: true, sent });
            }

            return jsonRes({ error: "Unknown family endpoint" }, 404);
        }

        return jsonRes({ error: "Not found" }, 404);
    }
};
