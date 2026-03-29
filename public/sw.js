const CACHE_NAME = 'hotnews-v1';
const STATIC_ASSETS = ['/', '/index.html', '/manifest.json'];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS))
    );
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
        )
    );
    self.clients.claim();
});

self.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url);

    // API 请求：网络优先，失败时返回缓存的离线提示
    if (url.pathname === '/api/hotlist') {
        event.respondWith(
            fetch(event.request)
                .then((res) => {
                    const clone = res.clone();
                    caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
                    return res;
                })
                .catch(() =>
                    caches.match(event.request).then(
                        (cached) =>
                            cached ||
                            new Response(
                                JSON.stringify({ success: false, error: '网络不可用，请检查网络连接' }),
                                { headers: { 'Content-Type': 'application/json' } }
                            )
                    )
                )
        );
        return;
    }

    // 静态资源：缓存优先
    event.respondWith(
        caches.match(event.request).then((cached) => cached || fetch(event.request))
    );
});
