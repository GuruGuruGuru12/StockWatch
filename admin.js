/* Panel de administrador.
 * Seguridad: no hay contraseña en el código. Para guardar se necesita un token de GitHub con permiso
 * de escritura sobre el repositorio; sin él solo se puede mirar. El token se queda en este navegador
 * y solo se envía a api.github.com.
 * Los cambios se guardan en ajustes.json, que la sincronización diaria con Scry nunca toca.
 */
(function () {
  "use strict";
  const CFG = window.TIENDA || {};
  const REPO = CFG.repo || "";
  const RUTA = "ajustes.json";
  const API = `https://api.github.com/repos/${REPO}`;
  const TOKEN_KEY = "admin-token";
  const MAX_FILAS = 60;

  const $ = (s) => document.querySelector(s);
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (k === "value") n.value = v;
      else if (k === "checked") n.checked = !!v;
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat()) if (kid != null) n.append(kid);
    return n;
  };
  const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
  const CLP = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP", maximumFractionDigits: 0 });

  let token = "";
  let sha = null;          // versión de ajustes.json en GitHub (evita pisar cambios de otro dispositivo)
  let AJ = null;           // ajustes en edición
  let original = "";       // para saber si hay cambios sin guardar
  let stock = [];
  const C = window.Cuenta;
  const SUPA = !!(C && C.activo);   // con Supabase: login por código al correo; sin él: token de GitHub
  let version = null;              // "actualizado" de la fila de ajustes en Supabase
  const VACIO = { precios: {}, cambios: {}, destacadas: [], ocultas: [], extra: [], tienda: {} };
  const esVacio = (d) => ["precios", "cambios", "tienda"].every((k) => !d[k] || !Object.keys(d[k]).length) &&
    ["destacadas", "ocultas", "extra"].every((k) => !d[k] || !d[k].length);

  // ------------------------------------------------------------ GitHub
  async function gh(path, opts = {}) {
    const res = await fetch(API + path, {
      ...opts,
      headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28", ...(opts.headers || {}) },
    });
    if (!res.ok) {
      const err = new Error(`GitHub respondió ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return res.status === 204 ? null : res.json();
  }
  const b64encode = (str) => { const b = new TextEncoder().encode(str); let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
  const b64decode = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\n/g, "")), (c) => c.charCodeAt(0)));

  async function cargarAjustes() {
    if (SUPA) {
      const r = await C.rest("ajustes?id=eq.1&select=data,actualizado");
      version = r[0] ? r[0].actualizado : null;
      AJ = Object.assign({}, VACIO, (r[0] && r[0].data) || {});
      if (esVacio(AJ)) {  // primera vez: parte desde el ajustes.json que ya estaba publicado
        try { const j = await (await fetch("ajustes.json", { cache: "no-cache" })).json(); AJ = Object.assign({}, VACIO, j); } catch { /* sin archivo */ }
      }
      original = JSON.stringify(AJ);
      return;
    }
    try {
      const f = await gh(`/contents/${RUTA}?ref=main&_=${Date.now()}`);
      sha = f.sha;
      AJ = JSON.parse(b64decode(f.content));
    } catch (e) {
      if (e.status !== 404) throw e;
      sha = null;
      AJ = {};
    }
    AJ = Object.assign({ precios: {}, cambios: {}, destacadas: [], ocultas: [], extra: [], tienda: {} }, AJ);
    original = JSON.stringify(AJ);
  }

  async function guardar() {
    const btn = $("#guardar");
    btn.disabled = true;
    $("#save-msg").textContent = "Guardando…";
    leerTienda();
    if (SUPA) {
      try {
        const ahora = new Date().toISOString();
        const filtro = version ? `&actualizado=eq.${encodeURIComponent(version)}` : "";
        const r = await C.rest(`ajustes?id=eq.1${filtro}`, { method: "PATCH", headers: { Prefer: "return=representation" },
          body: { data: AJ, actualizado: ahora, actualizado_por: C.sesion.email } });
        if (!r || !r.length) throw Object.assign(new Error("conflicto"), { status: 409 });
        version = r[0].actualizado;
        original = JSON.stringify(AJ);
        $("#save-msg").textContent = "Guardado. La tienda ya muestra los cambios al recargar.";
      } catch (e) {
        $("#save-msg").textContent = e.status === 409
          ? "Otro administrador guardó cambios mientras editabas. Recarga el panel y vuelve a hacer el cambio."
          : `No se pudo guardar (${e.message}).`;
      }
      marcarCambios();
      return;
    }
    try {
      const body = { message: "Ajustes de la tienda desde el panel", content: b64encode(JSON.stringify(AJ, null, 2) + "\n"), branch: "main" };
      if (sha) body.sha = sha;
      const r = await gh(`/contents/${RUTA}`, { method: "PUT", body: JSON.stringify(body) });
      sha = r.content.sha;
      original = JSON.stringify(AJ);
      $("#save-msg").textContent = "Guardado. La página se actualiza en 1 o 2 minutos.";
    } catch (e) {
      $("#save-msg").textContent = e.status === 409
        ? "Los ajustes cambiaron en otro dispositivo. Recarga el panel y vuelve a hacer el cambio."
        : `No se pudo guardar (${e.message}). Revisa que el token tenga permiso "Contents: Read and write".`;
    }
    marcarCambios();
  }

  // ------------------------------------------------------------ Login
  async function entrar(t, recordar) {
    token = t.trim();
    $("#login-msg").textContent = "Verificando…";
    try {
      const repo = await gh("");
      if (!repo.permissions || !repo.permissions.push) throw Object.assign(new Error("sin permiso"), { status: 403 });
      await cargarAjustes();
    } catch (e) {
      token = "";
      sessionStorage.removeItem(TOKEN_KEY); localStorage.removeItem(TOKEN_KEY);
      $("#login-msg").textContent = e.status === 401 ? "Token inválido o vencido."
        : e.status === 403 || e.status === 404 ? "Ese token no tiene permiso de escritura sobre el repositorio de la tienda."
        : "No se pudo conectar con GitHub. Intenta de nuevo.";
      return;
    }
    (recordar ? localStorage : sessionStorage).setItem(TOKEN_KEY, token);
    await mostrarPanel();
  }

  // ---------- Login por código al correo (Supabase)
  let correo = "";
  async function pedirCodigo() {
    correo = $("#email").value.trim();
    if (!correo) return;
    $("#login-msg").textContent = "Enviando código…";
    try {
      await C.pedirCodigo(correo);
      $("#paso-correo").hidden = true; $("#paso-codigo").hidden = false;
      $("#login-msg").textContent = `Enviamos un código a ${correo}.`;
      $("#codigo").focus();
    } catch (e) { $("#login-msg").textContent = e.captcha ? "No se pudo pasar la verificación anti-bots. Intenta de nuevo." : e.status === 429 ? "Espera un minuto antes de pedir otro código." : "No se pudo enviar el código."; }
  }
  async function verificarCodigo() {
    $("#login-msg").textContent = "Verificando…";
    try { await C.verificar(correo, $("#codigo").value); }
    catch { $("#login-msg").textContent = "Código incorrecto o vencido."; return; }
    await entrarSupa();
  }
  async function entrarSupa() {
    let p;
    try { p = await C.perfil(); } catch { await C.salir(); $("#login-msg").textContent = "Tu sesión venció. Entra de nuevo."; return; }
    if (!p || p.rol !== "admin") {
      $("#login-msg").textContent = "Tu cuenta existe, pero no es administradora. Pide a un administrador que te dé acceso en la pestaña Usuarios.";
      await C.salir();
      $("#paso-correo").hidden = false; $("#paso-codigo").hidden = true;
      return;
    }
    await cargarAjustes();
    mostrarPanel();
  }
  async function mostrarPanel() {
    $("#login").hidden = true;
    $("#panel").hidden = false;
    $("#logout").hidden = false;
    $("#login-msg").textContent = "";
    for (const b of document.querySelectorAll("[data-solo-supa]")) b.hidden = !SUPA;
    await cargarStock();
    llenarTienda();
    renderFilas();
    renderExtras();
    marcarCambios();
  }

  // ---------- Pedidos y usuarios (solo con Supabase)
  const ESTADOS = ["pendiente", "confirmado", "pagado", "enviado", "entregado", "cancelado"];
  async function renderPedidos() {
    const filtro = $("#p-estado").value;
    $("#p-status").textContent = "Cargando…";
    try {
      const pedidos = await C.rest(`pedidos?select=*&order=creado.desc&limit=200${filtro ? "&estado=eq." + filtro : ""}`);
      const ids = [...new Set(pedidos.map((x) => x.usuario))];
      const perfiles = ids.length ? await C.rest(`perfiles?select=id,email,nombre,telefono,comuna,direccion&id=in.(${ids.join(",")})`) : [];
      pedidosVistos = pedidos; perfilesVistos = perfiles;
      const porId = Object.fromEntries(perfiles.map((x) => [x.id, x]));
      $("#p-status").textContent = `${pedidos.length} pedidos${pedidos.length === 200 ? " (los 200 más recientes)" : ""}`;
      $("#pedidos").replaceChildren(...pedidos.map((x) => {
        const u = porId[x.usuario] || {};
        return el("li", { class: "adm-pedido" },
          el("div", { class: "adm-pedido-head" }, el("b", {}, `#${x.id}`), ` · ${new Date(x.creado).toLocaleString("es-CL")} · `,
            el("b", {}, CLP.format(x.total)),
            el("select", { "aria-label": "Estado", onchange: async (e) => {
              try { await C.rest(`pedidos?id=eq.${x.id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: { estado: e.target.value } }); }
              catch { e.target.value = x.estado; $("#p-status").textContent = "No se pudo cambiar el estado."; }
            } }, ESTADOS.map((s) => el("option", { value: s, selected: s === x.estado }, s[0].toUpperCase() + s.slice(1))))),
          el("div", {}, [x.nombre || u.nombre, u.email, u.telefono, x.comuna || [u.direccion, u.comuna].filter(Boolean).join(", ")].filter(Boolean).join(" · ")),
          x.nota ? el("div", { class: "adm-note" }, x.nota) : null,
          el("small", {}, x.items.map((i) => `${i.cantidad} x ${i.nombre} (${i.detalle})`).join(" · ")),
          revisarPrecios(x));
      }));
    } catch (e) { $("#p-status").textContent = "No se pudieron cargar los pedidos."; }
  }
  // Los precios del pedido los calcula el navegador del cliente: aquí se comparan con los de hoy.
  function precioActual(sku) {
    if (AJ.precios[sku] != null && AJ.precios[sku] !== "") return parseInt(AJ.precios[sku], 10) || 0;
    const e = AJ.extra.find((y) => y.sku === sku);
    if (e) return parseInt(e.precio, 10) || 0;
    const r = stock.find((y) => y.sku === sku);
    return r ? parseInt(r.precio, 10) || 0 : null;
  }
  function revisarPrecios(x) {
    const items = Array.isArray(x.items) ? x.items : [];
    const suma = items.reduce((t, i) => t + (parseInt(i.cantidad, 10) || 0) * (parseInt(i.precio, 10) || 0), 0);
    const avisos = [];
    if (suma !== x.total) avisos.push(`el total (${CLP.format(x.total)}) no calza con la suma de las cartas (${CLP.format(suma)})`);
    const distintos = items.filter((i) => { const p = precioActual(i.sku); return p != null && p > 0 && p !== i.precio; });
    if (distintos.length) avisos.push(`precio distinto al actual en: ${distintos.map((i) => `${i.nombre} (${CLP.format(i.precio || 0)} vs ${CLP.format(precioActual(i.sku))})`).join(", ")}`);
    return avisos.length ? el("p", { class: "adm-alerta" }, "Revisa antes de cobrar: " + avisos.join("; ") + ".") : null;
  }
  let pedidosVistos = [], perfilesVistos = [];
  function exportarPedidos() {
    const porId = Object.fromEntries(perfilesVistos.map((u) => [u.id, u]));
    const q = (v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`.replace(/^"([=+\-@])/, '"\'$1');
    const filas = [["pedido", "fecha", "estado", "total", "nombre", "correo", "telefono", "entrega", "nota", "cartas"]]
      .concat(pedidosVistos.map((x) => { const u = porId[x.usuario] || {};
        return [x.id, x.creado, x.estado, x.total, x.nombre || u.nombre, u.email, u.telefono, x.comuna, x.nota,
          (x.items || []).map((i) => `${i.cantidad} x ${i.nombre} (${i.detalle}) ${i.precio}`).join(" | ")]; }));
    const csv = "\ufeff" + filas.map((f) => f.map(q).join(",")).join("\r\n");
    const a = el("a", { href: URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" })),
      download: `pedidos-${new Date().toISOString().slice(0, 10)}.csv` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function renderUsuarios() {
    $("#u-status").textContent = "Cargando…";
    try {
      const us = await C.rest("perfiles?select=*&order=creado.desc");
      const q = norm($("#u-q").value);
      const lista = us.filter((u) => !q || norm(`${u.email} ${u.nombre}`).includes(q));
      $("#u-status").textContent = `${us.length} cuentas (${us.filter((u) => u.rol === "admin").length} administradores)`;
      $("#usuarios").replaceChildren(...lista.slice(0, 200).map((u) => el("li", {},
        el("span", {}, el("b", {}, u.email), u.nombre ? ` · ${u.nombre}` : "", ` · desde ${new Date(u.creado).toLocaleDateString("es-CL")}`),
        u.id === C.sesion.id ? el("span", { class: "adm-note" }, "Tú (administrador)")
          : el("select", { "aria-label": "Rol", onchange: async (e) => {
            try { await C.rest(`perfiles?id=eq.${u.id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: { rol: e.target.value } }); renderUsuarios(); }
            catch { e.target.value = u.rol; $("#u-status").textContent = "No se pudo cambiar el rol."; }
          } }, el("option", { value: "cliente", selected: u.rol === "cliente" }, "Cliente"), el("option", { value: "admin", selected: u.rol === "admin" }, "Administrador"))
      )));
    } catch { $("#u-status").textContent = "No se pudieron cargar las cuentas."; }
  }

  async function renderDeseadas() {
    $("#d-status").textContent = "Cargando…";
    try {
      const ds = await C.rest("deseadas?select=nombre,edicion");
      const cuenta = new Map();
      for (const d of ds) { const k = d.nombre.trim(); cuenta.set(k, (cuenta.get(k) || 0) + 1); }
      const enStock = new Set(stock.filter((r) => (parseInt(r.cantidad, 10) || 0) > 0).flatMap((r) => [norm(r.nombre), norm(r.nombre_en)]));
      const lista = [...cuenta.entries()].sort((a, b) => b[1] - a[1]);
      $("#d-status").textContent = `${ds.length} deseos de ${lista.length} cartas distintas`;
      $("#deseadas").replaceChildren(...lista.slice(0, 300).map(([n, c]) => el("li", {},
        el("span", {}, el("b", {}, n), ` · ${c} ${c === 1 ? "cliente" : "clientes"}`),
        el("span", { class: "adm-note" }, enStock.has(norm(n)) ? "En stock" : "Sin stock"))));
    } catch { $("#d-status").textContent = "No se pudieron cargar (¿se corrió supabase/02-mi-cuenta.sql?)."; }
  }

  function salir() {
    if (hayCambios() && !confirmarSalida()) return;
    sessionStorage.removeItem(TOKEN_KEY); localStorage.removeItem(TOKEN_KEY);
    if (SUPA) C.salir().finally(() => location.reload()); else location.reload();
  }
  // Sin diálogos del navegador: un segundo clic confirma.
  let avisoSalida = 0;
  function confirmarSalida() {
    if (Date.now() - avisoSalida < 5000) return true;
    avisoSalida = Date.now();
    $("#save-msg").textContent = "Tienes cambios sin guardar. Presiona \"Cerrar sesión\" otra vez para salir igual.";
    return false;
  }

  // ------------------------------------------------------------ Stock
  function parseCSV(text) {
    const rows = []; let row = [], field = "", q = false;
    text = text.replace(/^﻿/, "");
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; } else field += c; }
      else if (c === '"') q = true;
      else if (c === ",") { row.push(field); field = ""; }
      else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(field); rows.push(row); row = []; field = ""; }
      else field += c;
    }
    if (field !== "" || row.length) { row.push(field); rows.push(row); }
    const ne = rows.filter((r) => r.some((x) => x.trim() !== ""));
    if (!ne.length) return [];
    const head = ne[0].map((h) => norm(h));
    return ne.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] || "").trim()])));
  }

  async function cargarStock() {
    $("#q-status").textContent = "Cargando stock…";
    // stock.json (liviano) si existe; "no-cache" pregunta a GitHub si cambió y solo baja lo nuevo.
    const url = CFG.stockUrl || "stock.csv";
    let filas = null;
    if (url === "stock.csv") {
      try {
        const r = await fetch("stock.json", { cache: "no-cache" });
        if (r.ok) {
          const { cols, rows } = await r.json();
          filas = rows.map((row) => { const o = {}; cols.forEach((c, i) => { o[norm(c)] = row[i] || ""; }); return o; });
        }
      } catch { /* sigue con el CSV */ }
    }
    if (!filas) filas = parseCSV(await (await fetch(url, { cache: "no-cache" })).text());
    stock = filas.filter((r) => r.nombre && r.sku).map((r) => {
      r.acabado = r.acabado || (/^s/i.test(r.foil) ? "Foil" : "Normal");
      r.edicion = (r.edicion || "").toLowerCase();
      return r;
    });
  }

  // Vista de una carta: fila original de Scry + cambios hechos a mano
  const CAMPOS = ["juego", "nombre", "edicion", "numero", "idioma", "condicion", "acabado", "cantidad", "imagen", "notas"];
  function vista(raw, extra) {
    const r = extra ? raw : Object.assign({}, raw, AJ.cambios[raw.sku] || {});
    return {
      raw, extra, sku: r.sku, nombre: r.nombre, edicion: r.edicion || "", numero: r.numero, idioma: r.idioma, cond: r.condicion,
      acabado: r.acabado || (/^s/i.test(r.foil) ? "Foil" : "Normal"), cantidad: parseInt(r.cantidad, 10) || 0,
      precio: parseInt(raw.precio, 10) || 0, editada: !extra && !!AJ.cambios[raw.sku],
      busca: norm(`${r.nombre} ${raw.nombre} ${r.edicion} ${r.sku}`),
    };
  }

  function todas() {
    return stock.map((r) => vista(r, false)).concat(AJ.extra.map((r) => vista(r, true)));
  }

  function renderFilas() {
    const q = norm($("#q").value), filtro = $("#q-filtro").value;
    const dest = new Set(AJ.destacadas), ocul = new Set(AJ.ocultas);
    const lista = todas().filter((r) =>
      (!q || r.busca.includes(q)) &&
      (!filtro || (filtro === "precio" && AJ.precios[r.sku] != null) || (filtro === "editada" && r.editada) || (filtro === "destacada" && dest.has(r.sku)) ||
        (filtro === "oculta" && ocul.has(r.sku)) || (filtro === "extra" && r.extra)));
    $("#q-status").textContent = lista.length > MAX_FILAS
      ? `${lista.length} coincidencias: se muestran las primeras ${MAX_FILAS}. Escribe más para afinar.`
      : `${lista.length} coincidencias`;
    $("#filas").replaceChildren(...lista.slice(0, MAX_FILAS).map((r) => {
      const precioWeb = AJ.precios[r.sku];
      return el("tr", { class: ocul.has(r.sku) ? "adm-oculta" : null },
        el("td", {}, el("b", {}, r.nombre), el("br"), el("small", {}, r.sku + (r.extra ? " · agregada a mano" : r.editada ? " · editada" : ""))),
        el("td", {}, [r.edicion && `${r.edicion.toUpperCase()} #${r.numero || ""}`, r.idioma, r.cond, r.acabado].filter(Boolean).join(" · ")),
        el("td", {}, String(r.cantidad)),
        el("td", {}, r.extra ? "—" : r.precio ? CLP.format(r.precio) : "—"),
        el("td", {}, el("input", { type: "number", min: "0", step: "100", class: "adm-precio", value: r.extra ? (r.precio || "") : (precioWeb ?? ""),
          placeholder: r.extra ? "" : "igual a Scry", "aria-label": "Precio web",
          onchange: (e) => {
            const v = e.target.value.trim();
            if (r.extra) { const x = AJ.extra.find((y) => y.sku === r.sku); if (x) x.precio = v; }
            else if (v === "") delete AJ.precios[r.sku]; else AJ.precios[r.sku] = parseInt(v, 10);
            marcarCambios();
          } })),
        el("td", {}, el("input", { type: "checkbox", checked: dest.has(r.sku), "aria-label": "Destacada",
          onchange: (e) => { toggle(AJ.destacadas, r.sku, e.target.checked); marcarCambios(); } })),
        el("td", {}, el("input", { type: "checkbox", checked: ocul.has(r.sku), "aria-label": "Ocultar",
          onchange: (e) => { toggle(AJ.ocultas, r.sku, e.target.checked); marcarCambios(); renderFilas(); } })),
        el("td", {}, el("button", { type: "button", class: "adm-secondary", onclick: () => abrirEditor(r) }, "Editar"))
      );
    }));
  }
  function toggle(arr, v, on) { const i = arr.indexOf(v); if (on && i < 0) arr.push(v); if (!on && i >= 0) arr.splice(i, 1); }

  // ------------------------------------------------------------ Editor de carta
  let editando = null;
  function abrirEditor(v) {
    editando = v;
    const f = $("#form-edit");
    const actual = v.extra ? v.raw : Object.assign({}, v.raw, AJ.cambios[v.sku] || {});
    for (const k of CAMPOS) f.elements[k].value = actual[k] ?? "";
    f.elements.acabado.value = v.acabado;
    f.elements.condicion.value = actual.condicion || "NM";
    f.elements.precio.value = v.extra ? (v.raw.precio || "") : (AJ.precios[v.sku] ?? "");
    f.elements.precio.placeholder = v.extra ? "" : (v.precio ? String(v.precio) : "");
    $("#edit-titulo").textContent = `Editar: ${v.nombre}`;
    $("#edit-reset").hidden = v.extra || (!AJ.cambios[v.sku] && AJ.precios[v.sku] == null);
    $("#edit-aviso").textContent = v.extra
      ? "Carta agregada a mano."
      : "Los datos vienen de Scry. Lo que cambies aquí se mantiene aunque Scry se actualice. " +
        "Ojo: si cambias la cantidad, esta carta deja de seguir el stock de Scry hasta que uses \"Volver a los datos de Scry\".";
    $("#editor").showModal();
  }
  function aplicarEditor(ev) {
    ev.preventDefault();
    const v = editando, f = $("#form-edit");
    const d = {};
    for (const k of CAMPOS) d[k] = f.elements[k].value.trim();
    d.edicion = d.edicion.toLowerCase();
    d.juego = (d.juego || "MTG").toUpperCase();
    const precio = f.elements.precio.value.trim();
    if (v.extra) {
      Object.assign(v.raw, d, { precio, foil: d.acabado === "Normal" ? "no" : "si" });
    } else {
      const base = v.raw, cambio = {};
      for (const k of CAMPOS) if (String(base[k] ?? "") !== d[k]) cambio[k] = d[k];
      if (Object.keys(cambio).length) AJ.cambios[v.sku] = cambio; else delete AJ.cambios[v.sku];
      if (precio === "") delete AJ.precios[v.sku]; else AJ.precios[v.sku] = parseInt(precio, 10);
    }
    $("#editor").close();
    renderFilas(); renderExtras(); marcarCambios();
    $("#save-msg").textContent = "Cambio listo. Presiona \"Guardar cambios\" para publicarlo.";
  }
  function resetEditor() {
    delete AJ.cambios[editando.sku];
    delete AJ.precios[editando.sku];
    $("#editor").close();
    renderFilas(); marcarCambios();
    $("#save-msg").textContent = "La carta vuelve a los datos de Scry al guardar.";
  }

  // ------------------------------------------------------------ Cartas extra
  function renderExtras() {
    $("#extras").replaceChildren(...(AJ.extra.length ? AJ.extra.map((r, i) => el("li", {},
      el("span", {}, `${r.nombre} · ${[r.edicion && r.edicion.toUpperCase(), r.idioma, r.condicion, r.acabado].filter(Boolean).join(" · ")} · ${r.cantidad} disp. · ${r.precio ? CLP.format(r.precio) : "precio automático"}`),
      el("button", { type: "button", onclick: () => { AJ.extra.splice(i, 1); toggle(AJ.destacadas, r.sku, false); renderExtras(); renderFilas(); marcarCambios(); } }, "Quitar")
    )) : [el("li", { class: "adm-note" }, "Todavía no agregas cartas a mano.")]));
  }

  function agregarExtra(ev) {
    ev.preventDefault();
    const d = Object.fromEntries(new FormData(ev.target).entries());
    const foil = d.acabado !== "Normal";
    AJ.extra.push({
      juego: (d.juego || "MTG").toUpperCase(), nombre: d.nombre.trim(), edicion: d.edicion.trim().toLowerCase(), numero: d.numero.trim(),
      idioma: d.idioma, condicion: d.condicion, foil: foil ? "si" : "no", acabado: d.acabado, precio: d.precio, cantidad: d.cantidad,
      imagen: d.imagen.trim(), notas: d.notas.trim(), sku: "EXTRA-" + Date.now().toString(36), fecha: new Date().toISOString(),
    });
    ev.target.reset();
    renderExtras(); renderFilas(); marcarCambios();
    $("#save-msg").textContent = "Carta agregada a la lista. Presiona \"Guardar cambios\" para publicarla.";
  }

  // ------------------------------------------------------------ Importar
  let impFilas = [];
  const foilDe = (a) => (a && a !== "Normal" ? "F" : "N");
  const claveImp = (r) => (r.edicion && r.numero
    ? [r.edicion.toLowerCase(), norm(r.numero), r.idioma, r.condicion, foilDe(r.acabado)]
    : [norm(r.nombre), r.edicion || "", r.idioma, r.condicion, foilDe(r.acabado)]).join("|");
  async function impLeer() {
    const f = $("#imp-archivo").files[0];
    let texto = $("#imp-texto").value, nombre = "";
    if (f) {
      if (f.size > 20 * 1024 * 1024) { $("#imp-msg").textContent = "El archivo es muy grande (máximo 20 MB)."; return; }
      texto = await f.text(); nombre = f.name;
    }
    if (!texto.trim()) { $("#imp-msg").textContent = "Sube un archivo o pega una lista."; return; }
    let res;
    try { res = window.ImportadorCartas.leer(texto, nombre); }
    catch (e) { $("#imp-msg").textContent = "No se pudo leer: " + e.message; return; }
    if (!res.filas.length) { $("#imp-msg").textContent = `Leí el archivo como ${res.formato}, pero no encontré cartas. ¿Tiene una columna de nombre?`; return; }
    // Duplicados contra Scry (por impresión o por nombre) y contra las agregadas a mano
    const enScry = new Map(), enExtra = new Map();
    for (const r of stock) {
      const base = { nombre: r.nombre, edicion: r.edicion, numero: r.numero, idioma: (r.idioma || "EN").toUpperCase(), condicion: r.condicion, acabado: r.acabado };
      enScry.set(claveImp(base), r);
      if (r.nombre_en) enScry.set(claveImp({ ...base, nombre: r.nombre_en, edicion: "", numero: "" }), r);
      enScry.set(claveImp({ ...base, edicion: "", numero: "" }), r);
    }
    for (const r of AJ.extra) enExtra.set(claveImp(r), r);
    impFilas = res.filas.map((r) => {
      const k = claveImp(r);
      const scry = enScry.get(k), extra = enExtra.get(k);
      return { ...r, incluir: true, scry, extra };
    });
    $("#imp-msg").textContent = `Formato detectado: ${res.formato}. ${impFilas.length} cartas distintas.`;
    impPintar();
  }
  function impEstado(r) {
    if (r.extra) return { txt: `Ya agregada a mano (${r.extra.cantidad})`, cls: "adm-warn" };
    if (r.scry) return { txt: `Ya en Scry (${r.scry.cantidad} disp.)`, cls: "adm-warn" };
    return { txt: "Nueva", cls: "adm-ok" };
  }
  function impPintar() {
    $("#imp-preview").hidden = false;
    const MAX = 500;
    $("#imp-filas").replaceChildren(...impFilas.slice(0, MAX).map((r) => {
      const e = impEstado(r);
      return el("tr", { class: r.incluir ? null : "adm-oculta" },
        el("td", {}, el("input", { type: "checkbox", checked: r.incluir, "aria-label": "Incluir", onchange: (ev) => { r.incluir = ev.target.checked; impResumen(); ev.target.closest("tr").classList.toggle("adm-oculta", !r.incluir); } })),
        el("td", {}, el("b", {}, r.nombre)),
        el("td", {}, r.edicion ? `${r.edicion.toUpperCase()}${r.numero ? " #" + r.numero : ""}` : "—"),
        el("td", {}, r.idioma), el("td", {}, r.condicion), el("td", {}, r.acabado),
        el("td", {}, el("input", { type: "number", min: "1", class: "adm-precio adm-cant", value: r.cantidad, "aria-label": "Cantidad",
          onchange: (ev) => { r.cantidad = Math.max(1, parseInt(ev.target.value, 10) || 1); impResumen(); } })),
        el("td", {}, el("input", { type: "number", min: "0", step: "100", class: "adm-precio", value: r.precio, placeholder: "auto", "aria-label": "Precio",
          onchange: (ev) => { r.precio = ev.target.value.trim(); } })),
        el("td", { class: e.cls }, e.txt));
    }));
    if (impFilas.length > MAX) $("#imp-filas").append(el("tr", {}, el("td", { colspan: "9", class: "adm-note" }, `Se muestran ${MAX} de ${impFilas.length}; las demás también se importan.`)));
    impResumen();
  }
  function impResumen() {
    const sel = impFilas.filter((r) => r.incluir);
    const scry = $("#imp-scry").value, extra = $("#imp-extra").value;
    const n = sel.filter((r) => !(r.scry && !r.extra && scry === "omitir") && !(r.extra && extra === "omitir"));
    const unidades = n.reduce((t, r) => t + r.cantidad, 0);
    $("#imp-resumen").textContent = `${n.length} cartas (${unidades} unidades) se van a agregar` +
      (sel.length - n.length ? ` · ${sel.length - n.length} se omiten por estar repetidas` : "");
    $("#imp-aplicar").disabled = !n.length;
  }
  function impAplicar() {
    const scry = $("#imp-scry").value, modoExtra = $("#imp-extra").value;
    const precioDef = $("#imp-precio").value.trim();
    let nuevas = 0, actualizadas = 0;
    const ahora = new Date().toISOString();
    for (const r of impFilas) {
      if (!r.incluir) continue;
      if (r.extra) {
        if (modoExtra === "omitir") continue;
        const cant = modoExtra === "sumar" ? (parseInt(r.extra.cantidad, 10) || 0) + r.cantidad : r.cantidad;
        r.extra.cantidad = String(cant);
        if (r.precio) r.extra.precio = r.precio;
        actualizadas++;
        continue;
      }
      if (r.scry && scry === "omitir") continue;
      AJ.extra.push({
        juego: "MTG", nombre: r.nombre, edicion: r.edicion, numero: r.numero, idioma: r.idioma, condicion: r.condicion,
        foil: r.acabado === "Normal" ? "no" : "si", acabado: r.acabado, precio: r.precio || precioDef, cantidad: String(r.cantidad),
        imagen: r.imagen || "", notas: r.notas || "", sku: "EXTRA-" + Date.now().toString(36) + "-" + (nuevas + actualizadas).toString(36), fecha: ahora,
      });
      nuevas++;
    }
    impFilas = [];
    $("#imp-preview").hidden = true; $("#imp-texto").value = ""; $("#imp-archivo").value = "";
    renderExtras(); renderFilas(); marcarCambios();
    $("#imp-msg").textContent = `Listo: ${nuevas} cartas nuevas y ${actualizadas} actualizadas. Presiona "Guardar cambios" para publicarlas.`;
  }

  // ------------------------------------------------------------ Tienda
  const CAMPOS_TIENDA = ["lema", "aviso", "notaPedido", "whatsapp", "tasaUSD", "pagoEnvio"];
  function llenarTienda() {
    const f = $("#form-tienda");
    for (const k of CAMPOS_TIENDA) { f.elements[k].value = AJ.tienda[k] ?? ""; if (CFG[k] != null) f.elements[k].placeholder = String(CFG[k]); }
  }
  function leerTienda() {
    const f = $("#form-tienda"); const t = {};
    for (const k of CAMPOS_TIENDA) {
      const v = f.elements[k].value.trim();
      if (v !== "") t[k] = k === "tasaUSD" ? Number(v) : k === "whatsapp" ? v.replace(/\D/g, "") : v;
    }
    AJ.tienda = t;
  }

  // ------------------------------------------------------------ Estado
  function hayCambios() { if (!AJ) return false; leerTienda(); return JSON.stringify(AJ) !== original; }
  function marcarCambios() {
    const c = hayCambios();
    $("#guardar").disabled = !c;
    $("#pendientes").textContent = c ? "Cambios sin guardar" : "";
  }

  // ------------------------------------------------------------ Inicio
  document.addEventListener("DOMContentLoaded", () => {
    if (CFG.nombre) window.pintarMarca($("#store-name"), CFG.nombre);
    $("#login-supa").hidden = !SUPA; $("#login-token").hidden = SUPA;
    $("#enviar-codigo").addEventListener("click", pedirCodigo);
    $("#email").addEventListener("keydown", (e) => { if (e.key === "Enter") pedirCodigo(); });
    $("#verificar").addEventListener("click", verificarCodigo);
    $("#codigo").addEventListener("keydown", (e) => { if (e.key === "Enter") verificarCodigo(); });
    $("#otro-correo").addEventListener("click", () => { $("#paso-correo").hidden = false; $("#paso-codigo").hidden = true; $("#login-msg").textContent = ""; });
    $("#p-estado").addEventListener("change", renderPedidos);
    $("#p-exportar").addEventListener("click", exportarPedidos);
    $("#u-q").addEventListener("input", () => renderUsuarios());
    $("#entrar").addEventListener("click", () => entrar($("#token").value, $("#recordar").checked));
    $("#token").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#entrar").click(); });
    $("#logout").addEventListener("click", salir);
    $("#guardar").addEventListener("click", guardar);
    let deb;
    $("#q").addEventListener("input", () => { clearTimeout(deb); deb = setTimeout(renderFilas, 200); });
    $("#q-filtro").addEventListener("change", renderFilas);
    $("#form-extra").addEventListener("submit", agregarExtra);
    $("#form-tienda").addEventListener("input", marcarCambios);
    $("#form-edit").addEventListener("submit", aplicarEditor);
    $("#imp-leer").addEventListener("click", impLeer);
    $("#imp-aplicar").addEventListener("click", impAplicar);
    $("#imp-scry").addEventListener("change", () => impFilas.length && impResumen());
    $("#imp-extra").addEventListener("change", () => impFilas.length && impResumen());
    $("#imp-todas").addEventListener("change", (e) => { for (const r of impFilas) r.incluir = e.target.checked; impPintar(); });
    $("#edit-cancel").addEventListener("click", () => $("#editor").close());
    $("#edit-reset").addEventListener("click", resetEditor);
    for (const b of document.querySelectorAll(".adm-bar .tabs button")) b.addEventListener("click", () => {
      for (const x of document.querySelectorAll(".adm-bar .tabs button")) x.classList.toggle("active", x === b);
      for (const p of document.querySelectorAll("[data-panel]")) p.hidden = p.dataset.panel !== b.dataset.tab;
      if (b.dataset.tab === "pedidos") renderPedidos();
      if (b.dataset.tab === "usuarios") renderUsuarios();
      if (b.dataset.tab === "deseadas") renderDeseadas();
    });
    window.addEventListener("beforeunload", (e) => { if (hayCambios()) { e.preventDefault(); e.returnValue = ""; } });
    if (SUPA) {
      // Con cuentas por correo ya no se usa el token de GitHub: se borra si quedó guardado de antes.
      localStorage.removeItem(TOKEN_KEY); sessionStorage.removeItem(TOKEN_KEY);
      if (C.sesion) entrarSupa();
      return;
    }
    const guardado = localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY);
    if (guardado) entrar(guardado, !!localStorage.getItem(TOKEN_KEY));
  });
})();
