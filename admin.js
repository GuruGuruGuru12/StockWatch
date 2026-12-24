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
      $("#login-msg").textContent = "Tu cuenta existe, pero no es administradora. Pide a un administrador que te dé acceso en la pestaña Clientes.";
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
    $("#avisos").hidden = !(SUPA && "serviceWorker" in navigator && "PushManager" in window);
    if (!$("#avisos").hidden) navigator.serviceWorker.getRegistration("./admin").then((r) => r && r.pushManager.getSubscription())
      .then((s) => { if (s && Notification.permission === "granted") $("#avisos").textContent = "🔔 Avisos activos"; }).catch(() => {});
    $("#login-msg").textContent = "";
    for (const b of document.querySelectorAll("[data-solo-supa]")) b.hidden = !SUPA;
    await Promise.all([cargarStock(), cargarReservas()]);
    llenarTienda(); llenarModos();
    leerTienda(); original = JSON.stringify(AJ);  // mismo contenido en el orden del formulario: no cuenta como cambio
    renderFilas();
    renderExtras();
    marcarCambios();
    if (SUPA) { document.querySelector('.adm-bar .tabs [data-tab="pedidos"]').click(); contarPorAtender(); }
    avisoSync();
  }

  // ---------- Pedidos y usuarios (solo con Supabase)
  const ESTADOS = ["pendiente", "confirmado", "pagado", "enviado", "entregado", "cancelado"];
  const POR_ATENDER = ["pendiente", "confirmado", "pagado"];
  const NOMBRE = (s) => s[0].toUpperCase() + s.slice(1);
  // Con envío, la entrega se guarda como "<texto de la entrega>: <dirección>" (aviso-pedido).
  const esEnvio = (x) => (CFG.entregas || []).some((e) => e.pideDireccion && (x.comuna || "").startsWith(e.texto)) || /^env[ií]o/i.test(x.comuna || "");
  function siguiente(x) {
    if (ABIERTOS.includes(x.estado)) return "pagado";
    if (x.estado === "pagado") return esEnvio(x) ? "enviado" : "entregado";
    if (x.estado === "enviado") return "entregado";
    return null;
  }
  // WhatsApp acepta el número con código de país; un celular chileno de 9 dígitos se completa con 56.
  function linkWhatsapp(tel, texto) {
    let n = String(tel || "").replace(/\D/g, "");
    if (/^9\d{8}$/.test(n)) n = "56" + n;
    return n.length >= 8 ? `https://wa.me/${n}?text=${encodeURIComponent(texto)}` : null;
  }
  async function contarPorAtender() {
    try {
      const r = await C.rest(`pedidos?select=id&estado=in.(${POR_ATENDER.join(",")})&limit=200`);
      $("#n-pedidos").textContent = r.length + (await leerScry().catch(() => [])).filter(scryPorAtender).length || "";
    } catch { /* sin contador */ }
  }
  // Pedidos pagados de Scry: los copia ventas_scry.py y aquí solo se miran (la API de Scry no deja cambiarlos).
  const leerScry = () => C.rest("ventas_scry?select=*&order=pedida.desc.nullslast&limit=200");
  // Scry manda el estado como texto; vacío = todavía no llega (falta el SQL 18 o la próxima copia).
  const scryPorAtender = (v) => !!v.estado && !/complet|entregad|recibid|finaliz|cerrad|cancel/i.test(v.estado);
  // Misma forma que un pedido de la tienda, para que la búsqueda y el CSV sirvan igual.
  const pedidoScry = (v) => ({ scry: v, id: v.referencia || `Scry ${v.id}`, creado: v.pedida, estado: v.estado || "Pagado", total: v.total,
    items: (v.items || []).map((i) => ({ cantidad: i.quantity, nombre: i.name, precio: i.unit_price_clp,
      detalle: [i.set_code, i.collector_number && "#" + i.collector_number, i.condition, i.language && i.language.toUpperCase(),
        i.finish && i.finish !== "nonfoil" && NOMBRE(i.finish), i.origin === "extension" && "ampliación"].filter(Boolean).join(" · ") })) });
  async function cambiarEstado(x, nuevo) {
    const antes = x.estado;
    try {
      await C.rest(`pedidos?id=eq.${x.id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: { estado: nuevo } });
    } catch { $("#save-msg").textContent = `No se pudo cambiar el pedido #${x.id}. Intenta de nuevo.`; renderPedidos(); return; }
    x.estado = nuevo;
    const vendido = (s) => ["pagado", "enviado", "entregado"].includes(s);
    $("#save-msg").textContent = HORAS_RESERVA && nuevo === "cancelado" ? `Pedido #${x.id} cancelado: sus cartas vuelven a la tienda.`
      : HORAS_RESERVA && vendido(nuevo) && !vendido(antes) ? `Pedido #${x.id} ${nuevo}: sus cartas quedan en "Pendientes de bajar en Scry".`
      : `Pedido #${x.id}: ${NOMBRE(nuevo)}.`;
    await cargarReservas(); renderFilas();
    renderPedidos(); contarPorAtender();
  }
  // La pestaña la dibuja pedidos-ui.js (panel-pedidos/, con Astryx). Aquí van los datos y las reglas.
  let debP;
  const ped = { filtro: "atender", busqueda: "", mensaje: "", vencen: "", pedidos: [], vacio: "", porBajar: [], mensajeScry: "",
    filtros: [["atender", "Por atender"], ["todos", "Todos los estados"], ["scry", "Solo Scry"], ["pendiente", "Pendientes"], ["confirmado", "Confirmados"], ["pagado", "Pagados"],
      ["enviado", "Enviados"], ["entregado", "Entregados"], ["cancelado", "Cancelados"]].map(([value, label]) => ({ value, label })),
    hacer: {
      buscar: (v) => { pintarPedidos({ busqueda: v }); clearTimeout(debP); debP = setTimeout(renderPedidos, 300); },
      filtrar: (v) => { pintarPedidos({ filtro: v }); renderPedidos(); },
      estado: (p, nuevo) => cambiarEstado(p.pedido, nuevo),
      editar: (p) => abrirNuevoPedido(p.pedido),
      cambios: (p) => leerCambios(p.pedido),
      nuevo: () => abrirNuevoPedido(), venta: () => abrirNuevoPedido(null, true),
      exportar: () => exportarPedidos(), exportarScry: () => exportarScry(), bajada: (id) => marcarBajada(id),
    } };
  const pintarPedidos = (cambios) => window.PedidosUI.pintar({ ...Object.assign(ped, cambios) });
  async function renderPedidos() {
    const filtro = ped.filtro;
    pintarPedidos({ mensaje: "Cargando…" });
    try {
      const est = filtro === "atender" ? "&estado=in.(" + POR_ATENDER.join(",") + ")" : filtro !== "todos" ? "&estado=eq." + filtro : "";
      let fallaScry = "";
      const [pedidos, deScry] = await Promise.all([
        filtro === "scry" ? [] : C.rest(`pedidos?select=*&order=creado.desc&limit=200${est}`),
        !["atender", "todos", "scry"].includes(filtro) ? [] : leerScry().catch(() => { fallaScry = " No se pudieron cargar los de Scry."; return []; })]);
      const ids = [...new Set(pedidos.map((x) => x.usuario).filter(Boolean))];  // los de invitados no tienen cuenta
      const perfiles = ids.length ? await C.rest(`perfiles?select=id,email,nombre,telefono,comuna,direccion&id=in.(${ids.join(",")})`) : [];
      const abiertos = pedidos.filter((x) => ABIERTOS.includes(x.estado));
      const pronto = abiertos.filter((x) => diasApartado(x) > 0 && diasApartado(x) <= 1).length;
      const vencidos = abiertos.filter((x) => diasApartado(x) <= 0).length;
      const vencen = [pronto && `${pronto === 1 ? "1 pedido sin pagar libera" : pronto + " pedidos sin pagar liberan"} sus cartas en menos de 24 horas.`,
        vencidos && `${vencidos === 1 ? "1 pedido venció" : vencidos + " pedidos vencieron"} sin pago: cancélalos o márcalos como pagados.`].filter(Boolean).join(" ");
      renderPendientesScry();
      const porId = Object.fromEntries(perfiles.map((x) => [x.id, x]));
      const q = norm(ped.busqueda).replace(/^#/, "");
      const lista = pedidos.filter((x) => { const u = porId[x.usuario] || {};
        return !q || String(x.id) === q || norm(`${x.nombre} ${u.nombre} ${x.correo} ${u.email}`).includes(q); })
        .concat(deScry.filter((v) => filtro !== "atender" || scryPorAtender(v)).map(pedidoScry)
          .filter((x) => !q || norm(`${x.id} ${x.items.map((i) => i.nombre).join(" ")}`).includes(q)))
        .sort((a, b) => new Date(b.creado) - new Date(a.creado));
      pedidosVistos = lista; perfilesVistos = perfiles;
      pintarPedidos({ vencen, pedidos: lista.map((x) => (x.scry ? vistaScry(x) : vistaPedido(x, porId[x.usuario] || {}))),
        mensaje: `${lista.length} pedidos${pedidos.length === 200 || deScry.length === 200 ? " (de los 200 más recientes de cada canal)" : ""}.${fallaScry}`,
        vacio: lista.length ? "" : filtro === "atender" && !q && !fallaScry ? "No hay pedidos por atender. ¡Todo al día!" : "No hay pedidos con ese filtro." });
    } catch (e) { pintarPedidos({ mensaje: "No se pudieron cargar los pedidos." }); }
  }
  const fechaPedido = (f) => (f ? new Date(f).toLocaleString("es-CL", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
  const vistaCartas = (x) => (x.items || []).map((i) => ({ cantidad: i.cantidad, nombre: i.nombre, detalle: i.detalle || "", monto: i.precio ? CLP.format(i.precio * i.cantidad) : "—" }));
  function vistaScry(x) {
    const { envio, items } = x.scry;
    return { scry: true, id: x.id, estado: x.estado, porAtender: scryPorAtender(x.scry), fecha: fechaPedido(x.creado), total: CLP.format(x.total),
      envio: envio && [envio.status_label, fechaPedido(envio.last_event_at)].filter(Boolean).join(" · "),
      cartas: vistaCartas(x), faltanCartas: !items };
  }
  function vistaPedido(x, u) {
    const nombre = x.nombre || u.nombre || "", correo = x.correo || u.email, tel = x.telefono || u.telefono;
    const dias = diasApartado(x), abierto = ABIERTOS.includes(x.estado);
    return { pedido: x, id: x.id, estadoId: x.estado, estado: NOMBRE(x.estado), siguiente: siguiente(x),
      otros: ESTADOS.filter((s) => s !== x.estado && s !== "cancelado").map((s) => ({ id: s, nombre: NOMBRE(s) })),
      fecha: fechaPedido(x.creado), total: CLP.format(x.total), nombre, sinCuenta: !x.usuario, contacto: [correo, tel].filter(Boolean).join(" · "),
      entrega: x.comuna || [u.direccion, u.comuna].filter(Boolean).join(", ") || "—",
      descuentos: [x.descuento && `Cupón ${x.cupon || ""} −${CLP.format(x.descuento)}`, x.puntos && `Puntos −${CLP.format(x.puntos)}`].filter(Boolean).join(" · "),
      pago: x.pago && NOMBRE(PAGOS[x.pago]), conIva: x.pago === "tarjeta" && CLP.format(Math.round(x.total * 1.19)),
      plazoUrgente: abierto && dias <= 1,
      plazo: !abierto ? "" : dias > 0
        ? `Cartas apartadas por ${dias < 1 ? Math.max(1, Math.round(dias * 24)) + " horas" : Math.floor(dias) + " días"} más.`
        : "Venció sin pago: sus cartas ya volvieron a la tienda. Cancélalo o márcalo como pagado.",
      nota: x.nota, revisar: revisarPrecios(x),
      cartas: vistaCartas(x),
      whatsapp: linkWhatsapp(tel, `Hola${nombre ? " " + nombre.split(" ")[0] : ""}, te escribo por tu pedido #${x.id} de ${CLP.format(x.total)} en ${CFG.nombre || "la tienda"}.`),
      correo: correo && `mailto:${encodeURIComponent(correo)}?subject=${encodeURIComponent(`Pedido #${x.id}`)}` };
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
    const esperado = Math.max(0, suma - (x.descuento || 0) - (x.puntos || 0));  // igual que supabase/15-venta-presencial.sql
    if (esperado !== x.total) avisos.push(`el total (${CLP.format(x.total)}) no calza con la suma de las cartas${esperado !== suma ? " menos los descuentos" : ""} (${CLP.format(esperado)})`);
    const distintos = items.filter((i) => { const p = precioActual(i.sku); return p != null && p > 0 && p !== i.precio; });
    if (distintos.length) avisos.push(`precio distinto al actual en: ${distintos.map((i) => `${i.nombre} (${CLP.format(i.precio || 0)} vs ${CLP.format(precioActual(i.sku))})`).join(", ")}`);
    return avisos.length ? NOMBRE(avisos.join("; ")) + "." : "";
  }
  // Pendiente y Confirmado apartan las cartas 7 días desde que se creó el pedido (supabase/10-pedidos-en-la-tienda.sql).
  const ABIERTOS = ["pendiente", "confirmado"];
  const diasApartado = (x) => 7 - (Date.now() - new Date(x.creado)) / 864e5;

  // Ventas que faltan por bajar en Scry (supabase/11-pendientes-scry.sql).
  async function renderPendientesScry() {
    let rs;
    try { rs = await C.rest("reservas?select=id,sku,cantidad,creado,pedido,pedidos(estado)&bajada=is.null&order=creado.asc&limit=500"); }
    catch { pintarPedidos({ porBajar: [] }); return; }  // falta correr el SQL 11
    rs = rs.filter((r) => !r.pedidos || !ABIERTOS.includes(r.pedidos.estado));
    pendientesScry = rs;
    pintarPedidos({ porBajar: rs.map((r) => {
      const c = stock.find((y) => y.sku === r.sku) || AJ.extra.find((y) => y.sku === r.sku) || {};
      return { id: r.id, nombre: `${r.cantidad} × ${c.nombre || r.sku}`,
        detalle: [c.edicion && c.edicion.toUpperCase(), c.numero && "#" + c.numero, c.condicion, c.idioma, c.acabado !== "Normal" && c.acabado]
          .filter(Boolean).join(" · ") + ` · ${r.pedido ? "pedido #" + r.pedido : "Vendí 1"} · ${new Date(r.creado).toLocaleDateString("es-CL")}` };
    }) });
  }
  async function marcarBajada(id) {
    try { await C.rest(`reservas?id=eq.${id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: { bajada: new Date().toISOString() } }); }
    catch { pintarPedidos({ mensaje: "No se pudo marcar. Intenta de nuevo." }); return; }
    await renderPendientesScry();
  }
  // CSV ManaBox (mismas columnas que exporta la app) con el stock que debe quedar en Scry: stock leído de Scry menos lo vendido.
  // Sin precio de compra: Scry reemplaza la cantidad y no debe tocar el precio publicado.
  let pendientesScry = [];
  const MB_CONDICION = { NM: "near_mint", LP: "excellent", MP: "light_played", HP: "good", DMG: "poor" };  // inverso de CONDICION en sync_scry.py
  function exportarScry() {
    const vendido = new Map();
    for (const r of pendientesScry) vendido.set(r.sku, (vendido.get(r.sku) || 0) + r.cantidad);
    const q = (v) => (/[",\r\n]/.test(v = String(v == null ? "" : v)) ? `"${v.replace(/"/g, '""')}"` : v);
    const ahora = new Date().toISOString(), filas = [], fuera = [];
    for (const [sku, n] of vendido) {
      const c = stock.find((y) => y.sku === sku);
      if (!c) { fuera.push(sku); continue; }  // agregada a mano o ya no está en Scry: nada que actualizar allá
      const id = ((c.img || "").match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/) || [""])[0];
      filas.push([c.nombre_en || c.nombre, (c.edicion || "").toUpperCase(), c.edicion_nombre, c.numero,
        /etched/i.test(c.acabado) ? "etched" : c.acabado !== "Normal" ? "foil" : "normal", c.rareza,
        Math.max(0, (parseInt(c.cantidad_scry || c.cantidad, 10) || 0) - n), "", id, "", "false", "false", "false",
        MB_CONDICION[c.condicion] || "near_mint", (c.idioma || "en").toLowerCase(), "false", "USD", ahora]);
    }
    if (!filas.length) { pintarPedidos({ mensajeScry: "Ninguna de estas cartas está en el stock de Scry." }); return; }
    const csv = [["Name", "Set code", "Set name", "Collector number", "Foil", "Rarity", "Quantity", "ManaBox ID", "Scryfall ID",
      "Purchase price", "Misprint", "Altered", "Signed", "Condition", "Language", "Proxy", "Purchase price currency", "Added"]]
      .concat(filas).map((f) => f.map(q).join(",")).join("\n");
    const a = el("a", { href: URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" })),
      download: `bajar-en-scry-${ahora.slice(0, 10)}.csv` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    pintarPedidos({ mensajeScry: `CSV con ${filas.length} carta${filas.length === 1 ? "" : "s"}: impórtalo en Scry y luego marca "Listo".` +
      (fuera.length ? ` ${fuera.length} no está${fuera.length === 1 ? "" : "n"} en Scry y quedó fuera.` : "") });
  }
  const PAGOS = { transferencia: "transferencia", efectivo: "efectivo al retirar", tarjeta: "tarjeta al retirar" };
  let pedidosVistos = [], perfilesVistos = [];
  function exportarPedidos() {
    const porId = Object.fromEntries(perfilesVistos.map((u) => [u.id, u]));
    const q = (v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`.replace(/^"([=+\-@])/, '"\'$1');
    const filas = [["pedido", "fecha", "estado", "total", "pago", "nombre", "correo", "telefono", "entrega", "nota", "cartas"]]
      .concat(pedidosVistos.map((x) => { const u = porId[x.usuario] || {};
        return [x.id, x.creado, x.estado, x.total, x.pago, x.nombre || u.nombre, x.correo || u.email, x.telefono || u.telefono, x.comuna, x.nota,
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
      const conPuntos = us.some((u) => u.puntos != null);   // false si aún no se corre supabase/06-puntos.sql
      const totalPts = us.reduce((t, u) => t + (u.puntos || 0), 0);
      $("#u-status").textContent = `${us.length} cuentas (${us.filter((u) => u.rol === "admin").length} administradores)` +
        (conPuntos ? ` · ${NUM.format(totalPts)} puntos en saldos de clientes` : "");
      $("#usuarios").replaceChildren(...lista.slice(0, 200).map((u) => el("li", {},
        el("span", { class: "adm-u-quien" }, el("b", {}, u.email), u.nombre ? ` · ${u.nombre}` : "", ` · desde ${new Date(u.creado).toLocaleDateString("es-CL")}`),
        conPuntos ? el("button", { type: "button", class: "adm-pts", title: "Sumar o quitar puntos", onclick: () => abrirPuntos(u) },
          `${NUM.format(u.puntos || 0)} pts`) : null,
        u.id === C.sesion.id ? el("span", { class: "adm-note" }, "Tú (administrador)")
          : el("select", { "aria-label": "Rol", onchange: async (e) => {
            try { await C.rest(`perfiles?id=eq.${u.id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: { rol: e.target.value } }); renderUsuarios(); }
            catch { e.target.value = u.rol; $("#u-status").textContent = "No se pudo cambiar el rol."; }
          } }, el("option", { value: "cliente", selected: u.rol === "cliente" }, "Cliente"), el("option", { value: "admin", selected: u.rol === "admin" }, "Administrador"))
      )));
    } catch { $("#u-status").textContent = "No se pudieron cargar las cuentas."; }
  }

  // ---------- Puntos (1 punto = $1). El saldo lo cambia solo la función ajustar_puntos de la base de datos,
  // que rechaza a quien no sea administrador; aquí solo se pide el cambio y se muestra el historial.
  let ptsCuenta = null;
  async function abrirPuntos(u) {
    ptsCuenta = u;
    $("#pts-titulo").textContent = `Puntos de ${u.nombre || u.email}`;
    $("#pts-saldo").textContent = NUM.format(u.puntos || 0);
    $("#pts-monto").value = ""; $("#pts-motivo").value = ""; $("#pts-msg").textContent = "";
    $("#puntos-dlg").showModal();
    $("#pts-monto").focus();
    pintarHistorialPuntos();
  }
  async function pintarHistorialPuntos() {
    const u = ptsCuenta;
    $("#pts-hist").replaceChildren(el("li", { class: "adm-note" }, "Cargando…"));
    try {
      const movs = await C.rest(`puntos_movimientos?usuario=eq.${u.id}&select=monto,saldo,motivo,creado,creado_por&order=creado.desc&limit=50`);
      if (u !== ptsCuenta) return;
      $("#pts-hist").replaceChildren(...(movs.length ? movs.map((m) => el("li", {},
        el("b", { class: m.monto > 0 ? "adm-ok" : "adm-warn" }, `${m.monto > 0 ? "+" : "−"}${NUM.format(Math.abs(m.monto))}`),
        el("span", {}, m.motivo || el("span", { class: "adm-note" }, "(sin motivo)")),
        el("span", { class: "adm-note" }, `${new Date(m.creado).toLocaleString("es-CL", { dateStyle: "short", timeStyle: "short" })} · saldo ${NUM.format(m.saldo)}`)))
        : [el("li", { class: "adm-note" }, "Sin movimientos todavía.")]));
    } catch { $("#pts-hist").replaceChildren(el("li", { class: "adm-note" }, "No se pudo cargar el historial.")); }
  }
  let ptsOcupado = false;
  async function moverPuntos(signo) {
    if (ptsOcupado || !ptsCuenta) return;
    const n = parseInt($("#pts-monto").value, 10);
    if (!(n > 0) || n > 10000000) { $("#pts-msg").textContent = "Escribe una cantidad entre 1 y 10.000.000."; $("#pts-monto").focus(); return; }
    if (signo < 0 && n > (ptsCuenta.puntos || 0)) { $("#pts-msg").textContent = `Solo tiene ${NUM.format(ptsCuenta.puntos || 0)} puntos.`; return; }
    ptsOcupado = true; $("#pts-msg").textContent = "Guardando…";
    try {
      const saldo = await C.rest("rpc/ajustar_puntos", { method: "POST",
        body: { cuenta: ptsCuenta.id, monto: signo * n, motivo: $("#pts-motivo").value.trim() } });
      ptsCuenta.puntos = saldo;
      $("#pts-saldo").textContent = NUM.format(saldo);
      $("#pts-msg").textContent = `${signo > 0 ? "Sumaste" : "Quitaste"} ${NUM.format(n)} puntos. Saldo nuevo: ${NUM.format(saldo)}.`;
      $("#pts-monto").value = ""; $("#pts-motivo").value = "";
      pintarHistorialPuntos(); renderUsuarios();
    } catch (e) {
      $("#pts-msg").textContent = e.status === 404 ? "Falta activar los puntos: corre supabase/06-puntos.sql en Supabase."
        : /m[aá]s puntos|inv[aá]lido|demasiado|no encontrada|administrador/i.test(e.message) ? e.message : "No se pudieron guardar los puntos.";
    } finally { ptsOcupado = false; }
  }

  // ---------- Lista de deseados: lo que buscan los clientes, agrupado por carta, con quién la busca.
  let desGrupos = [];
  const telWA = (t) => { const d = String(t || "").replace(/\D/g, ""); return d.length === 9 ? "56" + d : d.length >= 10 ? d : ""; };
  async function renderDeseadas() {
    $("#d-status").textContent = "Cargando…";
    try {
      const [ds, us] = await Promise.all([C.rest("deseadas?select=*&order=creado.desc"), C.rest("perfiles?select=id,email,nombre,telefono")]);
      const porId = Object.fromEntries(us.map((u) => [u.id, u]));
      // Unidades en la tienda por nombre (español e inglés), sin contar ocultas.
      const unidades = new Map();
      for (const v of todas()) {
        if (!v.cantidad || AJ.ocultas.includes(v.sku)) continue;
        for (const n of new Set([norm(v.nombre), norm(v.raw.nombre), norm(v.raw.nombre_en), norm((v.raw.nombre_en || "").split(" // ")[0])].filter(Boolean)))
          unidades.set(n, (unidades.get(n) || 0) + v.cantidad);
      }
      const grupos = new Map();
      for (const d of ds) {
        const k = norm(d.nombre).replace(/\s+/g, " ");
        if (!grupos.has(k)) grupos.set(k, { k, nombres: new Map(), pedidos: [], clientes: new Set(), copias: 0, ultimo: d.creado });
        const g = grupos.get(k);
        g.nombres.set(d.nombre.trim(), (g.nombres.get(d.nombre.trim()) || 0) + 1);
        g.clientes.add(d.usuario); g.copias += d.cantidad || 1;
        if (d.creado > g.ultimo) g.ultimo = d.creado;
        g.pedidos.push({ ...d, u: porId[d.usuario] || {} });
      }
      desGrupos = [...grupos.values()].map((g) => ({ ...g,
        nombre: [...g.nombres.entries()].sort((x, y) => y[1] - x[1])[0][0],
        stock: unidades.get(g.k) || 0 }))
        .sort((x, y) => y.clientes.size - x.clientes.size || y.copias - x.copias || (y.ultimo > x.ultimo ? 1 : -1));
      const sin = desGrupos.filter((g) => !g.stock).length;
      $("#d-status").textContent = `${desGrupos.length} cartas distintas en las listas de ${new Set(ds.map((d) => d.usuario)).size} clientes · ${sin} sin stock`;
      pintarDeseadas();
    } catch { $("#d-status").textContent = "No se pudieron cargar (¿se corrió supabase/02-mi-cuenta.sql?)."; }
  }
  function desFiltradas() {
    const q = norm($("#d-q").value), f = $("#d-filtro").value;
    return desGrupos.filter((g) => (!q || g.k.includes(q) || g.pedidos.some((d) => norm(`${d.u.email} ${d.u.nombre}`).includes(q))) &&
      (f === "sin" ? !g.stock : f === "con" ? g.stock > 0 : true));
  }
  function pintarDeseadas() {
    const lista = desFiltradas();
    $("#deseadas").replaceChildren(...(lista.length ? lista.slice(0, 300).map((g) => el("li", { class: "adm-des" },
      el("details", {},
        el("summary", {},
          el("span", { class: "adm-des-nombre" }, el("b", {}, g.nombre)),
          el("span", { class: "adm-des-n" }, `${g.clientes.size} ${g.clientes.size === 1 ? "cliente" : "clientes"} · ${g.copias} ${g.copias === 1 ? "copia" : "copias"}`),
          el("span", { class: g.stock ? "adm-des-si" : "adm-des-no" }, g.stock ? `En stock (${g.stock}): avísales` : "Sin stock: conseguir")),
        el("ul", { class: "adm-des-quien" }, g.pedidos.map((d) => {
          const wa = telWA(d.u.telefono);
          return el("li", {},
            el("span", {}, el("b", {}, d.u.nombre || d.u.email || "(cuenta borrada)"), d.u.nombre && d.u.email ? ` · ${d.u.email}` : ""),
            el("span", { class: "adm-note" }, [`${d.cantidad || 1}×`, d.edicion ? d.edicion.toUpperCase() : "cualquier edición",
              d.nota, new Date(d.creado).toLocaleDateString("es-CL")].filter(Boolean).join(" · ")),
            wa ? el("a", { href: `https://wa.me/${wa}?text=${encodeURIComponent(`Hola${d.u.nombre ? " " + d.u.nombre.split(" ")[0] : ""}! Te escribo de ${CFG.nombre || "la tienda"} por ${g.nombre}, que tienes en tu lista de deseados.`)}`,
              target: "_blank", rel: "noopener" }, "WhatsApp") : null);
        })))))
      : [el("li", { class: "adm-note" }, desGrupos.length ? "Ninguna carta calza con el filtro." : "Nadie ha agregado cartas a su lista de deseados todavía.")]));
  }
  function exportarDeseadas() {
    const q = (v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`.replace(/^"([=+\-@])/, '"\'$1');
    const filas = [["carta", "clientes", "copias_total", "stock_tienda", "cliente", "correo", "telefono", "edicion", "copias", "nota", "fecha"]];
    for (const g of desFiltradas()) for (const d of g.pedidos)
      filas.push([g.nombre, g.clientes.size, g.copias, g.stock, d.u.nombre, d.u.email, d.u.telefono, d.edicion, d.cantidad || 1, d.nota, d.creado]);
    const csv = "\ufeff" + filas.map((f) => f.map(q).join(",")).join("\r\n");
    const a = el("a", { href: URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" })),
      download: `lista-deseados-${new Date().toISOString().slice(0, 10)}.csv` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---------- Dashboard (solo con Supabase). Los números los calcula la base de datos
  // (función metricas_tienda, que rechaza a quien no sea administrador).
  const NUM = new Intl.NumberFormat("es-CL");
  const SVG = "http://www.w3.org/2000/svg";
  const svg = (tag, attrs = {}, ...kids) => {
    const n = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    for (const kid of kids) n.append(kid);
    return n;
  };
  function variacion(act, ant) {
    if (ant == null) return null;
    if (!ant) return act ? "nuevo vs. período anterior" : "igual que el período anterior";
    const pct = Math.round(((act - ant) / ant) * 100);
    return `${pct > 0 ? "▲ +" : pct < 0 ? "▼ " : ""}${pct}% vs. período anterior`;
  }
  function tile(etiqueta, valor, nota, onclick) {
    return el(onclick ? "button" : "div", { class: "dash-kpi", type: onclick ? "button" : null, onclick }, el("span", { class: "dash-kpi-l" }, etiqueta),
      el("b", { class: "dash-kpi-v" }, valor), nota ? el("span", { class: "dash-kpi-n" }, nota) : null);
  }
  // Lista con barra horizontal (una sola serie: un solo color, el valor escrito al lado).
  function barras(filas, vacio) {
    if (!filas.length) return el("p", { class: "adm-note" }, vacio);
    const max = Math.max(...filas.map((f) => f.v), 1);
    return el("ul", { class: "dash-bars" }, filas.map((f) => el("li", {},
      el("span", { class: "dash-bar-l", title: f.titulo || f.l }, f.l),
      el("span", { class: "dash-bar-v" }, f.txt),
      el("span", { class: "dash-bar-t" }, el("span", { class: "dash-bar-f", style: `width:${Math.max(2, (f.v / max) * 100)}%` })))));
  }
  // Rellena los días (o meses) sin pedidos para que el gráfico no mienta sobre el tiempo.
  function completarSerie(m) {
    const porDia = new Map(m.serie.map((x) => [x.dia, x]));
    const mes = m.agrupado === "mes";
    const hoy = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Santiago" }));
    let ini;
    if (m.dias) { ini = new Date(hoy); ini.setDate(ini.getDate() - m.dias + 1); }
    else if (m.serie.length) ini = new Date(m.serie[0].dia + "T12:00:00");
    else return [];
    if (mes) ini.setDate(1);
    const out = [];
    for (let d = new Date(ini); d <= hoy && out.length < 400; mes ? d.setMonth(d.getMonth() + 1) : d.setDate(d.getDate() + 1)) {
      const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${mes ? "01" : String(d.getDate()).padStart(2, "0")}`;
      const x = porDia.get(k) || { pedidos: 0, monto: 0 };
      out.push({ k, d: new Date(d), pedidos: x.pedidos, monto: x.monto });
    }
    return out;
  }
  function graficoSerie(m) {
    const datos = completarSerie(m);
    const caja = $("#m-serie");
    const mes = m.agrupado === "mes";
    $("#m-serie-titulo").textContent = mes ? "Monto de pedidos por mes" : "Monto de pedidos por día";
    if (!datos.some((x) => x.pedidos)) { caja.replaceChildren(el("p", { class: "adm-note" }, "Sin pedidos en este período.")); return; }
    const W = Math.max(320, Math.min(1000, caja.clientWidth || 760)), H = W < 500 ? 200 : 240, L = 64, R = 8, T = 10, B = 26;
    const max = Math.max(...datos.map((x) => x.monto), 1);
    const paso = Math.pow(10, Math.floor(Math.log10(max)));
    const tope = Math.ceil(max / paso) * paso;
    const ancho = (W - L - R) / datos.length;
    const gap = Math.min(2, ancho * 0.2);
    const y = (v) => T + (H - T - B) * (1 - v / tope);
    const g = svg("svg", { viewBox: `0 0 ${W} ${H}`, class: "dash-svg", role: "img",
      "aria-label": `Monto de pedidos ${mes ? "por mes" : "por día"}; máximo ${CLP.format(max)}` });
    for (const f of [0, 0.5, 1]) {
      const v = tope * f;
      g.append(svg("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: "dash-grid-l" }));
      const t = svg("text", { x: L - 6, y: y(v) + 4, "text-anchor": "end", class: "dash-ax" }); t.textContent = CLP.format(v); g.append(t);
    }
    const etiq = (d) => mes ? d.toLocaleDateString("es-CL", { month: "short", year: "2-digit" }) : d.toLocaleDateString("es-CL", { day: "numeric", month: "short" });
    const cadaN = Math.ceil(datos.length / Math.max(3, Math.floor(W / 95)));
    const tip = el("div", { class: "dash-tip", hidden: true });
    datos.forEach((x, i) => {
      const x0 = L + i * ancho, h = Math.max(0, H - B - y(x.monto));
      if (x.monto) {
        const w = Math.max(1, ancho - gap), r = Math.min(4, w / 2, h);
        // barra con las esquinas de arriba redondeadas, pegada a la base
        g.append(svg("path", { class: "dash-bar", d: `M${x0},${H - B}V${H - B - h + r}Q${x0},${H - B - h} ${x0 + r},${H - B - h}H${x0 + w - r}Q${x0 + w},${H - B - h} ${x0 + w},${H - B - h + r}V${H - B}Z` }));
      }
      const hit = svg("rect", { x: x0, y: T, width: ancho, height: H - T - B, class: "dash-hit" });
      const mostrar = () => {
        tip.hidden = false;
        tip.replaceChildren(el("b", {}, mes ? x.d.toLocaleDateString("es-CL", { month: "long", year: "numeric" }) : x.d.toLocaleDateString("es-CL", { weekday: "short", day: "numeric", month: "short" })),
          el("br"), `${CLP.format(x.monto)} · ${x.pedidos} ${x.pedidos === 1 ? "pedido" : "pedidos"}`);
        tip.style.left = `${((x0 + ancho / 2) / W) * 100}%`;
      };
      hit.addEventListener("mouseenter", mostrar); hit.addEventListener("click", mostrar);
      g.append(hit);
      if (i % cadaN === 0) { const t = svg("text", { x: x0 + ancho / 2, y: H - 8, "text-anchor": "middle", class: "dash-ax" }); t.textContent = etiq(x.d); g.append(t); }
    });
    g.append(svg("line", { x1: L, x2: W - R, y1: H - B, y2: H - B, class: "dash-base" }));
    g.addEventListener("mouseleave", () => { tip.hidden = true; });
    caja.replaceChildren(g, tip);
  }
  function renderInventario() {
    const vs = todas().filter((v) => !AJ.ocultas.includes(v.sku));
    const conStock = vs.filter((v) => v.cantidad > 0);
    const precio = (v) => { const p = precioActual(v.sku); return p != null ? p : v.precio; };
    const unidades = conStock.reduce((t, v) => t + v.cantidad, 0);
    const valor = conStock.reduce((t, v) => t + v.cantidad * (precio(v) || 0), 0);
    const sinPrecio = conStock.filter((v) => !precio(v)).length;
    $("#m-stock").replaceChildren(
      tile("Cartas publicadas", NUM.format(conStock.length), `${NUM.format(unidades)} unidades`),
      tile("Valor del inventario", CLP.format(valor), "precio web × cantidad"),
      tile("Sin precio", NUM.format(sinPrecio), sinPrecio ? "revisa en la pestaña Cartas" : "todas tienen precio"),
      tile("Ocultas", NUM.format(AJ.ocultas.length), `${NUM.format(AJ.extra.length)} agregadas a mano`),
      tile("Última sincronización con Scry", el("span", { id: "m-sync" }, "…")));
    $("#m-sync").parentNode.classList.add("dash-chico");
    const top = conStock.map((v) => ({ v, p: precio(v) || 0 })).sort((a, b) => b.p - a.p).slice(0, 8);
    $("#m-valiosas").replaceChildren(barras(top.map(({ v, p }) => ({
      l: `${v.nombre}${v.edicion ? ` (${v.edicion.toUpperCase()})` : ""}${v.acabado !== "Normal" ? " · " + v.acabado : ""}`,
      v: p, txt: `${CLP.format(p)}${v.cantidad > 1 ? ` × ${v.cantidad}` : ""}` })), "No hay cartas con stock."));
    // La última sincronización se lee de GitHub Actions (API pública, sin token).
    ultimaSync().then((f) => { const s = $("#m-sync"); if (s) s.textContent = f ? hace(f) : "no disponible"; });
  }
  // Fecha de la última sincronización con Scry que terminó bien (o null si no se sabe).
  let syncPromesa = null;
  function ultimaSync() {
    if (!REPO) return Promise.resolve(null);
    if (!syncPromesa) syncPromesa = fetch(`${API}/actions/workflows/sync-scry.yml/runs?status=success&per_page=1`)
      .then((r) => r.ok ? r.json() : Promise.reject())
      .then((j) => { const r = j.workflow_runs && j.workflow_runs[0]; return r ? new Date(r.updated_at) : null; })
      .catch(() => null);
    return syncPromesa;
  }
  function hace(f) {
    const h = (Date.now() - f) / 3600000;
    const txt = h < 1 ? "hace menos de 1 hora" : h < 48 ? `hace ${Math.floor(h)} h` : `hace ${Math.floor(h / 24)} días`;
    return `${txt} (${f.toLocaleString("es-CL", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })})`;
  }
  // GitHub a veces atrasa horas la sincronización programada. Si pasan más de 12 h, se avisa arriba del panel.
  async function avisoSync() {
    const f = await ultimaSync();
    const a = $("#aviso-sync");
    $("#sync-ultima").textContent = f ? `Última: ${hace(f)}` : "";
    if (!f || Date.now() - f < 12 * 3600000) { a.hidden = true; return; }
    a.replaceChildren(`La última sincronización con Scry fue ${hace(f)}. Lo vendido en Scry desde entonces todavía aparece en la tienda. `,
      SUPA ? el("button", { type: "button", class: "link-btn", onclick: () => { document.querySelector('.adm-bar .tabs [data-tab="cartas"]').click(); sincronizar(); } }, "Sincronizar ahora")
        : el("a", { href: `https://github.com/${REPO}/actions/workflows/sync-scry.yml`, target: "_blank", rel: "noopener" }, "Correrla ahora (botón Run workflow)"));
    a.hidden = false;
  }

  // ---------- Botón "Sincronizar ahora": la función "sync-scry" de Supabase lanza la GitHub Action y dice en qué etapa va
  async function pedirSync(metodo, id) {
    const sb = CFG.supabase || {};
    const r = await fetch(sb.url.replace(/\/$/, "") + "/functions/v1/sync-scry" + (id ? "?id=" + id : ""), { method: metodo,
      headers: { apikey: sb.anonKey, Authorization: "Bearer " + await C.token() } });
    const res = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(res.error || "error " + r.status);
    return res;
  }
  // [desde %, hasta %, segundos que suele tardar, texto]. Dentro de cada etapa la barra avanza por tiempo: GitHub solo avisa al cambiar de etapa.
  const ETAPAS = {
    cola: [0, 8, 20, "1 de 4 · Esperando turno en GitHub…"],
    leer: [8, 70, 130, "2 de 4 · Leyendo las cartas de Scry…"],
    guardar: [70, 80, 10, "3 de 4 · Guardando el stock nuevo…"],
    publicar: [80, 98, 65, "4 de 4 · Publicando en la web…"],
  };
  const SYNC_MAX = 20 * 60000;
  async function sincronizar() {
    const btn = $("#sync"), msg = $("#sync-msg");
    if (btn.disabled) return;
    if (hayCambios()) { msg.textContent = "Tienes cambios sin guardar. Presiona \"Guardar cambios\" y después sincroniza."; return; }
    btn.disabled = true; btn.textContent = "Sincronizando…"; msg.textContent = "Partiendo…";
    const inicio = Date.now();
    let etapa = "cola", desdeEtapa = inicio;
    const pintar = () => {
      const [a, b, dura] = ETAPAS[etapa], s = Math.round((Date.now() - inicio) / 1000);
      $("#sync-barra").value = a + (b - a) * Math.min(1, (Date.now() - desdeEtapa) / 1000 / dura);
      $("#sync-tiempo").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} · suele tardar unos 4 minutos. Puedes seguir usando el panel; no lo cierres si quieres ver el resultado.`;
    };
    let reloj = 0;
    try {
      const { id, enCurso } = await pedirSync("POST");
      $("#sync-avance").hidden = false; pintar(); reloj = setInterval(pintar, 1000);
      let fallas = 0, a = { etapa };
      while (a.etapa !== "listo") {
        msg.textContent = (enCurso ? "Ya había una en curso, te muestro esa. " : "") + ETAPAS[etapa][3];
        await new Promise((ok) => setTimeout(ok, 5000));
        if (Date.now() - inicio > SYNC_MAX) throw new Error("está tardando más de 20 minutos. Revisa más tarde la hora de la última sincronización");
        try { a = await pedirSync("GET", id); fallas = 0; }
        catch (e) { if (++fallas > 5) throw e; continue; }  // un corte corto de internet no corta el seguimiento
        if (a.etapa === "error") throw Object.assign(new Error(a.cancelada ? "GitHub la canceló porque partió otra" : "no se cambió el stock"), { url: a.url });
        if (ETAPAS[a.etapa] && a.etapa !== etapa) { etapa = a.etapa; desdeEtapa = Date.now(); }
      }
      $("#sync-barra").value = 100;
      msg.textContent = `Listo. ${a.resumen || ""}`;
      syncPromesa = null; avisoSync();
      await cargarStock(); renderFilas();
    } catch (e) {
      msg.replaceChildren(`No terminó: ${e.message}. `, e.url ? el("a", { href: e.url, target: "_blank", rel: "noopener" }, "Ver el motivo en GitHub") : "");
    } finally {
      clearInterval(reloj); $("#sync-avance").hidden = true;
      btn.disabled = false; btn.textContent = "Sincronizar ahora";
    }
  }
  // Reflejar Scry o mantener lo de la web: se guarda con "Guardar cambios" y lo aplica sync_scry.py.
  const MODOS = { precios: "#modo-precios", cantidades: "#modo-cantidades" };
  function llenarModos() {
    for (const [k, s] of Object.entries(MODOS)) $(s).value = (AJ.scry || {})[k] === "mantener" ? "mantener" : "reflejar";
  }
  function cambiarModo() {
    AJ.scry = Object.fromEntries(Object.entries(MODOS).map(([k, s]) => [k, $(s).value]));
    marcarCambios();
  }
  function contarAMano() {
    const p = Object.keys(AJ.precios).length, c = Object.values(AJ.cambios).filter((x) => x.cantidad != null).length;
    $("#modo-mano").textContent = p || c ? `Aparte, ${p} con precio y ${c} con cantidad puestos a mano no siguen a Scry. Búscalas abajo con los filtros "Con precio cambiado" y "Editadas a mano".` : "";
  }
  const NOMBRE_ESTADO = { pendiente: "Pendientes", confirmado: "Confirmados", pagado: "Pagados", enviado: "Enviados", entregado: "Entregados", cancelado: "Cancelados" };
  let cargandoDash = 0;
  async function renderDashboard() {
    const yo = ++cargandoDash;
    const dias = $("#m-dias").value ? parseInt($("#m-dias").value, 10) : null;
    $("#m-status").textContent = "Cargando…";
    renderInventario();
    let m;
    try { m = await C.rest("rpc/metricas_tienda", { method: "POST", body: { dias } }); }
    catch (e) {
      if (yo !== cargandoDash) return;
      $("#m-status").textContent = e.status === 404 ? "Falta activar las métricas: corre supabase/04-metricas.sql en Supabase (SQL Editor)."
        : "No se pudieron cargar las métricas.";
      return;
    }
    if (yo !== cargandoDash) return;
    const r = m.resumen, a = m.anterior;
    renderScry(dias, yo, r.ventas);
    $("#m-status").textContent = m.desde ? `Desde el ${new Date(m.desde).toLocaleDateString("es-CL")} hasta hoy` : "Desde el primer pedido";
    $("#m-kpis").replaceChildren(
      tile("Ventas cobradas", CLP.format(r.ventas), variacion(r.ventas, a && a.ventas) || `${r.pedidos_cobrados} pedidos pagados o enviados`),
      tile("Pedidos recibidos", NUM.format(r.pedidos), variacion(r.pedidos, a && a.pedidos) || `${CLP.format(r.monto_pedidos)} en total`),
      tile("Ticket promedio", r.pedidos ? CLP.format(Math.round(r.monto_pedidos / r.pedidos)) : "—", `${NUM.format(r.unidades)} cartas pedidas`),
      tile("Pendientes por atender", NUM.format(r.pendientes), r.pendientes ? "toca para verlos" : "todo al día",
        () => document.querySelector('.adm-bar .tabs [data-tab="pedidos"]').click()),
      tile("Clientes nuevos", NUM.format(r.clientes_nuevos), variacion(r.clientes_nuevos, a && a.clientes_nuevos) || `${NUM.format(r.clientes_total)} cuentas en total`),
      tile("Clientes que repiten", NUM.format(r.recurrentes), `${NUM.format(r.compradores)} compraron en el período`));
    graficoSerie(m);
    $("#m-estados").replaceChildren(barras(ESTADOS.filter((s) => m.estados[s]).map((s) => ({
      l: NOMBRE_ESTADO[s], v: m.estados[s].n, txt: `${m.estados[s].n} · ${CLP.format(m.estados[s].monto)}` })), "Sin pedidos en este período."));
    $("#m-cartas").replaceChildren(barras(m.top_cartas.map((c) => ({ l: c.nombre, v: c.unidades,
      txt: `${c.unidades} u. · ${CLP.format(c.monto)}` })), "Sin pedidos en este período."));
    $("#m-clientes").replaceChildren(barras(m.top_clientes.map((c) => ({ l: c.nombre, titulo: c.email || "", v: c.monto,
      txt: `${CLP.format(c.monto)} · ${c.pedidos} ${c.pedidos === 1 ? "pedido" : "pedidos"}` })), "Sin pedidos en este período."));
    $("#m-deseadas").replaceChildren(barras(m.top_deseadas.map((d) => ({ l: d.nombre, v: d.clientes,
      txt: `${d.clientes} ${d.clientes === 1 ? "cliente" : "clientes"}` })), "Nadie ha marcado cartas deseadas todavía."));
  }

  // Ventas pagadas de Scry (las copia ventas_scry.py después de cada sincronización) y el total de los dos canales.
  async function renderScry(dias, yo, web) {
    let s;
    try { s = await C.rest("rpc/metricas_scry", { method: "POST", body: { dias } }); }
    catch (e) {
      if (yo !== cargandoDash) return;
      $("#m-scry").replaceChildren(); $("#m-scry-cartas").replaceChildren();
      $("#m-scry-status").textContent = e.status === 404 ? "Falta activar las ventas de Scry: corre supabase/17-ventas-scry.sql en Supabase (SQL Editor)."
        : "No se pudieron cargar las ventas de Scry.";
      return;
    }
    if (yo !== cargandoDash) return;
    $("#m-scry-status").textContent = s.sin_detalle ? `Los totales están completos. Falta traer las cartas de ${NUM.format(s.sin_detalle)} ventas; llegan en las próximas sincronizaciones.` : "";
    $("#m-scry").replaceChildren(
      tile("Vendido en Scry", CLP.format(s.ventas), variacion(s.ventas, s.ventas_antes)),
      tile("Ventas pagadas en Scry", NUM.format(s.pedidos), `${NUM.format(s.unidades)} cartas vendidas`),
      tile("Total de ambos canales", CLP.format(web + s.ventas), web + s.ventas ? `${Math.round((web / (web + s.ventas)) * 100)}% por la web y el panel` : ""));
    $("#m-scry-cartas").replaceChildren(barras(s.top_cartas.map((c) => ({ l: c.nombre, v: c.unidades,
      txt: `${c.unidades} u. · ${CLP.format(c.monto)}` })), "Sin ventas en este período."));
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
          const { cols, rows } = window.stockFilas(await r.json());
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

  // ---------- Pedido creado a mano (venta por WhatsApp o en persona; supabase/13-pedidos-a-mano.sql)
  // El mismo formulario edita un pedido ya hecho (supabase/14-editar-pedidos.sql): npEditando es ese pedido.
  // Venta presencial (supabase/15-venta-presencial.sql): mismo formulario con cupón y puntos; nace Entregada.
  let npItems = [], npCuentas = [], npEditando = null, npVenta = false;
  const disponible = (r) => r.cantidad - (reservadas.get(r.sku) || 0);
  const soloCartas = (l) => JSON.stringify(l.map(({ sku, cantidad, precio }) => [sku, cantidad, precio]));
  async function abrirNuevoPedido(x, venta = false) {
    npEditando = x && x.id ? x : null; npVenta = venta && !npEditando;
    $("#form-pedido").reset(); $("#np-msg").textContent = ""; $("#np-resultados").replaceChildren();
    $("#np-titulo").textContent = npEditando ? `Editar pedido #${x.id}` : npVenta ? "Venta presencial" : "Nuevo pedido";
    $("#np-crear").textContent = npEditando ? "Guardar cambios" : npVenta ? "Registrar venta" : "Crear pedido";
    for (const n of document.querySelectorAll("[data-np-editar]")) n.hidden = !npEditando;
    for (const n of document.querySelectorAll("[data-np-nuevo]")) n.hidden = !!npEditando || npVenta;
    for (const n of document.querySelectorAll("[data-np-venta]")) n.hidden = !!npEditando;
    if (npVenta) { $("#np-estado").value = "entregado"; $("#np-entrega").value = "Venta presencial"; }
    npItems = !npEditando ? [] : (x.items || []).map((i) => {
      const r = todas().find((y) => y.sku === i.sku);
      // Sus propias unidades ya están apartadas: se pueden mantener aunque la tienda muestre 0 disponibles.
      const max = Math.max(i.cantidad, (r ? disponible(r) : 0) + (x.estado === "cancelado" ? 0 : i.cantidad));
      return { sku: i.sku, nombre: i.nombre, detalle: i.detalle || "", cantidad: i.cantidad, precio: parseInt(i.precio, 10) || 0, max };
    });
    if (npEditando) {
      const u = perfilesVistos.find((y) => y.id === x.usuario) || {};
      $("#np-correo").value = x.correo || u.email || ""; $("#np-nombre").value = x.nombre || u.nombre || "";
      $("#np-tel").value = x.telefono || u.telefono || ""; $("#np-pago").value = x.pago || "";
      $("#np-estado").value = x.estado; $("#np-entrega").value = x.comuna || ""; $("#np-nota").value = x.nota || "";
      $("#np-avisar").checked = true;
    }
    pintarNuevo();
    $("#pedido-dlg").showModal();
    try {
      npCuentas = await C.rest("perfiles?select=id,email,nombre,telefono,puntos&order=creado.desc&limit=1000");
      $("#np-cuentas").replaceChildren(...npCuentas.map((u) => el("option", { value: u.email }, u.nombre || "")));
    } catch { npCuentas = []; }
    pintarNuevo();
  }
  function npCuenta() { const c = norm($("#np-correo").value); return c ? npCuentas.find((u) => norm(u.email) === c) : null; }
  function buscarNuevo() {
    const q = norm($("#np-buscar").value);
    const lista = q.length < 2 ? [] : todas().filter((r) => r.busca.includes(q) && disponible(r) > 0 && !npItems.some((i) => i.sku === r.sku)).slice(0, 8);
    $("#np-resultados").replaceChildren(...lista.map((r) => el("li", {}, el("button", { type: "button", onclick: () => {
      npItems.push({ sku: r.sku, nombre: r.nombre, cantidad: 1, precio: precioActual(r.sku) || r.precio || 0, max: disponible(r),
        detalle: [r.edicion && `${r.edicion.toUpperCase()} #${r.numero || ""}`, r.idioma, r.cond, r.acabado !== "Normal" && r.acabado].filter(Boolean).join(" · ") });
      $("#np-buscar").value = ""; $("#np-resultados").replaceChildren(); pintarNuevo(); $("#np-buscar").focus();
    } }, el("b", {}, r.nombre), " ", el("small", {}, [r.edicion && `${r.edicion.toUpperCase()} #${r.numero || ""}`, r.idioma, r.cond, r.acabado !== "Normal" && r.acabado, `${disponible(r)} disp.`, CLP.format(precioActual(r.sku) || r.precio || 0)].filter(Boolean).join(" · "))))));
  }
  const npTotal = () => npItems.reduce((t, i) => t + i.cantidad * i.precio, 0);
  // Orden: cartas → cupón → puntos (hasta el saldo de la cuenta) → IVA si es tarjeta.
  function npDescuentos() {
    const sub = npTotal(), v = Math.max(0, parseInt($("#np-desc").value, 10) || 0);
    const desc = Math.min(sub, $("#np-desc-tipo").value === "%" ? Math.round(sub * Math.min(v, 100) / 100) : v);
    const u = npCuenta(), saldo = u ? u.puntos || 0 : 0, maxPts = Math.min(saldo, sub - desc);
    return { sub, desc, saldo, maxPts, pts: Math.min(maxPts, Math.max(0, parseInt($("#np-pts").value, 10) || 0)), escritos: parseInt($("#np-pts").value, 10) || 0 };
  }
  function pintarNuevo() {
    $("#np-items").replaceChildren(...npItems.map((i) => el("li", {},
      el("span", {}, el("b", {}, i.nombre), " ", el("small", {}, i.detalle)),
      el("span", { class: "np-fila" },
        el("input", { type: "number", min: "1", max: String(i.max), value: i.cantidad, inputmode: "numeric", "aria-label": `Cantidad de ${i.nombre}`,
          onchange: (e) => { i.cantidad = Math.min(i.max, Math.max(1, parseInt(e.target.value, 10) || 1)); pintarNuevo(); } }),
        el("span", {}, "×"),
        el("input", { type: "number", min: "0", step: "1", value: i.precio, inputmode: "numeric", "aria-label": `Precio unitario de ${i.nombre}`,
          onchange: (e) => { i.precio = Math.max(0, parseInt(e.target.value, 10) || 0); pintarNuevo(); } }),
        el("button", { type: "button", class: "link-btn", "aria-label": `Quitar ${i.nombre}`, onclick: () => { npItems = npItems.filter((x) => x !== i); pintarNuevo(); } }, "Quitar")))));
    let t = npTotal();
    if (npEditando) t = Math.max(0, t - (npEditando.descuento || 0) - (npEditando.puntos || 0));
    if (!npEditando) {
      const d = npDescuentos(); t = d.sub - d.desc - d.pts;
      $("#np-pts-saldo").textContent = npCuenta() ? `Saldo: ${NUM.format(d.saldo)} puntos` : "Solo clientes con cuenta (escribe su correo arriba).";
      $("#np-desglose").textContent = d.desc || d.pts ? [`Cartas ${CLP.format(d.sub)}`, d.desc && `cupón −${CLP.format(d.desc)}`, d.pts && `puntos −${CLP.format(d.pts)}`].filter(Boolean).join(" · ") : "";
    }
    $("#np-total").textContent = CLP.format(t);
    $("#np-iva").textContent = $("#np-pago").value === "tarjeta" && t ? `· con tarjeta cobra ${CLP.format(Math.round(t * 1.19))} (incluye IVA)` : "";
  }
  async function crearPedidoAMano(e) {
    e.preventDefault();
    if (!npItems.length) { $("#np-msg").textContent = "Agrega al menos una carta."; return; }
    if (npEditando) return guardarEdicion();
    return registrarVenta();
  }
  async function registrarVenta() {
    const d = npDescuentos(), pago = $("#np-pago").value, estado = $("#np-estado").value;
    if (!pago && npVenta) { $("#np-msg").textContent = "Elige la forma de pago."; $("#np-pago").focus(); return; }
    if (d.escritos > d.maxPts) { $("#np-msg").textContent = `Puede usar hasta ${NUM.format(d.maxPts)} puntos.`; $("#np-pts").focus(); return; }
    if (estado === "cancelado") { $("#np-msg").textContent = "No puede nacer cancelado."; return; }
    const btn = $("#np-crear"); btn.disabled = true; $("#np-msg").textContent = npVenta ? "Registrando…" : "Creando…";
    const u = npCuenta(), total = d.sub - d.desc - d.pts;
    try {
      const id = await C.rest("rpc/venta_presencial", { method: "POST", body: { p_datos: {
        usuario: u ? u.id : null, nombre: $("#np-nombre").value.trim(), correo: $("#np-correo").value.trim(), telefono: $("#np-tel").value.trim(),
        pago, comuna: $("#np-entrega").value.trim(), nota: $("#np-nota").value.trim(), estado,
        cupon: d.desc ? $("#np-cupon").value.trim() : "", descuento: d.desc, puntos: d.pts,
        items: npItems.map(({ sku, nombre, detalle, cantidad, precio }) => ({ sku, nombre, detalle, cantidad, precio })) } } });
      $("#pedido-dlg").close();
      $("#save-msg").textContent = `${npVenta ? "Venta" : "Pedido"} #${id} ${npVenta ? "registrada" : "creado"}: cobra ${CLP.format(pago === "tarjeta" ? Math.round(total * 1.19) : total)}${pago === "tarjeta" ? " con IVA" : ""}.`
        + (d.pts ? ` Se descontaron ${NUM.format(d.pts)} puntos.` : "") + (ABIERTOS.includes(estado) ? " Sus cartas quedan apartadas." : ` Sus cartas quedan en "Pendientes de bajar en Scry".`);
      Object.assign(ped, { filtro: "todos", busqueda: "" });
      await cargarReservas(); renderFilas(); renderPedidos(); contarPorAtender();
    } catch (err) {
      $("#np-msg").textContent = err.status === 404 ? "Falta activar las ventas presenciales: corre supabase/15-venta-presencial.sql en Supabase." : `No se pudo registrar (${err.message}).`;
    }
    btn.disabled = false;
  }
  async function guardarEdicion() {
    const x = npEditando, motivo = $("#np-motivo").value.trim();
    const cambiaCartas = soloCartas(npItems) !== soloCartas((x.items || []).map((i) => ({ ...i, precio: parseInt(i.precio, 10) || 0 })));
    if (cambiaCartas && !motivo) { $("#np-msg").textContent = "Cambiaste cartas: escribe el motivo."; $("#np-motivo").focus(); return; }
    const btn = $("#np-crear"); btn.disabled = true; $("#np-msg").textContent = "Guardando…";
    const u = npCuenta(), estado = $("#np-estado").value;
    let r;
    try {
      r = await C.rest("rpc/editar_pedido", { method: "POST", body: { p_id: x.id, p_motivo: motivo, p_datos: {
        usuario: u ? u.id : (norm($("#np-correo").value) === norm((perfilesVistos.find((y) => y.id === x.usuario) || {}).email) ? x.usuario : null),
        nombre: $("#np-nombre").value.trim(), correo: $("#np-correo").value.trim(), telefono: $("#np-tel").value.trim(),
        pago: $("#np-pago").value, comuna: $("#np-entrega").value.trim(), nota: $("#np-nota").value.trim(), estado,
        items: npItems.map(({ sku, nombre, detalle, cantidad, precio }) => ({ sku, nombre, detalle, cantidad, precio })) } } });
    } catch (err) {
      $("#np-msg").textContent = err.status === 404 ? "Falta activar la edición: corre supabase/14-editar-pedidos.sql en Supabase." : `No se pudo guardar (${err.message}).`;
      btn.disabled = false; return;
    }
    const devolver = (r && r.devolver) || [];
    let aviso = "";
    if ($("#np-avisar").checked) aviso = await avisarCambio(x.id);
    $("#pedido-dlg").close(); btn.disabled = false;
    $("#save-msg").textContent = [`Pedido #${x.id} guardado.`, aviso,
      devolver.length && `Ya las habías bajado en Scry: súbelas de nuevo (${devolver.map((d) => `${d.cantidad} × ${d.nombre}`).join(", ")}).`].filter(Boolean).join(" ");
    await cargarReservas(); renderFilas(); renderPedidos(); contarPorAtender();
  }
  // Avisos de pedido nuevo en este celular: el service worker los muestra y aviso-pedido los manda.
  async function activarAvisos() {
    const btn = $("#avisos"), sb = CFG.supabase || {};
    const pedir = async (cuerpo) => {
      const r = await fetch(sb.url.replace(/\/$/, "") + "/functions/v1/aviso-pedido", { method: "POST",
        headers: { "Content-Type": "application/json", apikey: sb.anonKey, Authorization: "Bearer " + await C.token() }, body: JSON.stringify(cuerpo) });
      const res = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(res.error || "error " + r.status);
      return res;
    };
    btn.disabled = true; btn.textContent = "Activando…";
    try {
      if (await Notification.requestPermission() !== "granted") throw new Error("Permite las notificaciones del sitio en Chrome");
      const reg = await navigator.serviceWorker.register("sw-admin.js", { scope: "./admin" });
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        const { clave } = await pedir({ push: "clave" });
        const b = atob(clave.replace(/-/g, "+").replace(/_/g, "/"));
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(b, (c) => c.charCodeAt(0)) });
      }
      await pedir({ push: "suscribir", sub: sub.toJSON() });
      btn.textContent = "🔔 Avisos activos";
    } catch (e) {
      btn.textContent = "🔔 Activar avisos";
      $("#save-msg").textContent = "No se pudieron activar los avisos: " + e.message;
    }
    btn.disabled = false;
  }
  // El correo lo arma la función aviso-pedido con los datos guardados (no con los del navegador).
  async function avisarCambio(id) {
    const sb = CFG.supabase || {};
    try {
      const r = await fetch(sb.url.replace(/\/$/, "") + "/functions/v1/aviso-pedido", { method: "POST",
        headers: { "Content-Type": "application/json", apikey: sb.anonKey, Authorization: "Bearer " + await C.token() }, body: JSON.stringify({ cambio: id }) });
      const res = await r.json().catch(() => ({}));
      if (!r.ok) return "No se pudo mandar el correo al cliente.";
      return res.enviado ? `Avisamos a ${res.para}.` : "El pedido no tiene correo: avísale por WhatsApp.";
    } catch { return "No se pudo mandar el correo al cliente."; }
  }
  // Historial de ediciones de un pedido: fecha, motivo y qué cartas cambiaron.
  async function leerCambios(x) {
    let cs = [];
    try { cs = await C.rest(`pedido_cambios?pedido=eq.${x.id}&select=creado,motivo,antes,despues&order=creado.desc&limit=50`); } catch { /* sin SQL 14 */ }
    const cuenta = (l) => { const m = new Map(); for (const i of l || []) { const a = m.get(i.sku) || { nombre: i.nombre, n: 0 }; a.n += i.cantidad; m.set(i.sku, a); } return m; };
    return cs.map((c) => {
      const a = cuenta(c.antes.items), d = cuenta(c.despues.items), dif = [];
      for (const [k, v] of d) if (v.n > (a.get(k) || { n: 0 }).n) dif.push(`+${v.n - (a.get(k) || { n: 0 }).n} ${v.nombre}`);
      for (const [k, v] of a) if (v.n > (d.get(k) || { n: 0 }).n) dif.push(`−${v.n - (d.get(k) || { n: 0 }).n} ${v.nombre}`);
      if (c.antes.total !== c.despues.total) dif.push(`total ${CLP.format(c.antes.total)} → ${CLP.format(c.despues.total)}`);
      if (c.antes.estado !== c.despues.estado) dif.push(`${NOMBRE(c.antes.estado)} → ${NOMBRE(c.despues.estado)}`);
      return { fecha: new Date(c.creado).toLocaleString("es-CL", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }),
        motivo: c.motivo || "Sin motivo (datos del cliente o entrega)", detalle: dif.join(", ") };
    });
  }

  // ---------- Reservas (solo con Supabase): unidades vendidas que la tienda descuenta mientras llegan a Scry
  const HORAS_RESERVA = Math.min(72, Math.max(0, Math.round(Number(CFG.horasReserva ?? 12) || 0)));
  let reservadas = new Map();   // sku -> unidades reservadas en las últimas HORAS_RESERVA horas
  async function cargarReservas() {
    if (!SUPA || !HORAS_RESERVA) return;
    try {
      const r = await C.rest(`rpc/stock_reservado?horas=${HORAS_RESERVA}`);
      reservadas = new Map((r || []).map((x) => [x.sku, Number(x.cantidad) || 0]));
    } catch { /* falta correr supabase/07-reservas-y-avisos.sql: el panel sigue sin reservas */ }
  }
  async function venderUna(r, btn) {
    btn.disabled = true;
    try {
      await C.rest("reservas", { method: "POST", headers: { Prefer: "return=minimal" }, body: { sku: r.sku, cantidad: 1 } });
      await cargarReservas();
      $("#save-msg").textContent = `${r.nombre}: 1 unidad descontada de la tienda. Quedó en Pedidos > "Pendientes de bajar en Scry".`;
    } catch (e) { $("#save-msg").textContent = "No se pudo descontar: " + e.message; }
    renderFilas();
  }
  async function deshacerVenta(r, btn) {
    btn.disabled = true;
    try {
      const ult = await C.rest(`reservas?select=id&sku=eq.${encodeURIComponent(r.sku)}&pedido=is.null&order=creado.desc&limit=1`);
      if (!ult.length) { $("#save-msg").textContent = "Esa reserva viene de un pedido: cancélalo en la pestaña Pedidos."; }
      else {
        await C.rest(`reservas?id=eq.${ult[0].id}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
        await cargarReservas();
        $("#save-msg").textContent = `${r.nombre}: se deshizo la última venta marcada a mano.`;
      }
    } catch (e) { $("#save-msg").textContent = "No se pudo deshacer: " + e.message; }
    renderFilas();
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
        el("td", {}, String(r.cantidad),
          reservadas.get(r.sku) ? [el("br"), el("small", { class: "adm-reservada" }, `−${reservadas.get(r.sku)} vendida${reservadas.get(r.sku) > 1 ? "s" : ""}`)] : null,
          SUPA && HORAS_RESERVA ? [el("br"), el("button", { type: "button", class: "link-btn",
            title: "Descuenta 1 unidad de la tienda hasta que la bajes en Scry (venta en persona, por WhatsApp, etc.)",
            disabled: r.cantidad - (reservadas.get(r.sku) || 0) <= 0, onclick: (e) => venderUna(r, e.currentTarget) }, "Vendí 1")] : null,
          reservadas.get(r.sku) ? [" ", el("button", { type: "button", class: "link-btn", onclick: (e) => deshacerVenta(r, e.currentTarget) }, "Deshacer")] : null),
        el("td", {}, r.extra ? "—" : r.precio ? CLP.format(r.raw.precio_scry || r.precio) : "—"),
        el("td", {}, el("input", { type: "number", min: "0", step: "1", class: "adm-precio", value: r.extra ? (r.precio || "") : (precioWeb ?? ""),
          placeholder: r.extra ? "" : r.raw.precio_scry ? String(r.precio) : "= Scry", "aria-label": "Precio web",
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

  // ------------------------------------------------------------ Buscar en Scryfall (pestaña Agregar)
  const SF = "https://api.scryfall.com";
  let sfDeb, sfUlt = "";
  async function sfJSON(ruta) {
    const r = await fetch(SF + ruta);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error("Scryfall respondió " + r.status);
    return r.json();
  }
  function sfEscribe() {
    const q = $("#sf-q").value.trim();
    clearTimeout(sfDeb);
    if ([...$("#sf-nombres").options].some((o) => o.value === q)) return sfEdiciones(q);
    if (q.length < 2) return;
    sfDeb = setTimeout(async () => {
      try {
        const j = await sfJSON("/cards/autocomplete?q=" + encodeURIComponent(q));
        $("#sf-nombres").replaceChildren(...((j && j.data) || []).map((n) => el("option", { value: n })));
      } catch { /* sin sugerencias: se puede buscar igual con Enter */ }
    }, 250);
  }
  async function sfEdiciones(nombre) {
    if (!nombre || nombre === sfUlt) return;
    sfUlt = nombre;
    const caja = $("#sf-ediciones");
    $("#sf-msg").textContent = "Buscando ediciones…";
    try {
      // !"nombre" = nombre exacto; si no hay, búsqueda difusa para corregir errores de tipeo
      const prints = (n) => sfJSON("/cards/search?unique=prints&order=released&q=" + encodeURIComponent(`!"${n.replace(/"/g, "")}"`));
      let j = await prints(nombre);
      if (!j) { const c = await sfJSON("/cards/named?fuzzy=" + encodeURIComponent(nombre)); if (c) j = await prints(c.name); }
      if (sfUlt !== nombre) return;
      if (!j) { caja.hidden = true; $("#sf-msg").textContent = "Scryfall no encontró esa carta. Revisa el nombre (en inglés)."; return; }
      const cartas = j.data;
      $("#sf-msg").textContent = `${cartas.length}${j.has_more ? "+" : ""} ediciones de ${cartas[0].name}. Toca la tuya:`;
      caja.replaceChildren(...cartas.map((c) => {
        const img = (c.image_uris || (c.card_faces && c.card_faces[0].image_uris) || {}).small;
        const usd = (c.prices && (c.prices.usd || c.prices.usd_foil || c.prices.usd_etched)) || "";
        return el("button", { type: "button", title: c.set_name, onclick: () => sfElegir(c) },
          img ? el("img", { src: img, alt: "", loading: "lazy" }) : null,
          `${c.set.toUpperCase()} #${c.collector_number}`, el("br"), el("span", { class: "adm-note" }, c.set_name + (usd ? ` · US$${usd}` : "")));
      }));
      caja.hidden = false;
    } catch (e) {
      if (sfUlt !== nombre) return;  // ya se busca otra carta
      sfUlt = ""; caja.hidden = true;
      $("#sf-msg").textContent = "No se pudo consultar Scryfall: " + e.message;
    }
  }
  function sfElegir(c) {
    const f = $("#form-extra");
    f.juego.value = "MTG"; f.nombre.value = c.name; f.edicion.value = c.set; f.numero.value = c.collector_number;
    const fin = c.finishes || [];
    if (!fin.includes("nonfoil")) f.acabado.value = fin.includes("foil") ? "Foil" : fin.includes("etched") ? "Etched Foil" : f.acabado.value;
    $("#sf-ediciones").hidden = true; sfUlt = "";
    $("#sf-msg").textContent = `Listo: ${c.name} (${c.set.toUpperCase()} #${c.collector_number}). Revisa idioma, condición, acabado, precio y cantidad.`;
    f.precio.focus();
  }

  // ------------------------------------------------------------ Importar
  let impFilas = [];
  // Moxfield no deja leer sus mazos desde el navegador: la función "moxfield" de Supabase lo trae como texto.
  async function impMoxfield() {
    const link = $("#imp-mox").value.trim(), sb = CFG.supabase || {}, btn = $("#imp-mox-traer");
    if (btn.disabled) return;  // ya hay una lectura en curso (Enter repetido)
    let nombre = "";
    if (!/moxfield\.com\/decks\/[A-Za-z0-9_-]{5,}/.test(link)) { $("#imp-msg").textContent = "Pega un link como https://moxfield.com/decks/…"; return; }
    if (!sb.url) { $("#imp-msg").textContent = "Falta configurar Supabase para leer links de Moxfield."; return; }
    btn.disabled = true; $("#imp-msg").textContent = "Trayendo el mazo de Moxfield…";
    try {
      const headers = { apikey: sb.anonKey };
      if (C && C.sesion) headers.Authorization = "Bearer " + await C.token();
      const r = await fetch(sb.url.replace(/\/$/, "") + "/functions/v1/moxfield?link=" + encodeURIComponent(link), { headers });
      const res = await r.json().catch(() => ({}));
      if (!r.ok || !res.lineas) { $("#imp-msg").textContent = res.error || "No se pudo leer el mazo de Moxfield."; return; }
      $("#imp-archivo").value = ""; $("#imp-texto").value = res.lineas; nombre = res.nombre || "";
    } catch { $("#imp-msg").textContent = "No se pudo conectar para leer el mazo. Intenta de nuevo."; return; }
    finally { btn.disabled = false; }
    await impLeer();
    if (nombre) $("#imp-msg").textContent = `Mazo "${nombre}". ` + $("#imp-msg").textContent;
  }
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
    const om = res.omitidas || [];
    $("#imp-msg").textContent = `Formato detectado: ${res.formato}. ${impFilas.length} cartas distintas.` + (om.length
      ? ` ${om.length} ${om.length === 1 ? "línea no se importa" : "líneas no se importan"}: ` +
        om.slice(0, 6).map((o) => `${o.linea ? "línea " + o.linea + " " : ""}"${o.texto}" (${o.motivo})`).join("; ") +
        (om.length > 6 ? `; y ${om.length - 6} más.` : ".")
      : "");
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
        el("td", {}, el("input", { type: "number", min: "0", step: "1", class: "adm-precio", value: r.precio, placeholder: "auto", "aria-label": "Precio",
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
  const CAMPOS_TIENDA = ["lema", "aviso", "notaPedido", "whatsapp", "tasaUSD", "pagoEnvio", "transferencia"];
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
    // La barra de guardar solo aparece con cambios: pedidos, puntos y "Vendí 1" se guardan al instante.
    $(".adm-save").hidden = !c;
    contarAMano();
    $("#pendientes").textContent = c ? "Tienes cambios sin guardar en cartas o tienda" : "";
  }

  // ---------- Gastos y resumen del mes (supabase/19-gastos.sql)
  const G_CATEGORIAS = {
    gasto: ["Cartas Inventario", "Insumos", "Arriendo y Servicios Básicos", "Software y Suscripciones", "Logística y Envíos",
      "Servicios Profesionales", "Equipamiento y Mantención", "Impuestos y Patentes", "Otros Gastos Operativos"],
    ingreso: ["Venta Presencial / Eventos", "Redes Sociales / Directo", "Venta por Lotes / Mayorista", "Marketplace Scry", "highmarket.cl"],
  };
  const hoySantiago = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(new Date());
  const fGasto = $("#form-gasto").elements;
  let gFilas = [], gEditando = null, cargandoGastos = 0, gHojaUrl = "";

  // Si el valor guardado no está en la lista, se agrega para no perderlo al editar.
  function gElegir(select, valor) {
    if (![...select.options].some((o) => o.value === valor)) select.append(el("option", {}, valor));
    select.value = valor;
  }
  function gTipo(categoria) {
    const ingreso = fGasto.tipo.value === "ingreso";
    fGasto.categoria.replaceChildren(...G_CATEGORIAS[fGasto.tipo.value].map((c) => el("option", {}, c)));
    if (categoria) gElegir(fGasto.categoria, categoria);
    $("#g-l-categoria").textContent = ingreso ? "Canal de venta" : "Categoría";
    $("#g-l-proveedor").textContent = ingreso ? "Cliente" : "Proveedor";
    $("#g-l-pendiente").textContent = ingreso ? "Falta cobrarlo" : "Falta pagarlo";
    $("#g-fijo").hidden = ingreso;
  }
  // Formulario para anotar (x vacío) o para editar la fila x.
  function gFormulario(x) {
    gEditando = x ? x.id : null;
    $("#form-gasto").reset();
    fGasto.tipo.value = x ? x.tipo : "gasto";
    gTipo(x && x.categoria);
    fGasto.fecha.value = x ? x.fecha : hoySantiago();
    if (x) {
      fGasto.monto.value = NUM.format(x.monto);
      for (const k of ["detalle", "proveedor", "numero"]) fGasto[k].value = x[k];
      gElegir(fGasto.metodo, x.metodo);
      gElegir(fGasto.documento, x.documento);
      fGasto.fijo.value = x.fijo ? "1" : "";
      fGasto.pendiente.checked = x.pendiente;
    }
    $("#g-titulo").textContent = x ? "Editar lo anotado" : "Anotar compra o ingreso";
    $("#g-guardar").textContent = x ? "Guardar cambios" : "Anotar";
    $("#g-cancelar").hidden = !x;
  }

  async function renderGastos() {
    const yo = ++cargandoGastos;
    // Vacío al entrar, o mal escrito donde el navegador no tiene selector de mes: el actual.
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test($("#g-mes").value)) $("#g-mes").value = hoySantiago().slice(0, 7);
    const mes = $("#g-mes").value, [a, m] = mes.split("-").map(Number);
    const desde = `${mes}-01`, hasta = new Date(Date.UTC(a, m, 1)).toISOString().slice(0, 10);
    $("#g-status").textContent = "Cargando…";
    let r, filas, conf;
    try {
      [r, filas, conf] = await Promise.all([
        C.rest("rpc/finanzas_mes", { method: "POST", body: { p_mes: desde } }),
        C.rest(`gastos?select=*&fecha=gte.${desde}&fecha=lt.${hasta}&order=fecha.desc,id.desc`),
        C.rest("finanzas?id=eq.1&select=*"),  // *: si falta correr de nuevo el SQL (hoja_url), la pestaña carga igual
      ]);
    } catch (e) {
      if (yo !== cargandoGastos) return;
      gFilas = [];
      for (const id of ["#g-kpis", "#g-lista", "#g-canales", "#g-categorias"]) $(id).replaceChildren();
      $("#g-status").textContent = e.status === 404 ? "Falta activar los gastos: corre supabase/19-gastos.sql en Supabase (SQL Editor)."
        : "No se pudieron cargar los gastos.";
      return;
    }
    if (yo !== cargandoGastos) return;
    gFilas = filas;
    $("#g-status").textContent = "";
    const utilidad = r.ventas - r.gastos;
    $("#g-kpis").replaceChildren(
      tile("Ventas del mes", CLP.format(r.ventas)),
      tile("Gastos del mes", CLP.format(r.gastos), `${CLP.format(r.compras)} en compras de cartas`),
      tile("Utilidad (ventas − gastos)", (utilidad < 0 ? "−" : "") + CLP.format(Math.abs(utilidad)), r.ventas ? `margen ${Math.round((utilidad / r.ventas) * 100)}%` : "margen —"),
      tile("Margen estimado de lo vendido", CLP.format(Math.round(r.ventas * (1 - r.costo_pct / 100))), `si las cartas te costaron ${r.costo_pct}% del precio`),
      ...(r.por_pagar > 0 ? [tile("Por pagar", CLP.format(r.por_pagar), "gastos del mes sin pagar")] : []));
    $("#g-canales").replaceChildren(barras(r.por_canal.map((c) => ({ l: c.canal, v: c.monto, txt: CLP.format(c.monto) })), "Sin ventas este mes."));
    $("#g-categorias").replaceChildren(barras(r.por_categoria.map((c) => ({ l: c.categoria, v: c.monto, txt: CLP.format(c.monto) })), "Sin gastos este mes."));
    $("#g-proveedores").replaceChildren(...[...new Set(filas.map((f) => f.proveedor).filter(Boolean))].map((p) => el("option", { value: p })));
    $("#g-lista").replaceChildren(...(filas.length ? filas.map(gFila) : [el("li", {}, "Nada anotado este mes.")]));
    if (conf[0]) { $("#g-costo").value = conf[0].costo_pct; $("#g-clave").value = conf[0].clave; $("#g-hoja-url").value = gHojaUrl = conf[0].hoja_url || ""; }
  }
  function gFila(x) {
    const ingreso = x.tipo === "ingreso";
    let porBorrar = 0;
    const borrar = el("button", { type: "button", onclick: () => {
      if (Date.now() - porBorrar < 5000) return gBorrar(x, borrar);
      porBorrar = Date.now();
      borrar.textContent = "Confirmar";
      setTimeout(() => { borrar.textContent = "Borrar"; }, 5000);
      $("#save-msg").textContent = `Presiona "Confirmar" para borrar ${CLP.format(x.monto)} de ${x.categoria}.`;
    } }, "Borrar");
    return el("li", {},
      el("div", { class: "g-que" },
        el("b", {}, x.categoria),
        el("small", {}, [x.fecha.split("-").reverse().join("/"), x.detalle, x.proveedor, `${x.documento} ${x.numero}`.trim()].filter(Boolean).join(" · ")),
        x.pendiente ? el("small", { class: "adm-warn" }, ingreso ? "Falta cobrarlo" : "Falta pagarlo") : null),
      el("span", { class: ingreso ? "g-monto adm-ok" : "g-monto" }, `${ingreso ? "+" : ""}${CLP.format(x.monto)}`),
      el("button", { type: "button", onclick: () => { gFormulario(x); $("#form-gasto").scrollIntoView({ block: "start" }); fGasto.monto.focus({ preventScroll: true }); } }, "Editar"),
      borrar);
  }
  async function gBorrar(x, boton) {
    boton.disabled = true;
    try { await C.rest(`gastos?id=eq.${x.id}`, { method: "DELETE" }); }
    catch { boton.disabled = false; $("#save-msg").textContent = "No se pudo borrar. Intenta de nuevo."; return; }
    if (gEditando === x.id) gFormulario();
    $("#save-msg").textContent = "Borrado.";
    renderGastos();
  }
  async function gAnotar(ev) {
    ev.preventDefault();
    // Texto y no type=number: ahí "15.000" valdría 15.
    const monto = fGasto.monto.value.replace(/[$\s]/g, "");
    const n = /^(\d+|\d{1,3}(\.\d{3})+)$/.test(monto) ? Number(monto.replace(/\./g, "")) : 0;
    if (!(n > 0 && n <= 999999999)) { $("#save-msg").textContent = "Revisa el monto: solo pesos, sin decimales (ej: 15.000)."; fGasto.monto.focus(); return; }
    const tipo = fGasto.tipo.value, id = gEditando;
    const fila = { tipo, monto: n, fecha: fGasto.fecha.value, categoria: fGasto.categoria.value,
      fijo: tipo === "gasto" && !!fGasto.fijo.value, pendiente: fGasto.pendiente.checked };
    for (const k of ["detalle", "proveedor", "metodo", "documento", "numero"]) fila[k] = fGasto[k].value.trim();
    const boton = $("#g-guardar");
    boton.disabled = true;
    try {
      const r = await C.rest(id ? `gastos?id=eq.${id}` : "gastos",
        { method: id ? "PATCH" : "POST", body: fila, headers: { Prefer: "return=representation" } });
      if (!r.length) throw new Error("Esa anotación ya no existe.");
    } catch (e) { $("#save-msg").textContent = "No se pudo guardar: " + e.message; return; }
    finally { boton.disabled = false; }
    gFormulario();
    if (!id) {  // para anotar varias boletas seguidas
      fGasto.tipo.value = tipo;
      gTipo(fila.categoria);
      fGasto.fecha.value = fila.fecha;
    }
    $("#save-msg").textContent = `Guardado: ${CLP.format(n)} en ${fila.categoria}.`;
    $("#g-mes").value = fila.fecha.slice(0, 7);
    renderGastos();
  }
  async function gAjustar(cambio, listo) {
    try {
      const r = await C.rest("finanzas?id=eq.1", { method: "PATCH", body: cambio, headers: { Prefer: "return=representation" } });
      if (!r.length) throw new Error("sin permiso");
    } catch { $("#save-msg").textContent = "No se pudo guardar. Intenta de nuevo."; return; }
    $("#save-msg").textContent = listo;
    renderGastos();
  }
  let avisoClave = 0;
  function gCambiarClave() {
    if (Date.now() - avisoClave >= 5000) {
      avisoClave = Date.now();
      $("#save-msg").textContent = "La clave actual dejará de servir. Presiona \"Cambiar clave\" otra vez para confirmar.";
      return;
    }
    avisoClave = 0;
    const clave = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
    gAjustar({ clave }, "Clave nueva lista: cópiala y pégala en la hoja.");
  }
  const HOJA_URL = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/;  // el mismo patrón que el check del SQL
  function gGuardarHojaUrl(ev) {
    ev.preventDefault();
    const hoja_url = $("#g-hoja-url").value.trim();
    if (hoja_url && !HOJA_URL.test(hoja_url)) { $("#save-msg").textContent = "Esa dirección no sirve: copia la del Apps Script, que empieza con https://script.google.com/macros/s/ y termina en /exec."; return; }
    gAjustar({ hoja_url }, "Dirección guardada.");
  }
  async function gActualizarHoja() {
    if (!gHojaUrl) {
      $("#save-msg").textContent = "Falta conectar el botón: guarda abajo la dirección del Apps Script.";
      $(".g-conectar").open = true;
      $("#g-hoja-url").focus();
      return;
    }
    const boton = $("#g-sheets");
    boton.disabled = true;
    $("#save-msg").textContent = "Actualizando Google Sheets…";
    let res = "";
    try {
      // Sin cabeceras propias: petición simple, Apps Script no contesta el preflight.
      const r = await fetch(gHojaUrl, { method: "POST", body: $("#g-clave").value, signal: AbortSignal.timeout(30000) });
      res = (await r.text()).trim();
    } catch { /* red o tiempo agotado: cae en el aviso general */ }
    boton.disabled = false;
    $("#save-msg").textContent = res === "ok" ? "Google Sheets se está actualizando: los datos llegan en unos segundos."
      : res === "clave" ? "La clave de la hoja no coincide: copia la clave y pégala en Configuracion B19."
      : "No se pudo actualizar Google Sheets. Intenta de nuevo.";
  }
  gFormulario();
  fGasto.tipo.addEventListener("change", () => gTipo());
  $("#form-gasto").addEventListener("submit", gAnotar);
  $("#g-cancelar").addEventListener("click", () => gFormulario());
  $("#g-mes").addEventListener("change", renderGastos);
  $("#form-costo").addEventListener("submit", (ev) => { ev.preventDefault(); gAjustar({ costo_pct: Number($("#g-costo").value) }, "Costo estimado guardado."); });
  $("#g-copiar").addEventListener("click", () => navigator.clipboard.writeText($("#g-clave").value)
    .then(() => { $("#save-msg").textContent = "Clave copiada."; })
    .catch(() => { $("#g-clave").select(); $("#save-msg").textContent = "No se pudo copiar: selecciónala y cópiala a mano."; }));
  $("#g-cambiar").addEventListener("click", gCambiarClave);
  $("#form-hoja-url").addEventListener("submit", gGuardarHojaUrl);
  $("#g-sheets").addEventListener("click", gActualizarHoja);

  // ------------------------------------------------------------ Inicio
  document.addEventListener("DOMContentLoaded", () => {
    $("#login-supa").hidden = !SUPA; $("#login-token").hidden = SUPA;
    $("#enviar-codigo").addEventListener("click", pedirCodigo);
    $("#email").addEventListener("keydown", (e) => { if (e.key === "Enter") pedirCodigo(); });
    $("#verificar").addEventListener("click", verificarCodigo);
    $("#codigo").addEventListener("keydown", (e) => { if (e.key === "Enter") verificarCodigo(); });
    $("#otro-correo").addEventListener("click", () => { $("#paso-correo").hidden = false; $("#paso-codigo").hidden = true; $("#login-msg").textContent = ""; });
    let toast;  // los avisos de #save-msg flotan abajo y se borran solos
    new MutationObserver(() => { clearTimeout(toast); if ($("#save-msg").textContent && !/…$/.test($("#save-msg").textContent)) toast = setTimeout(() => { $("#save-msg").textContent = ""; }, 7000); })
      .observe($("#save-msg"), { childList: true, characterData: true, subtree: true });
    for (const id of ["#np-correo", "#np-desc", "#np-desc-tipo", "#np-pts"]) $(id).addEventListener("input", pintarNuevo);
    $("#np-pts-todos").addEventListener("click", () => { $("#np-pts").value = npDescuentos().maxPts; pintarNuevo(); });
    $("#np-buscar").addEventListener("input", buscarNuevo);
    // Enter en la búsqueda agrega la primera carta en vez de crear el pedido.
    $("#np-buscar").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); const b = $("#np-resultados button"); if (b) b.click(); } });
    $("#np-pago").addEventListener("change", pintarNuevo);
    $("#np-correo").addEventListener("change", () => { const u = npCuenta(); if (!u) return;
      if (!$("#np-nombre").value) $("#np-nombre").value = u.nombre || ""; if (!$("#np-tel").value) $("#np-tel").value = u.telefono || ""; });
    $("#np-cerrar").addEventListener("click", () => $("#pedido-dlg").close());
    $("#np-motivo").addEventListener("input", () => { $("#np-msg").textContent = ""; });
    $("#form-pedido").addEventListener("submit", crearPedidoAMano);
    $("#d-exportar").addEventListener("click", exportarDeseadas);
    $("#d-filtro").addEventListener("change", pintarDeseadas);
    let debD;
    $("#d-q").addEventListener("input", () => { clearTimeout(debD); debD = setTimeout(pintarDeseadas, 200); });
    $("#u-q").addEventListener("input", () => renderUsuarios());
    $("#pts-sumar").addEventListener("click", () => moverPuntos(1));
    $("#pts-quitar").addEventListener("click", () => moverPuntos(-1));
    $("#pts-cerrar").addEventListener("click", () => $("#puntos-dlg").close());
    $("#form-puntos").addEventListener("submit", (e) => { e.preventDefault(); moverPuntos(1); });
    $("#m-dias").addEventListener("change", renderDashboard);
    $("#m-actualizar").addEventListener("click", renderDashboard);
    $("#entrar").addEventListener("click", () => entrar($("#token").value, $("#recordar").checked));
    $("#token").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#entrar").click(); });
    $("#logout").addEventListener("click", salir);
    $("#avisos").addEventListener("click", activarAvisos);
    $("#guardar").addEventListener("click", guardar);
    $("#sync").addEventListener("click", sincronizar);
    for (const s of Object.values(MODOS)) $(s).addEventListener("change", cambiarModo);
    let deb;
    $("#q").addEventListener("input", () => { clearTimeout(deb); deb = setTimeout(renderFilas, 200); });
    $("#q-filtro").addEventListener("change", renderFilas);
    $("#form-extra").addEventListener("submit", agregarExtra);
    $("#form-tienda").addEventListener("input", marcarCambios);
    $("#form-edit").addEventListener("submit", aplicarEditor);
    $("#imp-leer").addEventListener("click", impLeer);
    $("#imp-mox-traer").addEventListener("click", impMoxfield);
    $("#imp-mox").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); impMoxfield(); } });
    $("#sf-q").addEventListener("input", sfEscribe);
    $("#sf-q").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); sfUlt = ""; sfEdiciones($("#sf-q").value.trim()); } });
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
      if (b.dataset.tab === "gastos") renderGastos();
      if (b.dataset.tab === "dashboard") renderDashboard();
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
