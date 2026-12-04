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

// ---------- grilă / zone scanate → scanning.js ----------

// ---------- altitudine de rezervă (Open-Meteo Elevation, gratuit) ----------
let _lastElevT = 0, _lastElevVal = null;
async function fetchElevation(lat, lng){
  if (Date.now() - _lastElevT < 30000) return _lastElevVal;
  _lastElevT = Date.now();
  try{
    const r = await fetch(`https://open-meteo.com{lat}&longitude=${lng}`);
    const j = await r.json();
    if (j && Array.isArray(j.elevation) && j.elevation[0] != null){
      _lastElevVal = Math.round(j.elevation[0]);
      if (App.pos){
        App.pos.alt = _lastElevVal;
        status(`GPS ±${Math.round(App.pos.acc)} m · ⛰ ${_lastElevVal} m`);
      }
    }
  }catch(e){}
  return _lastElevVal;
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
  const alt = (g.alt != null) ? g.alt : _lastElevVal;
  App.pos = {lat, lng, acc, alt, t: g.t};
  if (g.alt == null) fetchElevation(lat, lng);
  if (App.heading == null && g.heading != null) App.heading = g.heading;
  status(`GPS ±${Math.round(acc)} m` + (alt != null ? ` · ⛰ ${alt} m` : ""));
  updateSun();
  if (App.scanning && Net.token && Date.now() - (App._lastLoc || 0) > 25000){ App._lastLoc = Date.now(); pushLoc(true); }
  if (App.goingToCar && App.carPos){ const dcar = SlippyMap.distMeters({lat, lng}, App.carPos); if (dcar < 30) App.reachedCar = true; if (App.reachedCar && dcar > 150){ App.carPos = null; App.goingToCar = false; App.reachedCar = false; try{ localStorage.removeItem("dj_car"); }catch(e){} if (App.map) App.map.render(); toast("🚗 Ai plecat din zonă — am ascuns mașina."); } }
  if (App.firstFix !== true){ App.firstFix = true; App.map.setView(lat, lng, 18); }
  if (App.follow) App.map.setView(lat, lng);
  if (App.scanning){
    recordPoint(lat, lng, acc);
    checkProximity(lat, lng);
  }
  if (App.returning) updateReturnGuidance(lat, lng);
  if (App.returningHome) updateHomeGuidance(lat, lng);
  if ($("#sosActions") && $("#sosActions").style.display !== "none" && $("#panelSos").classList.contains("show")) fillSosCoords();
  App.map.render(); updateCompass();
}

// (recordPoint + checkProximity → scanning.js)

// ---------- licențiere / paywall ----------
// Mutat în modulul license.js (PAYWALL, PRICES, can(), requirePlan(), buyPlan()…).
// Numele rămân globale, deci apelurile din app.js merg neschimbate.

// ---------- scanare → scanning.js (toggleScan, setScanUI, wake lock) ----------

// ---------- găsiri ----------
// Mutat în modulul finds.js (openFindForm, saveFind, photoChosen, googleSearch).

// ---------- busolă + navigare → navigation.js ----------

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
// găsiri filtrate după tip (Monedă/Inel/...); fără filtru = toate
function filteredFinds(){ return App.filterKind ? App.finds.filter(f => f.kind === App.filterKind) : App.finds; }
function predict(){
  if (!requirePlan("predict")) return;
  App.showHeat = !App.showHeat;
  $("#btnPredict").classList.toggle("on", App.showHeat);
  if (!App.showHeat){ App.predict = null; App.map.render(); return; }
  const base = filteredFinds();
  if (base.length < 1){ toast(App.filterKind ? ("Nicio găsire de tip \""+App.filterKind+"\".") : "Nicio găsire încă. Marchează ce găsești, apoi apasă Predicție."); App.showHeat = false; $("#btnPredict").classList.remove("on"); return; }
  const clusters = clusterFinds(base, 40).sort((a, b) => b.items.length - a.items.length);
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

// ---------- întoarcere / acasă → navigation.js ----------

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

