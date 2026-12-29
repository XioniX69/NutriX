import worker, { verifyTelegramInitData, timingSafeEqualStr } from "./worker.js";
import { handleTestDeletion } from "./deletion.js";
import { starsWebhook, testPro } from "./test-stars.js";

const deny = () => new Response("Closed QA", { status: 403 });
const login = `<!doctype html><html lang="ru"><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>NutriX QA</title><body><h1>NutriX · Закрытый тест</h1>
<form method="post" action="/_qa/session"><label>Код стенда <input type="password" required name="code"></label>
<button>Войти</button></form>
<script src="https://telegram.org/js/telegram-web-app.js"></script>
<script>const init=window.Telegram?.WebApp?.initData;
if(init && !sessionStorage.getItem("qa-session-attempt")) fetch("/_qa/session",{method:"POST",headers:{"X-Telegram-Init-Data":init}}).then(r=>{if(r.ok){sessionStorage.setItem("qa-session-attempt","1");location.reload()}});</script></body></html>`;

async function route(request, env) {
    if (!env.QA_ACCESS || env.NUTRIX_STAGE !== "test") return deny();
    const url = new URL(request.url);
    const path = url.pathname;
    const allowed = id => Number.isSafeInteger(id) && id > 0 &&
        String(env.TESTER_IDS || "").split(",").map(x => x.trim()).includes(String(id));
    if (path === "/api/bot/webhook") return starsWebhook(request, env, allowed);
    if (request.headers.get("origin") && request.headers.get("origin") !== url.origin) return deny();
    const header = request.headers.get("X-QA-Access") || "";
    const admin = header && timingSafeEqualStr(header, env.QA_ACCESS);
    const init = request.headers.get("X-Telegram-Init-Data");
    const current = Math.floor(Date.now()/3600000);
    async function session(hour) {
        const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(env.QA_ACCESS + ":" + hour));
        return btoa(String.fromCharCode(...new Uint8Array(bytes)));
    }
    if (path === "/_qa/session" && request.method === "POST") {
        if (init) {
            const user = await verifyTelegramInitData(init, env.TEST_BOT_TOKEN);
            if (!allowed(user?.id)) return deny();
        } else {
            const code = (await request.formData()).get("code");
            if (!code || !timingSafeEqualStr(String(code), env.QA_ACCESS)) return deny();
        }
        return new Response(null, { status: init ? 204 : 303, headers: {
            Location: "/", "Set-Cookie": "__Host-qa=" + await session(current) + "; Secure; HttpOnly; Path=/; Max-Age=3600; SameSite=Strict"
        } });
    }
    const cookie = request.headers.get("Cookie")?.match(/(?:^|; *)__Host-qa=([^;]+)/)?.[1];
    if (!admin && !(cookie && (timingSafeEqualStr(cookie, await session(current)) || timingSafeEqualStr(cookie, await session(current-1))))) {
        return path === "/" ? new Response(login, { headers: { "Content-Type": "text/html;charset=utf-8" } }) : deny();
    }
    if (!path.startsWith("/api/")) return env.ASSETS.fetch(request);
    // Synthetic signing is restricted to the QA header and disabled once a test bot is attached.
    const token = env.TEST_BOT_TOKEN || (admin && env.FIXTURE_SECRET);
    const user = await verifyTelegramInitData(init, token);
    if (!allowed(user?.id)) return deny();
    const api = path.slice(4);
    if (api.startsWith("/account/delete")) {
        return handleTestDeletion(api, request.method, env, user.id, (data, status=200) => Response.json(data,{status}));
    }
    if (api.startsWith("/pro/")) return testPro(api, request, env, user.id);
    if (!["/legal/marketing","/legal/consent","/user/push-prefs","/family/me"].includes(api)) return deny();
    url.pathname = api;
    return worker.fetch(new Request(url, request), { DB: env.DB, BOT_TOKEN: token, ALLOWED_ORIGINS: url.origin });
}

export default {
    async fetch(request, env) {
        try {
            const res = await route(request, env);
            const headers = new Headers(res.headers);
            headers.set("Cache-Control","private, no-store");
            headers.set("X-Robots-Tag","noindex, nofollow");
            headers.set("Content-Security-Policy","connect-src 'self'; form-action 'self'; object-src 'none'; base-uri 'self'");
            return new Response(res.body,{ status: res.status, headers });
        } catch {
            return Response.json({error:"Test request failed"},{status:502});
        }
    }
};
