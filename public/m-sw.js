/* Vigilo staff app service worker (scope /m).
 *
 * Lets the staff app open without a connection, showing what was last
 * loaded. It only ever caches GET requests for the staff app itself:
 *   - staff app pages (/m...):            network first, cached copy offline
 *   - staff app data (GET /api/m/..., GET /api/messaging/conversations...):
 *                                         network first, cached copy offline
 *   - build assets (/_next/static/...):   cache first (file names are hashed)
 * Everything else, every POST, and every console (admin) page goes straight
 * to the network untouched. Clock-ins pressed offline are queued by the app
 * itself (localStorage) and sent to /api/m/attendance/sync, not here.
 */
const VERSION = "v1";
const PAGES = `vigilo-m-pages-${VERSION}`;
const DATA = `vigilo-m-data-${VERSION}`;
const ASSETS = `vigilo-m-assets-${VERSION}`;
const KEEP = [PAGES, DATA, ASSETS];
const PRECACHE = ["/guard.webmanifest", "/icon-192.svg", "/icon-512.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(ASSETS).then((c) => c.addAll(PRECACHE)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("vigilo-m-") && !KEEP.includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function isStaffPage(url) {
  return (url.pathname === "/m" || url.pathname.startsWith("/m/")) && url.pathname !== "/m/qr";
}
// The conversation list and each thread's latest page stay viewable offline;
// sync queries (after/before cursors), the live stream and attachments are
// never cached.
const isMessages = (url) => url.pathname.startsWith("/api/messaging/conversations") && !url.searchParams.has("after") && !url.searchParams.has("before");
const isStaffData = (url) => url.pathname.startsWith("/api/m/") || isMessages(url);
const isAsset = (url) => url.pathname.startsWith("/_next/static/") || PRECACHE.includes(url.pathname);

/** Only complete, same-origin, non-redirected answers are worth keeping. */
const cacheable = (res) => res && res.ok && res.type === "basic" && !res.redirected;

async function networkFirst(request, cacheName, fallbackUrl) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(request);
    if (cacheable(res)) cache.put(request, res.clone());
    return res;
  } catch (err) {
    const hit = (await cache.match(request, { ignoreVary: true })) || (fallbackUrl && (await cache.match(fallbackUrl, { ignoreVary: true })));
    if (hit) return hit;
    if (cacheName === DATA) {
      return new Response(JSON.stringify({ error: "You're offline and this hasn't been loaded on this phone yet." }), {
        status: 503, headers: { "content-type": "application/json" },
      });
    }
    throw err;
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(ASSETS);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (cacheable(res)) cache.put(request, res.clone());
  return res;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // React Server Component requests for in-app navigation: let them fail
  // offline, and Next.js falls back to a full page load (served below).
  if (req.headers.get("RSC") === "1" || url.searchParams.has("_rsc")) return;

  if (req.mode === "navigate") {
    if (isStaffPage(url)) event.respondWith(networkFirst(req, PAGES, "/m"));
    return;
  }
  if (isStaffData(url)) { event.respondWith(networkFirst(req, DATA)); return; }
  if (isAsset(url)) { event.respondWith(cacheFirst(req)); return; }
});

// The page hands over the files it loaded before this worker took control.
self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type !== "cache-urls" || !Array.isArray(data.urls)) return;
  event.waitUntil((async () => {
    for (const raw of data.urls.slice(0, 200)) {
      let url;
      try { url = new URL(raw); } catch { continue; }
      if (url.origin !== self.location.origin) continue;
      const name = isAsset(url) ? ASSETS : isStaffPage(url) && !url.searchParams.has("_rsc") ? PAGES : null;
      if (!name) continue;
      const cache = await caches.open(name);
      if (await cache.match(url.href, { ignoreVary: true })) continue;
      try {
        const res = await fetch(url.href, { credentials: "same-origin" });
        if (cacheable(res)) await cache.put(url.href, res);
      } catch { /* offline already */ }
    }
  })());
});
