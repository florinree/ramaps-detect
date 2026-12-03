"use strict";
// ======================================================================
//  Detector Maps – urmărire traseu, găsiri, avertizare zone scanate,
//  busolă + revenire la punct, jurnal + statistici. Date salvate pe telefon.
// ======================================================================

// ---------- stocare (IndexedDB) ----------
const DB = (() => {
  let db = null;
  function open(){
    return new Promise((res, rej) => {
      const r = indexedDB.open("detector", 1);
      r.onupgradeneeded = () => { const d = r.result;
        if (!d.objectStoreNames.contains("sessions")) d.createObjectStore("sessions", {keyPath: "id"});
        if (!d.objectStoreNames.contains("finds")) d.createObjectStore("finds", {keyPath: "id"});
      };
      r.onsuccess = () => { db = r.result; res(db); };
      r.onerror = () => rej(r.error);
    });
  }
  const tx = (store, mode) => db.transaction(store, mode).objectStore(store);
  const put = (store, v) => new Promise((res, rej) => { const r = tx(store, "readwrite").put(v); r.onsuccess = res; r.onerror = () => rej(r.error); });
  const del = (store, k) => new Promise((res, rej) => { const r = tx(store, "readwrite").delete(k); r.onsuccess = res; r.onerror = () => rej(r.error); });
  const all = store => new Promise((res, rej) => { const r = tx(store, "readonly").getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  return {open, put, del, all};
})();

// ---------- stare ----------
const App = {
  map: null, pos: null, heading: null, watchId: null,
  scanning: false, session: null, pastPoints: [], grid: new Map(),
  finds: [], sessions: [], navTarget: null, wakeLock: null,
  lastAlert: 0, alertedCells: new Set(),
  THRESH: 5,   // metri: cât de aproape de o zonă scanată = avertizare
  start: null, homePath: null, homeIdx: 0, returningHome: false,
};
const $ = s => document.querySelector(s);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const fmtLen = m => m < 1000 ? Math.round(m) + " m" : (m / 1000).toFixed(2) + " km";
const fmtDur = ms => { const s = Math.round(ms / 1000); return Math.floor(s / 60) + " min " + (s % 60) + " s"; };

// ---------- sunet + vibrație ----------
let actx = null;
function beep(freq = 880, ms = 160){
  try{ actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain();
    o.frequency.value = freq; o.type = "sine"; o.connect(g); g.connect(actx.destination);
    g.gain.setValueAtTime(0.0001, actx.currentTime); g.gain.exponentialRampToValueAtTime(0.3, actx.currentTime + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + ms / 1000);
    o.start(); o.stop(actx.currentTime + ms / 1000 + 0.02);
  }catch(e){}
}
function vibrate(p){ try{ navigator.vibrate && navigator.vibrate(p); }catch(e){} }

// ---------- grilă pentru zone scanate (căutare rapidă) ----------
function cellKey(lat, lng){ return Math.round(lat * 11000) + ":" + Math.round(lng * 11000 * Math.cos(lat * Math.PI / 180)); }
function addToGrid(lat, lng){ const k = cellKey(lat, lng); let a = App.grid.get(k); if (!a){ a = []; App.grid.set(k, a); } a.push({lat, lng}); }
function nearScanned(lat, lng){
  const base = cellKey(lat, lng).split(":").map(Number);
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++){
    const a = App.grid.get((base[0] + dx) + ":" + (base[1] + dy));
    if (!a) continue;
    for (const p of a) if (SlippyMap.distMeters({lat, lng}, p) <= App.THRESH) return p;
  }
  return null;
}

// ---------- GPS ----------
function startGps(){
  // achiziția GPS e în modulul Geo (geo.js); aici doar reacționăm la fiecare fix
  App.watchId = Geo.watch(onPos, onGpsErr);
  if (App.watchId == null) status("Telefonul nu dă acces la GPS.");
}
function onGpsErr(e){ status("GPS: " + (e.code === 1 ? "acces refuzat (permite localizarea)" : "semnal slab")); }
function onPos(g){
  const lat = g.lat, lng = g.lng, acc = g.acc;
  App.pos = {lat, lng, acc, t: g.t};
  if (App.heading == null && g.heading != null) App.heading = g.heading;
  status(`GPS ±${Math.round(acc)} m`);
  updateSun();
  if (App.scanning && Net.token && Date.now() - (App._lastLoc || 0) > 25000){ App._lastLoc = Date.now(); pushLoc(true); }
  if (App.goingToCar && App.carPos){ const dcar = SlippyMap.distMeters({lat, lng}, App.carPos); if (dcar < 30) App.reachedCar = true; if (App.reachedCar && dcar > 150){ App.carPos = null; App.goingToCar = false; App.reachedCar = false; try{ localStorage.removeItem("dj_car"); }catch(e){} if (App.map) App.map.render(); toast("🚗 Ai plecat din zonă — am ascuns mașina."); } }
  if (App.firstFix !== true){ App.firstFix = true; App.map.setView(lat, lng, 18); }
  if (App.follow) App.map.setView(lat, lng);
  if (App.scanning) recordPoint(lat, lng, acc);
  // (fără avertizare „zonă deja scanată" când NU ești în mod detecție)
  if (App.returning) updateReturnGuidance(lat, lng);
  if (App.returningHome) updateHomeGuidance(lat, lng);
  if ($("#sosActions") && $("#sosActions").style.display !== "none" && $("#panelSos").classList.contains("show")) fillSosCoords();
  App.map.render(); updateCompass();
}

function recordPoint(lat, lng, acc){
  const s = App.session, prev = s.points[s.points.length - 1];
  if (prev){ const d = SlippyMap.distMeters(prev, {lat, lng}); if (d < 1.2) return; s.distance += d; }
  s.points.push({lat, lng, acc, t: Date.now()});
  if (s.points.length % 10 === 0) DB.put("sessions", s);
}

function checkProximity(lat, lng){
  const hit = nearScanned(lat, lng);
  if (hit){
    const ck = cellKey(lat, lng);
    const now = Date.now();
    if (now - App.lastAlert > 4000 && !App.alertedCells.has(ck)){
      App.lastAlert = now; App.alertedCells.add(ck);
      setTimeout(() => App.alertedCells.delete(ck), 15000);
      beep(620, 220); setTimeout(() => beep(620, 220), 260); vibrate([150, 80, 150]);
      toast("⚠ Zonă deja scanată aici");
    }
  }
}

// ---------- scanare ----------
// ====== Licențiere (DORMANT — plata NU e activată; se aprinde din PAYWALL.enabled) ======
const PAYWALL = { enabled: false };                 // pune true când vrei să pornești plata
const PRICES = { basic: "€9.99", full: "€29.99" };  // plată unică
const CHECKOUT = { basic: "", full: "" };           // link-urile Lemon Squeezy (le pui la activare)
// ce treaptă cere fiecare funcție: "basic" = și la €9.99, "full" = doar la €29.99
const FEATURES = { maps_hist:"basic", receive_tracks:"basic", car:"full", return_home:"full", save_tracks:"full", send_tracks:"full", predict:"full", overlay:"full", stats_adv:"full" };
function currentPlan(){ try{ return localStorage.getItem("rm_plan") || "none"; }catch(e){ return "none"; } }
function trialLeftMs(){ try{ const t = +localStorage.getItem("rm_install") || Date.now(); return 10*24*3600*1000 - (Date.now() - t); }catch(e){ return 0; } }
function can(feat){
  if (!PAYWALL.enabled) return true;                // DORMANT: totul permis
  if (trialLeftMs() > 0) return true;               // în trial (10 zile): tot deblocat
  const plan = currentPlan(), need = FEATURES[feat] || "full";
  if (plan === "full") return true;
  if (plan === "basic") return need === "basic";
  return false;
}
function requirePlan(feat){ if (can(feat)) return true; showPay(feat); return false; }
function showPay(feat){
  const el = document.getElementById("panelPay"); if (!el) return;
  const left = trialLeftMs(), days = Math.max(0, Math.ceil(left/86400000));
  const info = document.getElementById("payInfo");
  if (info) info.textContent = left > 0 ? ("Probă gratuită: încă " + days + " zile cu tot inclus.") : "Perioada de probă s-a terminat. Alege o variantă ca să continui.";
  el.classList.add("show");
}
function buyPlan(tier){ const url = CHECKOUT[tier]; if (url){ location.href = url; } else { toast("Plata nu e activată încă."); } }

async function toggleScan(){
  if (App.scanning){
    App.scanning = false; const s = App.session; s.end = Date.now();
    if (Net.token) pushLoc(false);
    if (can("save_tracks")){
      await DB.put("sessions", s);
      // adaugă punctele în grila de zone scanate (pentru viitor)
      s.points.forEach(p => addToGrid(p.lat, p.lng));
      App.sessions.push(s);
    }
    App.session = null;
    releaseWake();
    setScanUI(false); const sw = Math.round(s.distance * 2);
    toast("Scanare oprită · " + fmtLen(s.distance) + " · ~" + sw + " balansuri");
    offerSendAfterStop();
  } else {
    if (!App.pos){ toast("Aștept semnal GPS…"); return; }
    App.session = {id: uid(), start: Date.now(), end: null, points: [], distance: 0};
    App.scanning = true; App.follow = true; requestWake();
    App.start = {lat: App.pos.lat, lng: App.pos.lng}; try{ localStorage.setItem("rm_start", JSON.stringify(App.start)); }catch(e){}
    setScanUI(true); beep(980, 120); toast("Scanare pornită");
  }
}
function setScanUI(on){
  const b = $("#btnScan"); b.classList.toggle("on", on);
  b.querySelector(".lbl").textContent = on ? "Stop scanare" : "Start scanare";
  b.querySelector(".ico").textContent = on ? "■" : "▶";
  $("#recDot").style.display = on ? "block" : "none";
}

// ---------- wake lock (ține ecranul aprins în timpul scanării) ----------
async function requestWake(){ try{ App.wakeLock = await navigator.wakeLock.request("screen"); }catch(e){} }
function releaseWake(){ try{ App.wakeLock && App.wakeLock.release(); App.wakeLock = null; }catch(e){} }
document.addEventListener("visibilitychange", () => { if (App.scanning && document.visibilityState === "visible" && !App.wakeLock) requestWake(); });

// ---------- găsiri ----------
function openFindForm(){
  if (!App.pos){ toast("Aștept semnal GPS…"); return; }
  $("#findNote").value = ""; $("#findPhotoPrev").style.display = "none"; $("#findPhoto").value = ""; App._photo = null;
  $("#findWhere").textContent = `aici: ${App.pos.lat.toFixed(5)}, ${App.pos.lng.toFixed(5)} · ±${Math.round(App.pos.acc)} m`;
  show("#panelFind");
}
$("#findPhoto") && null;
async function saveFind(){
  const f = {id: uid(), lat: App.pos.lat, lng: App.pos.lng, acc: App.pos.acc, t: Date.now(),
             note: $("#findNote").value.trim(), photo: App._photo || null, sessionId: App.session ? App.session.id : null};
  await DB.put("finds", f); App.finds.push(f);
  hide("#panelFind"); App.map.render(); beep(1200, 120); toast("Găsire salvată");
}
function photoChosen(e){
  const file = e.target.files[0]; if (!file) return;
  const r = new FileReader();
  r.onload = () => { // redimensionează la max 1024px ca să nu umple memoria
    const img = new Image();
    img.onload = () => {
      const max = 1024, sc = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas"); c.width = img.width * sc; c.height = img.height * sc;
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      App._photo = c.toDataURL("image/jpeg", 0.8);
      const pv = $("#findPhotoPrev"); pv.src = App._photo; pv.style.display = "block";
    };
    img.src = r.result;
  };
  r.readAsDataURL(file);
}


// ---------- căutare obiect pe Google ----------
function googleSearch(note){
  const q = (note && note.trim()) || "identificare obiect detector de metale";
  window.open("https://www.google.com/search?tbm=isch&q=" + encodeURIComponent(q), "_blank", "noopener");
}

// ---------- busolă + navigare ----------
function updateCompass(){
  const panel = $("#panelNav"); if (!panel.classList.contains("show")) return;
  const needle = $("#needle"), arrow = $("#navArrow");
  if (App.heading != null) needle.style.transform = `rotate(${-App.heading}deg)`;
  if (App.navTarget && App.pos){
    const d = SlippyMap.distMeters(App.pos, App.navTarget);
    const brg = SlippyMap.bearing(App.pos, App.navTarget);
    const rel = App.heading != null ? brg - App.heading : brg;
    arrow.style.transform = `rotate(${rel}deg)`;
    $("#navDist").textContent = fmtLen(d);
    $("#navName").textContent = App.navTarget.name || "țintă";
    if (d < 2){ $("#navDist").textContent = "ai ajuns!"; }
  } else { $("#navDist").textContent = "—"; $("#navName").textContent = "alege o țintă din jurnal"; }
}
function navigateTo(t){ App.navTarget = t; show("#panelNav"); updateCompass(); App.map.render(); }
function enableCompass(){
  const handler = e => {
    let h = null;
    if (e.webkitCompassHeading != null) h = e.webkitCompassHeading;           // iOS
    else if (e.absolute && e.alpha != null) h = 360 - e.alpha;                // Android (absolut)
    else if (e.alpha != null) h = 360 - e.alpha;
    if (h != null){ App.heading = (h + 360) % 360; updateCompass(); }
  };
  if (typeof DeviceOrientationEvent !== "undefined" && DeviceOrientationEvent.requestPermission){
    DeviceOrientationEvent.requestPermission().then(r => { if (r === "granted") window.addEventListener("deviceorientation", handler); }).catch(() => {});
  } else {
    window.addEventListener("deviceorientationabsolute", handler);
    window.addEventListener("deviceorientation", handler);
  }
}

// ---------- predicție: zone promițătoare din densitatea găsirilor ----------
function clusterFinds(finds, radius){
  const used = new Array(finds.length).fill(false), clusters = [];
  for (let i = 0; i < finds.length; i++){
    if (used[i]) continue;
    const items = [finds[i]]; used[i] = true;
    for (let qi = 0; qi < items.length; qi++){
      for (let j = 0; j < finds.length; j++){
        if (used[j]) continue;
        if (SlippyMap.distMeters(items[qi], finds[j]) <= radius){ used[j] = true; items.push(finds[j]); }
      }
    }
    const lat = items.reduce((a, f) => a + f.lat, 0) / items.length;
    const lng = items.reduce((a, f) => a + f.lng, 0) / items.length;
    const rad = Math.max(15, ...items.map(f => SlippyMap.distMeters({lat, lng}, f)));
    clusters.push({lat, lng, items, radius: rad});
  }
  return clusters;
}
function predict(){
  if (!requirePlan("predict")) return;
  App.showHeat = !App.showHeat;
  $("#btnPredict").classList.toggle("on", App.showHeat);
  if (!App.showHeat){ App.predict = null; App.map.render(); return; }
  if (App.finds.length < 1){ toast("Nicio găsire încă. Marchează ce găsești, apoi apasă Predicție."); App.showHeat = false; $("#btnPredict").classList.remove("on"); return; }
  const clusters = clusterFinds(App.finds, 40).sort((a, b) => b.items.length - a.items.length);
  App.predict = {clusters};
  const best = clusters[0];
  const NEED = 3;
  if (best && best.items.length >= NEED){
    App.follow = false; App.map.setView(best.lat, best.lng);
    // sugestie: dacă poziția ta e în afara zonei, dă și direcția
    let extra = "";
    if (App.pos){ const d = SlippyMap.distMeters(App.pos, best); if (d > best.radius + 10){ const dir = bearingName(SlippyMap.bearing(App.pos, best)); extra = ` · e la ${fmtLen(d)} spre ${dir}`; } }
    toast(`🔮 Zonă promițătoare: ${best.items.length} găsiri pe ~${Math.round(best.radius)} m. Caută în jur, pe porțiunile încă nescanate${extra}.`);
  } else {
    const have = best ? best.items.length : 0;
    toast(`Prea puține găsiri pentru o estimare sigură (cea mai densă zonă are ${have}, e nevoie de ~${NEED}). Harta arată totuși unde ai găsit mai mult.`);
  }
  App.map.render();
}
function bearingName(b){ return ["N", "NE", "E", "SE", "S", "SV", "V", "NV"][Math.round(b / 45) % 8]; }

// ---------- traseu de întoarcere (paralel, teren proaspăt) ----------
function localFrame(lat0, lng0){
  const kx = 111320 * Math.cos(lat0 * Math.PI / 180), ky = 110540;
  return {
    toXY: (lat, lng) => ({x: (lng - lng0) * kx, y: (lat - lat0) * ky}),
    toLL: (x, y) => ({lat: lat0 + y / ky, lng: lng0 + x / kx}),
  };
}
// decimează traseul ca să fie neted, apoi îl mută lateral cu "off" metri și îl inversează
function buildReturnPath(points, off){
  const pts = simplify(points, 2);
  if (pts.length < 2) return [];
  const F = localFrame(pts[0].lat, pts[0].lng);
  const P = pts.map(p => F.toXY(p.lat, p.lng));
  const out = [];
  for (let i = 0; i < P.length; i++){
    const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)];
    let tx = b.x - a.x, ty = b.y - a.y; const L = Math.hypot(tx, ty) || 1; tx /= L; ty /= L;
    const nx = -ty, ny = tx;                       // normala la stânga sensului de mers
    out.push(F.toLL(P[i].x + nx * off, P[i].y + ny * off));
  }
  return out.reverse();                            // pornește de unde ești, spre start
}
// Ramer–Douglas–Peucker simplu (metri)
function simplify(points, tolM){
  if (points.length < 3) return points.slice();
  const F = localFrame(points[0].lat, points[0].lng);
  const P = points.map(p => ({...F.toXY(p.lat, p.lng), o: p}));
  const keep = new Array(P.length).fill(false); keep[0] = keep[P.length - 1] = true;
  (function rdp(s, e){
    let dmax = 0, idx = -1;
    for (let i = s + 1; i < e; i++){ const d = segDist(P[i], P[s], P[e]); if (d > dmax){ dmax = d; idx = i; } }
    if (dmax > tolM && idx > 0){ keep[idx] = true; rdp(s, idx); rdp(idx, e); }
  })(0, P.length - 1);
  return P.filter((_, i) => keep[i]).map(p => p.o);
}
function segDist(p, a, b){
  const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy || 1;
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2; t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
// abaterea (metri) a poziției față de o linie (lista latlng) + punctul de urmărit în față
function crossTrack(pos, path){
  if (!path || path.length < 2) return null;
  const F = localFrame(pos.lat, pos.lng); const q = F.toXY(pos.lat, pos.lng);
  let best = 1e9, bi = 0, bt = 0;
  for (let i = 0; i < path.length - 1; i++){
    const a = F.toXY(path[i].lat, path[i].lng), b = F.toXY(path[i + 1].lat, path[i + 1].lng);
    const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy || 1;
    let t = ((q.x - a.x) * dx + (q.y - a.y) * dy) / L2; t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(q.x - (a.x + t * dx), q.y - (a.y + t * dy));
    if (d < best){ best = d; bi = i; bt = t; }
  }
  const look = Math.min(path.length - 1, bi + 1 + Math.round(bt));
  return {dev: best, ahead: path[look], done: SlippyMap.distMeters(pos, path[path.length - 1]) < 4};
}
function startReturn(){
  if (App.returningHome) stopHome();
  const src = App.scanning ? App.session.points : (App.sessions.length ? App.sessions[App.sessions.length - 1].points : null);
  if (!src || src.length < 2){ toast("Întâi fă o scanare (traseul dus)."); return; }
  const off = Math.min(5, +$("#offset").value);
  App.returnPath = buildReturnPath(src, off); App.returning = true;
  $("#btnReturn").style.display = "none"; $("#btnReturnStop").style.display = "";
  hide("#panelNav"); App.navTarget = null;
  $("#returnBar").classList.add("show");
  App.map.render(); toast("Traseu de întoarcere gata. Mergi pe linia mov, la " + off + " m de traseul dus.");
}
function stopReturn(){
  App.returning = false; App.returnPath = null;
  $("#btnReturn").style.display = ""; $("#btnReturnStop").style.display = "none";
  $("#returnBar").classList.remove("show", "ok", "off"); App.map.render();
}
function updateReturnGuidance(lat, lng){
  const ct = crossTrack({lat, lng}, App.returnPath); if (!ct) return;
  const bar = $("#returnBar");
  bar.textContent = "↩ Întoarcere · abatere " + ct.dev.toFixed(1) + " m";
  const over = ct.dev > 5;
  bar.classList.toggle("off", over); bar.classList.toggle("ok", !over);
  if (over && Date.now() - (App._retAlert || 0) > 3000){ App._retAlert = Date.now(); beep(500, 150); vibrate(120); }
  App.navTarget = ct.ahead ? {lat: ct.ahead.lat, lng: ct.ahead.lng, name: "întoarcere"} : null;
  if (ct.done){ toast("Ai ajuns la start. Traseu de întoarcere complet."); stopReturn(); }
}

// ---------- întoarcere la punctul de plecare (pe la obiecte) ----------
function markCar(){
  if (!requirePlan("car")) return;
  if (App.carPos){ App.carPos = null; App.goingToCar = false; App.reachedCar = false; try{ localStorage.removeItem("dj_car"); }catch(e){} if (App.map) App.map.render(); toast("🚗 Mașina ștearsă de pe hartă."); return; }
  if (!App.pos){ toast("Aștept GPS…"); return; }
  App.carPos = {lat: App.pos.lat, lng: App.pos.lng};
  try{ localStorage.setItem("dj_car", JSON.stringify(App.carPos)); }catch(e){}
  if (App.map) App.map.render(); toast("🚗 Mașina marcată aici. Apasă din nou ca s-o ștergi.");
}
function markStart(){ if (!App.pos){ toast("Aștept GPS…"); return; } App.start = {lat: App.pos.lat, lng: App.pos.lng}; try{ localStorage.setItem("rm_start", JSON.stringify(App.start)); }catch(e){} toast("Punct de plecare marcat aici."); }
function goToCar(){ if (!requirePlan("car")) return; const c = App.carPos; if (c){ App.goingToCar = true; App.reachedCar = false; navigateTo({lat: c.lat, lng: c.lng, name: "mașină"}); } else { toast("Marchează întâi mașina (🚗)."); } }
function buildHomeRoute(){
  if (!App.pos || !App.start) return null;
  const F = localFrame(App.pos.lat, App.pos.lng);
  const S = F.toXY(App.start.lat, App.start.lng);
  const L2 = S.x * S.x + S.y * S.y || 1;
  const wp = App.finds.map(f => { const q = F.toXY(f.lat, f.lng); const t = (q.x * S.x + q.y * S.y) / L2; const perp = Math.hypot(q.x - t * S.x, q.y - t * S.y); return {f, t, perp}; })
    .filter(o => o.t > 0.04 && o.t < 0.96 && o.perp < 120).sort((a, b) => a.t - b.t);
  const path = [{lat: App.pos.lat, lng: App.pos.lng}, ...wp.map(o => ({lat: o.f.lat, lng: o.f.lng})), {lat: App.start.lat, lng: App.start.lng}];
  let dist = 0; for (let i = 1; i < path.length; i++) dist += SlippyMap.distMeters(path[i - 1], path[i]);
  return {path, dist, finds: wp.length};
}
function startHome(){
  if (!requirePlan("return_home")) return;
  if (!App.start){ toast("Marchează întâi plecarea (sau pornește o scanare)."); return; }
  if (App.returning) stopReturn();
  const r = buildHomeRoute(); if (!r){ toast("Aștept GPS…"); return; }
  App.homePath = r.path; App.homeIdx = 1; App.returningHome = true; App.follow = false;
  $("#navHome").style.display = "none"; $("#navHomeStop").style.display = "";
  hide("#panelNav"); $("#returnBar").classList.add("show", "ok");
  App.map.render();
  toast("Spre plecare: ~" + fmtLen(r.dist) + (r.finds ? ", pe la " + r.finds + " obiecte." : "."));
  updateHomeGuidance(App.pos.lat, App.pos.lng);
}
function stopHome(){ App.returningHome = false; App.homePath = null; App.navTarget = null; $("#navHome").style.display = ""; $("#navHomeStop").style.display = "none"; $("#returnBar").classList.remove("show", "ok", "off"); App.map.render(); }
function updateHomeGuidance(lat, lng){
  if (!App.homePath) return;
  let d = SlippyMap.distMeters({lat, lng}, App.homePath[App.homeIdx]);
  if (d < 8){
    if (App.homeIdx < App.homePath.length - 1){ App.homeIdx++; beep(1000, 120); vibrate(80); }
    else { toast("Ai ajuns la punctul de plecare."); stopHome(); return; }
  }
  const tgt = App.homePath[App.homeIdx];
  App.navTarget = {lat: tgt.lat, lng: tgt.lng, name: (App.homeIdx === App.homePath.length - 1 ? "plecare" : "obiect")};
  let rem = SlippyMap.distMeters({lat, lng}, App.homePath[App.homeIdx]);
  for (let i = App.homeIdx; i < App.homePath.length - 1; i++) rem += SlippyMap.distMeters(App.homePath[i], App.homePath[i + 1]);
  const direct = App.start ? SlippyMap.distMeters({lat, lng}, App.start) : 0;
  const bar = $("#returnBar"); bar.classList.add("show", "ok"); bar.classList.remove("off");
  bar.textContent = "🏁 Plecare ~" + fmtLen(direct) + " · traseu ~" + fmtLen(rem);
  updateCompass();
}

// ---------- desen pe hartă ----------
// ---------- lumina zilei (apus, calcul local, fără internet) ----------
function getSunset(date, lat, lng){
  const rad=Math.PI/180, dayMs=86400000, J1970=2440588, J2000=2451545, J0=0.0009;
  const lw=rad*-lng, phi=rad*lat;
  const toJulian=d=>d.valueOf()/dayMs-0.5+J1970;
  const fromJulian=j=>new Date((j+0.5-J1970)*dayMs);
  const dd=toJulian(date)-J2000;
  const n=Math.round(dd-J0-lw/(2*Math.PI));
  const ds=J0+lw/(2*Math.PI)+n;
  const M=rad*(357.5291+0.98560028*ds);
  const C=rad*(1.9148*Math.sin(M)+0.02*Math.sin(2*M)+0.0003*Math.sin(3*M));
  const L=M+C+rad*102.9372+Math.PI;
  const dec=Math.asin(Math.sin(L)*Math.sin(rad*23.4397));
  const h=-0.833*rad;
  const cosw=(Math.sin(h)-Math.sin(phi)*Math.sin(dec))/(Math.cos(phi)*Math.cos(dec));
  if(cosw<-1||cosw>1) return null;
  const w=Math.acos(cosw);
  const Jset=J2000+(J0+(w+lw)/(2*Math.PI)+n)+0.0053*Math.sin(M)-0.0069*Math.sin(2*L);
  return fromJulian(Jset);
}
function updateSun(){
  const el=document.getElementById("sun"); if(!el) return;
  if(!App.pos){ el.style.display="none"; return; }
  const set=getSunset(new Date(), App.pos.lat, App.pos.lng);
  if(!set){ el.style.display="none"; return; }
  el.style.display="";
  const ms=set.getTime()-Date.now();
  if(ms<=0){ el.textContent="🌙"; el.className="sun night"; return; }
  const h=Math.floor(ms/3600000), mi=Math.floor((ms%3600000)/60000);
  el.textContent="☀ "+(h?h+"h":"")+mi+"m";
  el.className="sun"+(ms<45*60000?" warn":"");
}
function sunsetText(){
  if(!App.pos) return "";
  const set=getSunset(new Date(), App.pos.lat, App.pos.lng); if(!set) return "";
  const ms=set.getTime()-Date.now();
  const hh=String(set.getHours()).padStart(2,"0"), mm=String(set.getMinutes()).padStart(2,"0");
  if(ms<=0) return "🌙 Soarele a apus.";
  const h=Math.floor(ms/3600000), m=Math.floor((ms%3600000)/60000);
  return "🌅 Apus la "+hh+":"+mm+" · mai e lumină "+(h?h+"h ":"")+m+"m";
}
// ---------- vremea (Open-Meteo, gratuit) ----------
async function loadWeather(){
  const el=document.getElementById("weatherLine"); if(!el) return;
  if(!App.pos){ el.textContent="🌦 (poziție necunoscută)"; return; }
  el.textContent="🌦 Vremea…";
  try{
    const u="https://api.open-meteo.com/v1/forecast?latitude="+App.pos.lat+"&longitude="+App.pos.lng+"&current=temperature_2m,wind_speed_10m&hourly=precipitation_probability&forecast_hours=4&timezone=auto";
    const r=await fetch(u); const j=await r.json();
    const t=Math.round(j.current.temperature_2m), wnd=Math.round(j.current.wind_speed_10m);
    const arr=(j.hourly&&j.hourly.precipitation_probability)||[]; const pp=arr.length?Math.max.apply(null,arr.slice(0,4)):0;
    el.textContent="🌡 "+t+"°C · 💨 "+wnd+" km/h · 🌧 ploaie "+pp+"% în orele următoare";
  }catch(e){ el.textContent="🌦 (vremea indisponibilă — ai nevoie de semnal)"; }
}
// ---------- acoperire teren (fog of war) ----------
function coverageStats(){
  const n=App.grid.size; const side=111320/11000; const area=n*side*side;
  let minLa=1/0,maxLa=-1/0,minLo=1/0,maxLo=-1/0;
  for(const key of App.grid.keys()){ const a=key.split(":"); const la=+a[0],lo=+a[1]; if(la<minLa)minLa=la; if(la>maxLa)maxLa=la; if(lo<minLo)minLo=lo; if(lo>maxLo)maxLo=lo; }
  const bbox=n?(maxLa-minLa+1)*(maxLo-minLo+1):0;
  const pct=bbox?Math.round(n/bbox*100):0;
  return {cells:n, area:area, pct:pct};
}
function fmtArea(m2){ return m2>=10000 ? (m2/10000).toFixed(2)+" ha" : Math.round(m2)+" m²"; }
function drawCoverage(g){
  const m=App.map; if(!App.grid.size) return;
  const side=111320/11000; const mpp=metersPerPixel(m.center.lat,m.z); const px=side/mpp;
  g.save(); g.fillStyle="rgba(60,200,120,.28)";
  for(const key of App.grid.keys()){
    const a=key.split(":"); const latIdx=+a[0], lngIdx=+a[1];
    const lat=latIdx/11000; const lng=lngIdx/(11000*Math.cos(lat*Math.PI/180));
    const q=m.latLngToScreen(lat,lng);
    if(q.x<-px||q.x>m.w+px||q.y<-px||q.y>m.h+px) continue;
    const sp=Math.max(2,px); g.fillRect(q.x-sp/2, q.y-sp/2, sp, sp);
  }
  g.restore();
}
// ---------- offline: descarcă dalele zonei curente ----------
async function downloadArea(){
  if(!App.map) return;
  const zNow=App.map.z; const zooms=[]; for(let z=zNow; z<=Math.min(19,zNow+2); z++) zooms.push(z);
  const urls=new Set();
  for(const z of zooms){ const tiles=App.map.boundsTiles(z);
    for(const t of tiles){
      try{ urls.add(SlippyMap.SOURCES[App.map.source].url(t.x,t.y,t.z)); }catch(e){}
      if(App.map.labels) urls.add(App.map.labels(t.x,t.y,t.z));
      if(App.map.overlay) urls.add(App.map.overlay(t.x,t.y,t.z));
    }
  }
  const list=[...urls];
  if(!list.length){ toast("Nimic de descărcat aici."); return; }
  if(list.length>1600){ toast("Zonă prea mare ("+list.length+" dale). Mărește harta (zoom in) și reîncearcă."); return; }
  toast("Descarc "+list.length+" dale pentru offline…");
  const BATCH=8;
  for(let i=0;i<list.length;i+=BATCH){
    await Promise.all(list.slice(i,i+BATCH).map(u=>fetch(u,{mode:"no-cors"}).then(()=>{}).catch(()=>{})));
    status("Offline "+Math.min(list.length,i+BATCH)+"/"+list.length);
  }
  if(App.pos) status("GPS ±"+Math.round(App.pos.acc)+" m");
  toast("✓ Zonă salvată offline ("+list.length+" dale). Merge fără semnal aici.");
}

function drawFriends(g){
  if (!App.friendLocs || !App.friendLocs.length) return;
  const m = App.map;
  for (const f of App.friendLocs){
    const p = m.latLngToScreen(f.lat, f.lng);
    if (p.x < -40 || p.x > m.w + 40 || p.y < -40 || p.y > m.h + 40) continue;
    g.save();
    g.fillStyle = "#ff8a3c"; g.strokeStyle = "#fff"; g.lineWidth = 2;
    g.beginPath(); g.arc(p.x, p.y, 7, 0, 7); g.fill(); g.stroke();
    g.fillStyle = "#fff"; g.font = "bold 12px system-ui"; g.textAlign = "center"; g.textBaseline = "bottom";
    g.fillText("🧑 " + f.user, p.x, p.y - 9);
    g.restore();
  }
}
function draw(g){
  const m = App.map, w = m.w, h = m.h;
  g.clearRect(0, 0, w, h);
  if (App.showCoverage) drawCoverage(g);
  // predicție: pată de căldură pe densitatea găsirilor
  if (App.showHeat && App.finds.length){
    g.save(); g.globalCompositeOperation = "lighter";
    const rpx = f => Math.max(28, 35 / metersPerPixel(f.lat, m.z));
    App.finds.forEach(f => {
      const p = m.latLngToScreen(f.lat, f.lng); const R = rpx(f);
      if (p.x < -R || p.x > w + R || p.y < -R || p.y > h + R) return;
      const grd = g.createRadialGradient(p.x, p.y, 0, p.x, p.y, R);
      grd.addColorStop(0, "rgba(255,80,40,.45)"); grd.addColorStop(1, "rgba(255,80,40,0)");
      g.fillStyle = grd; g.beginPath(); g.arc(p.x, p.y, R, 0, 7); g.fill();
    });
    g.restore();
    // conturul zonelor promițătoare
    if (App.predict){ App.predict.clusters.forEach(c => { if (c.items.length < 3) return; const p = m.latLngToScreen(c.lat, c.lng); const R = c.radius / metersPerPixel(c.lat, m.z); g.strokeStyle = "rgba(255,210,60,.9)"; g.setLineDash([6, 5]); g.lineWidth = 2; g.beginPath(); g.arc(p.x, p.y, R, 0, 7); g.stroke(); g.setLineDash([]); g.fillStyle = "#ffd23c"; g.font = "bold 13px system-ui"; g.fillText(c.items.length + " găsiri", p.x + 6, p.y - R - 4); }); }
  }
  // zone scanate anterior (toate sesiunile încărcate)
  g.strokeStyle = "rgba(120,200,255,.5)"; g.lineWidth = 10; g.lineCap = "round"; g.lineJoin = "round";
  App.sessions.forEach(s => drawTrack(g, s.points, "rgba(90,170,240,.35)", 11));
  // traseul sesiunii curente
  if (App.session) drawTrack(g, App.session.points, "rgba(46,224,127,.9)", 5);
  // traseul de întoarcere (ghid)
  if (App.returnPath && App.returnPath.length > 1){
    drawTrack(g, App.returnPath, "rgba(210,80,255,.9)", 4);
    g.setLineDash([2, 6]); drawTrack(g, App.returnPath, "rgba(255,255,255,.5)", 1); g.setLineDash([]);
    if (App.navTarget){ const p = m.latLngToScreen(App.navTarget.lat, App.navTarget.lng); g.fillStyle = "#d250ff"; g.beginPath(); g.arc(p.x, p.y, 6, 0, 7); g.fill(); }
  }
  // traseul spre plecare (pe la obiecte)
  if (App.homePath && App.homePath.length > 1){
    drawTrack(g, App.homePath, "rgba(255,180,40,.95)", 4);
    g.setLineDash([2, 6]); drawTrack(g, App.homePath, "rgba(255,255,255,.55)", 1); g.setLineDash([]);
    App.homePath.forEach((pt, i) => { const sp = m.latLngToScreen(pt.lat, pt.lng); g.fillStyle = (i === App.homePath.length - 1) ? "#2ee07f" : "#ffb428"; g.beginPath(); g.arc(sp.x, sp.y, 5, 0, 7); g.fill(); });
  }
  // mașina (marcator comutabil)
  if (App.carPos){
    const sp = m.latLngToScreen(App.carPos.lat, App.carPos.lng);
    if (!(sp.x < -30 || sp.x > w + 30 || sp.y < -30 || sp.y > h + 30)){
      g.save(); g.font = "22px system-ui"; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillStyle = "rgba(0,0,0,.45)"; g.beginPath(); g.arc(sp.x, sp.y, 15, 0, 7); g.fill();
      g.fillText("🚗", sp.x, sp.y); g.restore();
    }
  }
  // găsiri
  App.finds.forEach(f => {
    const p = m.latLngToScreen(f.lat, f.lng); if (p.x < -20 || p.x > w + 20 || p.y < -20 || p.y > h + 20) return;
    g.fillStyle = "#ffcf33"; g.strokeStyle = "#5a4a00"; g.lineWidth = 2;
    g.beginPath(); g.arc(p.x, p.y - 10, 7, 0, 7); g.fill(); g.stroke();
    g.beginPath(); g.moveTo(p.x - 6, p.y - 6); g.lineTo(p.x, p.y + 4); g.lineTo(p.x + 6, p.y - 6); g.closePath(); g.fill(); g.stroke();
  });
  // ținta de navigare
  if (App.navTarget){ const p = m.latLngToScreen(App.navTarget.lat, App.navTarget.lng); g.strokeStyle = "#ff4d6d"; g.lineWidth = 3; g.beginPath(); g.arc(p.x, p.y - 10, 12, 0, 7); g.stroke(); }
  drawFriends(g);
  // poziția curentă
  if (App.pos){
    const p = m.latLngToScreen(App.pos.lat, App.pos.lng);
    const rPx = App.pos.acc / metersPerPixel(App.pos.lat, m.z);
    g.fillStyle = "rgba(54,181,255,.15)"; g.strokeStyle = "rgba(54,181,255,.5)"; g.lineWidth = 1;
    g.beginPath(); g.arc(p.x, p.y, Math.min(120, Math.max(8, rPx)), 0, 7); g.fill(); g.stroke();
    g.fillStyle = "#36b5ff"; g.strokeStyle = "#fff"; g.lineWidth = 3;
    g.beginPath(); g.arc(p.x, p.y, 8, 0, 7); g.fill(); g.stroke();
    if (App.heading != null){ g.save(); g.translate(p.x, p.y); g.rotate(App.heading * Math.PI / 180); g.fillStyle = "#fff"; g.beginPath(); g.moveTo(0, -16); g.lineTo(5, -8); g.lineTo(-5, -8); g.closePath(); g.fill(); g.restore(); }
  }
}
function drawTrack(g, pts, color, width){
  if (!pts || pts.length < 2) return; const m = App.map;
  g.strokeStyle = color; g.lineWidth = width; g.beginPath();
  let started = false;
  for (const pt of pts){ const s = m.latLngToScreen(pt.lat, pt.lng); if (!started){ g.moveTo(s.x, s.y); started = true; } else g.lineTo(s.x, s.y); }
  g.stroke();
}
function metersPerPixel(lat, z){ return 156543.03392 * Math.cos(lat * Math.PI / 180) / Math.pow(2, z); }

// ---------- jurnal + statistici + export ----------
function openJournal(){
  const totFinds = App.finds.length;
  const totDist = App.sessions.reduce((a, s) => a + (s.distance || 0), 0) + (App.session ? App.session.distance : 0);
  const totTime = App.sessions.reduce((a, s) => a + ((s.end || Date.now()) - s.start), 0);
  $("#statFinds").textContent = totFinds;
  $("#statDist").textContent = fmtLen(totDist);
  $("#statTime").textContent = fmtDur(totTime);
  $("#statSess").textContent = App.sessions.length;
  $("#statSwings").textContent = "~" + Math.round(totDist * 2);
  $("#statEnergy").textContent = "~" + Math.round(4.5 * 80 * (totTime / 3600000));
  const _cov = coverageStats(); if ($("#statCover")) $("#statCover").textContent = fmtArea(_cov.area);
  if (document.getElementById("covNote")) document.getElementById("covNote").textContent = _cov.cells ? ("Acoperire: ~" + _cov.pct + "% din zona ta de lucru. Afișează-o pe hartă din Straturi (🟩).") : "";
  if (document.getElementById("sunsetLine")) document.getElementById("sunsetLine").textContent = sunsetText();
  loadWeather();
  const list = $("#findList"); list.innerHTML = "";
  [...App.finds].sort((a, b) => b.t - a.t).forEach(f => {
    const el = document.createElement("div"); el.className = "findItem";
    el.innerHTML = `${f.photo ? `<img src="${f.photo}">` : `<div class="noimg">🔎</div>`}
      <div class="fi"><b>${esc(f.note || "Fără notă")}</b>
      <div class="small">${new Date(f.t).toLocaleString()} · ${f.lat.toFixed(5)}, ${f.lng.toFixed(5)}</div></div>
      <div class="fa"><button class="snd" title="Trimite unui prieten">📤</button><button class="gg" title="Caută pe Google">🔍</button><button class="goto">🧭</button><button class="del">✕</button></div>`;
    el.querySelector(".gg").onclick = () => googleSearch(f.note);
    el.querySelector(".snd").onclick = () => openSend(f);
    el.querySelector(".goto").onclick = () => { navigateTo({lat: f.lat, lng: f.lng, name: f.note || "găsire"}); hide("#panelJournal"); App.map.setView(f.lat, f.lng); };
    el.querySelector(".del").onclick = async () => { if (confirm("Ștergi găsirea?")){ await DB.del("finds", f.id); App.finds = App.finds.filter(x => x.id !== f.id); openJournal(); App.map.render(); } };
    list.appendChild(el);
  });
  show("#panelJournal");
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c]));

function buildGPX(){ return Geo.buildGPX(App.finds, App.sessions); }
function exportGPX(){ download("remaps.gpx", buildGPX(), "application/gpx+xml"); }
async function shareTrack(){
  const gpx = buildGPX();
  if (!App.sessions.length){ toast("Nu ai niciun traseu salvat încă."); return; }
  try{
    const file = new File([gpx], "traseu-remaps.gpx", {type: "application/gpx+xml"});
    if (navigator.canShare && navigator.canShare({files: [file]})){
      await navigator.share({files: [file], title: "Traseu Remaps", text: "Traseu Remaps — deschide-l în aplicație și importă-l."});
      return;
    }
  }catch(e){ if (String(e).includes("AbortError")) return; }
  download("traseu-remaps.gpx", gpx, "application/gpx+xml");
  toast("Traseu salvat ca fișier. Trimite-l pe WhatsApp/mail.");
}
async function importTrack(e){
  const f = e.target.files[0]; if (!f) return;
  await importTrackText(await f.text());
  e.target.value = "";
}
async function importTrackText(text){
  try{
    const parsed = Geo.parseGPX(text);
    const pts = parsed.points;
    const wpts = parsed.waypoints.map(w => ({id: uid(), lat: w.lat, lng: w.lng, t: Date.now(), note: (w.name || "primit") + " (primit)", photo: null, imported: true}));
    if (!pts.length && !wpts.length){ toast("Fișierul nu conține traseu."); return; }
    let dist = Geo.pathLength(pts);
    if (pts.length){ const sess = {id: uid(), start: pts[0].t, end: pts[pts.length - 1].t, points: pts, distance: dist, imported: true}; await DB.put("sessions", sess); App.sessions.push(sess); sess.points.forEach(pp => addToGrid(pp.lat, pp.lng)); }
    for (const w of wpts){ await DB.put("finds", w); App.finds.push(w); }
    App.map.render();
    if (pts.length) App.map.setView(pts[0].lat, pts[0].lng, 16);
    else if (wpts.length) App.map.setView(wpts[0].lat, wpts[0].lng, 16);
    hide("#panelJournal");
    toast("Traseu importat: " + fmtLen(dist) + (wpts.length ? ", " + wpts.length + " obiecte" : ""));
  }catch(err){ toast("Nu pot citi fișierul (format necunoscut)."); }
}
function exportCSV(){
  let c = "data,lat,lng,precizie_m,nota\n";
  App.finds.forEach(f => { c += `${new Date(f.t).toISOString()},${f.lat},${f.lng},${Math.round(f.acc || 0)},"${(f.note || "").replace(/"/g, '""')}"\n`; });
  download("gasiri.csv", c, "text/csv");
}
function download(name, text, type){
  const b = new Blob([text], {type}); const a = document.createElement("a");
  a.href = URL.createObjectURL(b); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------- UI mici ----------
function status(t){ $("#gps").textContent = t; }
let toastT = null;
function toast(t){ const el = $("#toast"); el.textContent = t; el.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove("show"), 2600); }
function show(sel){ $(sel).classList.add("show"); }
function hide(sel){ $(sel).classList.remove("show"); }

// ---------- SOS / urgență ----------
function sosMessage(){
  const p = App.pos;
  if (!p) return "URGENȚĂ! Am nevoie de ajutor. (locația GPS nu e încă disponibilă)";
  return `URGENȚĂ! Am nevoie de ajutor. Locația mea: ${p.lat.toFixed(5)}, ${p.lng.toFixed(5)} (±${Math.round(p.acc)} m). Pe hartă: https://www.google.com/maps?q=${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
}
function openSos(){
  resetSosSlide();
  $("#sosArm").style.display = "";
  $("#sosActions").style.display = "none";
  show("#panelSos");
}
function fillSosCoords(){
  const p = App.pos;
  if (p){ $("#sosLat").textContent = p.lat.toFixed(5); $("#sosLng").textContent = p.lng.toFixed(5); $("#sosAcc").textContent = "precizie ±" + Math.round(p.acc) + " m"; }
  else { $("#sosLat").textContent = "aștept GPS…"; $("#sosLng").textContent = ""; $("#sosAcc").textContent = "pornește localizarea"; }
}
function sosConfirmed(){
  $("#sosArm").style.display = "none";
  $("#sosActions").style.display = "";
  fillSosCoords();
  beep(1400, 120); setTimeout(() => beep(1750, 170), 150); vibrate([200, 80, 200]);
}
function resetSosSlide(){ const k = $("#sosKnob"); if (k) k.style.left = "4px"; }
function wireSosSlide(){
  const slide = $("#sosSlide"), knob = $("#sosKnob");
  if (!slide || !knob) return;
  let dragging = false, startX = 0, startLeft = 4, maxLeft = 4;
  const bounds = () => { maxLeft = slide.clientWidth - knob.offsetWidth - 4; };
  knob.addEventListener("pointerdown", e => { dragging = true; bounds(); try{ knob.setPointerCapture(e.pointerId); }catch(_){} startX = e.clientX; startLeft = parseFloat(knob.style.left) || 4; });
  knob.addEventListener("pointermove", e => { if (!dragging) return; let L = startLeft + (e.clientX - startX); L = Math.max(4, Math.min(maxLeft, L)); knob.style.left = L + "px"; });
  const end = () => { if (!dragging) return; dragging = false; bounds(); const L = parseFloat(knob.style.left) || 4; if (L >= maxLeft - 6){ knob.style.left = maxLeft + "px"; sosConfirmed(); } else { knob.style.left = "4px"; } };
  knob.addEventListener("pointerup", end); knob.addEventListener("pointercancel", end);
}
function sosWhatsApp(){ window.open("https://wa.me/?text=" + encodeURIComponent(sosMessage()), "_blank", "noopener"); }
function sosSms(){ window.location.href = "sms:?body=" + encodeURIComponent(sosMessage()); }
function sosCopy(){ try{ navigator.clipboard.writeText(sosMessage()); toast("Locație copiată"); }catch(e){ toast("Nu pot copia"); } }

// ---------- hărți premium (acces limitat, servite de serverul tău) ----------
// ▼▼▼ PUNE AICI adresa serverului tău (vezi ghidul CUM_PUN_HARTI.md). Lasă gol dacă n-ai server. ▼▼▼
const PREMIUM_API = "";   // ex: "https://harti-detector.numele-tau.workers.dev"
const Prem = { token: null, exp: 0, maps: [], active: null };
const premBase = () => PREMIUM_API.replace(/\/+$/, "");
function premLoadCache(){ try{ const c = JSON.parse(localStorage.getItem("prem") || "null"); if (c){ Prem.token = c.token; Prem.exp = c.exp; Prem.maps = c.maps || []; } }catch(e){} }
function premSave(){ try{ localStorage.setItem("prem", JSON.stringify({token: Prem.token, exp: Prem.exp, maps: Prem.maps})); }catch(e){} }
async function premInit(){
  premLoadCache();
  if (!PREMIUM_API){ premRender(); return; }
  try{
    if (!Prem.token){
      // prima pornire = instalare: cerem tokenul valabil 3 zile
      const r = await fetch(premBase() + "/register"); const j = await r.json();
      Prem.token = j.token; Prem.exp = j.exp; Prem.maps = j.maps || []; premSave();
    } else if (Date.now() <= Prem.exp){
      // reîmprospătează doar lista de hărți (nu reseta cele 3 zile)
      const r = await fetch(premBase() + "/maps"); const j = await r.json(); if (j.maps){ Prem.maps = j.maps; premSave(); }
    }
  }catch(e){ /* offline: folosim ce avem în cache */ }
  premRender();
}
function premLeftMs(){ return Math.max(0, Prem.exp - Date.now()); }
function premFmtLeft(){
  const ms = premLeftMs(); if (ms <= 0) return "";
  const h = ms / 3600000;
  if (h >= 24) return Math.floor(h / 24) + " zile " + Math.floor(h % 24) + " h";
  if (h >= 1) return Math.floor(h) + " h " + Math.floor((ms % 3600000) / 60000) + " min";
  return Math.ceil(ms / 60000) + " min";
}
function premRender(){
  const seg = $("#premSeg"), st = $("#premStatus"), note = $("#premNote");
  if (!seg) return;
  seg.innerHTML = "";
  if (!PREMIUM_API){ st.textContent = "Neconfigurat — adaugă adresa serverului în aplicație (vezi ghidul)."; note.textContent = ""; return; }
  const expired = premLeftMs() <= 0;
  if (!Prem.maps.length) st.textContent = "Nu s-a putut contacta serverul (ai nevoie de internet la prima pornire).";
  else if (expired) st.textContent = "⛔ Perioada de 3 zile a expirat. Hărțile premium nu mai sunt disponibile.";
  else st.textContent = "✓ Acces activ · mai ai " + premFmtLeft();
  const off = document.createElement("button"); off.textContent = "Oprită"; off.dataset.prem = "";
  off.className = Prem.active ? "" : "on"; off.onclick = () => premSelect(null); seg.appendChild(off);
  Prem.maps.forEach(m => {
    const b = document.createElement("button"); b.textContent = m.name; b.dataset.prem = m.id;
    if (expired) b.disabled = true;
    b.className = (Prem.active === m.id) ? "on" : "";
    b.onclick = () => premSelect(m.id); seg.appendChild(b);
  });
  note.textContent = expired ? "Pentru reactivare va fi nevoie de o licență (se stabilește la lansare)." : "";
}
function premSelect(id){
  if (!id){ Prem.active = null; App.map.setOverlay(null); overlayBarVis(false); premRender(); return; }
  if (premLeftMs() <= 0){ toast("Perioada premium a expirat."); return; }
  Prem.active = id;
  // un singur strat suprapus: oprește harta istorică
  document.querySelectorAll("#histCountry .on").forEach(x => x.classList.remove("on"));
  { const _off = document.querySelector("#histCountry [data-histoff]"); if (_off) _off.classList.add("on"); }
  $("#histNote") && ($("#histNote").textContent = "");
  const base = premBase(), tok = Prem.token;
  App.map.setOverlay((x, y, z) => `${base}/t/${id}/${z}/${x}/${y}.png?k=${encodeURIComponent(tok)}`);
  overlayBarVis(true); syncBlend();
  premRender(); hide("#panelLayers");
  toast("Hartă premium activată: " + ((Prem.maps.find(m => m.id === id) || {}).name || id));
}

// ---------- bara de suprapunere (transparenta sus) ----------
function setBlend(v){
  App.map.setOverlayOpacity(v);
  const b=document.getElementById("blend"), h=document.getElementById("histOp");
  if(b) b.value=v; if(h) h.value=v;
  const pct=Math.round(v*100)+"%";
  const bl=document.getElementById("blV"), ov=document.getElementById("opV");
  if(bl) bl.textContent=pct; if(ov) ov.textContent=pct;
}
function syncBlend(){ const h=document.getElementById("histOp"); setBlend(h?+h.value:0.6); }
function overlayBarVis(on){
  const el=document.getElementById("blendBar"); if(el) el.classList.toggle("show", !!on);
  if(!on){ if(App.map) App.map.setAlign(false); const mv=document.getElementById("ovMove"); if(mv) mv.classList.remove("on"); }
}

// ========== cont + prieteni + mesaje (server Remaps) ==========
const MSG_API = "https://remaps-server.florinree.workers.dev";
const Net = { token: null, user: null, friends: [], inbox: [], lastNotified: null };
function netLoad(){ try{ Net.token = localStorage.getItem("rm_token"); Net.user = localStorage.getItem("rm_user"); }catch(e){} }
function netSave(){ try{ if (Net.token){ localStorage.setItem("rm_token", Net.token); localStorage.setItem("rm_user", Net.user); } else { localStorage.removeItem("rm_token"); localStorage.removeItem("rm_user"); } }catch(e){} }
async function api(path, method, body){
  const h = {}; if (body) h["Content-Type"] = "application/json"; if (Net.token) h["Authorization"] = "Bearer " + Net.token;
  const r = await fetch(MSG_API.replace(/\/$/, "") + path, { method: method || "GET", headers: h, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || ("eroare " + r.status)); return j;
}
async function netRegister(){
  const country = ($("#rgCountry") && $("#rgCountry").value) || "RO";
  try{ const j = await api("/register", "POST", { username: $("#rgUser").value.trim(), email: $("#rgEmail").value.trim(), password: $("#rgPass").value, country });
    try{ localStorage.setItem("rm_country", country); }catch(e){}
    if ($("#layerCountry")) $("#layerCountry").value = country;
    Net.token = j.token; Net.user = j.username; netSave(); await netRender(); toast("Cont creat. Bun venit, " + j.username + "!");
  }catch(e){ toast(e.message); }
}
async function netLogin(){
  try{ const j = await api("/login", "POST", { login: $("#liLogin").value.trim(), password: $("#liPass").value });
    Net.token = j.token; Net.user = j.username; netSave(); await netRender(); toast("Bun venit, " + j.username + "!");
  }catch(e){ toast(e.message); }
}
function netLogout(){ Net.token = null; Net.user = null; Net.friends = []; Net.inbox = []; netSave(); netRender(); updateBadge(0); toast("Ai ieșit din cont."); }
async function netRender(){
  const on = !!Net.token;
  if ($("#netAuth")) $("#netAuth").style.display = on ? "none" : "";
  if ($("#netHome")) $("#netHome").style.display = on ? "" : "none";
  if (on){ $("#netUser").textContent = Net.user; await loadFriends(); await loadInbox(true); }
}
async function loadFriends(){
  try{
    const f = await api("/friends"); Net.friends = f.friends || [];
    const inc = $("#frIncoming");
    inc.innerHTML = (f.incoming && f.incoming.length) ? ("<div class='small'>Cereri primite:</div>" + f.incoming.map(u => `<div class="frrow"><b>${esc(u)}</b><button data-acc="${esc(u)}">Acceptă</button></div>`).join("")) : "";
    inc.querySelectorAll("[data-acc]").forEach(b => b.onclick = async () => { try{ await api("/friend/accept", "POST", { username: b.dataset.acc }); toast("Prieten adăugat: " + b.dataset.acc); loadFriends(); }catch(e){ toast(e.message); } });
    $("#frList").innerHTML = "<div class='small' style='margin-top:8px'>Prietenii tăi (apasă pe nume ca să-i trimiți ceva):</div>" + (Net.friends.length ? Net.friends.map(u => `<div class="frrow frtap" data-friend="${esc(u)}"><b>${esc(u)}</b><span class="small">trimite ▸</span></div>`).join("") : "<div class='small'>(niciunul încă)</div>");
    $("#frList").querySelectorAll("[data-friend]").forEach(b => b.onclick = () => openFriend(b.dataset.friend));
  }catch(e){}
}
async function addFriend(){
  const u = $("#frName").value.trim(); if (!u) return;
  try{ const r = await api("/friend/add", "POST", { username: u }); $("#frName").value = ""; toast(r.status === "accepted" ? "Acum sunteți prieteni!" : "Cerere trimisă către " + u + "."); loadFriends(); }catch(e){ toast(e.message); }
}
async function loadInbox(markSeen){
  try{
    const inb = await api("/inbox"); Net.inbox = inb.items || [];
    renderMsgList("#inboxList", Net.inbox, true);
    updateBadge(inb.unseen || 0);
    if (markSeen && inb.unseen){ for (const m of Net.inbox.filter(x => !x.seen)) api("/seen", "POST", { id: m.id }).catch(() => {}); }
  }catch(e){}
}
function renderMsgList(sel, items, actions){
  const el = $(sel); if (!el) return;
  const base = MSG_API.replace(/\/$/, "");
  el.innerHTML = items.length ? items.map(m => `<div class="msgrow ${m.seen ? "" : "unseen"}" data-mid="${esc(m.id)}">
      ${m.img ? `<img src="${base}/${m.img}?k=${encodeURIComponent(Net.token)}">` : `<div class="noimg">${m.track ? "🧭" : "🔎"}</div>`}
      <div class="mi"><b>${esc(m.from)}</b><div class="small">${esc(m.track ? "ți-a trimis un traseu" : (m.note || ""))}</div><div class="small">${m.lat ? (m.lat.toFixed(5) + ", " + m.lng.toFixed(5)) : ""}</div></div>
      <div class="ma">${m.lat ? `<button data-show="${m.lat},${m.lng}">🗺</button>` : ""}${m.track ? `<button data-track="${esc(m.id)}">⤓ traseu</button>` : ""}<button class="msgreply" data-reply="${esc(m.from)}" title="Răspunde">↩</button>${actions ? `<button class="msgsave" data-arch="${esc(m.id)}" title="Salvează în arhivă">💾</button><button class="msgdel" data-del="${esc(m.id)}" title="Șterge">🗑</button>` : ""}</div></div>`).join("") : ("<div class='small'>" + (actions ? "(niciun mesaj nou)" : "(nimic în arhivă)") + "</div>");
  el.querySelectorAll("[data-show]").forEach(b => b.onclick = () => { const a = b.dataset.show.split(",").map(Number); App.map.setView(a[0], a[1], 17); App.map.render(); hide("#panelNet"); hide("#panelSend"); });
  el.querySelectorAll("[data-track]").forEach(b => b.onclick = async () => { if (!requirePlan("receive_tracks")) return; try{ b.disabled = true; const j = await api("/track/" + b.dataset.track); await importTrackText(j.gpx); hide("#panelNet"); hide("#panelSend"); }catch(e){ toast(e.message); } b.disabled = false; });
  el.querySelectorAll("[data-reply]").forEach(b => b.onclick = () => sendMessageTo(b.dataset.reply));
  if (actions){
    el.querySelectorAll("[data-arch]").forEach(b => b.onclick = () => archiveMsg(b.dataset.arch));
    el.querySelectorAll("[data-del]").forEach(b => b.onclick = () => deleteMsg(b.dataset.del));
    el.querySelectorAll(".msgrow").forEach(row => bindSwipeDelete(row));
  }
}
async function archiveMsg(id){ try{ await api("/msg/archive", "POST", { id: id }); toast("Mesaj salvat în arhivă."); loadInbox(false); }catch(e){ toast(e.message); } }
async function deleteMsg(id){ try{ await api("/msg/delete", "POST", { id: id }); loadInbox(false); }catch(e){ toast(e.message); } }
function bindSwipeDelete(row){
  let x0 = null, dx = 0;
  row.addEventListener("pointerdown", e => { if (e.target.closest("button")) return; x0 = e.clientX; dx = 0; try{ row.setPointerCapture(e.pointerId); }catch(_){} });
  row.addEventListener("pointermove", e => { if (x0 == null) return; dx = e.clientX - x0; row.style.transform = "translateX(" + dx + "px)"; row.style.opacity = String(Math.max(0.3, 1 - Math.abs(dx) / 220)); });
  const end = () => { if (x0 == null) return; const id = row.dataset.mid; if (Math.abs(dx) > 90){ row.style.transition = "transform .15s, opacity .15s"; row.style.transform = "translateX(" + (dx > 0 ? 500 : -500) + "px)"; row.style.opacity = "0"; deleteMsg(id); } else { row.style.transform = ""; row.style.opacity = ""; } x0 = null; };
  row.addEventListener("pointerup", end); row.addEventListener("pointercancel", end);
}
async function openArchive(name){
  if (!Net.token){ toast("Intră în cont."); return; }
  if ($("#sendTitle")) $("#sendTitle").textContent = "Arhivă – " + name;
  $("#sendNote").textContent = "Tot ce ți-a trimis " + name + ":";
  $("#sendWho").innerHTML = "<div id='archList'><div class='small'>Se încarcă…</div></div>";
  show("#panelSend");
  try{ const j = await api("/history?user=" + encodeURIComponent(name)); renderMsgList("#archList", j.items || [], false); }
  catch(e){ const al = $("#archList"); if (al) al.innerHTML = "<div class='small'>" + esc(e.message) + "</div>"; }
}
function updateBadge(n){
  const b = $("#netBadge"); const bn = $("#btnNet");
  if (bn) bn.classList.toggle("blink", n > 0);
  if (!b) return;
  if (n > 0){ b.textContent = n > 9 ? "9+" : n; b.style.display = "flex"; } else { b.style.display = "none"; }
}
async function pollInbox(){
  if (!Net.token) return;
  try{ const inb = await api("/inbox"); updateBadge(inb.unseen || 0);
    const newest = (inb.items || [])[0];
    if (newest && !newest.seen && newest.id !== Net.lastNotified){ Net.lastNotified = newest.id; toast("📩 Mesaj nou de la " + newest.from + (newest.note ? ": " + newest.note : "")); beep(1100, 130); setTimeout(() => beep(1500, 130), 160); vibrate([120, 80, 120]); }
  }catch(e){}
}
let _sendFind = null;
function openSend(find){
  if (!Net.token){ toast("Intră în cont întâi (👥)."); show("#panelNet"); netRender(); return; }
  if (!Net.friends.length){ toast("Adaugă întâi un prieten (👥)."); show("#panelNet"); netRender(); return; }
  _sendFind = find; _sendTrack = null; if ($("#sendTitle")) $("#sendTitle").textContent = "Trimite obiectul";
  $("#sendWho").innerHTML = Net.friends.map(u => `<button data-to="${esc(u)}" class="primary" style="margin-top:6px">Trimite lui ${esc(u)}</button>`).join("");
  $("#sendWho").querySelectorAll("[data-to]").forEach(b => b.onclick = () => doSend(b.dataset.to));
  $("#sendNote").textContent = (find.note || "obiect") + (find.lat ? " · " + (+find.lat).toFixed(5) + ", " + (+find.lng).toFixed(5) : "") + (find.photo ? " · cu poză" : "");
  show("#panelSend");
}
async function doSend(to){
  if (!requirePlan("send_tracks")) return;
  if (!_sendFind) return;
  try{ await api("/send", "POST", { to, note: _sendFind.note || "", lat: _sendFind.lat, lng: _sendFind.lng, image: _sendFind.photo || null });
    hide("#panelSend"); toast("Trimis către " + to + "."); _sendFind = null;
  }catch(e){ toast(e.message); }
}

let _sendTrack = null, _sendTo = null;
// tap pe un prieten -> meniu: ce vrei să-i trimiți
function openFriend(name){
  _sendTo = name; _sendTrack = null; _sendFind = null;
  if ($("#sendTitle")) $("#sendTitle").textContent = "Trimite lui " + name;
  $("#sendNote").textContent = "Ce vrei să-i trimiți?";
  $("#sendWho").innerHTML =
    `<button class="primary" style="margin-top:6px" data-act="msg">💬 Trimite mesaj</button>`
  + `<button class="primary" style="margin-top:6px" data-act="track">🧭 Traseul (toată deplasarea + obiecte)</button>`
  + `<button style="margin-top:6px" data-act="photo">📷 Un obiect / poză salvată</button>`
  + `<button style="margin-top:6px" data-act="file">📤 Trimite ca fișier (alte aplicații)</button>`
  + `<button style="margin-top:6px" data-act="archive">📂 Arhivă (ce mi-a trimis)</button>`;
  $("#sendWho").querySelector('[data-act="msg"]').onclick = () => sendMessageTo(name);
  $("#sendWho").querySelector('[data-act="archive"]').onclick = () => openArchive(name);
  $("#sendWho").querySelector('[data-act="track"]').onclick = () => sendTrackTo(name);
  $("#sendWho").querySelector('[data-act="photo"]').onclick = () => pickFindFor(name);
  $("#sendWho").querySelector('[data-act="file"]').onclick = () => { hide("#panelSend"); shareTrack(); };
  show("#panelSend");
}
function sendTrackTo(to){
  if (!App.sessions.length){ toast("Nu ai niciun traseu salvat încă."); return; }
  _sendTrack = buildGPX(); doSendTrack(to);
}
function pickFindFor(to){
  if (!App.finds.length){ toast("Nu ai obiecte salvate."); return; }
  if ($("#sendTitle")) $("#sendTitle").textContent = "Alege obiectul pentru " + to;
  $("#sendNote").textContent = "";
  $("#sendWho").innerHTML = App.finds.slice().reverse().map(f =>
    `<button style="margin-top:6px;text-align:left" data-find="${esc(f.id)}">${f.photo ? "📷 " : "🔎 "}${esc(f.note || "obiect")} · ${(+f.lat).toFixed(4)}, ${(+f.lng).toFixed(4)}</button>`
  ).join("");
  $("#sendWho").querySelectorAll("[data-find]").forEach(b => b.onclick = () => {
    const f = App.finds.find(x => String(x.id) === b.dataset.find);
    if (f){ _sendFind = f; doSend(to); }
  });
}
function offerSendAfterStop(){
  if (!Net.token || !Net.friends || !Net.friends.length) return;   // doar dacă ai prieteni în cont
  if (!App.sessions.length) return;                                 // traseul e deja salvat în Jurnal
  _sendTrack = buildGPX(); _sendFind = null;
  if ($("#sendTitle")) $("#sendTitle").textContent = "Traseu salvat ✓";
  $("#sendNote").textContent = "E salvat în Jurnal. Vrei să-l trimiți și unui prieten?";
  $("#sendWho").innerHTML = Net.friends.map(u => `<button class="primary" style="margin-top:6px" data-to="${esc(u)}">📤 Trimite lui ${esc(u)}</button>`).join("")
    + `<button style="margin-top:10px" data-to="">Nu acum</button>`;
  $("#sendWho").querySelectorAll("[data-to]").forEach(b => b.onclick = () => { if (b.dataset.to) doSendTrack(b.dataset.to); else hide("#panelSend"); });
  show("#panelSend");
}
async function doSendTrack(to){
  if (!requirePlan("send_tracks")) return;
  if (!_sendTrack) return;
  try{ await api("/sendtrack", "POST", { to, note: "traseu", gpx: _sendTrack });
    hide("#panelSend"); toast("Traseu trimis către " + to + "."); _sendTrack = null;
  }catch(e){ toast(e.message); }
}
function sendMessageTo(to){
  const txt = prompt("Scrie mesajul pentru " + to + ":");
  if (!txt || !txt.trim()) return;
  api("/send", "POST", { to: to, note: txt.trim() })
    .then(() => { hide("#panelSend"); toast("Mesaj trimis către " + to + "."); })
    .catch(e => toast(e.message));
}
// ---------- prieteni live pe hartă (doar prieteni, doar în mod detecție) ----------
function pushLoc(detecting){
  if (!Net.token || !App.pos) return;
  api("/loc", "POST", { lat: App.pos.lat, lng: App.pos.lng, detecting: detecting ? 1 : 0 }).catch(() => {});
}
async function pollFriendLocs(){
  if (!Net.token){ App.friendLocs = []; return; }
  try{ const j = await api("/friends/loc"); App.friendLocs = j.friends || []; if (App.map) App.map.render(); }catch(e){}
}

// ===== Țări + hărți pe țară (aplicație europeană) =====
const EU_COUNTRIES = [["RO","România"],["MD","R. Moldova"],["UA","Ucraina"],["BG","Bulgaria"],["HU","Ungaria"],["AT","Austria"],["SI","Slovenia"],["HR","Croația"],["IT","Italia"],["ES","Spania"],["FR","Franța"]];
const _EH = "https://services.geo-spatial.org/geoserver/eharta/gwc/service/wmts/rest/";
const _EHZ = "/raster/EPSG:900913/EPSG:900913:{z}/{y}/{x}?format=image/jpeg";
// 1-2 hărți istorice gratuite per țară (se completează pe măsură ce confirmăm surse)
const _AUSb = { name: "Austriacă 1:200k (zona graniței RO)", url: _EH + "mozaic_austrian_200k" + _EHZ, src: "eHarta · parțial" };
const _SOVb = { name: "Sovietică 1:50k (zona graniței RO)", url: _EH + "mozaic_soviet_50k" + _EHZ, src: "eHarta · parțial" };
const COUNTRY_MAPS = {
  RO: [
    { name: "Planuri Tragere 1:20k", url: _EH + "mozaic_planuri_tragere_20k" + _EHZ, src: "eHarta" },
    { name: "Austriacă 1:200k", url: _EH + "mozaic_austrian_200k" + _EHZ, src: "eHarta" },
    { name: "Sovietică 1:50k", url: _EH + "mozaic_soviet_50k" + _EHZ, src: "eHarta" },
    { name: "Karte von Siebenbürgen (Transilv.)", url: _EH + "misc_karte_von_siebenburgen" + _EHZ, src: "eHarta" }
  ],
  // țări vecine: hărțile eHarta se întind peste graniță (acoperire doar lângă granița cu România)
  BG: [ _AUSb, _SOVb ],
  HU: [ _AUSb, _SOVb ],
  MD: [ _AUSb, _SOVb ],
  RS: [ _AUSb, _SOVb ],
  UA: [ _AUSb, _SOVb ]
};
// LA LANSAREA CU PLATĂ: aici adăugăm hărțile detaliate Arcanum (cu licență plătită).
// (Nakarte sovietică 1:500k a fost scoasă: acoperea doar zone ex-URSS, nu Europa/România.)
// hărți private, vizibile DOAR pentru contul florinree (eHarta, gratuite)
const OWNER_PRESETS = [
  { name: "Sovietică 1:100k", url: _EH + "mozaic_soviet100k" + _EHZ, src: "eHarta" },
  { name: "Sovietică 1:200k", url: _EH + "mozaic_soviet_200k" + _EHZ, src: "eHarta" }
];
function userCountry(){ try{ return localStorage.getItem("rm_country") || "RO"; }catch(e){ return "RO"; } }
function fillCountrySelect(sel, val){ if (!sel) return; sel.innerHTML = EU_COUNTRIES.map(a => `<option value="${a[0]}">${a[1]}</option>`).join(""); if (val) sel.value = val; }

// ---------- pornire ----------
async function main(){
  await DB.open();
  App.sessions = (await DB.all("sessions")).filter(s => s.end);
  App.finds = await DB.all("finds");
  try{ App.start = JSON.parse(localStorage.getItem("rm_start") || "null"); }catch(e){}
  try{ App.carPos = JSON.parse(localStorage.getItem("dj_car") || "null"); }catch(e){}
  App.sessions.forEach(s => s.points.forEach(p => addToGrid(p.lat, p.lng)));
  App.map = SlippyMap.create($("#map"));
  App.map.onDraw(draw);
  App.map.on("move", () => { App.follow = false; });
  App.map.on("tap", e => { /* rezervat: adăugare manuală */ });

  $("#btnScan").onclick = toggleScan;
  $("#btnFind").onclick = openFindForm;
  $("#btnNav").onclick = () => { enableCompass(); show("#panelNav"); updateCompass(); };
  $("#btnJournal").onclick = openJournal;
  $("#btnPredict").onclick = predict;
  $("#btnLayer").onclick = () => { premRender(); renderMyMaps(); renderCountryMaps(); show("#panelLayers"); };
  // SOS
  $("#btnSos").onclick = openSos; if ($("#btnCar")) $("#btnCar").onclick = markCar;
  wireSosSlide();
  $("#sosWa").onclick = sosWhatsApp;
  $("#sosSms").onclick = sosSms;
  $("#sosCopy").onclick = sosCopy;
  // cont + prieteni + mesaje
  try{ if (!localStorage.getItem("rm_install")) localStorage.setItem("rm_install", Date.now()); }catch(e){}
  if ($("#payBasic")) $("#payBasic").textContent = PRICES.basic;
  if ($("#payFull")) $("#payFull").textContent = PRICES.full;
  document.querySelectorAll("#panelPay [data-buy]").forEach(b => b.onclick = () => buyPlan(b.dataset.buy));
  netLoad();
  $("#btnNet").onclick = () => { show("#panelNet"); netRender(); };
  $("#tabLogin").onclick = () => { $("#tabLogin").classList.add("on"); $("#tabReg").classList.remove("on"); $("#formLogin").style.display = ""; $("#formReg").style.display = "none"; };
  $("#tabReg").onclick = () => { $("#tabReg").classList.add("on"); $("#tabLogin").classList.remove("on"); $("#formReg").style.display = ""; $("#formLogin").style.display = "none"; };
  $("#btnLogin").onclick = netLogin; $("#btnReg").onclick = netRegister; $("#btnLogout").onclick = netLogout; $("#btnAddFr").onclick = addFriend;
  if (Net.token) netRender();
  setInterval(pollInbox, 60000);
  setInterval(pollFriendLocs, 30000);
  if (Net.token) pollFriendLocs();
  // deschide un fișier .gpx direct cu aplicația (dacă e instalată)
  if ("launchQueue" in window && window.launchQueue){
    try{ window.launchQueue.setConsumer(async (pr) => { if (pr && pr.files && pr.files.length){ try{ const file = await pr.files[0].getFile(); importTrackText(await file.text()); }catch(e){} } }); }catch(e){}
  }
  // bază
  const SAT_LABELS = "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}";
  document.querySelectorAll("#panelLayers [data-base]").forEach(b => b.onclick = () => {
    document.querySelectorAll("#panelLayers [data-base]").forEach(x => x.classList.remove("on")); b.classList.add("on");
    App.map.setSource(b.dataset.base);
    App.map.setLabels(b.dataset.base === "sat" ? SlippyMap.tmpl(SAT_LABELS) : null);
  });
  if ($("#btnCover")) $("#btnCover").onclick = () => { App.showCoverage = !App.showCoverage; $("#btnCover").classList.toggle("on", App.showCoverage); App.map.render(); toast(App.showCoverage ? "Acoperirea scanată: pornită" : "Acoperirea scanată: oprită"); };
  if ($("#btnOffline")) $("#btnOffline").onclick = downloadArea;
  // ---- Relief / hillshade (umbre de teren) — streaming direct din ESRI, nimic găzduit de noi ----
  const RELIEF_URL = "https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}";
  function reliefFn(){ return (x, y, z) => `https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/${z}/${y}/${x}`; }
  function setRelief(on){
    App.relief = on;
    if ($("#btnRelief")) $("#btnRelief").classList.toggle("on", on);
    if ($("#reliefBar")) $("#reliefBar").style.display = on ? "block" : "none";
    App.map.setRelief(on ? reliefFn() : null);
    try{ localStorage.setItem("rm_relief", on ? "1" : "0"); }catch(e){}
  }
  if ($("#btnRelief")) $("#btnRelief").onclick = () => { setRelief(!App.relief); toast(App.relief ? "Relief pornit — vale/deal se văd pe hartă" : "Relief oprit"); };
  if ($("#rlOp")) $("#rlOp").oninput = () => { const v = parseFloat($("#rlOp").value); App.map.setReliefOpacity(v); if ($("#rlV")) $("#rlV").textContent = Math.round(v * 100) + "%"; try{ localStorage.setItem("rm_relief_op", v); }catch(e){} };
  try{ const ro = localStorage.getItem("rm_relief_op"); if (ro){ App.map.setReliefOpacity(parseFloat(ro)); if ($("#rlOp")) $("#rlOp").value = ro; if ($("#rlV")) $("#rlV").textContent = Math.round(parseFloat(ro) * 100) + "%"; } }catch(e){}
  try{ if (localStorage.getItem("rm_relief") === "1") setRelief(true); }catch(e){}
  updateSun(); setInterval(updateSun, 60000);
  // hartă istorică (presets / custom)
  // hartă istorică — pe țări (COUNTRY_MAPS) + adresă proprie
  function applyHist(url, label){
    Prem.active = null; premRender();
    document.querySelectorAll("#histCountry .on").forEach(x => x.classList.remove("on"));
    if (!url){ const off = document.querySelector("#histCountry [data-histoff]"); if (off) off.classList.add("on"); App.map.setOverlay(null); $("#histNote").textContent = ""; overlayBarVis(false); return; }
    App.map.setOverlay(SlippyMap.tmpl(url));
    overlayBarVis(true); syncBlend();
    $("#histNote").textContent = label || "Strat aplicat.";
  }
  function renderCountryMaps(){
    const seg = $("#histCountry"); if (!seg) return;
    const c = ($("#layerCountry") && $("#layerCountry").value) || userCountry();
    seg.querySelectorAll("[data-cmap]").forEach(x => x.remove());
    const nohit = $("#histNoMaps"); if (nohit) nohit.remove();
    const maps = COUNTRY_MAPS[c] || [];
    maps.forEach((m, i) => {
      const b = document.createElement("button"); b.textContent = m.name; b.dataset.cmap = i;
      b.onclick = () => { if (!requirePlan("maps_hist")) return; $("#histUrl").value = m.url; applyHist(m.url, m.name + " · " + (m.src || "date deschise")); seg.querySelectorAll(".on").forEach(x => x.classList.remove("on")); b.classList.add("on"); };
      seg.appendChild(b);
    });
    if (!maps.length){ const d = document.createElement("div"); d.id = "histNoMaps"; d.className = "small"; d.style.marginTop = "6px"; d.textContent = "Nicio hartă istorică gratuită pentru țara asta încă. Poți folosi adresa proprie de mai jos."; seg.parentNode.insertBefore(d, seg.nextSibling); }
  }
  fillCountrySelect($("#layerCountry"), userCountry());
  fillCountrySelect($("#rgCountry"), userCountry());
  if ($("#layerCountry")) $("#layerCountry").onchange = () => { try{ localStorage.setItem("rm_country", $("#layerCountry").value); }catch(e){} renderCountryMaps(); };
  const histOff = document.querySelector("#histCountry [data-histoff]"); if (histOff) histOff.onclick = () => applyHist(null);
  renderCountryMaps();
  $("#histApply").onclick = () => { const u = $("#histUrl").value.trim(); if (/\{z\}.*\{x\}.*\{-?y\}/.test(u)) applyHist(u, "Strat propriu aplicat."); else toast("Adresa trebuie să conțină {z}/{x}/{y}."); };
  // ---- Hărțile mele (private, doar contul florinree) ----
  function ownerMapsAllowed(){ return ((Net.user || "").trim().toLowerCase() === "florinree"); }
  function myMaps(){ try{ return JSON.parse(localStorage.getItem("rm_mymaps") || "[]"); }catch(e){ return []; } }
  function saveMyMaps(a){ try{ localStorage.setItem("rm_mymaps", JSON.stringify(a)); }catch(e){} }
  function renderMyMaps(){
    const sec = $("#ownerMaps"); if (!sec) return;
    const ok = ownerMapsAllowed();
    sec.style.display = ok ? "" : "none";
    if (!ok) return;
    const list = $("#myMapList"); const arr = myMaps();
    const presetHtml = OWNER_PRESETS.map((m, i) => `<button class="mmsel mmpre" data-mp="${i}">${esc(m.name)}</button>`).join("");
    const savedHtml = arr.length
      ? arr.map((m, i) => `<button class="mmsel" data-mm="${i}">${esc(m.name)} <span class="mmx" data-del="${i}">\u2715</span></button>`).join("")
      : "<div class='small'>(nicio hartă proprie salvată)</div>";
    list.innerHTML = presetHtml + savedHtml;
    list.querySelectorAll("[data-mp]").forEach(b => b.onclick = () => { const m = OWNER_PRESETS[+b.dataset.mp]; if (m){ $("#histUrl").value = m.url; applyHist(m.url, m.name + " · privat"); } });
    list.querySelectorAll(".mmsel[data-mm]").forEach(b => b.onclick = (ev) => {
      if (ev.target && ev.target.classList.contains("mmx")){ const a = myMaps(); a.splice(+ev.target.dataset.del, 1); saveMyMaps(a); renderMyMaps(); return; }
      const m = myMaps()[+b.dataset.mm]; if (m){ $("#histUrl").value = m.url; applyHist(m.url, m.name + " · harta ta."); }
    });
  }
  if ($("#myMapAdd")) $("#myMapAdd").onclick = () => {
    const name = ($("#myMapName").value || "").trim() || "Harta mea";
    const url = ($("#myMapUrl").value || "").trim();
    if (!/\{z\}.*\{x\}.*\{-?y\}/.test(url)){ toast("Adresa trebuie să conțină {z}/{x}/{y}."); return; }
    const a = myMaps(); a.push({ name, url }); saveMyMaps(a);
    $("#myMapName").value = ""; $("#myMapUrl").value = "";
    renderMyMaps(); toast("Harta a fost salvată la contul tău.");
  };
  $("#histOp").oninput = e => setBlend(+e.target.value);
  $("#blend").oninput = e => setBlend(+e.target.value);
  $("#ovMove").onclick = () => { if (!requirePlan("overlay")) return; const on = !App.map.alignMode; App.map.setAlign(on); $("#ovMove").classList.toggle("on", on); toast(on ? "Trage cu degetul ca să muți harta veche. Apasă din nou ca să blochezi." : "Poziția hărții vechi blocată."); };
  $("#ovReset").onclick = () => { App.map.resetOverlayOffset(); toast("Poziția hărții vechi resetată."); };
  $("#offset").oninput = e => $("#offV").textContent = (+e.target.value).toFixed(1) + " m";
  $("#btnReturn").onclick = startReturn; $("#btnReturnStop").onclick = stopReturn;
  $("#navStart").onclick = markStart; $("#navHome").onclick = startHome; $("#navHomeStop").onclick = stopHome;
  $("#findGoogle").onclick = () => googleSearch($("#findNote").value);
  $("#btnCenter").onclick = () => { if (App.pos){ App.follow = true; App.map.setView(App.pos.lat, App.pos.lng); } };
  document.querySelectorAll(".panel .close").forEach(b => b.onclick = () => hide("#" + b.closest(".panel").id));
  $("#findSave").onclick = saveFind;
  $("#findPhoto").onchange = photoChosen;
  $("#impTrack").onchange = importTrack;
  if ($("#btnToCar")) $("#btnToCar").onclick = goToCar;

  startGps(); enableCompass(); premInit();
  setInterval(() => { if (App.scanning) App.map.render(); }, 1000);
  // reîmprospătează afișajul timpului rămas la premium cât e deschis panoul
  setInterval(() => { if ($("#panelLayers").classList.contains("show") && PREMIUM_API) premRender(); }, 30000);
}
main();

// pentru teste automate
window.__lic = { PAYWALL, can, currentPlan, trialLeftMs, FEATURES }; window.__app = App; window.__t = {nearScanned, exportGPX, exportCSV, toggleScan, saveFind, recordPoint, openJournal, checkProximity, predict, clusterFinds, googleSearch, buildReturnPath, crossTrack, simplify, startReturn, sosMessage, openSos, sosConfirmed, premSelect, premRender, premFmtLeft, premLeftMs, markStart, startHome, stopHome, buildHomeRoute, updateHomeGuidance, buildGPX, shareTrack, importTrack, importTrackText, openFriend, sendTrackTo, pickFindFor, doSendTrack, getSunset, coverageStats, downloadArea, updateSun, loadWeather, drawCoverage, sendMessageTo, pushLoc, pollFriendLocs, drawFriends};
window.__prem = Prem;
