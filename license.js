"use strict";
// ======================================================================
//  Modul licențiere / paywall (license.js) — DORMANT până activezi plata.
//  Separat de restul aplicației: aici stau prețurile, treptele și verificarea
//  dreptului la funcții. app.js apelează can()/requirePlan() ca până acum.
//
//  👉 CA SĂ PORNEȘTI PLATA: pune PAYWALL.enabled = true și completează CHECKOUT.
//     (Când lansezi public, verificarea se mută pe server — vezi sarcina 2.)
// ======================================================================

const PAYWALL = { enabled: false };                 // ⬅️ true = plata activă
const PRICES = { basic: "€9.99", full: "€29.99" };  // plată unică
const CHECKOUT = { basic: "", full: "" };           // link-urile Lemon Squeezy (le pui la activare)

// ce treaptă cere fiecare funcție: "basic" = și la €9.99, "full" = doar la €29.99
const FEATURES = {
  maps_hist: "basic", receive_tracks: "basic",
  car: "full", return_home: "full", save_tracks: "full",
  send_tracks: "full", predict: "full", overlay: "full", stats_adv: "full"
};

function currentPlan(){ try{ return localStorage.getItem("rm_plan") || "none"; }catch(e){ return "none"; } }
function trialLeftMs(){ try{ const t = +localStorage.getItem("rm_install") || Date.now(); return 10 * 24 * 3600 * 1000 - (Date.now() - t); }catch(e){ return 0; } }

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
  const left = trialLeftMs(), days = Math.max(0, Math.ceil(left / 86400000));
  const info = document.getElementById("payInfo");
  if (info) info.textContent = left > 0
    ? ("Probă gratuită: încă " + days + " zile cu tot inclus.")
    : "Perioada de probă s-a terminat. Alege o variantă ca să continui.";
  el.classList.add("show");
}
function buyPlan(tier){ const url = CHECKOUT[tier]; if (url){ location.href = url; } else { toast("Plata nu e activată încă."); } }

// namespace pentru acces grupat (License.can, License.requirePlan, …);
// numele globale de mai sus rămân pentru compatibilitate cu app.js.
const License = { PAYWALL, PRICES, CHECKOUT, FEATURES, currentPlan, trialLeftMs, can, requirePlan, showPay, buyPlan };
