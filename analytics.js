/* Contador de visitas de Cloudflare Web Analytics (gratis, sin cookies ni datos personales).
 * Solo se activa si config.js trae el token en "analytics". Las visitas se ven en
 * dash.cloudflare.com > Analytics & Logs > Web Analytics.
 */
(function () {
  const t = String((window.TIENDA || {}).analytics || "").trim();
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(t)) return;
  const s = document.createElement("script");
  s.type = "module";
  s.defer = true;
  s.src = "https://static.cloudflareinsights.com/beacon.min.js";
  s.setAttribute("data-cf-beacon", JSON.stringify({ token: t }));
  document.head.append(s);
})();
