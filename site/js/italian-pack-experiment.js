/* Pittsburgh Italian Pack v6: four sauce designs at 25% each.
 * Older pages remain accessible with ?preview=1 and route regular traffic.
 * Deploy CRM italian-pack-v6 first. */
(function () {
  "use strict";
  var experiment = "italian-pack-v6";
  var variants = ["butcher-sauce", "free-sauce", "minimal-sauce", "butcher-free-sauce"];
  var routers = ["control", "grill-pan", "table", "butcher", "free", "minimal", "butcher-free"];
  var paths = {
    "butcher-sauce": "/shop/pittsburgh-italian-pack-butcher-sauce",
    "free-sauce": "/shop/pittsburgh-italian-pack-free-sauce",
    "minimal-sauce": "/shop/pittsburgh-italian-pack-minimal-sauce",
    "butcher-free-sauce": "/shop/pittsburgh-italian-pack-butcher-free-sauce"
  };
  var current = document.currentScript.getAttribute("data-variant");
  var query = new URLSearchParams(location.search);
  var preview = query.get("preview") === "1" ||
    !/^(www\.)?riccisausage\.com$/.test(location.hostname);
  var bot = /bot|crawler|spider|facebookexternalhit|HeadlessChrome/i.test(navigator.userAgent);
  var context = { experiment: experiment, variant: current, preview: preview, visitor: null, active: false };
  window.RicciItalianPackExperiment = context;
  if (preview || bot || (variants.indexOf(current) === -1 && routers.indexOf(current) === -1)) return;

  // Ads that promise free meatballs link with ?offer=free: pin to that page, outside the test.
  if (query.get("offer") === "free") {
    if (current !== "free-sauce") location.replace(paths["free-sauce"] + location.search + location.hash);
    return;
  }

  // Without persistent assignment, serve a sauce page outside the test.
  function fallback() {
    if (routers.indexOf(current) !== -1) {
      location.replace(paths["butcher-sauce"] + location.search + location.hash);
    }
  }

  var key = "ricci_italian_pack_v6";
  var saved;
  try {
    var cookie = document.cookie.split("; ").find(function (s) { return s.indexOf(key + "=") === 0; });
    if (cookie) saved = JSON.parse(decodeURIComponent(cookie.slice(key.length + 1)));
  } catch (_) {}
  if (!saved || variants.indexOf(saved.variant) === -1 || !/^[a-f0-9]{32}$/.test(saved.visitor)) {
    // No reliable persistent assignment means no experiment; the page still works.
    if (!window.crypto || !window.crypto.getRandomValues) return fallback();
    var bytes = new Uint8Array(17);
    window.crypto.getRandomValues(bytes);
    // Reject the remainder so every version has exactly equal probability.
    var draw = new Uint8Array(1);
    draw[0] = bytes[16];
    var limit = 256 - (256 % variants.length);
    while (draw[0] >= limit) window.crypto.getRandomValues(draw);
    saved = {
      visitor: Array.prototype.map.call(bytes.slice(0, 16), function (n) { return n.toString(16).padStart(2, "0"); }).join(""),
      variant: variants[draw[0] % variants.length]
    };
    try {
      document.cookie = key + "=" + encodeURIComponent(JSON.stringify(saved)) +
        "; Max-Age=7776000; Path=/; Domain=riccisausage.com; SameSite=Lax; Secure";
      if (!document.cookie.split("; ").some(function (s) { return s.indexOf(key + "=") === 0; })) return fallback();
    } catch (_) { return fallback(); }
  }
  context.variant = saved.variant;
  context.visitor = saved.visitor;
  if (current !== saved.variant) {
    // Preserve ad parameters. No public ?variant= override that could bias results.
    location.replace(paths[saved.variant] + location.search + location.hash);
    return;
  }
  context.active = true;
})();
