"use strict";
// ======================================================================
//  Hartă simplă pe dale (slippy map) peste OpenStreetMap, fără biblioteci.
//  - afișează dale OSM, pan cu degetul/mouse, zoom cu rotița/pinch/butoane
//  - un <canvas> deasupra, pe care aplicația desenează traseul, găsirile și poziția
//  Proiecție Web Mercator standard (ca Google/OSM).
// ======================================================================
const SlippyMap = (() => {
  const TILE = 256, MINZ = 3, MAXZ = 19;
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;

  // lng/lat -> coordonate "lume" la zoom dat (în pixeli)
  function project(lat, lng, z){
    const s = TILE * Math.pow(2, z);
    const x = (lng + 180) / 360 * s;
    const sinL = Math.sin(lat * Math.PI / 180);
    const y = (0.5 - Math.log((1 + sinL) / (1 - sinL)) / (4 * Math.PI)) * s;
    return {x, y};
  }
  function unproject(x, y, z){
    const s = TILE * Math.pow(2, z);
    const lng = x / s * 360 - 180;
    const n = Math.PI - 2 * Math.PI * y / s;
    const lat = 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
    return {lat, lng};
  }

  class Map{
    constructor(el){
      this.el = el; this.z = 17; this.center = {lat: 45.0, lng: 25.0}; this.source = "osm";
      this.listeners = {move: [], tap: [], render: []};
      el.style.position = "relative"; el.style.overflow = "hidden"; el.style.touchAction = "none"; el.style.background = "#223";
      this.tiles = document.createElement("div");
      this.tiles.style.cssText = "position:absolute;left:0;top:0;will-change:transform";
      el.appendChild(this.tiles);
      this.reliefDiv = document.createElement("div");
      this.reliefDiv.style.cssText = "position:absolute;left:0;top:0;pointer-events:none;opacity:0.5;mix-blend-mode:multiply";
      el.appendChild(this.reliefDiv);
      this.labelsDiv = document.createElement("div");
      this.labelsDiv.style.cssText = "position:absolute;left:0;top:0;pointer-events:none";
      el.appendChild(this.labelsDiv);
      this.overlayDiv = document.createElement("div");
      this.overlayDiv.style.cssText = "position:absolute;left:0;top:0;pointer-events:none;opacity:0.6";
      el.appendChild(this.overlayDiv);
      this.sheetsDiv = document.createElement("div");   // strat combinat (toate foile 1864 odată)
      this.sheetsDiv.style.cssText = "position:absolute;left:0;top:0;pointer-events:none;opacity:0.8";
      el.appendChild(this.sheetsDiv);
      this.cimecDiv = document.createElement("div");   // strat situri arheologice (CIMEC/RAN), deasupra hărților
      this.cimecDiv.style.cssText = "position:absolute;left:0;top:0;pointer-events:none;opacity:0.9";
      el.appendChild(this.cimecDiv);
      this.canvas = document.createElement("canvas");
      this.canvas.style.cssText = "position:absolute;left:0;top:0;pointer-events:none";
      el.appendChild(this.canvas);
      this.tileCache = {}; this.ovCache = {}; this.overlay = null; this.imgOverlay = null; this._imgEl = null; this.imgScale = 1; this.imgRot = 0; this.overlayOff = {e:0, s:0}; this.alignMode = false;
      this.labelsCache = {}; this.labels = null;
      this.reliefCache = {}; this.relief = null;
      this.cimecCache = {}; this.cimec = null;
      this.sheetsEls = {}; this.sheets = null;
      this._bindGestures();
      this._resize(); window.addEventListener("resize", () => this._resize());
      requestAnimationFrame(() => { this._resize(); this.render(); });
    }
    on(ev, cb){ this.listeners[ev].push(cb); return this; }
    emit(ev, a){ (this.listeners[ev] || []).forEach(f => f(a)); }

    get w(){ return this.el.clientWidth; }
    get h(){ return this.el.clientHeight; }
    _resize(){
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      this.canvas.width = this.w * dpr; this.canvas.height = this.h * dpr;
      this.canvas.style.width = this.w + "px"; this.canvas.style.height = this.h + "px";
      this.canvas.getContext("2d").setTransform(dpr, 0, 0, dpr, 0, 0);
      this.render();
    }
    setView(lat, lng, z){ this.center = {lat, lng}; if (z != null) this.z = clamp(z, MINZ, MAXZ); this.render(); this.emit("move"); }
    panBy(dx, dy){ // pixeli ecran
      const c = project(this.center.lat, this.center.lng, this.z);
      const p = unproject(c.x - dx, c.y - dy, this.z);
      this.center = p; this.render(); this.emit("move");
    }
    zoomTo(z, px, py){ // zoom păstrând punctul de sub deget pe loc
      z = clamp(Math.round(z), MINZ, MAXZ);
      if (z === this.z) return;
      px = px == null ? this.w / 2 : px; py = py == null ? this.h / 2 : py;
      const before = this.screenToLatLng(px, py);   // ce e sub deget, la zoom-ul vechi
      this.z = z;
      this.center = this.screenToLatLngFix(before, px, py);   // mut centrul ca să rămână sub deget
      this.render(); this.emit("move");
    }
    screenToLatLngFix(target, px, py){
      // alege centrul astfel încât target să apară la (px,py)
      const t = project(target.lat, target.lng, this.z);
      const cx = t.x - (px - this.w / 2), cy = t.y - (py - this.h / 2);
      return unproject(cx, cy, this.z);
    }
    // ecran -> latlng
    screenToLatLng(px, py){
      const c = project(this.center.lat, this.center.lng, this.z);
      return unproject(c.x - this.w / 2 + px, c.y - this.h / 2 + py, this.z);
    }
    // latlng -> ecran
    latLngToScreen(lat, lng){
      const c = project(this.center.lat, this.center.lng, this.z);
      const p = project(lat, lng, this.z);
      return {x: p.x - c.x + this.w / 2, y: p.y - c.y + this.h / 2};
    }

    render(){
      const z = this.z, c = project(this.center.lat, this.center.lng, z);
      const originX = c.x - this.w / 2, originY = c.y - this.h / 2;   // colțul stânga-sus în coord. lume
      const n = Math.pow(2, z);
      const minTx = Math.floor(originX / TILE), minTy = Math.floor(originY / TILE);
      const maxTx = Math.floor((originX + this.w) / TILE), maxTy = Math.floor((originY + this.h) / TILE);
      const need = {};
      for (let tx = minTx; tx <= maxTx; tx++){
        for (let ty = minTy; ty <= maxTy; ty++){
          const wx = ((tx % n) + n) % n;
          if (ty < 0 || ty >= n) continue;
          const key = this.source + "/" + z + "/" + wx + "/" + ty;
          need[key] = true;
          let img = this.tileCache[key];
          if (!img){
            img = document.createElement("img");
            img.alt = ""; img.decoding = "async"; img.style.position = "absolute"; img.style.width = TILE + "px"; img.style.height = TILE + "px";
            img.onerror = () => { img.style.display = "none"; };
            img.src = SOURCES[this.source].url(wx, ty, z);
            this.tileCache[key] = img; this.tiles.appendChild(img);
          }
          img.style.left = (tx * TILE - originX) + "px";
          img.style.top = (ty * TILE - originY) + "px";
          img.style.visibility = "";
          img.dataset.live = "1";
        }
      }
      // ascunde dalele nefolosite (nu le șterge, pentru cache)
      for (const key in this.tileCache){
        const img = this.tileCache[key];
        if (need[key]){ continue; }
        img.style.left = "-9999px";
      }
      // strat istoric (suprapus), aceleași dale, altă sursă
      if (this.overlay){
        const needO = {};
        // overzoom: dacă stratul are zoom maxim (ex. dale istorice z12), la zoom mai
        // mare refolosim dalele de la zoom-ul maxim, mărite — ca să rămână vizibil
        const smax = this.overlayMaxZoom || z;
        const sz = Math.min(z, smax);
        const f = Math.pow(2, z - sz);        // factor de mărire (>=1)
        const ns = Math.pow(2, sz);
        const sizePx = TILE * f;
        const minSx = Math.floor(minTx / f), maxSx = Math.floor(maxTx / f);
        const minSy = Math.floor(minTy / f), maxSy = Math.floor(maxTy / f);
        for (let sx = minSx; sx <= maxSx; sx++) for (let sy = minSy; sy <= maxSy; sy++){
          const wx = ((sx % ns) + ns) % ns; if (sy < 0 || sy >= ns) continue;
          const key = sz + "/" + wx + "/" + sy; needO[key] = true;
          let img = this.ovCache[key];
          if (!img){ img = document.createElement("img"); img.alt=""; img.decoding="async"; img.style.position="absolute";
            img.onerror=()=>{img.style.display="none"}; img.src=this.overlay(wx, sy, sz); this.ovCache[key]=img; this.overlayDiv.appendChild(img); }
          img.style.width=sizePx+"px"; img.style.height=sizePx+"px";
          img.style.left=(sx*sizePx-originX)+"px"; img.style.top=(sy*sizePx-originY)+"px"; img.style.visibility="";
        }
        for (const key in this.ovCache){ if (!needO[key]) this.ovCache[key].style.left="-9999px"; }
        const mppO = 156543.03392 * Math.cos(this.center.lat * Math.PI / 180) / Math.pow(2, z);
        this.overlayDiv.style.transform = "translate(" + (this.overlayOff.e / mppO) + "px," + (this.overlayOff.s / mppO) + "px)";
      }
      // strat istoric ca IMAGINE unică, așezată pe colțurile geografice (o foaie scanată, ex. Charta 1864)
      if (this.imgOverlay && this._imgEl){
        const o = this.imgOverlay, sc = this.imgScale || 1;
        // scalare în jurul centrului (reglaj fin de mărime din aplicație)
        const cLat = (o.n + o.s) / 2, cLng = (o.e + o.w) / 2;
        const hLat = (o.n - o.s) / 2 * sc, hLng = (o.e - o.w) / 2 * sc;
        const nw = this.latLngToScreen(cLat + hLat, cLng - hLng), se = this.latLngToScreen(cLat - hLat, cLng + hLng);
        this._imgEl.style.left = nw.x + "px"; this._imgEl.style.top = nw.y + "px";
        this._imgEl.style.width = (se.x - nw.x) + "px"; this._imgEl.style.height = (se.y - nw.y) + "px";
        this._imgEl.style.transformOrigin = "center center";
        this._imgEl.style.transform = (this.imgRot ? "rotate(" + this.imgRot + "deg)" : "");
        const mppI = 156543.03392 * Math.cos(this.center.lat * Math.PI / 180) / Math.pow(2, z);
        this.overlayDiv.style.transform = "translate(" + (this.overlayOff.e / mppI) + "px," + (this.overlayOff.s / mppI) + "px)";
      }
      // relief (hillshade) — strat de umbre peste harta de bază, ca să se vadă vale/deal
      if (this.relief){
        const needR = {};
        for (let tx = minTx; tx <= maxTx; tx++) for (let ty = minTy; ty <= maxTy; ty++){
          const wx = ((tx % n) + n) % n; if (ty < 0 || ty >= n) continue;
          const key = z + "/" + wx + "/" + ty; needR[key] = true;
          let img = this.reliefCache[key];
          if (!img){ img = document.createElement("img"); img.alt=""; img.decoding="async"; img.style.cssText="position:absolute;width:"+TILE+"px;height:"+TILE+"px";
            img.onerror=()=>{img.style.display="none"}; img.src=this.relief(wx,ty,z); this.reliefCache[key]=img; this.reliefDiv.appendChild(img); }
          img.style.left=(tx*TILE-originX)+"px"; img.style.top=(ty*TILE-originY)+"px"; img.style.visibility="";
        }
        for (const key in this.reliefCache){ if (!needR[key]) this.reliefCache[key].style.left="-9999px"; }
      }
      // etichete (nume localități) peste satelit
      if (this.labels){
        const needL = {};
        for (let tx = minTx; tx <= maxTx; tx++) for (let ty = minTy; ty <= maxTy; ty++){
          const wx = ((tx % n) + n) % n; if (ty < 0 || ty >= n) continue;
          const key = z + "/" + wx + "/" + ty; needL[key] = true;
          let img = this.labelsCache[key];
          if (!img){ img = document.createElement("img"); img.alt=""; img.decoding="async"; img.style.cssText="position:absolute;width:"+TILE+"px;height:"+TILE+"px";
            img.onerror=()=>{img.style.display="none"}; img.src=this.labels(wx,ty,z); this.labelsCache[key]=img; this.labelsDiv.appendChild(img); }
          img.style.left=(tx*TILE-originX)+"px"; img.style.top=(ty*TILE-originY)+"px"; img.style.visibility="";
        }
        for (const key in this.labelsCache){ if (!needL[key]) this.labelsCache[key].style.left="-9999px"; }
      }
      // strat combinat: toate foile 1864 odată (doar cele din zona vizibilă se încarcă)
      if (this.sheets){
        const needS = {};
        for (const sh of this.sheets){
          const sc = sh.scale || 1;
          const cLat0 = (sh.n + sh.s) / 2, cLng0 = (sh.e + sh.w) / 2;
          const mlat = 110574, mlng = 111320 * Math.cos(cLat0 * Math.PI / 180);
          const cLat = cLat0 - (sh.offS || 0) / mlat;        // reglajul "Mută" per foaie
          const cLng = cLng0 + (sh.offE || 0) / mlng;
          const hLat = (sh.n - sh.s) / 2 * sc, hLng = (sh.e - sh.w) / 2 * sc;
          const nw = this.latLngToScreen(cLat + hLat, cLng - hLng), se = this.latLngToScreen(cLat - hLat, cLng + hLng);
          if (se.x < -60 || nw.x > this.w + 60 || se.y < -60 || nw.y > this.h + 60) continue;   // în afara ecranului
          needS[sh.src] = true;
          let img = this.sheetsEls[sh.src];
          if (!img){ img = document.createElement("img"); img.alt = ""; img.decoding = "async"; img.style.position = "absolute"; img.onerror = () => { img.style.display = "none"; }; img.src = sh.src; this.sheetsEls[sh.src] = img; this.sheetsDiv.appendChild(img); }
          img.style.left = nw.x + "px"; img.style.top = nw.y + "px"; img.style.width = (se.x - nw.x) + "px"; img.style.height = (se.y - nw.y) + "px";
          img.style.transformOrigin = "center center"; img.style.transform = (sh.rot ? "rotate(" + sh.rot + "deg)" : "");
          img.style.display = "";
        }
        for (const src in this.sheetsEls){ if (!needS[src]){ this.sheetsEls[src].remove(); delete this.sheetsEls[src]; } }   // eliberează memoria
      }
      // strat situri arheologice (CIMEC/RAN) – peste tot, ca să le poți evita
      if (this.cimec){
        const needC = {};
        for (let tx = minTx; tx <= maxTx; tx++) for (let ty = minTy; ty <= maxTy; ty++){
          const wx = ((tx % n) + n) % n; if (ty < 0 || ty >= n) continue;
          const key = z + "/" + wx + "/" + ty; needC[key] = true;
          let img = this.cimecCache[key];
          if (!img){ img = document.createElement("img"); img.alt=""; img.decoding="async"; img.style.cssText="position:absolute;width:"+TILE+"px;height:"+TILE+"px";
            img.onerror=()=>{img.style.display="none"}; img.src=this.cimec(wx,ty,z); this.cimecCache[key]=img; this.cimecDiv.appendChild(img); }
          img.style.left=(tx*TILE-originX)+"px"; img.style.top=(ty*TILE-originY)+"px"; img.style.visibility="";
        }
        for (const key in this.cimecCache){ if (!needC[key]) this.cimecCache[key].style.left="-9999px"; }
      }
      this.tiles.style.transform = "translate(0,0)";
      this.emit("render");
      if (this._onDraw) this._onDraw(this.canvas.getContext("2d"));
    }
    onDraw(fn){ this._onDraw = fn; this.render(); }
    boundsTiles(z){
      const c = project(this.center.lat, this.center.lng, z);
      const originX = c.x - this.w/2, originY = c.y - this.h/2, n = Math.pow(2, z);
      const minTx = Math.floor(originX/TILE), minTy = Math.floor(originY/TILE);
      const maxTx = Math.floor((originX+this.w)/TILE), maxTy = Math.floor((originY+this.h)/TILE);
      const out = [];
      for (let tx=minTx; tx<=maxTx; tx++) for (let ty=minTy; ty<=maxTy; ty++){ const wx=((tx%n)+n)%n; if (ty<0||ty>=n) continue; out.push({x:wx,y:ty,z:z}); }
      return out;
    }
    setLabels(fn){ this.labels = fn; if (!fn){ for (const k in this.labelsCache){ this.labelsCache[k].remove(); } this.labelsCache = {}; } this.render(); }
    setRelief(fn){ this.relief = fn; if (!fn){ for (const k in this.reliefCache){ this.reliefCache[k].remove(); } this.reliefCache = {}; } this.render(); }
    setCimec(fn){ this.cimec = fn; if (!fn){ for (const k in this.cimecCache){ this.cimecCache[k].remove(); } this.cimecCache = {}; } this.render(); }
    setCimecOpacity(v){ this.cimecDiv.style.opacity = v; }
    setSheets(arr){ this.sheets = arr || null; for (const k in this.sheetsEls){ this.sheetsEls[k].remove(); } this.sheetsEls = {}; this.render(); }
    setSheetsOpacity(v){ this.sheetsDiv.style.opacity = v; }
    setReliefOpacity(v){ this.reliefDiv.style.opacity = v; }
    setOverlay(fn, maxZoom){ this.overlay = fn; this.overlayMaxZoom = maxZoom || null; for (const k in this.ovCache){ this.ovCache[k].remove(); } this.ovCache = {};
      if (this._imgEl){ this._imgEl.remove(); this._imgEl = null; } this.imgOverlay = null;
      if (!fn){ this.overlayDiv.style.transform = ""; } this.render(); }
    // o = {src, n, s, e, w} (colțuri geografice) sau null. Reutilizează overlayDiv/overlayOff → "Mută" merge la fel.
    setImageOverlay(o){
      this.overlay = null; for (const k in this.ovCache){ this.ovCache[k].remove(); } this.ovCache = {};
      if (this._imgEl){ this._imgEl.remove(); this._imgEl = null; }
      this.imgOverlay = o || null; this.imgScale = 1; this.imgRot = 0; this.overlayOff = {e:0, s:0}; this.overlayDiv.style.transform = "";
      if (o){
        const im = document.createElement("img");
        im.alt = ""; im.decoding = "async"; im.style.cssText = "position:absolute;left:0;top:0;pointer-events:none";
        im.onerror = () => { im.style.display = "none"; };
        im.src = o.src; this._imgEl = im; this.overlayDiv.appendChild(im);
      }
      this.render();
    }
    setOverlayOpacity(v){ this.overlayDiv.style.opacity = v; }
    setImageScale(v){ this.imgScale = v > 0 ? v : 1; this.render(); }
    setImageRotate(d){ this.imgRot = d || 0; this.render(); }
    setOverlayOffset(e, s){ this.overlayOff = {e: e || 0, s: s || 0}; this.render(); }
    moveOverlayBy(dx, dy){ const mpp = 156543.03392 * Math.cos(this.center.lat * Math.PI / 180) / Math.pow(2, this.z); this.overlayOff.e += dx * mpp; this.overlayOff.s += dy * mpp; this.render(); }
    resetOverlayOffset(){ this.overlayOff = {e:0, s:0}; this.render(); }
    setAlign(on){ this.alignMode = !!on; }
    setSource(name){ if (!SOURCES[name]) return; this.source = name; const mz = SOURCES[name].max || 19; if (this.z > mz) this.z = mz; this.render(); this.emit("move"); }

    _bindGestures(){
      const el = this.el; let pts = new Pointers();
      let last = null, pinchStart = null;
      el.addEventListener("pointerdown", e => { el.setPointerCapture(e.pointerId); pts.add(e); last = {x: e.clientX, y: e.clientY, moved: 0}; if (pts.count === 2) pinchStart = pts.dist(); });
      el.addEventListener("pointermove", e => {
        if (!pts.has(e.pointerId)) return;
        pts.update(e);
        if (pts.count === 2){
          const d = pts.dist();
          if (pinchStart && Math.abs(d - pinchStart) > 60){ const mid = pts.mid(); const r = el.getBoundingClientRect(); this.zoomTo(this.z + (d > pinchStart ? 1 : -1), mid.x - r.left, mid.y - r.top); pinchStart = d; }
          return;
        }
        if (last){ const dx = e.clientX - last.x, dy = e.clientY - last.y; last.moved += Math.abs(dx) + Math.abs(dy); last.x = e.clientX; last.y = e.clientY; if (this.alignMode && (this.overlay || this.imgOverlay)) this.moveOverlayBy(dx, dy); else this.panBy(dx, dy); }
      });
      const up = e => {
        if (!pts.has(e.pointerId)) return;
        const wasTap = last && last.moved < 6 && pts.count === 1;
        pts.remove(e.pointerId); if (pts.count < 2) pinchStart = null;
        if (wasTap){ const r = el.getBoundingClientRect(); this.emit("tap", {x: e.clientX - r.left, y: e.clientY - r.top, latlng: this.screenToLatLng(e.clientX - r.left, e.clientY - r.top)}); }
        last = null;
      };
      el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
      el.addEventListener("wheel", e => { e.preventDefault(); const r = el.getBoundingClientRect(); this.zoomTo(this.z + (e.deltaY < 0 ? 1 : -1), e.clientX - r.left, e.clientY - r.top); }, {passive: false});
      el.addEventListener("dblclick", e => { const r = el.getBoundingClientRect(); this.zoomTo(this.z + 1, e.clientX - r.left, e.clientY - r.top); });
    }
  }

  class Pointers{
    constructor(){ this.m = new window.Map(); }
    get count(){ return this.m.size; }
    add(e){ this.m.set(e.pointerId, {x: e.clientX, y: e.clientY}); }
    update(e){ if (this.m.has(e.pointerId)) this.m.set(e.pointerId, {x: e.clientX, y: e.clientY}); }
    remove(id){ this.m.delete(id); }
    has(id){ return this.m.has(id); }
    pair(){ return [...this.m.values()]; }
    dist(){ const [a, b] = this.pair(); return Math.hypot(a.x - b.x, a.y - b.y); }
    mid(){ const [a, b] = this.pair(); return {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2}; }
  }

  // surse de dale (straturi). Se comută cu map.setSource(nume).
  // "google" merge DOAR cu o cheie (Google Map Tiles API) – vezi setGoogleKey mai jos.
  const SOURCES = {
    osm:  {label: "Hartă", max: 19, attr: "© OpenStreetMap",
           url: (x, y, z) => `https://${["a", "b", "c"][(x + y) % 3]}.tile.openstreetmap.org/${z}/${x}/${y}.png`},
    sat:  {label: "Satelit", max: 19, attr: "Imagini © Esri",
           url: (x, y, z) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`},
    topo: {label: "Teren", max: 17, attr: "© OpenTopoMap",
           url: (x, y, z) => `https://${["a", "b", "c"][(x + y) % 3]}.tile.opentopomap.org/${z}/${x}/${y}.png`},
  };
  let googleSession = null, googleKey = null;
  // Google Maps (legal, cu cheie proprie + facturare): Map Tiles API.
  // Pune cheia din aplicație; creează o sesiune și adaugă stratul "google".
  async function setGoogleKey(key, mapType = "satellite"){
    googleKey = key;
    try{
      const r = await fetch(`https://tile.googleapis.com/v1/createSession?key=${key}`, {
        method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({mapType, language: "ro-RO", region: "RO"})
      });
      const j = await r.json(); googleSession = j.session;
      SOURCES.google = {label: "Google", max: 20, attr: "© Google",
        url: (x, y, z) => `https://tile.googleapis.com/v1/2dtiles/${z}/${x}/${y}?session=${googleSession}&key=${googleKey}`};
      return true;
    }catch(e){ return false; }
  }
  const TILES = SOURCES;

  // distanță în metri între două puncte GPS (Haversine)
  function distMeters(a, b){
    const R = 6371000, toR = Math.PI / 180;
    const dLat = (b.lat - a.lat) * toR, dLng = (b.lng - a.lng) * toR;
    const la1 = a.lat * toR, la2 = b.lat * toR;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  // azimut (grade, 0=N) de la a la b
  function bearing(a, b){
    const toR = Math.PI / 180, toD = 180 / Math.PI;
    const dLng = (b.lng - a.lng) * toR, la1 = a.lat * toR, la2 = b.lat * toR;
    const y = Math.sin(dLng) * Math.cos(la2);
    const x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dLng);
    return (Math.atan2(y, x) * toD + 360) % 360;
  }

    // transformă un șablon "https://host/{z}/{x}/{y}.png" într-o funcție de dale
  function tmpl(str){ return (x, y, z) => { const fy = Math.pow(2, z) - 1 - y; return str.replace("{z}", z).replace("{x}", x).replace("{-y}", fy).replace("{y}", y).replace("{s}", ["a","b","c"][(x+y)%3]); }; }
  return {create: el => new Map(el), distMeters, bearing, TILES, SOURCES, setGoogleKey, tmpl};
})();
