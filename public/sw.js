/* =========================================================================
   NUTRIX v1.0 — Service Worker (public/sw.js)
   Офлайн-поддержка для режима «Я в магазине» и мгновенного старта WebView:
   • Cache-First + фоновое обновление для базы рецептов и спрайтов Нико
   • Network-First с кэш-фолбэком для навигации (index.html)
   • Пропуск API-запросов Worker / OpenFoodFacts
   ========================================================================= */

const CACHE_NAME = "nutrix-shell-v1.0-r13";
const PRECACHE_URLS = [
    /* build assets */
    "./",
    "./index.html",
    "./manifest.json",
    "./assets/nutrix-icon-dark.svg",
    "./assets/nutrix-icon-light.svg",
    "./assets/favicon-32x32.png",
    "./nutrix_db_lite_5500.json",
    "./legal.html",
    "./nutrix_cooking_guides.json",
    "./assets/niko/idle.webp",
    "./assets/niko/guide.webp",
    "./assets/niko/thinking.webp",
    "./assets/niko/support.webp",
    "./assets/niko/celebrate.webp",
    "./assets/niko/shop.webp",
    "./assets/niko/advice.webp",
    "./assets/niko/avatar.webp",
    "./assets/niko/first-meal.webp",
    "./assets/niko/fresh-start.webp",
    "./assets/niko/recipe-choice.webp",
    "./assets/niko/grocery-check.webp",
    "./assets/niko/set-goal.webp",
    "./assets/niko/rest.webp"
];

self.addEventListener("install", (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => cache.addAll(PRECACHE_URLS))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(
                keys.filter((k) => k.startsWith("nutrix-shell-") && k !== CACHE_NAME).map((k) => caches.delete(k))
            ))
            .then(() => self.clients.claim())
    );
});

self.addEventListener("fetch", (event) => {
    const req = event.request;
    if (req.method !== "GET") return;

    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;

    // HTML-навигация: Network-First (свежий релиз при наличии сети, кэш в офлайне)
    if (req.mode === "navigate" || (req.headers.get("accept") || "").includes("text/html")) {
        event.respondWith(
            fetch(req)
                .then((res) => {
                    if (res && res.ok) {
                        const copy = res.clone();
                        caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
                    }
                    return res;
                })
                .catch(() => caches.match(req).then((r) => r || caches.match("./index.html")))
        );
        return;
    }

    // JS и CSS всегда проверяются в сети: незахешированные файлы не должны
    // отдаваться устаревшими после развёртывания. Кэш — только офлайн-фолбэк.
    if (/\.(?:js|css)$/i.test(url.pathname) || req.destination === "script" || req.destination === "style") {
        event.respondWith(fetch(req).then(async (res) => {
            // Старая вкладка может впервые открыть экран уже после смены сборки.
            if ((res.status === 404 || res.status === 410) && /\/assets\/[^/]+-[\w-]{8,}\.(js|css)$/.test(url.pathname)) {
                const cached = await (await caches.open(CACHE_NAME)).match(req, { ignoreVary: true });
                if (cached) return cached;
            }
            if (res.ok) {
                const cache = await caches.open(CACHE_NAME);
                await cache.put(req, res.clone()).catch(() => {});
            }
            return res;
        }).catch(async () => (await (await caches.open(CACHE_NAME)).match(req, { ignoreVary: true })) || Response.error()));
        return;
    }

    // Данные и изображения: быстрый кэш с обновлением в фоне.
    const cachePromise = caches.open(CACHE_NAME);
    const network = fetch(req).then(async res => {
        if (res.ok) await (await cachePromise).put(req, res.clone()).catch(() => {});
        return res;
    }).catch(() => null);
    event.waitUntil(network);
    event.respondWith((async () => {
        const cached = await (await cachePromise).match(req);
        return cached || (await network) || Response.error();
    })());
});
