"use strict";
// ======================================================================
//  Modul navigație (navigation.js)
//  busolă, țintă, traseu de întoarcere paralel, întoarcere la mașină/plecare
//  Folosește App, $, SlippyMap, toast, beep, vibrate, show/hide, fmtLen,
//  requirePlan — globale din app.js/license.js, rezolvate la apel.
// ======================================================================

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
  App.map.render(); toast("Traseu de întoarcere gata — spre locul unde ai dat start, pe linia mov la " + off + " m de traseul dus.");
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
  // destinația = locul unde ai dat START la detecție (App.start), independent de mașină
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


const Nav = { navigateTo, updateCompass, enableCompass, startReturn, stopReturn, startHome, stopHome, markCar, markStart, goToCar };
