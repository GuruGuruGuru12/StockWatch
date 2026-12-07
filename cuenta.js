/* Cliente mínimo de Supabase (sin librerías, para que la página siga liviana).
 * Login con código temporal por correo: no hay contraseñas.
 * Lo usan la tienda (Mi cuenta, pedidos) y el panel de administrador.
 * La URL y la clave "anon" de config.js son públicas por diseño: la seguridad está en las
 * políticas de la base de datos (supabase/setup.sql).
 */
(function () {
  "use strict";
  const SB = (window.TIENDA || {}).supabase || {};
  const URL = (SB.url || "").replace(/\/$/, "");
  const KEY = SB.anonKey || "";
  const SES_KEY = "sesion-v1";

  const activo = !!(URL && KEY);
  let sesion = null;
  try { sesion = JSON.parse(localStorage.getItem(SES_KEY) || "null"); } catch { sesion = null; }

  function guardarSesion(s) {
    sesion = s ? { access_token: s.access_token, refresh_token: s.refresh_token,
      expira: Date.now() + (s.expires_in || 3600) * 1000, email: (s.user && s.user.email) || (sesion && sesion.email) || "",
      id: (s.user && s.user.id) || (sesion && sesion.id) || "" } : null;
    if (sesion) localStorage.setItem(SES_KEY, JSON.stringify(sesion)); else localStorage.removeItem(SES_KEY);
  }

  async function llamar(path, { method = "GET", body, auth = true, headers = {} } = {}) {
    const h = { apikey: KEY, "Content-Type": "application/json", ...headers };
    if (auth && sesion) h.Authorization = `Bearer ${await token()}`;
    const res = await fetch(URL + path, { method, headers: h, body: body == null ? undefined : JSON.stringify(body) });
    const txt = await res.text();
    let data = null;
    try { data = txt ? JSON.parse(txt) : null; } catch { data = txt; }
    if (!res.ok) {
      const msg = (data && (data.msg || data.message || data.error_description || data.error)) || `Error ${res.status}`;
      throw Object.assign(new Error(msg), { status: res.status, data });
    }
    return data;
  }

  // Renueva el acceso cuando está por vencer (la sesión dura mientras se use al menos cada pocas semanas).
  async function token() {
    if (!sesion) return KEY;
    if (Date.now() > sesion.expira - 60000) {
      try {
        const s = await llamar("/auth/v1/token?grant_type=refresh_token", { method: "POST", auth: false, body: { refresh_token: sesion.refresh_token } });
        guardarSesion(s);
      } catch (e) { guardarSesion(null); throw e; }
    }
    return sesion.access_token;
  }

  window.Cuenta = {
    activo,
    get sesion() { return sesion; },
    // 1) Pide el código: Supabase envía un correo con 8 dígitos (crea la cuenta si no existe).
    pedirCodigo: (email) => llamar("/auth/v1/otp", { method: "POST", auth: false, body: { email: email.trim().toLowerCase(), create_user: true } }),
    // 2) Verifica el código y deja la sesión iniciada en este dispositivo.
    async verificar(email, codigo) {
      const s = await llamar("/auth/v1/verify", { method: "POST", auth: false,
        body: { type: "email", email: email.trim().toLowerCase(), token: String(codigo).replace(/\D/g, "") } });
      guardarSesion(s);
      return s;
    },
    async salir() {
      try { if (sesion) await llamar("/auth/v1/logout", { method: "POST" }); } catch { /* igual se cierra aquí */ }
      guardarSesion(null);
    },
    // Acceso a tablas (PostgREST)
    rest: (path, opts = {}) => llamar("/rest/v1/" + path, opts),
    async perfil() {
      if (!sesion) return null;
      const r = await llamar(`/rest/v1/perfiles?id=eq.${sesion.id}&select=*`);
      return r && r[0] || null;
    },
  };
})();

// Código de acceso con una casilla por dígito. El input real queda encima,
// transparente, para que funcionen pegar el código y el autocompletado del celular.
(function () {
  const N = Number((window.TIENDA && window.TIENDA.supabase && window.TIENDA.supabase.digitos) || 8), MAX = Math.max(N, 10);
  function cajasCodigo(input) {
    if (input.dataset.cajas) return;
    input.dataset.cajas = "1";
    const wrap = document.createElement("div");
    wrap.className = "otp";
    const cajas = document.createElement("div");
    cajas.className = "otp-cajas";
    cajas.setAttribute("aria-hidden", "true");
    input.parentNode.insertBefore(wrap, input);
    wrap.append(cajas, input);
    input.classList.add("otp-input");
    input.maxLength = MAX;
    input.placeholder = "";
    input.setAttribute("aria-label", `Código de ${N} dígitos`);
    let enviado = "";
    const alFinal = () => { try { input.setSelectionRange(input.value.length, input.value.length); } catch { /* */ } };
    function pintar(e) {
      const v = input.value.replace(/\D/g, "").slice(0, MAX);
      if (v !== input.value) input.value = v;
      const n = Math.max(N, v.length);
      while (cajas.children.length < n) cajas.append(document.createElement("span"));
      while (cajas.children.length > n) cajas.lastChild.remove();
      const foco = document.activeElement === input;
      [...cajas.children].forEach((c, i) => {
        c.textContent = v[i] || "";
        c.classList.toggle("llena", !!v[i]);
        c.classList.toggle("corte", i === Math.ceil(N / 2) - 1);
        c.classList.toggle("activa", foco && i === Math.min(v.length, n - 1));
      });
      wrap.classList.toggle("completa", v.length >= N);
      // Al escribir el último dígito, entra solo (una vez por código).
      if (e && e.type === "input" && v.length === N && enviado !== v) {
        enviado = v;
        if (input.form && input.form.requestSubmit) input.form.requestSubmit();
        else input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      }
    }
    input.addEventListener("input", pintar);
    input.addEventListener("focus", (e) => { pintar(e); setTimeout(alFinal); });
    input.addEventListener("click", alFinal);
    input.addEventListener("keyup", alFinal);
    input.addEventListener("blur", pintar);
    pintar();
  }
  const buscar = (raiz) => raiz.querySelectorAll && raiz.querySelectorAll('input[autocomplete="one-time-code"]').forEach(cajasCodigo);
  buscar(document);
  new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => {
    if (n.nodeType !== 1) return;
    if (n.matches('input[autocomplete="one-time-code"]')) cajasCodigo(n); else buscar(n);
  }))).observe(document.documentElement, { childList: true, subtree: true });
})();

// Nombre de la tienda como logotipo: primera palabra destacada, el resto más liviano.
window.pintarMarca = function (h1, nombre) {
  if (!h1) return;
  nombre = String(nombre || h1.textContent).trim();
  const i = nombre.indexOf(" ");
  const a = document.createElement("span"); a.className = "marca-1"; a.textContent = i < 0 ? nombre : nombre.slice(0, i);
  h1.replaceChildren(a);
  if (i >= 0) { const b = document.createElement("span"); b.className = "marca-2"; b.textContent = nombre.slice(i + 1); h1.append(b); }
  h1.setAttribute("aria-label", nombre);
};
window.pintarMarca(document.getElementById("store-name"));
