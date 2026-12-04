"use strict";
// ======================================================================
//  Modul găsiri (finds.js): formularul de obiect găsit, poza (redimensionată)
//  și căutarea obiectului pe Google Images. Folosește App, DB, $, toast, beep
//  (globale din app.js) la momentul apelului.
// ======================================================================

function openFindForm(){
  if (!App.pos){ toast("Aștept semnal GPS…"); return; }
  $("#findNote").value = ""; $("#findPhotoPrev").style.display = "none"; $("#findPhoto").value = "";
  if ($("#findVdi")) $("#findVdi").value = "";
  document.querySelectorAll("#findDepth button.on, #findKind button.on").forEach(b => b.classList.remove("on"));
  try{ if (App._photoUrl) URL.revokeObjectURL(App._photoUrl); }catch(_){} App._photoUrl = ""; App._photo = null;
  $("#findWhere").textContent = `aici: ${App.pos.lat.toFixed(5)}, ${App.pos.lng.toFixed(5)} · ±${Math.round(App.pos.acc)} m`;
  show("#panelFind");
}
async function saveFind(){
  const vdiRaw = $("#findVdi") ? $("#findVdi").value.trim() : "";
  const depthEl = document.querySelector("#findDepth button.on");
  const kindEl = document.querySelector("#findKind button.on");
  const f = {id: uid(), lat: App.pos.lat, lng: App.pos.lng, acc: App.pos.acc, t: Date.now(),
             note: $("#findNote").value.trim(), photo: App._photo || null,
             vdi: (vdiRaw === "" ? null : vdiRaw),
             depth: depthEl ? depthEl.dataset.v : null,
             kind: kindEl ? kindEl.dataset.v : null,
             sessionId: (App.session ? App.session.id : (App.openSessionId || null))};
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
      // poză ca Blob binar (nu Base64) → mai puțină memorie în IndexedDB
      c.toBlob(b => {
        App._photo = b;
        try{ if (App._photoUrl) URL.revokeObjectURL(App._photoUrl); }catch(_){}
        App._photoUrl = b ? URL.createObjectURL(b) : "";
        const pv = $("#findPhotoPrev"); pv.src = App._photoUrl; pv.style.display = "block";
      }, "image/jpeg", 0.8);
    };
    img.src = r.result;
  };
  r.readAsDataURL(file);
}
// căutare obiect pe Google Images
function googleSearch(note){
  const q = (note && note.trim()) || "identificare obiect detector de metale";
  window.open("https://www.google.com/search?tbm=isch&q=" + encodeURIComponent(q), "_blank", "noopener");
}

const Finds = { openFindForm, saveFind, photoChosen, googleSearch };
