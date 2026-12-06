/* =========================================================================
   NUTRIX v1.0 — Service Worker (public/sw.js)
   Офлайн-поддержка для режима «Я в магазине» и мгновенного старта WebView:
   • Cache-First + фоновое обновление для базы рецептов и спрайтов Нико
   • Network-First с кэш-фолбэком для навигации (index.html)
   • Пропуск API-запросов Worker / OpenFoodFacts
   ========================================================================= */

const CACHE_NAME = "nutrix-shell-v1.0";
const PRECACHE_URLS = [
    "./",
    "./index.html",
    "./manifest.json",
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
    "./assets/niko/avatar.webp"
];

self.addEventListener("install", (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => cache.addAll(PRECACHE_URLS).catch(() => {}))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(
                keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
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

    // Статика, JS/CSS бандлы, JSON-базы, спрайты: Stale-While-Revalidate
    event.respondWith(
        caches.match(req).then((cached) => {
            const networkFetch = fetch(req)
                .then((res) => {
                    if (res && res.ok) {
                        const copy = res.clone();
                        caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
                    }
                    return res;
                })
                .catch(() => null);

            return cached || networkFetch;
        })
    );
});
