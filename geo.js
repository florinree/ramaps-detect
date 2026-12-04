"use strict";
// ======================================================================
//  Modul GPS (geo.js) — "datele GPS", separat de interfață și de baza de date.
//  Se ocupă DOAR de: achiziția poziției (watchPosition), matematică geo,
//  și serializarea/parsarea traseelor (GPX). Aplicația (app.js) îl folosește
//  prin API-ul de mai jos și își ține logica proprie (UI, sesiuni, DB) la ea.
//  Depinde de SlippyMap (pentru distanță/azimut), încărcat înainte.
// ======================================================================
const Geo = (() => {
  let watchId = null;
  const state = { last: null };

  // normalizează obiectul de la browser într-un format simplu, stabil
  function norm(p){
    const c = (p && p.coords) || {};
    return {
      lat: c.latitude, lng: c.longitude, acc: c.accuracy,
      alt: (c.altitude != null && !isNaN(c.altitude)) ? Math.round(c.altitude) : null,
      heading: (c.heading != null && !isNaN(c.heading)) ? c.heading : null,
      speed: (c.speed != null && !isNaN(c.speed)) ? c.speed : null,
      t: (p && p.timestamp) || Date.now()
    };
  }

  // pornește urmărirea poziției; onUpdate(normalizat, brut) la fiecare fix
  function watch(onUpdate, onError, opts){
    if (!navigator.geolocation){ if (onError) onError({ code: 2, message: "no geolocation" }); return null; }
    watchId = navigator.geolocation.watchPosition(
      p => { state.last = norm(p); if (onUpdate) onUpdate(state.last, p); },
      onError,
      opts || { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }
    );
    return watchId;
  }
  function clear(){ if (watchId != null){ try{ navigator.geolocation.clearWatch(watchId); }catch(e){} watchId = null; } }

  // matematică geo (un singur loc de apelare; delegă la SlippyMap)
  const dist = (a, b) => SlippyMap.distMeters(a, b);
  const bearing = (a, b) => SlippyMap.bearing(a, b);
  function pathLength(pts){ let d = 0; for (let i = 1; i < pts.length; i++) d += dist(pts[i - 1], pts[i]); return d; }

  // ---- GPX ----
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  function buildGPX(finds, sessions, stops){
    let g = `<?xml version="1.0"?>\n<gpx version="1.1" creator="Remaps">\n`;
    (finds || []).forEach(f => {
      let ext = "";
      if (f.photo) ext += `<photo>${f.photo}</photo>`;
      if (f.detail) ext += `<detail>${esc(f.detail)}</detail>`;
      const ele = (f.alt != null) ? `<ele>${f.alt}</ele>` : "";
      g += `  <wpt lat="${f.lat}" lon="${f.lng}">${ele}<name>${esc(f.note || "găsire")}</name><time>${new Date(f.t).toISOString()}</time>`
         + (ext ? `<extensions>${ext}</extensions>` : "") + `</wpt>\n`;
    });
    (stops || []).forEach(s => {
      const lbl = (s.kind === "pauza" ? "Pauză" : "Prospecție") + " " + fmtDur(s.dur);
      g += `  <wpt lat="${s.lat}" lon="${s.lng}"><name>${esc(lbl)}</name><type>stop-${s.kind}</type>`
         + `<time>${new Date(s.tStart || Date.now()).toISOString()}</time></wpt>\n`;
    });
    (sessions || []).forEach((s, i) => {
      g += `  <trk><name>Traseu ${i + 1}</name><trkseg>\n`;
      s.points.forEach(p => {
        const ele = (p.alt != null) ? `<ele>${p.alt}</ele>` : "";
        g += `    <trkpt lat="${p.lat}" lon="${p.lng}">${ele}<time>${new Date(p.t).toISOString()}</time></trkpt>\n`;
      });
      g += `  </trkseg></trk>\n`;
    });
    g += `</gpx>`; return g;
  }
  function fmtDur(ms){ const s = Math.round((ms || 0) / 1000); if (s < 90) return s + " sec"; const m = Math.round(s / 60); return m + " min"; }
  function parseGPX(text){
    const doc = new DOMParser().parseFromString(text, "application/xml");
    const points = [...doc.getElementsByTagName("trkpt")].map(n => {
      const tm = n.getElementsByTagName("time")[0];
      const el = n.getElementsByTagName("ele")[0];
      return { lat: +n.getAttribute("lat"), lng: +n.getAttribute("lon"), alt: el ? +el.textContent : null, t: (tm && Date.parse(tm.textContent)) || Date.now() };
    }).filter(p => isFinite(p.lat) && isFinite(p.lng));
    const waypoints = [], stops = [];
    [...doc.getElementsByTagName("wpt")].forEach(n => {
      const lat = +n.getAttribute("lat"), lng = +n.getAttribute("lon");
      if (!isFinite(lat) || !isFinite(lng)) return;
      const gt = t => { const e = n.getElementsByTagName(t)[0]; return e ? e.textContent : ""; };
      const type = gt("type");
      if (/^stop-/.test(type)){
        stops.push({ lat, lng, kind: type.replace("stop-", ""), name: gt("name") || "oprire" });
      } else {
        waypoints.push({ lat, lng, name: gt("name") || "primit", photo: gt("photo") || null, detail: gt("detail") || "" });
      }
    });
    return { points, waypoints, stops };
  }

  return { watch, clear, dist, bearing, pathLength, buildGPX, parseGPX, get last(){ return state.last; } };
})();
