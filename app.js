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
  // foaia scanată activă (1864 / plan 1:100k) — imagine same-origin, se cachează real (nu opaque)
  if (App.map.imgOverlay && App.curSheet && App.curSheet.src){
    try{ await fetch(App.curSheet.src, {cache:"force-cache"}); }catch(e){}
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
    filteredFinds().forEach(f => {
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
  // traseul ieșirii DESCHISE din Jurnal (altfel harta rămâne curată)
  g.lineCap = "round"; g.lineJoin = "round";
  const _openS = App.openSessionId ? App.sessions.find(x => x.id === App.openSessionId) : null;
  if (_openS){ drawTrack(g, _openS.points, "rgba(90,170,240,.45)", 11); drawTrack(g, _openS.points, "rgba(90,170,240,.95)", 4); }
  // traseul sesiunii curente (în timpul scanării)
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
  // opriri (prospecție / pauză) — doar din ieșirea deschisă + scanarea curentă
  App._stopHit = [];
  const allStops = [];
  if (_openS && _openS.stops) _openS.stops.forEach(st => allStops.push(st));
  if (App.session && App.session !== _openS && App.session.stops) App.session.stops.forEach(st => allStops.push(st));
  allStops.forEach(st => {
    const p = m.latLngToScreen(st.lat, st.lng); if (p.x < -20 || p.x > w + 20 || p.y < -20 || p.y > h + 20) return;
    const pause = st.kind === "pauza";
    g.save();
    g.fillStyle = pause ? "rgba(255,90,90,.92)" : "rgba(255,170,40,.92)";
    g.strokeStyle = "#fff"; g.lineWidth = 2;
    g.beginPath(); g.arc(p.x, p.y, 10, 0, 7); g.fill(); g.stroke();
    g.fillStyle = "#fff"; g.font = "11px system-ui"; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(pause ? "⏸" : "⏱", p.x, p.y + 0.5);
    g.restore();
    App._stopHit.push({ x: p.x, y: p.y, r: 14, st });
  });
  // găsiri (apasă → poză + detalii) — doar din ieșirea deschisă + scanarea curentă
  App._findHit = [];
  const _actIds = new Set();
  if (_openS) _actIds.add(_openS.id);
  if (App.session) _actIds.add(App.session.id);
  const _visFinds = App.finds.filter(f => _actIds.has(f.sessionId) && (!App.filterKind || f.kind === App.filterKind));
  _visFinds.forEach(f => {
    const p = m.latLngToScreen(f.lat, f.lng); if (p.x < -20 || p.x > w + 20 || p.y < -20 || p.y > h + 20) return;
    g.fillStyle = "#ffcf33"; g.strokeStyle = "#5a4a00"; g.lineWidth = 2;
    g.beginPath(); g.arc(p.x, p.y - 10, 7, 0, 7); g.fill(); g.stroke();
    g.beginPath(); g.moveTo(p.x - 6, p.y - 6); g.lineTo(p.x, p.y + 4); g.lineTo(p.x + 6, p.y - 6); g.closePath(); g.fill(); g.stroke();
    if (f.photo){ g.fillStyle = "#1a1a1a"; g.font = "9px system-ui"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText("📷", p.x, p.y - 10); }
    App._findHit.push({ x: p.x, y: p.y - 8, r: 14, f });
  });
  // ținta de navigare
  if (App.navTarget){ const p = m.latLngToScreen(App.navTarget.lat, App.navTarget.lng); g.strokeStyle = "#ff4d6d"; g.lineWidth = 3; g.beginPath(); g.arc(p.x, p.y - 10, 12, 0, 7); g.stroke(); }
  drawFriends(g);
  drawResearch(g);
  drawRuler(g);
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

// sursa pentru <img>: poză Blob → URL temporar (cache per găsire), dataURL vechi → ca atare
function photoSrc(f){
  const p = f && f.photo; if (!p) return "";
  if (typeof p === "string") return p;                 // dataURL (vechi / primit)
  App._objUrls = App._objUrls || {};
  const key = String(f.id != null ? f.id : (p.size + "_" + (p.type || "")));
  if (!App._objUrls[key]){ try{ App._objUrls[key] = URL.createObjectURL(p); }catch(e){ return ""; } }
  return App._objUrls[key];
}
// chip-uri pentru câmpurile de detectorist (tip / adâncime / VDI)
function findChips(f){
  const a = [];
  if (f.kind) a.push("🏷 " + esc(f.kind));
  if (f.depth) a.push("↧ " + esc(f.depth));
  if (f.vdi != null && f.vdi !== "") a.push("VDI " + esc(String(f.vdi)));
  return a.map(c => "<span>" + c + "</span>").join("");
}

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
  [...filteredFinds()].sort((a, b) => b.t - a.t).forEach(f => {
    const el = document.createElement("div"); el.className = "findItem";
    el.innerHTML = `${f.photo ? `<img class="zoomable" src="${photoSrc(f)}">` : `<div class="noimg">🔎</div>`}
      <div class="fi"><b>${esc(f.note || (f.kind || "Găsire"))}</b>
      <div class="small">${new Date(f.t).toLocaleString()} · ${f.lat.toFixed(5)}, ${f.lng.toFixed(5)}</div>
      ${findChips(f) ? `<div class="findchips sm">${findChips(f)}</div>` : ""}</div>
      <div class="fa"><button class="snd" title="Trimite unui prieten">📤</button><button class="gg" title="Caută pe Google">🔍</button><button class="goto">🧭</button><button class="del">✕</button></div>`;
    el.querySelector(".gg").onclick = () => googleSearch(f.note);
    el.querySelector(".snd").onclick = () => openSend(f);
    el.querySelector(".goto").onclick = () => { navigateTo({lat: f.lat, lng: f.lng, name: f.note || "găsire"}); hide("#panelJournal"); App.map.setView(f.lat, f.lng); };
    el.querySelector(".del").onclick = async () => { if (confirm("Ștergi găsirea?")){ await DB.del("finds", f.id); App.finds = App.finds.filter(x => x.id !== f.id); openJournal(); App.map.render(); } };
    list.appendChild(el);
  });
  renderSessList();
  show("#panelJournal");
}
function renderSessList(){
  const ls = $("#sessList"); if (!ls) return;
  const sess = [...App.sessions].sort((a, b) => (b.start || 0) - (a.start || 0));
  if (!sess.length){ ls.innerHTML = "<div class='small' style='opacity:.7;margin:4px 2px'>(nicio ieșire încă — pornește o scanare)</div>"; return; }
  ls.innerHTML = sess.map(s => {
    const nf = App.finds.filter(f => f.sessionId === s.id).length;
    const ns = (s.stops || []).length;
    const d1 = s.start ? new Date(s.start) : null;
    const dur = (s.end && s.start) ? fmtDur(s.end - s.start) : "";
    const when = d1 ? d1.toLocaleDateString("ro-RO", {day:"numeric",month:"short"}) + ", " + d1.toLocaleTimeString("ro-RO", {hour:"2-digit",minute:"2-digit"}) : "ieșire";
    const endt = s.end ? " → " + new Date(s.end).toLocaleTimeString("ro-RO", {hour:"2-digit",minute:"2-digit"}) : "";
    const open = App.openSessionId === s.id;
    return `<div class="sessItem${open ? " open" : ""}" data-sid="${esc(s.id)}">
      <div class="si"><b>${esc(when)}${esc(endt)}</b>${s.imported ? ' <span class="tag">primit</span>' : ''}
      <div class="small">${fmtLen(s.distance || 0)}${dur ? " · " + dur : ""} · ${nf} găsiri · ${ns} opriri</div></div>
      <div class="sa"><button class="sopen">${open ? "✓ pe hartă" : "🗺 Deschide"}</button><button class="sdel" title="Șterge ieșirea">✕</button></div>
    </div>`;
  }).join("");
  ls.querySelectorAll("[data-sid]").forEach(row => {
    const sid = row.dataset.sid;
    row.querySelector(".sopen").onclick = () => openSessionOnMap(sid);
    row.querySelector(".sdel").onclick = () => deleteSession(sid);
  });
}
function openSessionOnMap(sid){
  const s = App.sessions.find(x => x.id === sid); if (!s) return;
  App.openSessionId = sid; App.follow = false;
  hide("#panelJournal");
  updateTrackBar();
  // centrează pe traseu (sau pe prima găsire / oprire)
  let c = null;
  if (s.points && s.points.length) c = s.points[Math.floor(s.points.length / 2)];
  else { const f = App.finds.find(x => x.sessionId === sid); if (f) c = f; else if ((s.stops || [])[0]) c = s.stops[0]; }
  if (c) App.map.setView(c.lat, c.lng, Math.max(App.map.z, 16));
  App.map.render();
  toast("Ieșire deschisă pe hartă. Apasă pe obiecte pentru poză și detalii.");
}
function closeTrackView(){ App.openSessionId = null; updateTrackBar(); App.map.render(); }
function updateTrackBar(){
  const bar = $("#trackBar"); if (!bar) return;
  const s = App.openSessionId ? App.sessions.find(x => x.id === App.openSessionId) : null;
  if (!s){ bar.style.display = "none"; return; }
  const when = s.start ? new Date(s.start).toLocaleDateString("ro-RO", {day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"}) : "ieșire";
  const t = $("#trackBarText"); if (t) t.textContent = "👁 Ieșirea din " + when;
  bar.style.display = "flex";
}
async function deleteSession(sid){
  const s = App.sessions.find(x => x.id === sid); if (!s) return;
  if (!confirm("Ștergi această ieșire și găsirile ei?")) return;
  const kids = App.finds.filter(f => f.sessionId === sid);
  for (const f of kids){ try{ await DB.del("finds", f.id); }catch(e){} }
  App.finds = App.finds.filter(f => f.sessionId !== sid);
  try{ await DB.del("sessions", sid); }catch(e){}
  App.sessions = App.sessions.filter(x => x.id !== sid);
  if (App.openSessionId === sid) closeTrackView();
  openJournal();
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c]));

function collectStops(){ const a = []; App.sessions.forEach(s => (s.stops || []).forEach(x => a.push(x))); if (App.session && App.session.stops) App.session.stops.forEach(x => a.push(x)); return a; }
function buildGPX(){ return Geo.buildGPX(App.finds, App.sessions, collectStops()); }
function exportGPX(){ download("remaps.gpx", buildGPX(), "application/gpx+xml"); }
// micșorează o poză (Blob SAU dataURL) → dataURL, pentru trimitere/GPX (base64 necesar în GPX)
function smallPhoto(src, maxPx, q){
  return new Promise(res => {
    if (!src){ res(null); return; }
    const img = new Image();
    let objUrl = null;
    const fallback = (typeof src === "string") ? src : null;
    const done = out => { if (objUrl){ try{ URL.revokeObjectURL(objUrl); }catch(_){} } res(out); };
    img.onload = () => {
      try{
        const sc = Math.min(1, (maxPx || 720) / Math.max(img.width, img.height));
        const c = document.createElement("canvas"); c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        done(c.toDataURL("image/jpeg", q || 0.6));
      }catch(e){ done(fallback); }
    };
    img.onerror = () => done(fallback);
    if (typeof src === "string"){ img.src = src; }
    else { try{ objUrl = URL.createObjectURL(src); img.src = objUrl; }catch(e){ done(null); } }
  });
}
// GPX pentru TRIMITERE: pozele incluse, dar micșorate (ca prietenul să le vadă).
// Adaptează mărimea după câte poze sunt și, dacă tot depășește 2MB, renunță la poze.
async function buildGPXForSend(){
  const stops = collectStops();
  const nPhoto = App.finds.filter(f => f.photo).length;
  const maxPx = nPhoto > 12 ? 480 : (nPhoto > 6 ? 600 : 720);
  const q = nPhoto > 12 ? 0.5 : 0.6;
  const finds = [];
  for (const f of App.finds){
    finds.push({ lat: f.lat, lng: f.lng, note: f.note, t: f.t,
      photo: f.photo ? await smallPhoto(f.photo, maxPx, q) : null,
      detail: f.detail || "" });
  }
  let gpx = Geo.buildGPX(finds, App.sessions, stops);
  if (gpx.length > 1900000){ // prea mare: trimite fără poze
    const noPhoto = finds.map(f => ({ ...f, photo: null }));
    gpx = Geo.buildGPX(noPhoto, App.sessions, stops);
    toast("Pozele sunt prea multe/mari — trimit traseul fără poze.");
  }
  return gpx;
}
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
    const stops = parsed.stops || [];
    const wpts = parsed.waypoints.map(w => ({id: uid(), lat: w.lat, lng: w.lng, t: Date.now(), note: (w.name || "primit") + " (primit)", photo: w.photo || null, detail: w.detail || "", imported: true}));
    if (!pts.length && !wpts.length && !stops.length){ toast("Fișierul nu conține traseu."); return; }
    let dist = Geo.pathLength(pts);
    // o ieșire primită: traseu + găsiri + opriri, toate legate de aceeași sesiune
    const sid = uid();
    const sess = { id: sid, start: pts.length ? pts[0].t : Date.now(), end: pts.length ? pts[pts.length - 1].t : Date.now(), points: pts, distance: dist, imported: true, stops };
    await DB.put("sessions", sess); App.sessions.push(sess);
    pts.forEach(pp => addToGrid(pp.lat, pp.lng));
    for (const w of wpts){ w.sessionId = sid; await DB.put("finds", w); App.finds.push(w); }
    App.openSessionId = sid; updateTrackBar();   // deschide ieșirea primită pe hartă
    App.follow = false;
    if (pts.length) App.map.setView(pts[Math.floor(pts.length / 2)].lat, pts[Math.floor(pts.length / 2)].lng, 16);
    else if (wpts.length) App.map.setView(wpts[0].lat, wpts[0].lng, 16);
    App.map.render();
    hide("#panelJournal");
    toast("Ieșire importată: " + fmtLen(dist) + (wpts.length ? ", " + wpts.length + " obiecte" : "") + (stops.length ? ", " + stops.length + " opriri" : ""));
  }catch(err){ toast("Nu pot citi fișierul (format necunoscut)."); }
}
function exportCSV(){
  const q = s => '"' + String(s == null ? "" : s).replace(/"/g, '""') + '"';
  let c = "data,lat,lng,precizie_m,tip,adancime,vdi,nota\n";
  App.finds.forEach(f => { c += `${new Date(f.t).toISOString()},${f.lat},${f.lng},${Math.round(f.acc || 0)},${q(f.kind)},${q(f.depth)},${q(f.vdi)},${q(f.note)}\n`; });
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
  document.body.classList.toggle("ovon", !!on); // coboară butoanele din stânga cât e bara deschisă
  if(!on){ if(App.map) App.map.setAlign(false); const mv=document.getElementById("ovMove"); if(mv) mv.classList.remove("on"); }
}
// poziția + mărimea unei foi-imagine, salvate per foaie (rămân la reîncărcare)
function sheetCfgKey(s){ return "rm_sheet_" + (s && s.name ? s.name : "") + "_v" + ((s && s.ver) || 1); }
function saveSheetCfg(){ try{ const s=App.curSheet; if(!s||!App.map) return; localStorage.setItem(sheetCfgKey(s), JSON.stringify({scale:App.map.imgScale, rot:App.map.imgRot, e:App.map.overlayOff.e, so:App.map.overlayOff.s})); }catch(e){} }
function loadSheetCfg(s){ try{ return JSON.parse(localStorage.getItem(sheetCfgKey(s)) || "null"); }catch(e){ return null; } }
function updateScaleReadout(){ const el=document.getElementById("ovScaleV"); if(el) el.textContent = Math.round(((App.map&&App.map.imgScale)||1)*100) + "%"; }

// ---------- Aliniere din 2 puncte (scară + rotație + poziție dintr-un singur pas) ----------
const Align2 = { on:false, step:0, pts:[] };
function geoToLocalM(lat, lng, lat0, lng0){ const mlng = 111320*Math.cos(lat0*Math.PI/180); return { x:(lng-lng0)*mlng, y:(lat-lat0)*110574 }; }
function showAlignBanner(t){ const b=document.getElementById("alignBanner"); if(!b) return; const tx=document.getElementById("alignText"); if(tx) tx.textContent=t; b.style.display="flex"; }
function hideAlignBanner(){ const b=document.getElementById("alignBanner"); if(b) b.style.display="none"; }
function align2Cancel(){ Align2.on=false; Align2.step=0; Align2.pts=[]; hideAlignBanner(); }
function align2Start(){
  if (!App.map.imgOverlay){ toast("Alege întâi o hartă veche (ex. Potlogi 1864)."); return; }
  if (App.map.alignMode){ App.map.setAlign(false); const mv=document.getElementById("ovMove"); if(mv) mv.classList.remove("on"); }
  Align2.on=true; Align2.step=1; Align2.pts=[]; align2Prompt();
}
function align2Prompt(){
  const m = {1:"Pas 1/4: atinge un reper pe harta VECHE (sat, răscruce).",
             2:"Pas 2/4: atinge ACELAȘI loc în realitate (poți muta harta întâi).",
             3:"Pas 3/4: al DOILEA reper pe harta veche.",
             4:"Pas 4/4: același al doilea reper în realitate."};
  showAlignBanner(m[Align2.step]||"");
}
function align2Tap(latlng){
  if (!Align2.on || !latlng) return;
  Align2.pts.push({lat:latlng.lat, lng:latlng.lng});
  if (Align2.pts.length < 4){ Align2.step = Align2.pts.length+1; align2Prompt(); return; }
  align2Apply();
}
function align2Apply(){
  const o=App.map.imgOverlay; if(!o){ align2Cancel(); return; }
  const G1o=Align2.pts[0], G1t=Align2.pts[1], G2o=Align2.pts[2], G2t=Align2.pts[3];
  const lat0=(o.n+o.s)/2, lng0=(o.e+o.w)/2;
  const a=geoToLocalM(G1o.lat,G1o.lng,lat0,lng0), b=geoToLocalM(G2o.lat,G2o.lng,lat0,lng0);
  const A=geoToLocalM(G1t.lat,G1t.lng,lat0,lng0), Bt=geoToLocalM(G2t.lat,G2t.lng,lat0,lng0);
  const dox=b.x-a.x, doy=b.y-a.y, dtx=Bt.x-A.x, dty=Bt.y-A.y;
  const lenO=Math.hypot(dox,doy);
  if (lenO < 1){ toast("Reperele de pe harta veche sunt prea apropiate — reîncearcă."); align2Cancel(); return; }
  const r=Math.hypot(dtx,dty)/lenO, phi=Math.atan2(dty,dtx)-Math.atan2(doy,dox);
  const s0=App.map.imgScale||1, th0=App.map.imgRot||0, off0=App.map.overlayOff;
  const d0x=off0.e, d0y=-off0.s, vx=a.x-d0x, vy=a.y-d0y;
  const rx=r*(Math.cos(phi)*vx-Math.sin(phi)*vy), ry=r*(Math.sin(phi)*vx+Math.cos(phi)*vy);
  const g1x=rx+d0x, g1y=ry+d0y, ddx=A.x-g1x, ddy=A.y-g1y;
  App.map.imgScale = s0*r;
  App.map.imgRot = th0 - phi*180/Math.PI;
  App.map.overlayOff = { e: d0x+ddx, s: -(d0y+ddy) };
  App.map.render(); updateScaleReadout(); saveSheetCfg();
  align2Cancel();
  toast("Aliniat din 2 puncte. Reglaj fin din ⊖⊕ / ↺↻ / Mută dacă mai e nevoie.");
}

// ---------- Cercetare istorică cu AI (surse deschise + Workers AI) ----------
function resColor(score){ return score >= 70 ? "#2ee07f" : score >= 45 ? "#ffd23c" : "#ff784e"; }
async function runResearch(){
  if (!Net.token){ toast("Intră în cont întâi (👥)."); show("#panelNet"); netRender(); return; }
  const desc = ($("#resDesc").value || "").trim();
  const m = App.map;
  const c1 = m.screenToLatLng(0, 0), c2 = m.screenToLatLng(m.w, m.h);
  const bbox = { n: Math.max(c1.lat, c2.lat), s: Math.min(c1.lat, c2.lat), w: Math.min(c1.lng, c2.lng), e: Math.max(c1.lng, c2.lng) };
  const st = $("#resStatus"); const btn = $("#btnResRun");
  st.textContent = "Caut situri și evaluez cu AI… (10–25s)"; $("#resList").innerHTML = "";
  if (btn) btn.disabled = true;
  try{
    const r = await api("/research", "POST", { description: desc, bbox });
    App.research = (r.results || []).map((x, i) => Object.assign({}, x, { idx: i }));
    renderResearchList(r);
    App.map.render();
    if ($("#resRelief") && $("#resRelief").checked && !App.relief && $("#btnRelief")) $("#btnRelief").click();
    st.textContent = App.research.length
      ? (App.research.length + " rezultate (după relevanță)" + (r.hasAI === false ? " — AI indisponibil, scor neutru" : ""))
      : (r.note || "Niciun rezultat în zona asta. Încearcă altă zonă.");
  }catch(e){ st.textContent = "Eroare: " + (e.message || "încearcă din nou."); }
  if (btn) btn.disabled = false;
}
function renderResearchList(r){
  const ls = $("#resList"); if (!ls) return;
  if (!App.research || !App.research.length){ ls.innerHTML = ""; return; }
  ls.innerHTML = App.research.map(x => `<div class="resitem">
    <div class="resh"><span class="resdot" style="background:${resColor(x.score)}"></span><b>${esc(x.name)}</b><span class="ressc">${x.score}</span></div>
    <div class="small">${esc(x.type || "")} · ${esc(x.src || "")}</div>
    ${x.context ? `<div class="small resctx">${esc(x.context)}</div>` : ""}
    <button class="ghost resgo" data-go="${x.idx}">📍 Du-mă acolo</button>
  </div>`).join("");
  ls.querySelectorAll("[data-go]").forEach(b => b.onclick = () => { const x = App.research[+b.dataset.go]; if (x){ hide("#panelResearch"); App.follow = false; App.map.setView(x.lat, x.lng, Math.max(App.map.z, 15)); showResPopup(x); } });
}
function showResPopup(x){
  const pop = $("#resPopup"), body = $("#resPopBody"); if (!pop || !body) return;
  body.innerHTML = `<div class="resh"><span class="resdot" style="background:${resColor(x.score)}"></span><b>${esc(x.name)}</b> <span class="ressc">${x.score}</span></div>
    <div class="small">${esc(x.type || "")} · ${esc(x.src || "")} · ${x.lat.toFixed(5)}, ${x.lng.toFixed(5)}</div>
    ${x.context ? `<div class="small" style="margin-top:4px">${esc(x.context)}</div>` : ""}
    <div style="margin-top:6px"><a class="lnk" target="_blank" rel="noopener" href="https://www.google.com/search?q=${encodeURIComponent(x.name + " istorie")}">Caută pe Google</a></div>`;
  pop.style.display = "block";
}
function hideResPopup(){ const p = $("#resPopup"); if (p) p.style.display = "none"; }
function showFindPopup(f){
  const pop = $("#resPopup"), body = $("#resPopBody"); if (!pop || !body || !f) return;
  const when = f.t ? new Date(f.t).toLocaleString() : "";
  const note = (f.note || "obiect").replace(/\s*\(primit\)\s*$/, "");
  const chips = findChips(f);
  body.innerHTML = `<div class="resh"><b>${esc(note)}</b></div>
    <div class="small">${when ? when + " · " : ""}${(+f.lat).toFixed(5)}, ${(+f.lng).toFixed(5)}${f.imported ? " · primit" : ""}</div>
    ${chips ? `<div class="findchips">${chips}</div>` : ""}
    ${f.detail ? `<div class="small" style="margin-top:4px">${esc(f.detail)}</div>` : ""}
    ${f.photo
      ? `<img class="zoomable" src="${photoSrc(f)}" style="margin-top:8px;max-width:100%;max-height:46vh;border-radius:6px;display:block">
         <div class="small" style="margin-top:4px;opacity:.7">apasă pe poză pentru mărire</div>`
      : `<div class="small" style="margin-top:8px;opacity:.7">(fără poză)</div>`}`;
  pop.style.display = "block";
}
function showStopPopup(st){
  const pop = $("#resPopup"), body = $("#resPopBody"); if (!pop || !body || !st) return;
  const pause = st.kind === "pauza";
  const secs = Math.round((st.dur || 0) / 1000);
  const dur = secs < 90 ? secs + " secunde" : Math.round(secs / 60) + " minute";
  body.innerHTML = `<div class="resh"><b>${pause ? "⏸ Pauză" : "⏱ Prospecție"}</b></div>
    <div class="small">Ai stat aici ~${dur}.</div>
    <div class="small" style="margin-top:4px">${pause ? "Pauză (peste 5 min pe loc)." : "Zonă căutată atent (peste 30 sec pe loc)."}</div>
    <div class="small" style="margin-top:4px">${(+st.lat).toFixed(5)}, ${(+st.lng).toFixed(5)}</div>`;
  pop.style.display = "block";
}
function drawResearch(g){
  const m = App.map, w = m.w, h = m.h; App._resHit = [];
  if (!App.research || !App.research.length) return;
  App.research.forEach(x => {
    const p = m.latLngToScreen(x.lat, x.lng); if (p.x < -30 || p.x > w + 30 || p.y < -30 || p.y > h + 30) return;
    const col = resColor(x.score);
    g.save();
    g.fillStyle = col; g.strokeStyle = "#111"; g.lineWidth = 2;
    g.beginPath(); g.arc(p.x, p.y - 14, 10, 0, 7); g.fill(); g.stroke();
    g.beginPath(); g.moveTo(p.x - 7, p.y - 9); g.lineTo(p.x, p.y + 3); g.lineTo(p.x + 7, p.y - 9); g.closePath(); g.fill(); g.stroke();
    g.fillStyle = "#111"; g.font = "bold 10px system-ui"; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(String(x.score), p.x, p.y - 14);
    g.restore();
    App._resHit.push({ x: p.x, y: p.y - 14, r: 16, idx: x.idx });
  });
}

// ---------- riglă: măsură distanță / suprafață pe hartă (inclusiv pe harta veche) ----------
function rulerToggle(){
  App.ruler = !App.ruler;
  if ($("#btnRuler")) $("#btnRuler").classList.toggle("on", App.ruler);
  if (App.ruler){ App.rulerPts = App.rulerPts || []; hide("#panelLayers"); App.follow = false; updateRulerBar(); toast("Riglă: atinge puncte pe hartă. 2 = distanță, 3+ = suprafață."); }
  else if ($("#rulerBar")) $("#rulerBar").style.display = "none";
  App.map.render();
}
function rulerStop(){ App.ruler = false; App.rulerPts = []; if ($("#btnRuler")) $("#btnRuler").classList.remove("on"); if ($("#rulerBar")) $("#rulerBar").style.display = "none"; App.map.render(); }
function rulerUndoPt(){ if (App.rulerPts && App.rulerPts.length){ App.rulerPts.pop(); updateRulerBar(); App.map.render(); } }
function rulerDist(){ let d = 0; const p = App.rulerPts || []; for (let i = 1; i < p.length; i++) d += SlippyMap.distMeters(p[i-1], p[i]); return d; }
function rulerArea(){ const p = App.rulerPts || []; if (p.length < 3) return 0; const kx = 111320 * Math.cos(p[0].lat*Math.PI/180), ky = 110540; const xy = p.map(q => ({x:(q.lng-p[0].lng)*kx, y:(q.lat-p[0].lat)*ky})); let a = 0; for (let i = 0; i < xy.length; i++){ const j = (i+1)%xy.length; a += xy[i].x*xy[j].y - xy[j].x*xy[i].y; } return Math.abs(a/2); }
function updateRulerBar(){
  const bar = $("#rulerBar"); if (!bar) return;
  if (!App.ruler){ bar.style.display = "none"; return; }
  const n = (App.rulerPts || []).length; let t;
  if (n < 1) t = "📏 Atinge primul punct pe hartă";
  else if (n === 1) t = "📏 1 punct — atinge următorul";
  else { t = "📏 " + fmtLen(rulerDist()); if (n >= 3) t += " · ▱ " + fmtArea(rulerArea()); }
  if ($("#rulerText")) $("#rulerText").textContent = t;
  bar.style.display = "flex";
}
function drawRuler(g){
  const pts = App.rulerPts || []; if (!App.ruler || !pts.length) return; const m = App.map;
  const sp = pts.map(q => m.latLngToScreen(q.lat, q.lng));
  if (pts.length >= 3){ g.save(); g.fillStyle = "rgba(255,210,60,.15)"; g.beginPath(); sp.forEach((s,i)=> i?g.lineTo(s.x,s.y):g.moveTo(s.x,s.y)); g.closePath(); g.fill(); g.restore(); }
  g.save(); g.strokeStyle = "#ffcf33"; g.lineWidth = 3; g.setLineDash([]); g.beginPath(); sp.forEach((s,i)=> i?g.lineTo(s.x,s.y):g.moveTo(s.x,s.y)); g.stroke();
  g.font = "bold 12px system-ui"; g.textAlign = "center"; g.textBaseline = "middle";
  for (let i = 1; i < pts.length; i++){ const d = SlippyMap.distMeters(pts[i-1], pts[i]); const mx = (sp[i-1].x+sp[i].x)/2, my = (sp[i-1].y+sp[i].y)/2; const lbl = fmtLen(d); const tw = g.measureText(lbl).width + 8; g.fillStyle = "rgba(0,0,0,.65)"; g.fillRect(mx-tw/2, my-9, tw, 18); g.fillStyle = "#ffd23c"; g.fillText(lbl, mx, my); }
  sp.forEach((s,i)=>{ g.fillStyle = i===0 ? "#2ee07f" : "#ffcf33"; g.strokeStyle = "#111"; g.lineWidth = 2; g.beginPath(); g.arc(s.x, s.y, 6, 0, 7); g.fill(); g.stroke(); });
  g.restore();
}

// ---------- Versiune + istoric modificări ----------
const APP_VER = "1.0";
const CHANGELOG = [
  { v: "1.0", date: "2026-12-04", notes: [
    "Lansare inițială Remaps.",
    "Hărți istorice Charta României Meridionale 1864 (Potlogi + zona Munteniei/Olteniei), cu scară precisă citită de pe riglă.",
    "Reglaj per foaie: mărime (⊖⊕), rotație (↺↻), mutare (Mută) și aliniere automată din 2 puncte — totul se salvează.",
    "Buton „Harta 1864 — toată zona”: toate foile odată, cu încărcare doar a zonei vizibile.",
    "Strat situri arheologice CIMEC/RAN (Patrimoniul Cultural Național) — ca să le vezi și să le eviți.",
    "Cercetare istorică cu AI: situri reale (Wikidata) evaluate și sortate după relevanță, cu context.",
    "Relief (umbre de teren ESRI), hărți eHarta, hartă/satelit/teren.",
    "Urmărire traseu, zone deja scanate, găsiri cu poză, busolă + revenire la mașină, jurnal + statistici.",
    "Cont + prieteni: trimis obiecte și trasee, locație live, SOS.",
    "Backup/restaurare pe alt telefon + secțiunea Despre."
  ] }
];
function renderChangelog(){
  const el = document.getElementById("changelog"); if (!el) return;
  el.innerHTML = CHANGELOG.map(c => `<div class="clog"><b>Versiunea ${esc(c.v)}</b> <span class="small">· ${esc(c.date)}</span><ul class="cloglist">${c.notes.map(n => `<li>${esc(n)}</li>`).join("")}</ul></div>`).join("");
}
// dataURL (Base64) ↔ bytes, pentru a scrie pozele binar în arhiva de backup
function _dataURLtoU8(d){ try{ const i=d.indexOf(","); const b=atob(d.slice(i+1)); const u=new Uint8Array(b.length); for(let j=0;j<b.length;j++)u[j]=b.charCodeAt(j); return u; }catch(e){ return null; } }
function _u8toDataURL(u8, mime){ try{ let s=""; const C=0x8000; for(let j=0;j<u8.length;j+=C){ s+=String.fromCharCode.apply(null, u8.subarray(j,j+C)); } return "data:"+(mime||"image/jpeg")+";base64,"+btoa(s); }catch(e){ return null; } }
async function backupExport(){
  try{
    const data = { app:"remaps", ver:APP_VER, exported:Date.now(), local:{}, db:{} };
    for (let i=0;i<localStorage.length;i++){ const k=localStorage.key(i); if (/^(dj_|rm_|prem$)/.test(k)) data.local[k]=localStorage.getItem(k); }
    data.db.sessions = await DB.all("sessions");
    const finds = await DB.all("finds");
    // Backup ca ARHIVĂ .zip: pozele merg ca fișiere binare separate (photos/<id>.jpg),
    // nu Base64 într-un JSON uriaș → evită blocarea/OOM pe telefon la multe găsiri.
    const files = {};
    const findsMeta = [];
    for (const f of finds){
      const o = Object.assign({}, f);
      let u8 = null;
      if (o.photo instanceof Blob){ try{ u8 = new Uint8Array(await o.photo.arrayBuffer()); }catch(_){} }
      else if (typeof o.photo === "string" && /^data:/.test(o.photo)){ u8 = _dataURLtoU8(o.photo); }
      if (u8){ const fn = "photos/" + encodeURIComponent(String(o.id)) + ".jpg"; files[fn] = u8; o.photo = fn; o._photoFile = 1; }
      else if (o.photo instanceof Blob){ o.photo = null; } // Blob necitibil: nu-l serializăm
      findsMeta.push(o);
    }
    data.db.finds = findsMeta;
    files["data.json"] = fflate.strToU8(JSON.stringify(data));
    const zipped = fflate.zipSync(files, { level: 0 }); // JPEG deja comprimat → level 0 (rapid, puțină memorie)
    const blob = new Blob([zipped], {type:"application/zip"});
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
    a.download = "remaps-backup-" + new Date().toISOString().slice(0,10) + ".zip";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(a.href), 5000);
    const n = finds.length, t = (data.db.sessions||[]).length;
    if ($("#backupNote")) $("#backupNote").textContent = "Backup salvat: " + n + " găsiri, " + t + " trasee (arhivă .zip). Păstrează fișierul; conține și datele de cont.";
    toast("Backup salvat în fișier (.zip).");
  }catch(e){ toast("Nu am putut face backup."); }
}
function backupImportPick(){ const f=$("#backupFile"); if (f){ f.value=""; f.click(); } }
async function backupImportFile(e){
  const file = e.target.files && e.target.files[0]; if (!file) return;
  try{
    const buf = new Uint8Array(await file.arrayBuffer());
    let data = null, photoFiles = null;
    if (buf[0] === 0x50 && buf[1] === 0x4B){               // "PK" → arhivă .zip
      const un = fflate.unzipSync(buf);
      const dj = un["data.json"]; if (!dj){ toast("Arhivă backup nevalidă."); return; }
      data = JSON.parse(fflate.strFromU8(dj)); photoFiles = un;
    } else {                                                // backup vechi .json
      data = JSON.parse(fflate.strFromU8(buf));
    }
    if (!data || data.app !== "remaps"){ toast("Fișier backup nevalid."); return; }
    if (!confirm("Încarc datele din backup pe acest telefon? Se adaugă peste ce ai acum.")) return;
    if (data.local){ for (const k in data.local){ try{ localStorage.setItem(k, data.local[k]); }catch(_){} } }
    if (data.db){
      for (const s of (data.db.sessions||[])){ try{ await DB.put("sessions", s); }catch(_){} }
      for (const fd of (data.db.finds||[])){
        try{
          if (fd._photoFile && photoFiles && fd.photo && photoFiles[fd.photo]) fd.photo = new Blob([photoFiles[fd.photo]], {type:"image/jpeg"});
          delete fd._photoFile;
          await DB.put("finds", fd);
        }catch(_){}
      }
    }
    toast("Backup încărcat. Repornesc aplicația…");
    setTimeout(()=>location.reload(), 1200);
  }catch(err){ toast("Nu am putut citi fișierul de backup."); }
}
function openSuggest(){ try{ location.href = "mailto:florinree@yahoo.co.uk?subject=" + encodeURIComponent("Remaps - sugestie") + "&body=" + encodeURIComponent("Scrie aici sugestia ta:\n\n"); }catch(e){} }

// ========== cont + prieteni + mesaje ==========
// Mutat în modulul social.js (Net, api, prieteni, inbox, mesaje, trimitere, pollFriendLocs).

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
// foi scanate georeferențiate ca IMAGINE (Charta României Meridionale 1864) — doar contul florinree.
// se așază pe colțurile geografice; poziția fină se face din butonul „Mută".
const OWNER_SHEETS = [
  // Charta României Meridionale 1864 (Szathmári). Limite pe grila foilor (Columna=E, Seria=S),
  // calibrate pe Potlogi (~140%), păstrând proporția fiecărei foi. Numele sunt provizorii — se schimbă ușor.
  { name: "Potlogi 1864", src: "maps/ro/potlogi_1864.jpg", n: 44.65723, s: 44.41235, w: 25.42519, e: 25.94359, ver: 3 },
  // Plan topografic 1:100.000 „Titu și Obedenii" (Inst. Geografic al Armatei, 1910). Limite estimate
  // din grila hărții (merid. 23° Paris, paralele 44°20'–44°40'); poziția fină se face din „Potrivește din 2 puncte".
  { name: "Plan 1:100k Titu/Obedeni 1910", src: "maps/ro/plan100k_titu_obedeni.jpg", n: 44.696, s: 44.314, w: 25.314, e: 25.851, ver: 1 },
  { name: "Târgu Jiu 1864", src: "maps/ro/ch1864_03-04.jpg", n: 45.14455, s: 44.90455, w: 22.83319, e: 23.35159, ver: 2 },
  { name: "Craiova 1864", src: "maps/ro/ch1864_04-07.jpg", n: 44.41724, s: 44.16258, w: 23.35159, e: 23.86999, ver: 2 },
  { name: "Băilești 1864", src: "maps/ro/ch1864_04-08.jpg", n: 44.17629, s: 43.91377, w: 23.35159, e: 23.86999, ver: 2 },
  { name: "Balș 1864", src: "maps/ro/ch1864_05-07.jpg", n: 44.41864, s: 44.16118, w: 23.86999, e: 24.38839, ver: 2 },
  { name: "Caracal 1864", src: "maps/ro/ch1864_05-08.jpg", n: 44.17315, s: 43.91691, w: 23.86999, e: 24.38839, ver: 2 },
  { name: "Pitești 1864", src: "maps/ro/ch1864_06-05.jpg", n: 44.90697, s: 44.65237, w: 24.38839, e: 24.90679, ver: 2 },
  { name: "Corabia 1864", src: "maps/ro/ch1864_06-08.jpg", n: 44.17484, s: 43.91522, w: 24.38839, e: 24.90679, ver: 2 },
  { name: "Turnu Măgurele 1864", src: "maps/ro/ch1864_06-09.jpg", n: 43.92715, s: 43.67315, w: 24.38839, e: 24.90679, ver: 2 },
  { name: "Găești 1864", src: "maps/ro/ch1864_07-05.jpg", n: 44.90654, s: 44.6528, w: 24.90679, e: 25.42519, ver: 2 },
  { name: "Costești 1864", src: "maps/ro/ch1864_07-06.jpg", n: 44.66263, s: 44.40695, w: 24.90679, e: 25.42519, ver: 2 },
  { name: "Târgoviște 1864", src: "maps/ro/ch1864_08-05.jpg", n: 44.90671, s: 44.65263, w: 25.42519, e: 25.94359, ver: 2 },
  { name: "Ploiești 1864", src: "maps/ro/ch1864_ploiesti.jpg", n: 44.90018, s: 44.65916, w: 25.94359, e: 26.46199, ver: 2 }
];
function userCountry(){ try{ return localStorage.getItem("rm_country") || "RO"; }catch(e){ return "RO"; } }
function fillCountrySelect(sel, val){ if (!sel) return; sel.innerHTML = EU_COUNTRIES.map(a => `<option value="${a[0]}">${a[1]}</option>`).join(""); if (val) sel.value = val; }

// ---------- pornire ----------
// La un update de versiune (SW nou preia controlul), reîncarcă o singură dată
// ca să nu rămâi blocat între fișiere vechi și noi. În timpul scanării doar anunță.
if ("serviceWorker" in navigator){
  let _swReloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (_swReloaded) return; _swReloaded = true;
    if (App && App.scanning){ try{ toast("Versiune nouă — repornește aplicația după scanare."); }catch(e){} return; }
    location.reload();
  });
}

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
  App.map.on("tap", e => {
    if (App.ruler){ App.rulerPts = App.rulerPts || []; App.rulerPts.push({ lat: e.latlng.lat, lng: e.latlng.lng }); updateRulerBar(); App.map.render(); return; }
    if (Align2.on){ align2Tap(e.latlng); return; }
    // găsiri (poză + detalii) — prioritate la atingere
    if (App._findHit && App._findHit.length){
      const hit = App._findHit.find(hb => Math.hypot(hb.x - e.x, hb.y - e.y) <= hb.r + 8);
      if (hit){ showFindPopup(hit.f); return; }
    }
    // opriri pe traseu (prospecție / pauză)
    if (App._stopHit && App._stopHit.length){
      const hit = App._stopHit.find(hb => Math.hypot(hb.x - e.x, hb.y - e.y) <= hb.r + 8);
      if (hit){ showStopPopup(hit.st); return; }
    }
    if (App._resHit && App._resHit.length){
      const hit = App._resHit.find(hb => Math.hypot(hb.x - e.x, hb.y - e.y) <= hb.r + 6);
      if (hit){ const x = (App.research || []).find(r => r.idx === hit.idx); if (x) showResPopup(x); }
    }
  });

  $("#btnScan").onclick = toggleScan;
  $("#btnFind").onclick = openFindForm;
  $("#btnNav").onclick = () => { enableCompass(); show("#panelNav"); updateCompass(); };
  $("#btnJournal").onclick = openJournal;
  if ($("#btnInfo")) $("#btnInfo").onclick = () => { if ($("#aboutVer")) $("#aboutVer").textContent = APP_VER; renderChangelog(); show("#panelInfo"); };
  if ($("#btnResearch")) $("#btnResearch").onclick = () => show("#panelResearch");
  if ($("#btnResRun")) $("#btnResRun").onclick = runResearch;
  if ($("#resPopClose")) $("#resPopClose").onclick = hideResPopup;
  if ($("#trackBarClose")) $("#trackBarClose").onclick = closeTrackView;
  if ($("#btnBackupExport")) $("#btnBackupExport").onclick = backupExport;
  if ($("#btnBackupImport")) $("#btnBackupImport").onclick = backupImportPick;
  if ($("#backupFile")) $("#backupFile").onchange = backupImportFile;
  if ($("#btnSuggest")) $("#btnSuggest").onclick = openSuggest;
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
  if ($("#btnRuler")) $("#btnRuler").onclick = rulerToggle;
  if ($("#rulerUndo")) $("#rulerUndo").onclick = rulerUndoPt;
  if ($("#rulerDone")) $("#rulerDone").onclick = rulerStop;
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
  // ---- Situri arheologice CIMEC/RAN (ArcGIS export per dală) — ca să le vezi și să le eviți ----
  function cimecFn(){
    return (x, y, z) => {
      const M = 20037508.342789244, t = 2 * M / Math.pow(2, z);
      const xmin = -M + x * t, xmax = xmin + t, ymax = M - y * t, ymin = ymax - t;
      return "https://eism.geo-spatial.ro/eismgeo/rest/services/Patrimoniu/PatrimoniuWM/MapServer/export"
        + "?bbox=" + xmin + "," + ymin + "," + xmax + "," + ymax
        + "&bboxSR=3857&imageSR=3857&size=256,256&format=png32&transparent=true&dpi=96&layers=show:0,5,6&f=image";
    };
  }
  function setCimec(on){
    App.cimec = on;
    if ($("#btnCimec")) $("#btnCimec").classList.toggle("on", on);
    App.map.setCimec(on ? cimecFn() : null);
    try{ localStorage.setItem("rm_cimec", on ? "1" : "0"); }catch(e){}
  }
  if ($("#btnCimec")) $("#btnCimec").onclick = () => { setCimec(!App.cimec); toast(App.cimec ? "Situri arheologice CIMEC: pornit — evită-le, sunt protejate!" : "Situri CIMEC: oprit"); };
  try{ if (localStorage.getItem("rm_cimec") === "1") setCimec(true); }catch(e){}
  updateSun(); setInterval(updateSun, 60000);
  // hartă istorică (presets / custom)
  // hartă istorică — pe țări (COUNTRY_MAPS) + adresă proprie
  function applyHist(url, label, maxZoom){
    Prem.active = null; premRender(); App.curSheet = null;
    App.austria = false; if ($("#btnAustria")) $("#btnAustria").classList.remove("on");
    document.querySelectorAll("#histCountry .on").forEach(x => x.classList.remove("on"));
    if (!url){ const off = document.querySelector("#histCountry [data-histoff]"); if (off) off.classList.add("on"); App.map.setOverlay(null); $("#histNote").textContent = ""; overlayBarVis(false); return; }
    App.map.setOverlay(SlippyMap.tmpl(url), maxZoom || null);
    overlayBarVis(true); syncBlend();
    $("#histNote").textContent = label || "Strat aplicat.";
  }
  function setAustria(on){
    App.austria = on;
    if ($("#btnAustria")) $("#btnAustria").classList.toggle("on", on);
    if (on){
      if (App.combined) setCombined(false);
      App.map.setImageOverlay(null); App.curSheet = null;
      document.querySelectorAll("#myMapList .on, #histCountry .on").forEach(x => x.classList.remove("on"));
      App.map.setOverlay(SlippyMap.tmpl("htiles/{z}/{x}/{y}.jpg"), 12);
      overlayBarVis(true); syncBlend();
      $("#histNote").textContent = "Harta austriacă 1:200.000 — toată țara (seamless). Reglează transparența mai jos.";
    } else { App.map.setOverlay(null); overlayBarVis(false); $("#histNote").textContent = ""; }
  }
  // foaie scanată ca imagine, așezată pe colțuri geografice (ex. Charta 1864)
  function buildSheetsArr(){
    return OWNER_SHEETS.map(s => { const c = loadSheetCfg(s) || {}; return { src: s.src, n: s.n, s: s.s, e: s.e, w: s.w, scale: c.scale || 1, rot: c.rot || 0, offE: c.e || 0, offS: c.so || 0 }; });
  }
  function setCombined(on){
    App.combined = on;
    if ($("#btnCombined")) $("#btnCombined").classList.toggle("on", on);
    if (on){
      App.austria = false; if ($("#btnAustria")) $("#btnAustria").classList.remove("on");
      App.map.setOverlay(null); App.map.setImageOverlay(null); App.curSheet = null;
      document.querySelectorAll("#myMapList .on, #histCountry .on").forEach(x => x.classList.remove("on"));
      overlayBarVis(false);
      App.map.setSheets(buildSheetsArr()); App.map.setSheetsOpacity(0.8);
      $("#histNote").textContent = "Harta 1864 completă (toate foile odată).";
    } else { App.map.setSheets(null); }
  }
  function applyImgSheet(s){
    Prem.active = null; premRender();
    if (App.combined) setCombined(false);
    if (App.austria) setAustria(false);
    document.querySelectorAll("#histCountry .on").forEach(x => x.classList.remove("on"));
    App.curSheet = s;
    App.map.setImageOverlay({ src: s.src, n: s.n, s: s.s, e: s.e, w: s.w });
    const cfg = loadSheetCfg(s);
    if (cfg){ App.map.imgScale = cfg.scale || 1; App.map.imgRot = cfg.rot || 0; App.map.overlayOff = { e: cfg.e || 0, s: cfg.so || 0 }; App.map.render(); }
    updateScaleReadout();
    overlayBarVis(true); syncBlend();
    if (s.n != null && !cfg) App.map.setView((s.n + s.s) / 2, (s.e + s.w) / 2);
    $("#histNote").textContent = s.name + " · harta ta. Mărime (⊖ ⊕) pentru scară, apoi Mută pentru poziție. Se salvează automat.";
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
    const sheetHtml = OWNER_SHEETS.map((m, i) => `<button class="mmsel mmsheet" data-ms="${i}">${esc(m.name)}</button>`).join("");
    const presetHtml = OWNER_PRESETS.map((m, i) => `<button class="mmsel mmpre" data-mp="${i}">${esc(m.name)}</button>`).join("");
    const savedHtml = arr.length
      ? arr.map((m, i) => `<button class="mmsel" data-mm="${i}">${esc(m.name)} <span class="mmx" data-del="${i}">\u2715</span></button>`).join("")
      : "<div class='small'>(nicio hartă proprie salvată)</div>";
    list.innerHTML = sheetHtml + presetHtml + savedHtml;
    list.querySelectorAll("[data-ms]").forEach(b => b.onclick = () => { const m = OWNER_SHEETS[+b.dataset.ms]; if (m){ applyImgSheet(m); list.querySelectorAll(".on").forEach(x => x.classList.remove("on")); b.classList.add("on"); } });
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
  $("#ovMove").onclick = () => { if (!requirePlan("overlay")) return; const on = !App.map.alignMode; App.map.setAlign(on); $("#ovMove").classList.toggle("on", on); if (!on) saveSheetCfg(); toast(on ? "Trage cu degetul ca să muți harta veche. Apasă din nou ca să blochezi (se salvează)." : "Poziția salvată."); };
  $("#ovReset").onclick = () => { App.map.resetOverlayOffset(); if (App.map.imgOverlay){ App.map.setImageScale(1); App.map.setImageRotate(0); updateScaleReadout(); saveSheetCfg(); } toast("Poziția, mărimea și rotația resetate."); };
  // reglaj fin de mărime (scară) pentru foile-imagine (ex. Charta 1864)
  const SCL_STEP = 0.01;
  function bumpScale(f){ if (!App.map.imgOverlay){ toast("Mărimea se reglează doar la hărțile tale scanate (ex. Potlogi 1864)."); return; } App.map.setImageScale((App.map.imgScale || 1) * f); updateScaleReadout(); saveSheetCfg(); }
  if ($("#ovSmaller")) $("#ovSmaller").onclick = () => bumpScale(1 - SCL_STEP);
  if ($("#ovBigger")) $("#ovBigger").onclick = () => bumpScale(1 + SCL_STEP);
  // rotație fină (corectează înclinarea scanării)
  function bumpRot(d){ if (!App.map.imgOverlay){ toast("Rotația se reglează doar la hărțile tale scanate."); return; } App.map.setImageRotate((App.map.imgRot || 0) + d); saveSheetCfg(); }
  if ($("#ovRotL")) $("#ovRotL").onclick = () => bumpRot(-0.5);
  if ($("#ovRotR")) $("#ovRotR").onclick = () => bumpRot(0.5);
  if ($("#btnAlign2")) $("#btnAlign2").onclick = () => { hide("#panelLayers"); align2Start(); };
  if ($("#btnCombined")) $("#btnCombined").onclick = () => { setCombined(!App.combined); toast(App.combined ? "Harta 1864 completă — pornită (toate foile)." : "Harta 1864 completă — oprită."); };
  if ($("#btnAustria")) $("#btnAustria").onclick = () => { setAustria(!App.austria); toast(App.austria ? "Harta austriacă 1:200.000 — pornită (toată țara)." : "Harta austriacă — oprită."); };
  if ($("#alignCancel")) $("#alignCancel").onclick = () => { align2Cancel(); toast("Aliniere anulată."); };
  $("#offset").oninput = e => $("#offV").textContent = (+e.target.value).toFixed(1) + " m";
  $("#btnReturn").onclick = startReturn; $("#btnReturnStop").onclick = stopReturn;
  $("#navStart").onclick = markStart; $("#navHome").onclick = startHome; $("#navHomeStop").onclick = stopHome;
  $("#findGoogle").onclick = () => googleSearch($("#findNote").value);
  $("#btnCenter").onclick = () => { if (App.pos){ App.follow = true; App.map.setView(App.pos.lat, App.pos.lng); } };
  document.querySelectorAll(".panel .close").forEach(b => b.onclick = () => hide("#" + b.closest(".panel").id));
  $("#findSave").onclick = saveFind;
  $("#findPhoto").onchange = photoChosen;
  // câmpuri rapide (adâncime / tip): selecție unică prin butoane, fără tastare
  ["#findDepth", "#findKind"].forEach(sel => { const g = $(sel); if (!g) return; g.querySelectorAll("button").forEach(b => b.onclick = () => { const on = b.classList.contains("on"); g.querySelectorAll("button").forEach(x => x.classList.remove("on")); if (!on) b.classList.add("on"); }); });
  // filtru după tip (Jurnal): afectează harta, predicția și lista
  { const g = $("#findFilter"); if (g) g.querySelectorAll("button").forEach(b => b.onclick = () => {
      g.querySelectorAll("button").forEach(x => x.classList.remove("on")); b.classList.add("on");
      App.filterKind = b.dataset.v || null;
      if (App.showHeat){ const base = filteredFinds(); App.predict = base.length ? { clusters: clusterFinds(base, 40).sort((a,b)=>b.items.length-a.items.length) } : null; }
      openJournal(); App.map.render();
    }); }
  $("#impTrack").onchange = importTrack;
  if ($("#btnToCar")) $("#btnToCar").onclick = goToCar;

  startGps(); enableCompass(); premInit();
  setInterval(() => { if (App.scanning) App.map.render(); }, 1000);
  // reîmprospătează afișajul timpului rămas la premium cât e deschis panoul
  setInterval(() => { if ($("#panelLayers").classList.contains("show") && PREMIUM_API) premRender(); }, 30000);
}
main();

// Lightbox: apasă pe orice poză (găsiri, mesaje, previzualizare) → deschide mare
(function(){
  const lb = document.getElementById("imgLightbox");
  const lbImg = document.getElementById("lbImg");
  if (!lb || !lbImg) return;
  function closeLb(){ lb.style.display = "none"; lbImg.src = ""; }
  document.addEventListener("click", function(e){
    const t = e.target;
    if (t && t.tagName === "IMG" && t.classList.contains("zoomable") && t.src){
      lbImg.src = t.src; lb.style.display = "flex";
    } else if (t === lb || (t && t.id === "lbClose")){
      closeLb();
    }
  });
})();

// pentru teste automate
window.__lic = { PAYWALL, can, currentPlan, trialLeftMs, FEATURES }; window.__app = App; window.__t = {nearScanned, exportGPX, exportCSV, toggleScan, saveFind, recordPoint, openJournal, checkProximity, predict, clusterFinds, googleSearch, buildReturnPath, crossTrack, simplify, startReturn, sosMessage, openSos, sosConfirmed, premSelect, premRender, premFmtLeft, premLeftMs, markStart, startHome, stopHome, buildHomeRoute, updateHomeGuidance, buildGPX, shareTrack, importTrack, importTrackText, openFriend, sendTrackTo, pickFindFor, doSendTrack, getSunset, coverageStats, downloadArea, updateSun, loadWeather, drawCoverage, sendMessageTo, pushLoc, pollFriendLocs, drawFriends};
window.__prem = Prem;
