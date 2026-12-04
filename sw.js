/* ALand service worker.
 *
 * Installable-PWA support with a development-safe strategy:
 *   - App shell is precached during install.
 *   - Same-origin navigations and static assets are network-first, so edits are
 *     picked up while online and cached copies are used only when offline.
 *   - /api/* always goes to the network and is never cached.
 *   - Known CDN assets (Lucide and Google Fonts) are cached for offline use.
 */
const VERSION = "v74";
const CACHE_PREFIX = "aland-pwa-";
const SHELL_CACHE = `${CACHE_PREFIX}shell-${VERSION}`;
const RUNTIME_CACHE = `${CACHE_PREFIX}runtime-${VERSION}`;
const CDN_CACHE = `${CACHE_PREFIX}cdn-${VERSION}`;
const KEEP_CACHES = new Set([SHELL_CACHE, RUNTIME_CACHE, CDN_CACHE]);

const SHELL_URLS = [
  "/",
  "/index.html",
  "/manifest.json",
  "/styles.css",
  "/loader.js",
  "/pwa.js",
  "/app.js",
  "/agent.js",
  "/sync.js",
  "/chat.js",
  "/preferences.js",
  "/phone-os.js",
  "/phone-messages.js",
  "/lifecycle.js",
  "/mcp.js",
  "/text-guard.js",
  "/auth.js",
  "/setup.js",
  "/traits.js",
  "/achievements.js",
  "/room-schema.js",
  "/roomba-nav.js",
  "/akea.js",
  "/calendar-schema.js",
  "/tokenizer.js",
  "/room3d.js",
  "/vendor/three-0.160.0.module.min.js",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/icons/apple-touch-icon-180.png",
  "/icons/favicon-32.png"
];

const CDN_HOSTS = new Set([
  "unpkg.com",
  "fonts.googleapis.com",
  "fonts.gstatic.com"
]);

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    // Cache entries individually: one missing asset must not abort the install.
    await Promise.all(SHELL_URLS.map(async (url) => {
      try {
        const response = await fetch(new Request(url, { cache: "reload" }));
        if (response.ok) await cache.put(url, response);
      } catch {
        // Offline installs can still proceed with whatever is available.
      }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.map((name) => {
      if (name.startsWith(CACHE_PREFIX) && !KEEP_CACHES.has(name)) return caches.delete(name);
      return undefined;
    }));
    await self.clients.claim();
  })());
});

async function networkFirst(request, cacheName, { navigation = false, fallbackCaches = [] } = {}) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response && response.ok && response.status !== 206) {
      cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch (error) {
    const cached = await cache.match(request, { ignoreSearch: navigation });
    if (cached) return cached;
    for (const fallbackName of fallbackCaches) {
      const fallback = await caches.open(fallbackName);
      const hit = await fallback.match(request, { ignoreSearch: navigation });
      if (hit) return hit;
    }
    if (navigation) {
      const shell = await cache.match("/") || await cache.match("/index.html");
      if (shell) return shell;
      return new Response(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>ALand · Offline</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#121214;color:#f3f1ec;font-family:sans-serif;text-align:center;padding:24px}main{max-width:340px}p{color:#a9a49c;line-height:1.6}</style></head><body><main><h1>ALand is offline</h1><p>Your home is resting. Reconnect to the network and try again.</p></main></body></html>",
        { headers: { "Content-Type": "text/html; charset=utf-8" } }
      );
    }
    throw error;
  }
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response && (response.ok || response.type === "opaque")) {
    cache.put(request, response.clone()).catch(() => {});
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // Never cache state, provider, or other API traffic.
  if (url.origin === self.location.origin && url.pathname.startsWith("/api/")) return;

  if (url.origin === self.location.origin) {
    if (request.mode === "navigate") {
      event.respondWith(networkFirst(request, SHELL_CACHE, { navigation: true }));
      return;
    }
    event.respondWith(networkFirst(request, RUNTIME_CACHE, { fallbackCaches: [SHELL_CACHE] }));
    return;
  }

  if (CDN_HOSTS.has(url.hostname)) {
    event.respondWith(cacheFirst(request, CDN_CACHE));
  }
});
