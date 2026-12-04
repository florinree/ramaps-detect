"use strict";
// ======================================================================
//  Modul social (social.js): cont + prieteni + mesaje + trimitere trasee/obiecte
//  + poziții live pe hartă (serverul Remaps). Folosește App, $, show/hide, toast,
//  beep, vibrate, esc, requirePlan, importTrackText, buildGPX, shareTrack —
//  globale din app.js/license.js, rezolvate la momentul apelului.
// ======================================================================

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
      ${m.img ? `<img class="zoomable" src="${base}/${m.img}?k=${encodeURIComponent(Net.token)}">` : `<div class="noimg">${m.track ? "🧭" : "🔎"}</div>`}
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

const Social = { Net, api, netLoad, netSave, netRegister, netLogin, netLogout, netRender, loadFriends, addFriend, loadInbox, pollInbox, openFriend, openSend, updateBadge, pushLoc, pollFriendLocs };
