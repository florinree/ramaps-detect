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


const Scan = { toggleScan, setScanUI, recordPoint, addToGrid, cellKey, nearScanned };
