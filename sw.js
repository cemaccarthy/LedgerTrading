// LedgerTrading service worker: keeps the app shell available offline.
// App files are fetched from the network first (so updates arrive straight away) and cached as a fallback.
// Market data and GitHub requests are never cached.
const CACHE = "ledgertrading-v1";
const SHELL = ["./", "index.html", "css/app.css", "manifest.webmanifest", "icons/icon-192.png", "icons/apple-touch-icon.png",
  "js/app.js", "js/core.js", "js/markets.js", "js/engine.js", "js/data.js", "js/github.js", "js/themes.js", "js/sound.js",
  "js/chart.js", "js/ctx.js", "js/kit.js", "js/ticket.js", "js/ui.js", "js/dialogs.js", "js/command.js"];

self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request).then(r => r || caches.match("index.html")))
  );
});
