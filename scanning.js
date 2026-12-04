"use strict";
// ======================================================================
//  Modul scanare (scanning.js)
//  grilă zone scanate, înregistrare puncte, start/stop scanare, wake lock
//  Folosește App, $, SlippyMap, toast, beep, vibrate, show/hide, fmtLen,
//  requirePlan — globale din app.js/license.js, rezolvate la apel.
// ======================================================================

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


function recordPoint(lat, lng, acc){
  const s = App.session, prev = s.points[s.points.length - 1];
  const now = Date.now();
  if (prev){
    const d = SlippyMap.distMeters(prev, {lat, lng});
    // filtru anti-salt: dacă pare teleportare (>12 m/s, imposibil la detecție pe jos),
    // e o eroare de GPS — ignor-o, ca să nu apară țepi în traseu
    const dt = (now - (prev.t || now)) / 1000;
    if (dt > 0 && d / dt > 12) return;
    // stai pe loc: nu adăuga puncte dese, dar ține minte CÂND ai ajuns în punct.
    // prag mic (0,6 m) ca să prindem baleierile stânga-dreapta, nu doar linii drepte
    if (d < 0.6){ prev.tLast = now; return; }
    s.distance += d;
  }
  s.points.push({lat, lng, acc, t: now, tLast: now});
  if (s.points.length % 10 === 0) DB.put("sessions", s);
}

// Detectează opririle pe traseu: cât timp ai stat într-un loc (rază ~8 m).
// >30 sec = prospecție (ai căutat acolo), >5 min = pauză. Întoarce lista.
function detectDwells(points){
  const R = 8, MIN_PROSPECT = 30000, MIN_PAUSE = 300000;
  const out = []; if (!points || points.length < 1) return out;
  let i = 0;
  while (i < points.length){
    const a = points[i];
    let sumLat = a.lat, sumLng = a.lng, n = 1, j = i + 1;
    const tStart = a.t;
    let tEnd = (a.tLast || a.t);
    while (j < points.length && SlippyMap.distMeters(a, points[j]) <= R){
      sumLat += points[j].lat; sumLng += points[j].lng; n++;
      tEnd = (points[j].tLast || points[j].t);
      j++;
    }
    const dur = tEnd - tStart;
    if (dur >= MIN_PROSPECT){
      out.push({ lat: sumLat / n, lng: sumLng / n, dur, tStart, kind: dur >= MIN_PAUSE ? "pauza" : "prospectie" });
    }
    i = Math.max(j, i + 1);
  }
  return out;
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


async function toggleScan(){
  if (App.scanning){
    App.scanning = false; const s = App.session; s.end = Date.now();
    s.stops = detectDwells(s.points);
    if (Net.token) pushLoc(false);
    if (can("save_tracks")){
      await DB.put("sessions", s);
      // adaugă punctele în grila de zone scanate (pentru viitor)
      s.points.forEach(p => addToGrid(p.lat, p.lng));
      App.sessions.push(s);
      App.openSessionId = s.id; // deschide automat ieșirea tocmai terminată
    }
    App.session = null;
    releaseWake();
    setScanUI(false); const sw = Math.round(s.distance * 2);
    if (typeof updateTrackBar === "function") updateTrackBar();
    if (App.map) App.map.render();
    toast("Scanare oprită · " + fmtLen(s.distance) + " · ~" + sw + " balansuri");
    offerSendAfterStop();
  } else {
    if (!App.pos){ toast("Aștept semnal GPS…"); return; }
    App.openSessionId = null; // harta curată: ascunde o ieșire deschisă anterior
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


const Scan = { toggleScan, setScanUI, recordPoint, addToGrid, cellKey, nearScanned, detectDwells };
