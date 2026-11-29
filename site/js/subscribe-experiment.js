/* LP-SUB tracking for shop/subscribe.html (CRM test "subscribe").
 * Variant = the live ?h= holiday key (expired keys fall back to "base"), so
 * each holiday round reports separately. No randomization: ads pick the page.
 * Must load after the HOLIDAYS script (it sets window.RicciHolidayKey).
 * Preview off-production or with ?preview=1. */
(function () {
  "use strict";
  var query = new URLSearchParams(location.search);
  if (query.get("h")) { try { sessionStorage.setItem("ricci_sub_offer", "1"); } catch (_) {} }
  var preview = query.get("preview") === "1" || !/^(www\.)?riccisausage\.com$/.test(location.hostname);
  var bot = /bot|crawler|spider|facebookexternalhit|HeadlessChrome/i.test(navigator.userAgent);
  var context = { experiment: "subscribe", variant: window.RicciHolidayKey || "base",
    preview: preview, visitor: null, active: false };
  window.RicciSubscribeExperiment = context;
  if (preview || bot || !window.crypto || !window.crypto.getRandomValues) return;
  var key = "ricci_lp_visitor", visitor;
  try {
    var c = document.cookie.split("; ").find(function (s) { return s.indexOf(key + "=") === 0; });
    if (c) visitor = c.slice(key.length + 1);
  } catch (_) {}
  if (!/^[a-f0-9]{32}$/.test(visitor || "")) {
    var b = new Uint8Array(16);
    window.crypto.getRandomValues(b);
    visitor = Array.prototype.map.call(b, function (n) { return n.toString(16).padStart(2, "0"); }).join("");
    try {
      document.cookie = key + "=" + visitor + "; Max-Age=7776000; Path=/; Domain=riccisausage.com; SameSite=Lax; Secure";
    } catch (_) { return; }
  }
  context.visitor = visitor;
  context.active = true;
})();
