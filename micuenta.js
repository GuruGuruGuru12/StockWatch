/* Página "Mi cuenta" del cliente: pedidos actuales y anteriores, cartas deseadas y direcciones. */
(function () {
  "use strict";
  const CFG = window.TIENDA || {};
  const C = window.Cuenta;
  const $ = (s) => document.querySelector(s);
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid);
    return n;
  };
  const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
  const CLP = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP", maximumFractionDigits: 0 });
  const NUM = new Intl.NumberFormat("es-CL");
  const fecha = (d) => new Date(d).toLocaleDateString("es-CL", { day: "numeric", month: "short", year: "numeric" });
  let msgTimer;  // los avisos flotan abajo y se borran solos
  const msg = (t) => { $("#mc-msg").textContent = t; clearTimeout(msgTimer); if (t && !/…$/.test(t)) msgTimer = setTimeout(() => { $("#mc-msg").textContent = ""; }, 7000); };

  const PASOS = ["pendiente", "confirmado", "pagado", "enviado", "entregado"];
  const ETIQUETA = { pendiente: "Pendiente", confirmado: "Confirmado", pagado: "Pagado", enviado: "Enviado", entregado: "Entregado", cancelado: "Cancelado" };
  const ACTUALES = new Set(["pendiente", "confirmado", "pagado", "enviado"]);

  // ------------------------------------------------------------ Login
  let correo = "";
  function initLogin() {
    $("#mc-login").hidden = false;
    $("#mc-paso1").addEventListener("submit", async (e) => {
      e.preventDefault();
      correo = $("#mc-email").value.trim();
      $("#mc-login-msg").textContent = "Enviando código…";
      try {
        await C.pedirCodigo(correo);
        $("#mc-paso1").hidden = true; $("#mc-paso2").hidden = false;
        $("#mc-login-msg").textContent = `Enviamos un código a ${correo}. Si no llega, revisa spam.`;
        $("#mc-codigo").focus();
      } catch (err) {
        $("#mc-login-msg").textContent = err.captcha ? "No pudimos comprobar que no eres un robot. Intenta de nuevo." : err.status === 429 ? "Espera un minuto antes de pedir otro código." : "No pudimos enviar el código. Revisa el correo.";
      }
    });
    $("#mc-paso2").addEventListener("submit", async (e) => {
      e.preventDefault();
      $("#mc-login-msg").textContent = "Verificando…";
      try { await C.verificar(correo, $("#mc-codigo").value); $("#mc-login").hidden = true; iniciar(); }
      catch { $("#mc-login-msg").textContent = "Código incorrecto o vencido. Revisa o pide uno nuevo."; }
    });
    $("#mc-otro").addEventListener("click", () => { $("#mc-paso1").hidden = false; $("#mc-paso2").hidden = true; $("#mc-login-msg").textContent = ""; });
  }

  // ------------------------------------------------------------ Stock (para cartas deseadas)
  // Se lee solo nombre, nombre en inglés, edición, cantidad y precio: suficiente para decir si la tenemos.
  let stockPromesa = null;
  function stock() {
    // stock.json es la versión liviana que genera la Action; si no está, el CSV. Usa la caché del navegador.
    const url = CFG.stockUrl || "stock.csv";
    if (!stockPromesa) stockPromesa = (url === "stock.csv"
      ? fetch("stock.json").then((r) => { if (!r.ok) throw new Error(); return r.json(); }).then((j) => indexarJSON(window.stockFilas(j)))
      : Promise.reject())
      .catch(() => fetch(url).then((r) => r.text()).then(indexarStock))
      .catch(() => new Map());
    return stockPromesa;
  }
  function filasCSV(text) {
    const rows = []; let row = [], f = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"') q = true;
      else if (c === ",") { row.push(f); f = ""; }
      else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(f); rows.push(row); row = []; f = ""; }
      else f += c;
    }
    if (f !== "" || row.length) { row.push(f); rows.push(row); }
    return rows;
  }
  function indexarJSON({ cols, rows }) {
    const head = cols.map(norm);
    return indexarFilas(head, rows);
  }
  function indexarStock(text) {
    const rows = filasCSV(text.replace(/^﻿/, ""));
    const head = rows.shift().map(norm);
    return indexarFilas(head, rows);
  }
  function indexarFilas(head, rows) {
    const ix = (k) => head.indexOf(k);
    const iN = ix("nombre"), iE = ix("nombre_en"), iS = ix("edicion"), iC = ix("cantidad"), iP = ix("precio");
    const mapa = new Map(); // nombre normalizado -> [{edicion, cantidad, precio}]
    const nombres = new Map(); // nombre normalizado -> nombre tal cual (para sugerir al escribir)
    for (const r of rows) {
      const cant = parseInt(r[iC], 10) || 0;
      if (!cant) continue;
      for (const n of [r[iN], iE >= 0 && r[iE]]) if (n && !nombres.has(norm(n))) nombres.set(norm(n), n.trim());
      const it = { edicion: (r[iS] || "").toLowerCase(), cantidad: cant, precio: parseInt(r[iP], 10) || 0 };
      for (const n of new Set([norm(r[iN]), iE >= 0 && norm(r[iE]), iE >= 0 && norm((r[iE] || "").split(" // ")[0])].filter(Boolean))) {
        if (!mapa.has(n)) mapa.set(n, []);
        mapa.get(n).push(it);
      }
    }
    mapa.nombres = [...nombres.entries()];
    return mapa;
  }

  // ------------------------------------------------------------ Datos
  let perfil = null, pedidos = [], deseadas = [], dirs = [];

  async function iniciar() {
    $("#mc-app").hidden = false;
    msg("Cargando tu cuenta…");
    try {
      [perfil, pedidos, deseadas, dirs] = await Promise.all([
        C.perfil(),
        C.rest("pedidos?select=*&order=creado.desc&limit=200"),
        C.rest("deseadas?select=*&order=creado.desc"),
        C.rest("direcciones?select=*&order=principal.desc,creado.asc"),
      ]);
    } catch (e) {
      if (e.status === 401) { await C.salir(); $("#mc-app").hidden = true; initLogin(); return; }
      $("#mc-msg").textContent = (e.status === 404 ? "Falta activar las direcciones y cartas deseadas en la base de datos (el administrador debe correr supabase/02-mi-cuenta.sql)." : "No se pudo cargar tu cuenta. Recarga la página.");  // sin msg(): este aviso no se borra solo
      return;
    }
    msg("");
    perfil = perfil || {};
    // Un administrador puede leer todos los pedidos: aquí solo van los suyos (con cuenta o hechos sin cuenta con su correo).
    const yo = (C.sesion.email || "").trim().toLowerCase();
    pedidos = pedidos.filter((p) => p.usuario === C.sesion.id || (!p.usuario && (p.correo || "").trim().toLowerCase() === yo));
    $("#mc-saludo").textContent = perfil.nombre ? `Hola, ${perfil.nombre.split(" ")[0]}` : "Hola";
    $("#mc-email-txt").textContent = C.sesion.email;
    $("#mc-admin").hidden = perfil.rol !== "admin";
    const f = $("#mc-datos");
    f.elements.nombre.value = perfil.nombre || "";
    f.elements.telefono.value = perfil.telefono || "";
    pintarPedidos(); pintarDeseadas(); pintarDirs();
    // Los datos de transferencia los escribe el administrador en el panel (Tienda); se leen igual que la tienda.
    C.rest("ajustes?id=eq.1&select=data", { auth: false })
      .then((r) => { tienda = (r[0] && r[0].data && r[0].data.tienda) || {}; pintarPedidos(); }).catch(() => {});
    cargarPuntos();
    const tab = (location.hash || "").slice(1);
    if (tab) mostrarTab(tab);
  }

  // ------------------------------------------------------------ Puntos (1 punto = $1)
  // Solo se muestran: el saldo lo cambia el administrador y la base de datos no deja que nadie más lo toque.
  async function cargarPuntos() {
    if (perfil.puntos == null) return;  // la tienda aún no activa los puntos (supabase/06-puntos.sql)
    $("#tab-puntos").hidden = false;
    $("#n-puntos").textContent = perfil.puntos ? NUM.format(perfil.puntos) : "";
    $("#mc-pts-saldo").textContent = NUM.format(perfil.puntos);
    $("#mc-pts-clp").textContent = CLP.format(perfil.puntos);
    let movs = [];
    try { movs = await C.rest("puntos_movimientos?select=monto,saldo,motivo,creado&order=creado.desc&limit=100"); }
    catch { $("#mc-pts-hist").replaceChildren(el("li", { class: "muted mc-vacio" }, "No se pudo cargar el historial de puntos.")); return; }
    $("#mc-pts-hist").replaceChildren(...(movs.length ? movs.map((m) => el("li", { class: "mc-card mc-pts-mov" },
      el("b", { class: m.monto > 0 ? "mc-pts-mas" : "mc-pts-menos" }, `${m.monto > 0 ? "+" : "−"}${NUM.format(Math.abs(m.monto))}`),
      el("span", {}, m.motivo || (m.monto > 0 ? "Puntos agregados" : "Puntos usados")),
      el("small", { class: "muted" }, `${fecha(m.creado)} · saldo ${NUM.format(m.saldo)}`)))
      : [el("li", { class: "muted mc-vacio" }, "Todavía no tienes movimientos de puntos.")]));
  }

  // ------------------------------------------------------------ Pedidos
  // Para el cliente, Pendiente y Confirmado son lo mismo ("Recibido"); con retiro no hay paso "Enviado".
  const PAGO = { transferencia: "Transferencia", efectivo: "Efectivo al retirar", tarjeta: "Tarjeta al retirar (+ IVA)" };
  const esEnvio = (p) => (CFG.entregas || []).some((e) => e.pideDireccion && (p.comuna || "").startsWith(e.texto)) || /^env[ií]o/i.test(p.comuna || "");
  const etiqueta = (s) => s === "pendiente" || s === "confirmado" ? "Recibido" : ETIQUETA[s] || s;
  let tienda = {};  // datos de transferencia y WhatsApp del panel (ajustes), si se pudieron leer
  function comoPagar(p) {
    const hasta = new Date(new Date(p.creado).getTime() + 7 * 864e5);
    const vencido = hasta < new Date();
    const tr = p.pago === "transferencia" && (tienda.transferencia || "").trim();
    const wa = String(tienda.whatsapp || CFG.whatsapp || "").replace(/\D/g, "");
    return el("div", { class: "mc-pagar" },
      el("b", {}, vencido ? "El apartado venció" : "Para completar tu compra"),
      el("p", {}, vencido ? "Tus cartas volvieron a la tienda. Escríbenos si aún quieres el pedido."
        : `Tus cartas quedan apartadas hasta el ${hasta.toLocaleDateString("es-CL", { weekday: "long", day: "numeric", month: "long" })}.`),
      p.pago ? el("p", {}, "Pago: ", el("b", {}, PAGO[p.pago] || p.pago),
        p.pago === "tarjeta" ? ` · total con IVA ${CLP.format(Math.round(p.total * 1.19))}` : "") : null,
      tr && !vencido ? [el("p", {}, `Transfiere ${CLP.format(p.total)} a estos datos e indica el pedido #${p.id} en el comentario:`),
        el("pre", { class: "mc-transf" }, tr),
        el("button", { type: "button", class: "link-btn", onclick: (e) => {
          navigator.clipboard.writeText(tr).then(() => { e.target.textContent = "¡Copiado!"; }, () => { e.target.textContent = "No se pudo copiar"; });
        } }, "Copiar datos")] : null,
      wa ? el("a", { class: "add-btn mc-wa", target: "_blank", rel: "noopener",
        href: `https://wa.me/${wa}?text=${encodeURIComponent(p.pago === "transferencia" ? `Hola, te envío el comprobante del pedido #${p.id}.` : `Hola, te escribo por mi pedido #${p.id}.`)}` },
        p.pago === "transferencia" ? "Enviar comprobante por WhatsApp" : "Escribir por WhatsApp") : null);
  }
  function pedidoItem(p) {
    const actual = ACTUALES.has(p.estado);
    const pasos = ["recibido", "pagado", ...(esEnvio(p) || p.estado === "enviado" ? ["enviado"] : []), "entregado"];
    const paso = pasos.indexOf(p.estado === "pendiente" || p.estado === "confirmado" ? "recibido" : p.estado);
    return el("li", { class: "mc-card mc-pedido" },
      el("div", { class: "mc-pedido-head" },
        el("b", {}, `Pedido #${p.id}`), el("span", { class: "muted" }, fecha(p.creado)),
        el("span", { class: "estado estado-" + p.estado }, etiqueta(p.estado)),
        el("b", { class: "mc-total" }, CLP.format(p.total))),
      actual ? el("ol", { class: "mc-pasos", "aria-label": "Avance del pedido" },
        pasos.map((s, i) => el("li", { class: i <= paso ? "hecho" : null, "aria-current": i === paso ? "step" : null }, s === "recibido" ? "Recibido" : ETIQUETA[s]))) : null,
      actual && paso === 0 ? comoPagar(p) : null,
      el("ul", { class: "mc-items" }, p.items.map((i) => el("li", {},
        el("span", {}, `${i.cantidad} × ${i.nombre}`), el("small", { class: "muted" }, i.detalle || ""),
        el("span", {}, i.precio ? CLP.format(i.precio * i.cantidad) : "a consultar")))),
      p.comuna ? el("p", { class: "muted mc-envio" }, "Entrega: ", p.comuna) : null);
  }
  function pintarPedidos() {
    const act = pedidos.filter((p) => ACTUALES.has(p.estado)), ant = pedidos.filter((p) => !ACTUALES.has(p.estado));
    $("#n-actuales").textContent = act.length || "";
    $("#n-anteriores").textContent = ant.length || "";
    $("#mc-actuales").replaceChildren(...(act.length ? act.map(pedidoItem)
      : [el("li", { class: "muted mc-vacio" }, "No tienes pedidos en curso. Los pedidos que hagas con este correo aparecen aquí.")]));
    $("#mc-ant").hidden = !ant.length;
    $("#mc-anteriores").replaceChildren(...ant.map(pedidoItem));
  }

  // ------------------------------------------------------------ Deseadas
  async function pintarDeseadas() {
    $("#n-deseadas").textContent = deseadas.length || "";
    if (!deseadas.length) {
      $("#mc-deseadas").replaceChildren(el("li", { class: "muted mc-vacio" }, "Tu lista está vacía. Agrega las cartas que andas buscando, aunque no las tengamos: así sabemos qué conseguir."));
      return;
    }
    $("#mc-deseadas").replaceChildren(...deseadas.map((d) => fila(d, null)));
    const mapa = await stock();
    $("#mc-deseadas").replaceChildren(...deseadas.map((d) => fila(d, mapa)));
  }
  function fila(d, mapa) {
    let estado = el("span", { class: "muted" }, "Revisando stock…");
    if (mapa) {
      const hay = (mapa.get(norm(d.nombre)) || []).filter((x) => !d.edicion || x.edicion === d.edicion.toLowerCase());
      if (hay.length) {
        const unidades = hay.reduce((s, x) => s + x.cantidad, 0);
        const conPrecio = hay.filter((x) => x.precio).map((x) => x.precio);
        estado = el("a", { class: "mc-disp", href: `./#buscar=${encodeURIComponent(d.nombre)}` },
          `¡Disponible! ${unidades} ${unidades === 1 ? "unidad" : "unidades"}`,
          conPrecio.length ? ` desde ${CLP.format(Math.min(...conPrecio))}` : "", " · Ver en la tienda");
      } else estado = el("span", { class: "muted" }, "Sin stock por ahora");
    }
    return el("li", { class: "mc-card mc-deseada" },
      el("div", {}, d.cantidad > 1 ? el("span", { class: "mc-cant" }, `${d.cantidad}×`) : null, el("b", {}, d.nombre),
        d.edicion ? el("span", { class: "tag" }, d.edicion.toUpperCase()) : null,
        d.nota ? el("small", { class: "muted" }, " · " + d.nota) : null),
      estado,
      el("button", { type: "button", class: "link-btn", onclick: () => quitarDeseada(d) }, "Quitar"));
  }
  async function agregarDeseada(e) {
    e.preventDefault();
    const f = e.target;
    const d = { nombre: f.elements.nombre.value.trim().replace(/\s+/g, " "), edicion: f.elements.edicion.value.trim().toLowerCase(),
      nota: f.elements.nota.value.trim() };
    const cant = Math.min(99, Math.max(1, parseInt(f.elements.cantidad.value, 10) || 1));
    if (!d.nombre) return;
    if (!/^[a-z0-9]{0,10}$/.test(d.edicion)) { msg("La edición es el código corto de 3 a 5 letras (ej: mh3). Puedes dejarla vacía."); return; }
    const enviar = (body) => C.rest("deseadas", { method: "POST", headers: { Prefer: "return=representation" }, body });
    try {
      let r;
      try { r = await enviar(cant > 1 ? { ...d, cantidad: cant } : d); }
      catch (err) {
        // Si todavía no se corrió supabase/05-lista-deseados.sql, la columna "cantidad" no existe: se guarda sin ella.
        if (err.status !== 400 || !/cantidad/.test(err.message)) throw err;
        r = await enviar({ ...d, nota: [cant > 1 ? `${cant} copias` : "", d.nota].filter(Boolean).join(" · ").slice(0, 200) });
      }
      deseadas.unshift(r[0]); f.reset(); limpiarSugerencias(); pintarDeseadas();
      msg(`"${d.nombre}" quedó en tu lista. Te avisamos cuando la consigamos.`);
      f.elements.nombre.focus();
    } catch (err) {
      msg(err.status === 409 ? "Esa carta ya está en tu lista." : /m[aá]ximo/i.test(err.message) ? err.message : "No se pudo agregar la carta.");
    }
  }

  // ------------------------------------------------------------ Sugerencias al escribir
  // Nombres de nuestro stock (incluye los nombres en español) y, para cartas que no tenemos, los de Scryfall.
  // Al elegir una carta se sugieren sus ediciones.
  const SCRY = "https://api.scryfall.com";
  let sugTimer = null, sugPedido = 0, edNombre = "";
  function opciones(lista, valores) {
    lista.replaceChildren(...valores.map(([v, l]) => el("option", { value: v, label: l || null })));
  }
  function limpiarSugerencias() { opciones($("#mc-sug-nombres"), []); opciones($("#mc-sug-ed"), []); edNombre = ""; }
  async function sugerirNombres() {
    const q = $("#mc-des-nombre").value.trim();
    const yo = ++sugPedido;
    if (q.length < 2) { opciones($("#mc-sug-nombres"), []); return; }
    const nq = norm(q);
    const mapa = await stock();
    const propios = (mapa.nombres || []).filter(([k]) => k.includes(nq))
      .sort((a, b) => (b[0].startsWith(nq) - a[0].startsWith(nq)) || a[0].length - b[0].length).slice(0, 8).map(([, n]) => n);
    let externos = [];
    try {
      const r = await fetch(`${SCRY}/cards/autocomplete?q=${encodeURIComponent(q)}`);
      if (r.ok) externos = (await r.json()).data || [];
    } catch { /* sin Scryfall igual se puede escribir el nombre a mano */ }
    if (yo !== sugPedido) return;  // ya se escribió otra cosa
    const vistos = new Set();
    const todos = [...propios.map((n) => [n, "En stock"]), ...externos.map((n) => [n, ""])]
      .filter(([n]) => !vistos.has(norm(n)) && vistos.add(norm(n))).slice(0, 15);
    opciones($("#mc-sug-nombres"), todos);
  }
  async function sugerirEdiciones() {
    const nombre = $("#mc-des-nombre").value.trim();
    if (!nombre || norm(nombre) === edNombre) return;
    edNombre = norm(nombre);
    opciones($("#mc-sug-ed"), []);
    try {
      const r = await fetch(`${SCRY}/cards/search?unique=prints&order=released&dir=desc&q=${encodeURIComponent(`!"${nombre}" game:paper`)}`);
      if (!r.ok || edNombre !== norm(nombre)) return;
      const vistos = new Set();
      opciones($("#mc-sug-ed"), ((await r.json()).data || []).filter((c) => !vistos.has(c.set) && vistos.add(c.set))
        .slice(0, 60).map((c) => [c.set, `${c.set_name} (${(c.released_at || "").slice(0, 4)})`]));
    } catch { /* sin sugerencias de edición */ }
  }

  async function quitarDeseada(d) {
    try { await C.rest(`deseadas?id=eq.${d.id}`, { method: "DELETE" }); deseadas = deseadas.filter((x) => x.id !== d.id); pintarDeseadas(); }
    catch { msg("No se pudo quitar la carta."); }
  }

  // ------------------------------------------------------------ Direcciones
  function pintarDirs() {
    $("#n-direcciones").textContent = dirs.length || "";
    $("#mc-dirs").replaceChildren(...(dirs.length ? dirs.map((d) => el("li", { class: "mc-card mc-dir" + (d.principal ? " principal" : "") },
      el("div", {},
        el("b", {}, d.alias || "Dirección"), d.principal ? el("span", { class: "tag" }, "Principal") : null,
        el("p", {}, d.direccion, d.comuna ? `, ${d.comuna}` : "", d.region ? `, ${d.region}` : ""),
        el("small", { class: "muted" }, [d.nombre, d.telefono, d.notas].filter(Boolean).join(" · "))),
      el("div", { class: "mc-dir-acc" },
        d.principal ? null : el("button", { type: "button", class: "link-btn", onclick: () => hacerPrincipal(d) }, "Hacer principal"),
        el("button", { type: "button", class: "link-btn", onclick: () => editarDir(d) }, "Editar"),
        el("button", { type: "button", class: "link-btn", onclick: () => borrarDir(d) }, "Eliminar"))
    )) : [el("li", { class: "muted mc-vacio" }, "Agrega una dirección para que tus pedidos se llenen solos.")]));
  }
  function editarDir(d) {
    const f = $("#mc-dir-form");
    for (const k of ["id", "alias", "nombre", "direccion", "comuna", "region", "telefono", "notas"]) f.elements[k].value = d[k] ?? "";
    f.elements.principal.checked = !!d.principal;
    $("#mc-dir-titulo").textContent = "Editar dirección";
    $("#mc-dir-cancel").hidden = false;
    f.scrollIntoView({ behavior: "smooth" });
  }
  function limpiarDir() {
    const f = $("#mc-dir-form"); f.reset(); f.elements.id.value = "";
    $("#mc-dir-titulo").textContent = "Agregar dirección"; $("#mc-dir-cancel").hidden = true;
  }
  async function guardarDir(e) {
    e.preventDefault();
    const f = e.target;
    const d = {};
    for (const k of ["alias", "nombre", "direccion", "comuna", "region", "telefono", "notas"]) d[k] = f.elements[k].value.trim();
    const principal = f.elements.principal.checked || !dirs.length;
    const id = f.elements.id.value;
    if (!principal) d.principal = false;  // al editar, desmarcar "principal" sí la desmarca
    try {
      const r = id
        ? await C.rest(`direcciones?id=eq.${id}`, { method: "PATCH", headers: { Prefer: "return=representation" }, body: d })
        : await C.rest("direcciones", { method: "POST", headers: { Prefer: "return=representation" }, body: d });
      if (principal) await C.rest("rpc/direccion_principal", { method: "POST", body: { dir_id: r[0].id } });
      dirs = await C.rest("direcciones?select=*&order=principal.desc,creado.asc");
      limpiarDir(); pintarDirs(); msg("Dirección guardada.");
    } catch { msg("No se pudo guardar la dirección. Revisa que la dirección tenga al menos 3 caracteres."); }
  }
  async function hacerPrincipal(d) {
    try { await C.rest("rpc/direccion_principal", { method: "POST", body: { dir_id: d.id } }); dirs = await C.rest("direcciones?select=*&order=principal.desc,creado.asc"); pintarDirs(); }
    catch { msg("No se pudo cambiar la dirección principal."); }
  }
  // Eliminar sin diálogos del navegador: el primer clic pide confirmar.
  let porBorrar = null;
  async function borrarDir(d) {
    if (porBorrar !== d.id) { porBorrar = d.id; msg(`Presiona "Eliminar" otra vez para borrar "${d.alias || d.direccion}".`); setTimeout(() => { porBorrar = null; }, 5000); return; }
    try { await C.rest(`direcciones?id=eq.${d.id}`, { method: "DELETE" }); dirs = dirs.filter((x) => x.id !== d.id); pintarDirs(); msg("Dirección eliminada."); }
    catch { msg("No se pudo eliminar la dirección."); }
  }

  // ------------------------------------------------------------ Mis datos
  async function guardarDatos(e) {
    e.preventDefault();
    const f = e.target;
    const d = { nombre: f.elements.nombre.value.trim(), telefono: f.elements.telefono.value.trim() };
    try { await C.rest(`perfiles?id=eq.${C.sesion.id}`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: d }); perfil = { ...perfil, ...d }; msg("Datos guardados."); }
    catch { msg("No se pudieron guardar tus datos."); }
  }

  // ------------------------------------------------------------ Pestañas
  function mostrarTab(t) {
    t = { actuales: "pedidos", anteriores: "pedidos", direcciones: "datos" }[t] || t;  // enlaces de antes
    const b = [...document.querySelectorAll(".mc-tabs button")].find((x) => x.dataset.tab === t);
    if (!b) return;  // un enlace con un # desconocido no rompe la página
    for (const x of document.querySelectorAll(".mc-tabs button")) x.classList.toggle("active", x === b);
    for (const p of document.querySelectorAll("[data-panel]")) p.hidden = p.dataset.panel !== t;
    history.replaceState(null, "", "#" + t);
    msg("");
  }

  document.addEventListener("DOMContentLoaded", () => {
    if (CFG.nombre) window.pintarMarca($("#store-name"), CFG.nombre);
    if (!C || !C.activo) { $("#mc-msg").textContent = "Las cuentas todavía no están activadas en esta tienda."; $("#mc-app").hidden = false; return; }
    for (const b of document.querySelectorAll(".mc-tabs button")) b.addEventListener("click", () => mostrarTab(b.dataset.tab));
    $("#mc-des-form").addEventListener("submit", agregarDeseada);
    $("#mc-des-nombre").addEventListener("input", () => { clearTimeout(sugTimer); sugTimer = setTimeout(sugerirNombres, 250); });
    $("#mc-des-nombre").addEventListener("change", sugerirEdiciones);
    $("#mc-des-edicion").addEventListener("focus", sugerirEdiciones);
    $("#mc-dir-form").addEventListener("submit", guardarDir);
    $("#mc-dir-cancel").addEventListener("click", limpiarDir);
    $("#mc-datos").addEventListener("submit", guardarDatos);
    $("#mc-salir").addEventListener("click", async () => { await C.salir(); location.href = "./"; });
    if (C.sesion) iniciar(); else initLogin();
  });
})();
