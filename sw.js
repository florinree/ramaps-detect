const SHELL = "remaps-shell-v35";
const APP = ["./","./index.html","./style.css","./map.js","./geo.js","./license.js","./finds.js","./scanning.js","./navigation.js","./social.js","./fflate.min.js","./app.js","./manifest.webmanifest","./icon.svg","./icon-192.png","./icon-512.png"];
// instalare TOLERANTĂ: dacă un fișier lipsește (ex. nou, neîncărcat încă), nu blocăm tot SW-ul
self.addEventListener("install", e => { e.waitUntil(caches.open(SHELL).then(c => Promise.allSettled(APP.map(u => c.add(u)))).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== SHELL && !x.startsWith("tiles")).map(x => caches.delete(x)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  const u = new URL(e.request.url);
  // dale OpenStreetMap: cache-first (hărțile vizitate merg și offline)
  if (/tile\.openstreetmap\.org|server\.arcgisonline\.com|tile\.opentopomap\.org|services\.geo-spatial\.org|eism\.geo-spatial\.ro|tiles\.nakarte\.me/.test(u.host)){
    e.respondWith(caches.open("tiles-v1").then(async c => {
      const hit = await c.match(e.request); if (hit) return hit;
      try{ const r = await fetch(e.request); if (r && (r.ok || r.type === "opaque")) c.put(e.request, r.clone()); return r; }catch(err){ return hit || Response.error(); }
    }));
    return;
  }
  // dalele hărții istorice (/htiles/) și foile scanate (/maps/): cache-first (offline, dimensiune reală)
  if (u.origin === self.location.origin && (u.pathname.includes("/htiles/") || u.pathname.includes("/maps/"))){
    e.respondWith(caches.open("tiles-v1").then(async c => {
      const hit = await c.match(e.request); if (hit) return hit;
      try{ const r = await fetch(e.request); if (r && r.ok) c.put(e.request, r.clone()); return r; }catch(err){ return hit || Response.error(); }
    }));
    return;
  }
  // fișierele aplicației (același site): network-first — online iei mereu ultima versiune, offline mergi din cache
  if (u.origin === self.location.origin){
    e.respondWith((async () => {
      try{ const r = await fetch(e.request, { cache: "no-store" }); if (r.ok){ const c = await caches.open(SHELL); c.put(e.request, r.clone()); } return r; }
      catch(err){ const hit = await caches.match(e.request); return hit || Response.error(); }
    })());
    return;
  }
  // restul (ex. dale externe): rețea, cu cache ca rezervă
  e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
});
