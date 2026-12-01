const SHELL = "detector-shell-v1";
const APP = ["./","./index.html","./style.css","./map.js","./app.js","./manifest.webmanifest","./icon.svg","./icon-192.png","./icon-512.png"];
self.addEventListener("install", e => { e.waitUntil(caches.open(SHELL).then(c => c.addAll(APP)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== SHELL && !x.startsWith("tiles")).map(x => caches.delete(x)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (/tile\.openstreetmap\.org/.test(u.host)){   // dale: cache-first (hărțile vizitate merg și offline)
    e.respondWith(caches.open("tiles-v1").then(async c => {
      const hit = await c.match(e.request); if (hit) return hit;
      try{ const r = await fetch(e.request); if (r.ok) c.put(e.request, r.clone()); return r; }catch(err){ return hit || Response.error(); }
    }));
    return;
  }
  e.respondWith(caches.match(e.request).then(r => r || fetch(e.request)));
});
