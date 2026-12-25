/* Catálogo de cartas con pedido por WhatsApp.
 * Sin servidor: lee el stock desde un CSV (archivo local o Google Sheets publicado),
 * completa imágenes y datos con la API pública de Scryfall y arma el pedido en el navegador.
 */
(function () {
  "use strict";

  const CFG = Object.assign(
    { nombre: "Catálogo", lema: "", whatsapp: "", stockUrl: "stock.csv", notaPedido: "", mostrarAgotadas: false,
      tasaUSD: 0, redondeo: 100, aviso: "", redes: [] },
    window.TIENDA || {}
  );

  const CLP = new Intl.NumberFormat("es-CL", { style: "currency", currency: "CLP", maximumFractionDigits: 0 });
  const conIva = (n) => Math.round(n * 1.19);  // tarjeta en máquina presencial: total + 19% de IVA
  const COND_ORDER = ["NM", "LP", "MP", "HP", "DMG"];
  const COND_LABEL = { NM: "Near Mint", LP: "Lightly Played", MP: "Moderately Played", HP: "Heavily Played", DMG: "Dañada" };
  const CACHE_KEY = "scryfall-cache-v4";
  // Borra cachés antiguas (podían pesar varios MB)
  try { ["scryfall-cache-v1", "scryfall-cache-v2", "scryfall-cache-v3"].forEach((k) => localStorage.removeItem(k)); } catch { /* nada */ }
  const CACHE_TTL = 24 * 3600 * 1000; // 1 día: así los precios de referencia se mantienen al día
  const CART_KEY = "pedido-v1";
  const SCRY_IMG = "https://cards.scryfall.io/";

  const $ = (sel) => document.querySelector(sel);
  const money = (n) => (n > 0 ? CLP.format(n) : "A consultar");
  const precioTarjeta = (n) => (n > 0 ? el("small", { class: "iva" }, "Con tarjeta " + CLP.format(conIva(n))) : null);
  const front = (n) => norm(String(n).split(/\s+\/\/?\s+/)[0]);
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat()) if (kid != null) n.append(kid);
    return n;
  };

  let items = [];          // stock normalizado
  let cart = loadCart();   // { sku: cantidad }

  // ------------------------------------------------------------------ CSV
  function parseCSV(text) {
    const rows = [];
    let row = [], field = "", q = false;
    text = text.replace(/^﻿/, "");
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
        else field += c;
      } else if (c === '"') q = true;
      else if (c === ",") { row.push(field); field = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(field); rows.push(row); row = []; field = "";
      } else field += c;
    }
    if (field !== "" || row.length) { row.push(field); rows.push(row); }
    const nonEmpty = rows.filter((r) => r.some((x) => x.trim() !== ""));
    if (!nonEmpty.length) return [];
    const head = nonEmpty[0].map((h) => norm(h));
    return nonEmpty.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] || "").trim()])));
  }

  // Stock: primero stock.json (liviano y rápido de leer en el celular; lo genera la Action),
  // si no existe, el CSV. Usa la caché normal del navegador (GitHub Pages la renueva cada 10 min).
  async function leerStock() {
    const url = CFG.stockUrl;
    if (url === "stock.csv") {
      try {
        const r = await fetch("stock.json");
        if (r.ok) {
          const { cols, rows } = window.stockFilas(await r.json());
          return rows.map((row) => { const o = {}; for (let i = 0; i < cols.length; i++) o[cols[i]] = row[i]; return o; });
        }
      } catch { /* sigue con el CSV */ }
    }
    const res = await fetch(url);
    if (!res.ok) throw new Error("HTTP " + res.status);
    textosListos = Promise.resolve();   // el CSV ya trae el texto de reglas
    return parseCSV(await res.text());
  }
  // Unidades reservadas por pedidos confirmados o ventas marcadas en el panel (Supabase).
  // Se descuentan del stock de Scry durante CFG.horasReserva horas, mientras la venta llega a Scry.
  // Si Supabase no responde en 3 s o no está configurado, se muestra el stock de Scry tal cual.
  function leerReservas() {
    const h = Number(CFG.horasReserva) || 0;
    if (!window.Cuenta || !window.Cuenta.activo || h <= 0) return Promise.resolve([]);
    return Promise.race([
      window.Cuenta.rest(`rpc/stock_reservado?horas=${Math.min(72, Math.round(h))}`, { auth: false }),
      new Promise((ok) => setTimeout(() => ok([]), 3000)),
    ]).then((r) => (Array.isArray(r) ? r : [])).catch(() => []);
  }
  function aplicarReservas(list, reservas) {
    const por = new Map(reservas.map((r) => [String(r.sku), Number(r.cantidad) || 0]));
    if (!por.size) return;
    for (const it of list) {
      const r = por.get(it.sku);
      if (r > 0) it.cantidad = Math.max(0, it.cantidad - r);
    }
  }

  // Texto de reglas (en inglés): pesa casi la mitad del stock, así que se pide solo al
  // buscar por texto o al abrir el detalle de una carta.
  let textosListos = null;
  function cargarTextos() {
    if (!textosListos) textosListos = fetch("textos.json").then((r) => r.ok ? r.json() : {}).then((t) => {
      for (const it of items) if (!it.texto && t[it.sku]) it.texto = t[it.sku];
    }).catch(() => { textosListos = null; });
    return textosListos;
  }

  // minúsculas y sin tildes, para cabeceras y búsquedas
  function norm(s) {
    return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
  }
  // Versión normalizada de un campo de la carta, calculada una sola vez (la búsqueda corre en cada tecla).
  function nf(it, campo) {
    const c = it._n || (it._n = {});
    const v = it[campo] || "";
    if (!c[campo] || c[campo][0] !== v) c[campo] = [v, norm(v)];
    return c[campo][1];
  }

  function toInt(s) {
    const n = parseInt(String(s || "").replace(/[^\d-]/g, ""), 10);
    return Number.isFinite(n) ? n : 0;
  }

  function normalizeRow(r, idx) {
    const juego = (r.juego || "MTG").trim().toUpperCase();
    const foilRaw = norm(r.foil);
    const foil = ["si", "sí", "s", "yes", "y", "1", "true", "foil", "x"].includes(foilRaw);
    const cond = (r.condicion || "NM").toUpperCase();
    const set = (r.edicion || "").toLowerCase();
    const numero = (r.numero || "").trim();
    const idioma = (r.idioma || "EN").toUpperCase();
    const sku = r.sku || [juego, set || norm(r.nombre).replace(/\W+/g, "-"), numero, idioma, cond, foil ? "F" : "N"].join("-");
    return {
      idx, sku, juego, nombre: r.nombre || "", nombreEn: r.nombre_en || "", set, numero, idioma, cond, foil,
      precio: toInt(r.precio), precioRef: false, usd: null, cantidad: Math.max(0, toInt(r.cantidad)),
      imagen: r.imagen || "", notas: r.notas || "",
      // completados por Scryfall
      img: r.imagen || "", imgLarge: r.imagen || "", setName: "", tipo: "", colores: null, rareza: "", scryUrl: "",
      ...(r.img && juego === "MTG" ? {
        // La Action diaria ya trajo estos datos de Scryfall: la página no necesita pedirlos.
        scryOk: true,
        img: r.imagen || SCRY_IMG + "normal/" + r.img, imgLarge: r.imagen || SCRY_IMG + "large/" + r.img,
        setName: r.edicion_nombre || "", tipo: r.tipo || "", rareza: r.rareza || "",
        colores: r.colores === "C" ? [] : (r.colores || "").split(""),
        scryUrl: set && numero ? `https://scryfall.com/card/${set}/${encodeURIComponent(numero)}` : "",
        cmc: r.cmc === "" || r.cmc == null ? null : parseFloat(r.cmc), mana: r.mana || "",
        ci: r.ci === "C" ? [] : (r.ci || "").split(""), legal: r.legal || "", pt: r.pt || "",
        variante: r.variante ? r.variante.split(",") : [], artista: r.artista || "", texto: r.texto || "",
      } : {}),
      acabado: r.acabado || (foil ? "Foil" : "Normal"),
    };
  }

  // ------------------------------------------------------------- Scryfall
  function loadCache() {
    try {
      const c = JSON.parse(localStorage.getItem(CACHE_KEY) || "{}");
      return c && c.t && Date.now() - c.t < CACHE_TTL ? c : { t: Date.now(), d: {} };
    } catch { return { t: Date.now(), d: {} }; }
  }
  function saveCache(c) {
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(c)); } catch { /* sin espacio: no pasa nada */ }
  }

  function identifierFor(it) {
    if (it.set && it.numero) return { set: it.set, collector_number: it.numero };
    if (it.set) return { name: it.nombre, set: it.set };
    return { name: it.nombre };
  }
  function idKey(id) {
    return id.collector_number != null ? `${id.set}|${id.collector_number}`.toLowerCase()
      : id.set ? `${norm(id.name)}|${id.set}` : norm(id.name);
  }
  function cardKeys(card) {
    const names = [card.name];
    if (card.name.includes(" // ")) names.push(card.name.split(" // ")[0]);
    const keys = [`${card.set}|${card.collector_number}`.toLowerCase()];
    for (const n of names) keys.push(`${norm(n)}|${card.set}`, norm(n));
    return keys;
  }
  function slim(card) {
    const face = card.image_uris ? card : (card.card_faces && card.card_faces[0]) || {};
    const uris = face.image_uris || {};
    let colors = card.colors;
    if (!colors && card.card_faces) colors = [...new Set(card.card_faces.flatMap((f) => f.colors || []))];
    const p = card.prices || {};
    return {
      img: uris.normal || "", imgLarge: uris.large && uris.large !== uris.normal ? uris.large : "",
      setName: card.set_name, tipo: card.type_line || face.type_line || "",
      colores: colors || [], rareza: card.rarity, nombre: card.name,
      usd: { usd: p.usd, usd_foil: p.usd_foil, usd_etched: p.usd_etched },
      scryUrl: `https://scryfall.com/card/${card.set}/${encodeURIComponent(card.collector_number)}`,
    };
  }

  async function enrich(list, onProgress) {
    if (list.every((it) => it.juego !== "MTG" || it.scryOk)) return; // todo vino en el CSV
    const cache = loadCache();
    const pending = new Map(); // key -> identifier
    for (const it of list) {
      if (it.juego !== "MTG" || it.scryOk) continue;
      const id = identifierFor(it);
      const k = idKey(id);
      if (!cache.d[k] && !pending.has(k)) pending.set(k, id);
    }
    const ids = [...pending.values()];
    for (let i = 0; i < ids.length; i += 75) {
      const batch = ids.slice(i, i + 75);
      try {
        const res = await fetch("https://api.scryfall.com/cards/collection", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ identifiers: batch }),
        });
        if (!res.ok) throw new Error("Scryfall " + res.status);
        const json = await res.json();
        const found = new Map();
        for (const card of json.data || []) for (const k of cardKeys(card)) found.set(k, slim(card));
        for (const id of batch) {
          const k = idKey(id);
          cache.d[k] = found.get(k) || { notFound: true };
        }
      } catch (e) {
        console.warn("No se pudo consultar Scryfall:", e);
        break; // sin conexión con Scryfall: se muestran las cartas sin imagen
      }
      applyInfo(list, cache);
      onProgress && onProgress();
      if (i + 75 < ids.length) await new Promise((r) => setTimeout(r, 120)); // respeta el límite de Scryfall
    }
    saveCache(cache);
    applyInfo(list, cache, true);
  }

  function applyInfo(list, cache, avisar) {
    let avisos = 0;
    for (const it of list) {
      if (it.juego !== "MTG" || it.scryOk) continue;
      const info = cache.d[idKey(identifierFor(it))];
      if (!info || info.notFound) {
        if (avisar && info && avisos++ < 30) console.warn(`Scryfall no encontró: ${it.nombre} (${it.set} ${it.numero})`);
        continue;
      }
      it.scryOk = true;
      // Solo se avisa en cartas en inglés: las en español/japonés tienen otro nombre a propósito.
      if (avisar && it.idioma === "EN" && info.nombre && front(info.nombre) !== front(it.nombre) && avisos++ < 30)
        console.warn(`Revisa edición/número de "${it.nombre}": Scryfall indica "${info.nombre}".`);
      Object.assign(it, {
        img: it.imagen || info.img, imgLarge: it.imagen || info.imgLarge || info.img, setName: info.setName,
        tipo: info.tipo, colores: info.colores, rareza: info.rareza, scryUrl: info.scryUrl,
      });
      const p = info.usd || {};
      const usd = parseFloat(it.foil ? (p.usd_foil || p.usd_etched) : (p.usd || p.usd_foil)) || null;
      it.usd = usd;
      // Sin precio en la planilla: se calcula con el precio de referencia en USD × tasa de config.js
      if ((!it.precio || it.precioRef) && usd && CFG.tasaUSD > 0) {
        const step = Math.max(1, CFG.redondeo || 1);
        it.precio = Math.ceil((usd * CFG.tasaUSD) / step) * step;
        it.precioRef = true;
      }
    }
  }

  // --------------------------------------------------------------- Filtros
  function fillSelect(sel, values, labelFn = (v) => v) {
    const keep = sel.options[0], prev = sel.value;
    sel.replaceChildren(keep, ...values.map((v) => el("option", { value: v }, labelFn(v))));
    sel.value = values.includes(prev) ? prev : "";
  }

  function buildFilterOptions() {
    const uniq = (arr) => [...new Set(arr.filter(Boolean))];
    const games = uniq(items.map((i) => i.juego)).sort();
    fillSelect($("#f-game"), games);
    $("#f-game").hidden = games.length < 2;
    const sets = new Map();
    for (const i of items) if (i.set) sets.set(i.set, i.setName || i.set.toUpperCase());
    const setList = [...sets.entries()].sort((a, b) => a[1].localeCompare(b[1]));
    fillSelect($("#f-set"), setList.map((s) => s[0]), (v) => `${sets.get(v)} (${v.toUpperCase()})`);
    // Con más de 200 ediciones, un buscador es más cómodo que una lista desplegable.
    $("#f-set-lista").replaceChildren(...setList.map(([c, n]) => el("option", { value: `${n} (${c.toUpperCase()})` })));
    fillSelect($("#f-cond"), uniq(items.map((i) => i.cond)).sort((a, b) => COND_ORDER.indexOf(a) - COND_ORDER.indexOf(b)));
    fillSelect($("#f-lang"), uniq(items.map((i) => i.idioma)).sort());
    const orden = (a, b) => (a === "Normal" ? -1 : b === "Normal" ? 1 : a === "Foil" ? -1 : b === "Foil" ? 1 : a.localeCompare(b));
    fillSelect($("#a-acabado"), uniq(items.map((i) => i.acabado)).sort(orden));
    fillSelect($("#a-variante"), uniq(items.flatMap((i) => i.variante || [])).sort());
  }

  // ------------------------------------------------------ Búsqueda avanzada
  const num = (id) => { const v = $(id).value; return v === "" ? null : parseFloat(v); };
  const checked = (name) => [...document.querySelectorAll(`input[name="${name}"]:checked`)].map((x) => x.value);
  function advFilters() {
    return {
      texto: norm($("#a-texto").value), tipo: $("#a-tipo").value, subtipo: norm($("#a-subtipo").value),
      cols: checked("a-col"), colde: $("#a-colde").value, colmodo: $("#a-colmodo").value,
      cmc: num("#a-cmc"), cmcOp: $("#a-cmc-op").value,
      pow: num("#a-pow"), powOp: $("#a-pow-op").value, tou: num("#a-tou"), touOp: $("#a-tou-op").value,
      formato: $("#a-formato").value, acabado: $("#a-acabado").value, variante: $("#a-variante").value,
      rar: checked("a-rar"), pmin: num("#a-pmin"), pmax: num("#a-pmax"),
      artista: norm($("#a-artista").value), cant: num("#a-cant"),
    };
  }
  function advCount(a) {
    return [a.texto, a.tipo, a.subtipo, a.cols.length, a.cmc != null, a.pow != null, a.tou != null, a.formato,
      a.acabado, a.variante, a.rar.length, a.pmin != null || a.pmax != null, a.artista, a.cant != null].filter(Boolean).length;
  }
  const cmp = (v, op, x) => v != null && !Number.isNaN(v) && (op === "<=" ? v <= x : op === ">=" ? v >= x : v === x);
  function matchesColors(it, a) {
    if (!a.cols.length) return true;
    const have = a.colde === "ci" ? it.ci : it.colores;
    if (!have) return false;
    const want = a.cols.filter((c) => c !== "C");
    const incoloro = a.cols.includes("C");
    if (a.colmodo === "alguno") return (incoloro && have.length === 0) || want.some((c) => have.includes(c));
    if (a.colmodo === "maximo") return have.every((c) => want.includes(c));
    if (a.colmodo === "exacto") return incoloro && !want.length ? have.length === 0
      : have.length === want.length && want.every((c) => have.includes(c));
    return incoloro && !want.length ? have.length === 0 : want.every((c) => have.includes(c)); // incluye
  }
  function matchesAdv(it, a) {
    if (!advCount(a)) return true;
    const tipo = nf(it, "tipo");
    const [pw, tg] = (it.pt || "").split("/").map((x) => (/^-?\d+(\.\d+)?$/.test(x || "") ? parseFloat(x) : NaN));
    return (!a.texto || nf(it, "texto").includes(a.texto) || nf(it, "nombre").includes(a.texto)) &&
      (!a.tipo || (a.tipo === "tribal" ? /tribal|kindred/.test(tipo) : tipo.includes(a.tipo))) &&
      (!a.subtipo || (tipo.split(/[—-]/)[1] || "").includes(a.subtipo)) &&
      matchesColors(it, a) &&
      (a.cmc == null || cmp(it.cmc, a.cmcOp, a.cmc)) &&
      (a.pow == null || cmp(pw, a.powOp, a.pow)) &&
      (a.tou == null || cmp(tg, a.touOp, a.tou)) &&
      (!a.formato || (it.legal || "").includes(a.formato)) &&
      (!a.acabado || it.acabado === a.acabado) &&
      (!a.variante || (it.variante || []).includes(a.variante)) &&
      (!a.rar.length || a.rar.includes(it.rareza) || (a.rar.includes("special") && it.rareza === "bonus")) &&
      (a.pmin == null || it.precio >= a.pmin) && (a.pmax == null || (it.precio > 0 && it.precio <= a.pmax)) &&
      (!a.artista || nf(it, "artista").includes(a.artista)) &&
      (a.cant == null || it.cantidad >= a.cant);
  }

  function currentFilters() {
    return {
      text: norm($("#f-text").value), game: $("#f-game").value, set: $("#f-set").value,
      cond: $("#f-cond").value, lang: $("#f-lang").value, foil: $("#f-foil").value,
      color: $("#f-color").value, sort: $("#f-sort").value,
    };
  }

  function matchesColor(it, c) {
    if (!c) return true;
    const cols = it.colores;
    if (!cols) return false;
    if (c === "M") return cols.length > 1;
    if (c === "C") return cols.length === 0;
    return cols.includes(c);
  }

  function visibleItems() {
    const f = currentFilters();
    const a = advFilters();
    const n = advCount(a);
    $("#adv-toggle").textContent = n ? `Búsqueda avanzada (${n})` : "Búsqueda avanzada";
    const nf2 = [f.game, f.set, f.cond, f.lang, f.foil, f.color].filter(Boolean).length + n;
    $("#filtros-toggle").textContent = nf2 ? `Filtros (${nf2})` : "Filtros";
    const out = items.filter((it) =>
      (CFG.mostrarAgotadas || it.cantidad > 0) &&
      (!f.text || nf(it, "nombre").includes(f.text) || (it.nombreEn && nf(it, "nombreEn").includes(f.text))) &&
      (!f.game || it.juego === f.game) &&
      (!f.set || it.set === f.set) &&
      (!f.cond || it.cond === f.cond) &&
      (!f.lang || it.idioma === f.lang) &&
      (!f.foil || (f.foil === "si") === it.foil) &&
      matchesColor(it, f.color) &&
      matchesAdv(it, a) &&
      enSeccion(it)
    );
    const byName = (a, b) => a.nombre.localeCompare(b.nombre, "es") || a.precio - b.precio;
    const RAR = { mythic: 0, special: 1, bonus: 1, rare: 2, uncommon: 3, common: 4 };
    const cmcOf = (it) => (it.cmc == null ? 99 : it.cmc);
    if (f.sort === "cmc-asc") out.sort((a, b) => cmcOf(a) - cmcOf(b) || byName(a, b));
    else if (f.sort === "cmc-desc") out.sort((a, b) => (b.cmc ?? -1) - (a.cmc ?? -1) || byName(a, b));
    else if (f.sort === "rareza") out.sort((a, b) => (RAR[a.rareza] ?? 9) - (RAR[b.rareza] ?? 9) || byName(a, b));
    else if (f.sort === "relevancia") out.sort((a, b) => (b.destacada ? 1 : 0) - (a.destacada ? 1 : 0) || (b.llegada || 0) - (a.llegada || 0) || byName(a, b));
    else if (f.sort === "nuevas") out.sort((a, b) => (b.llegada || 0) - (a.llegada || 0) || byName(a, b));
    else if (f.sort === "stock") out.sort((a, b) => b.cantidad - a.cantidad || byName(a, b));
    else if (f.sort === "precio-asc") out.sort((a, b) => a.precio - b.precio || byName(a, b));
    else if (f.sort === "precio-desc") out.sort((a, b) => b.precio - a.precio || byName(a, b));
    else out.sort(byName);
    return out;
  }

  // ---------------------------------------------------------------- Render
  function tags(it) {
    return el("div", { class: "tags" },
      el("span", { class: "tag cond-" + it.cond.toLowerCase(), title: COND_LABEL[it.cond] || it.cond }, it.cond),
      el("span", { class: "tag" }, it.idioma),
      it.foil ? el("span", { class: "tag foil" }, it.acabado && it.acabado !== "Normal" ? it.acabado : "Foil") : null,
      it.set ? el("span", { class: "tag muted", title: it.setName }, it.set.toUpperCase() + (it.numero ? " #" + it.numero : "")) : null
    );
  }

  function imageFor(it, large) {
    let src = large ? it.imgLarge : it.img;
    let nitida = {};
    if (!large && src.startsWith(SCRY_IMG + "normal/")) {
      const chica = SCRY_IMG + "small/" + src.slice(SCRY_IMG.length + 7);
      nitida = { srcset: `${chica} 146w, ${src} 488w`, sizes: "auto, (max-width: 640px) 45vw, 230px" };  // auto: en lista o miniatura baja la chica
      src = chica;
    }
    if (src) return el("img", { loading: "lazy", ...nitida, src, alt: it.nombre, decoding: "async", class: it.foil ? "foil-img" : null });
    return el("div", { class: "noimg" }, it.nombre);
  }

  // Las cartas se muestran por páginas de POR_PAGINA. Cada página reemplaza a la anterior,
  // así la memoria no crece aunque el cliente recorra todo el stock.
  const POR_PAGINA = 48;
  let pagina = 0;

  // reset = true cuando cambia la búsqueda o un filtro (vuelve a la primera página)
  function render(reset = true) {
    if (reset) pagina = 0;
    const list = visibleItems();
    const paginas = Math.max(1, Math.ceil(list.length / POR_PAGINA));
    pagina = Math.min(pagina, paginas - 1);
    $("#grid").replaceChildren(...(list.length || !items.length
      ? list.slice(pagina * POR_PAGINA, (pagina + 1) * POR_PAGINA).map(cardTile)
      : [sinResultados()]));
    const total = items.filter((i) => i.cantidad > 0).length;
    const estado = items.length ? `${list.length} de ${total} publicaciones` : "Todavía no hay cartas en el stock.";
    if ($("#status").textContent !== estado) $("#status").textContent = estado;  // si no cambió, el lector de pantalla no lo repite
    paginador(paginas);
    renderHome();
  }

  // Búsqueda sin resultados: siempre con una salida.
  function sinResultados() {
    const wa = CFG.whatsapp && el("a", { class: "link-btn", target: "_blank", rel: "noopener",
      href: waLink(`Hola ${CFG.nombre}! Busco esta carta: ${$("#f-text").value.trim()}`) }, "Pedir la carta por WhatsApp");
    const cerca = parecidas(norm($("#f-text").value));
    return el("div", { class: "vacio" },
      el("p", {}, el("b", {}, "No encontramos esa carta en el stock."), " Revisa cómo está escrita o quita algún filtro."),
      cerca.length ? el("p", { class: "quisiste" }, "¿Quisiste decir ", ...cerca.flatMap((c, i) => [i ? " o " : "",
        el("button", { class: "link-btn", type: "button", onclick: () => buscarCarta(c.nombre) }, c.nombre)]), "?") : null,
      el("div", { class: "vacio-acciones" },
        el("button", { class: "add-btn", type: "button", onclick: limpiarFiltros }, "Limpiar filtros"),
        el("button", { class: "btn-sec", type: "button", onclick: () => showView("lista") }, "Buscar por lista de mazo"),
        wa || null));
  }
  function limpiarFiltros() {
    for (const x of document.querySelectorAll(".filters input, #adv input, #f-text")) { if (x.type === "checkbox") x.checked = false; else x.value = ""; }
    for (const x of document.querySelectorAll(".filters select:not(#f-sort), #adv select")) x.selectedIndex = 0;
    render();
  }

  // ------------------------------------------------- Sugerencias del buscador
  // Una entrada por carta con stock (junta ediciones, idiomas y estados).
  let nombres = null;
  function nombresStock() {
    if (!nombres) {
      const m = new Map();
      for (const it of items) if (it.cantidad > 0) {
        const k = claveCarta(it), c = m.get(k);
        if (!c) m.set(k, { nombre: it.nombreEn || it.nombre, it, cantidad: it.cantidad, precio: it.precio, buscar: new Map([[norm(it.nombreEn || it.nombre), it.nombreEn || it.nombre], [norm(it.nombre), it.nombre]]) });
        else {
          c.cantidad += it.cantidad;
          if (it.precio && (!c.precio || it.precio < c.precio)) c.precio = it.precio;
          c.buscar.set(norm(it.nombre), it.nombre);
        }
      }
      nombres = [...m.values()];
    }
    return nombres;
  }
  function sugerencias(q) {
    if (q.length < 2) return [];
    // Primero las que empiezan con lo escrito y, entre iguales, las de más valor. "visto" es el nombre que calzó (puede ser en español).
    const calce = (c) => [...c.buscar].map(([n, visto]) => [n.startsWith(q) ? 0 : n.includes(" " + q) ? 1 : n.includes(q) ? 2 : 9, visto])
      .reduce((a, b) => (b[0] < a[0] ? b : a));
    return nombresStock().map((c) => { const [p, visto] = calce(c); return { p, visto, ...c }; }).filter((c) => c.p < 9)
      .sort((a, b) => a.p - b.p || b.precio - a.precio).slice(0, 6);
  }
  // Letras cambiadas, de más, de menos o invertidas entre dos textos (Damerau-Levenshtein).
  function distancia(a, b) {
    let ant = [], prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const fila = [i];
      for (let j = 1; j <= b.length; j++) {
        fila[j] = Math.min(prev[j] + 1, fila[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) fila[j] = Math.min(fila[j], ant[j - 2] + 1);
      }
      ant = prev; prev = fila;
    }
    return prev[b.length];
  }
  // Cartas con un nombre casi igual al escrito; vacío si el texto está bien y lo que sobra es un filtro.
  function parecidas(q) {
    if (q.length < 4 || sugerencias(q).length) return [];
    const max = q.length < 6 ? 1 : 2;
    // También se compara con el comienzo del nombre: puede que no lo hayan terminado de escribir.
    const lejos = (c) => Math.min(...[...c.buscar.keys()].filter((n) => n.length >= q.length - max)
      .map((n) => Math.min(distancia(q, n), distancia(q, n.slice(0, q.length)) + 0.5)));
    return nombresStock().map((c) => [lejos(c), c]).filter(([d]) => d <= max + 0.5)
      .sort((a, b) => a[0] - b[0]).slice(0, 3).map(([, c]) => c);
  }
  function buscarCarta(nombre) {
    $("#f-text").value = nombre;
    cerrarSugerencias();
    if (!visibleItems().length) {  // la carta está en stock, pero un filtro o la sección la esconde
      if (seccion) abrirSeccion(null);
      limpiarFiltros();
      $("#f-text").value = nombre;
    }
    render();
    if (matchMedia("(hover: none)").matches) $("#f-text").blur(); else $("#f-text").focus();  // en el celular se guarda el teclado
    $("#status").scrollIntoView({ block: "center" });
  }
  let sugActiva = -1;
  function cerrarSugerencias() {
    sugActiva = -1;
    $("#sug").hidden = true;
    $("#f-text").setAttribute("aria-expanded", "false");
    $("#f-text").removeAttribute("aria-activedescendant");
  }
  function pintarSugerencias() {
    const lista = sugerencias(norm($("#f-text").value));
    cerrarSugerencias();
    if (!lista.length) return;
    $("#sug").replaceChildren(...lista.map((c, i) => el("li", { id: "sug-" + i, role: "option", "aria-selected": "false", onclick: () => buscarCarta(c.nombre) },
      c.it.img ? el("img", { src: c.it.img.replace("/normal/", "/small/"), alt: "", width: 34, height: 47, decoding: "async" }) : el("span", { class: "sug-sin" }),
      el("span", { class: "sug-nombre" }, c.visto, c.visto !== c.nombre ? el("small", {}, c.nombre) : null),
      el("span", { class: "sug-datos" }, el("b", {}, c.precio ? "desde " + money(c.precio) : money(0)), ` ${c.cantidad} disp.`))));
    $("#sug").hidden = false;
    $("#f-text").setAttribute("aria-expanded", "true");
  }
  function teclaSugerencias(e) {
    const ops = $("#sug").hidden ? [] : [...$("#sug").children];
    if (e.key === "Escape" && ops.length) { e.preventDefault(); cerrarSugerencias(); return; }  // cierra la lista sin borrar lo escrito
    if (e.key === "Enter") { if (ops[sugActiva]) ops[sugActiva].click(); else cerrarSugerencias(); return; }
    if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || !ops.length) return;
    e.preventDefault();
    sugActiva = e.key === "ArrowDown" ? (sugActiva + 1) % ops.length : (sugActiva <= 0 ? ops.length : sugActiva) - 1;
    ops.forEach((o, i) => o.setAttribute("aria-selected", String(i === sugActiva)));
    $("#f-text").setAttribute("aria-activedescendant", ops[sugActiva].id);
  }

  // ---------------------------------------------------------------- Portada
  // Destacadas, recién llegadas y cartas por formato. Solo se ve sin búsqueda ni filtros activos.
  const POR_FILA = 12;
  let homeHecha = false;
  function sinFiltros() {
    const f = currentFilters();
    return !seccion && !f.text && !f.game && !f.set && !f.cond && !f.lang && !f.foil && !f.color && !advCount(advFilters()) && pagina === 0 && f.sort === "relevancia";
  }
  function renderHome() {
    const show = items.length > 0 && sinFiltros();
    $("#home").hidden = !show;
    if (!show || homeHecha) return;
    homeHecha = true;
    const disp = items.filter((i) => i.cantidad > 0);
    let dest = disp.filter((i) => i.destacada);
    if (!dest.length) dest = disp.filter((i) => i.precio > 0).sort((a, b) => b.precio - a.precio); // sin elegidas: las más caras
    $("#destacadas").replaceChildren(...dest.slice(0, POR_FILA).map(cardTile));
    const nuevas = [...disp].sort((a, b) => (b.llegada || 0) - (a.llegada || 0));
    $("#nuevas").replaceChildren(...nuevas.slice(0, POR_FILA).map(cardTile));
    // Banner: las 3 últimas que llegaron, con sus imágenes en abanico.
    const tres = nuevas.filter((i) => i.img).slice(0, 3);
    $("#banner").hidden = !tres.length;
    $("#banner-sub").textContent = tres.map((i) => i.nombre).join(" · ");
    const primera = !$("#banner-cartas").childElementCount;
    $("#banner-cartas").replaceChildren(...tres.map((i) => el("img", { src: i.img, alt: "", width: 146, height: 204, decoding: "async" })));
    if (primera) {  // el abanico se abre una sola vez, cuando ya cargaron las tres
      Promise.allSettled([...$("#banner-cartas").children].map((i) => i.decode())).then(() => $("#banner-cartas").classList.add("abrir"));
      $("#banner-cartas").addEventListener("animationend", (e) => { if (!e.target.nextElementSibling) $("#banner-cartas").classList.remove("abrir"); });
    }
    // Ediciones con más cartas disponibles; el símbolo viene de Scryfall y se oculta si no existe.
    const porSet = new Map();
    for (const i of disp) if (i.set) porSet.set(i.set, (porSet.get(i.set) || 0) + 1);
    $("#ediciones").replaceChildren(...[...porSet].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([code, n]) => {
      const nombre = $(`#f-set option[value="${CSS.escape(code)}"]`)?.textContent || code.toUpperCase();
      return el("button", { type: "button", class: "chip", onclick: () => elegirSet(code, nombre) },
        el("img", { src: `https://svgs.scryfall.io/sets/${code}.svg`, alt: "", width: 18, height: 18, loading: "lazy", onerror: (e) => e.currentTarget.remove() }),
        nombre.replace(/ \([A-Z0-9]+\)$/, ""), el("span", {}, n.toLocaleString("es-CL")));
    }));
    $("#ediciones").closest(".home-block").hidden = !$("#ediciones").childElementCount;
    const fmts = (FORMATOS && FORMATOS.formatos || []).map((fm) => [fm, disp.filter((it) => fm.todas.has(claveCarta(it))).length]);
    $("#formatos").replaceChildren(...fmts.filter(([, n]) => n).map(([fm, n]) =>
      el("a", { href: "?formato=" + fm.id, class: "chip", onclick: (e) => { e.preventDefault(); abrirSeccion(fm.id); } },
        fm.nombre, el("span", {}, n.toLocaleString("es-CL")))));
    $("#formatos").closest(".home-block").hidden = !$("#formatos").childElementCount;
  }

  // Tocar una edición de la portada es lo mismo que elegirla en el filtro.
  function elegirSet(code, nombre) {
    $("#f-set").value = code;
    $("#f-set-q").value = nombre;
    render();
    $("#status").scrollIntoView({ behavior: "smooth" });
  }

  // ------------------------------------------------- Secciones por formato
  // formatos.json trae, por formato, los mazos más jugados y las cartas que juegan. Cada sección
  // tiene su enlace (?formato=modern, ?formato=modern&mazo=domain-aggro) para mandárselo a un cliente.
  let FORMATOS = null;
  let seccion = null;  // { fm, mazo } mientras se ve una sección
  const slug = (s) => norm(s).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const claveNombre = (n) => norm(String(n).split(" // ")[0]);
  const claveCarta = (it) => claveNombre(it.nombreEn || it.nombre);
  async function cargarFormatos() {
    try {
      const [r, rc] = await Promise.all(["formatos.json", "edhrec.json"].map((u) => fetch(u, { cache: "no-cache" })));
      if (!r.ok) return;
      const d = await r.json();
      const edh = rc.ok ? await rc.json() : {};
      if (edh.mazos) {  // Commander: los 100 comandantes más jugados de EDHREC, cada uno como un mazo
        const i = d.formatos.findIndex((fm) => fm.id === "cedh");
        d.formatos.splice(i < 0 ? d.formatos.length : i, 0, { id: "commander", nombre: "Commander", fuente: "EDHREC",
          periodo: "top 100 comandantes del último año", actualizado: edh.actualizado, mazos: edh.mazos });
      }
      for (const fm of d.formatos || []) {
        fm.todas = new Set();
        for (const m of fm.mazos) {
          m.id = slug(m.nombre);
          m.claves = new Set(m.cartas.map(claveNombre));
          for (const k of m.claves) fm.todas.add(k);
        }
      }
      FORMATOS = d;
    } catch (e) { console.error(e); }
  }
  function enSeccion(it) {
    if (!seccion) return true;
    const k = claveCarta(it);
    return seccion.mazo ? seccion.mazo.claves.has(k) : seccion.fm.todas.has(k);
  }
  const enlaceSeccion = () => location.origin + location.pathname + "?formato=" + seccion.fm.id +
    (seccion.mazo ? "&mazo=" + seccion.mazo.id : "");
  function abrirSeccion(id, mazoId, historial = true) {
    const fm = FORMATOS && FORMATOS.formatos.find((f) => f.id === id);
    seccion = fm ? { fm, mazo: fm.mazos.find((m) => m.id === mazoId) || null } : null;
    if (historial) {
      const url = seccion ? "?formato=" + fm.id + (seccion.mazo ? "&mazo=" + seccion.mazo.id : "") : location.pathname;
      history.pushState(null, "", url);
    }
    pintarSeccion();
    homeHecha = false;
    render();
    if (seccion) $("#seccion").scrollIntoView({ block: "start", behavior: "smooth" });
  }
  function pintarSeccion() {
    $("#seccion").hidden = !seccion;
    if (!seccion) return;
    const { fm, mazo } = seccion;
    const disp = items.filter((it) => it.cantidad > 0);
    $("#seccion-titulo").textContent = mazo ? `${mazo.nombre} · ${fm.nombre}` : `Lo que se juega en ${fm.nombre}`;
    const actualizado = fm.actualizado || FORMATOS.actualizado;
    const fecha = actualizado ? new Date(actualizado + "T12:00:00").toLocaleDateString("es-CL", { day: "numeric", month: "long" }) : "";
    $("#seccion-nota").textContent = mazo
      ? (mazo.tier ? `Cartas de ${mazo.nombre} (Tier ${mazo.tier}, ${String(mazo.meta).replace(".", ",")}% del metagame) que tenemos en stock.`
        : `Cartas de los mazos de ${mazo.nombre}${mazo.mazos ? " (" + mazo.mazos.toLocaleString("es-CL") + " mazos en EDHREC)" : ""} que tenemos en stock.`)
      : `Cartas de los mazos más jugados de ${fm.nombre} que tenemos en stock. Según ${fm.fuente || FORMATOS.fuente || "MTGTop8"}${fm.periodo || FORMATOS.periodo ? " (" + (fm.periodo || FORMATOS.periodo) + ")" : ""}${fecha ? ", actualizado el " + fecha : ""}.`;
    const chip = (m, n) => el("a", {
      href: "?formato=" + fm.id + (m ? "&mazo=" + m.id : ""), class: "chip" + ((m || null) === mazo ? " activo" : ""),
      "aria-current": (m || null) === mazo ? "true" : null,
      onclick: (e) => { e.preventDefault(); abrirSeccion(fm.id, m && m.id); },
    }, m ? m.nombre : "Todos los mazos", el("span", {}, n.toLocaleString("es-CL")));
    const cuenta = (claves) => disp.filter((it) => claves.has(claveCarta(it))).length;
    $("#seccion-mazos").replaceChildren(chip(null, cuenta(fm.todas)),
      ...fm.mazos.map((m) => [m, cuenta(m.claves)]).filter(([, n]) => n).map(([m, n]) => chip(m, n)));
    const act = $("#seccion-mazos .activo");  // en el celular la fila se desliza: deja visible el mazo elegido
    if (act) $("#seccion-mazos").scrollLeft = act.offsetLeft - $("#seccion-mazos").offsetLeft - 20;
  }
  function seccionDelEnlace() {
    const q = new URLSearchParams(location.search);
    const id = q.get("formato");
    if ((seccion && seccion.fm.id) === id && ((seccion && seccion.mazo && seccion.mazo.id) || null) === q.get("mazo")) return false;
    abrirSeccion(id, q.get("mazo"), false);
    return true;
  }

  // Flechas para recorrer las filas de Destacadas y Recién llegadas con el mouse (en el celular se desliza con el dedo).
  function flechasFila(fila) {
    const caja = el("div", { class: "fila" });
    fila.before(caja); caja.append(fila);
    const mover = (dir) => fila.scrollBy({ left: dir * Math.max(200, fila.clientWidth - 200), behavior: "smooth" });
    const izq = el("button", { type: "button", class: "fila-flecha izq", "aria-label": "Ver anteriores", tabindex: "-1", onclick: () => mover(-1) }, "‹");
    const der = el("button", { type: "button", class: "fila-flecha der", "aria-label": "Ver más", tabindex: "-1", onclick: () => mover(1) }, "›");
    caja.append(izq, der);
    let pend = false;
    const actualizar = () => {
      pend = false;
      izq.hidden = fila.scrollLeft < 8;
      der.hidden = fila.scrollLeft + fila.clientWidth > fila.scrollWidth - 8;
    };
    const pedir = () => { if (!pend) { pend = true; requestAnimationFrame(actualizar); } };
    fila.addEventListener("scroll", pedir, { passive: true });
    window.addEventListener("resize", pedir, { passive: true });
    new MutationObserver(pedir).observe(fila, { childList: true });
    pedir();
  }

  function irA(p) {
    pagina = p;
    render(false);
    $("#status").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function paginador(paginas) {
    let nav = $("#paginas");
    if (!nav) { nav = el("nav", { id: "paginas", class: "pager", "aria-label": "Páginas" }); $("#grid").after(nav); }
    nav.hidden = paginas <= 1;
    nav.replaceChildren(
      el("button", { type: "button", disabled: pagina === 0, onclick: () => irA(pagina - 1) }, "← Anterior"),
      el("span", {}, `Página ${pagina + 1} de ${paginas}`),
      el("button", { type: "button", disabled: pagina >= paginas - 1, onclick: () => irA(pagina + 1) }, "Siguiente →")
    );
  }

  // Otras publicaciones de la misma carta con stock (otra edición, condición, idioma o foil).
  let versiones = null;
  function otrasVersiones(it) {
    if (!versiones) {
      versiones = new Map();
      for (const x of items) if (x.cantidad > 0) {
        const k = claveCarta(x);
        if (!versiones.has(k)) versiones.set(k, []);
        versiones.get(k).push(x);
      }
    }
    return (versiones.get(claveCarta(it)) || []).filter((x) => x !== it);
  }

  const RAREZA_ES = { common: "Común", uncommon: "Infrecuente", rare: "Rara", mythic: "Mítica", special: "Especial", bonus: "Especial" };

  // Enlace a la página de la carta (así Google llega a ella). El clic normal abre el detalle aquí mismo;
  // con Ctrl/Cmd/Shift o la rueda se abre la página. El slug es el mismo de paginas_seo.py.
  function nombreConEnlace(it) {
    if (it.juego !== "MTG" || !it.cantidad) return it.nombre;
    return el("a", { href: `carta/${slug((it.nombreEn || it.nombre).trim()) || "carta"}/`, onclick: (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      openDetail(it);
    } }, it.nombre);
  }

  function cardTile(it) {
    const inCart = cart[it.sku] || 0;
    const left = it.cantidad - inCart;
    const texto = left <= 0 ? (it.cantidad ? "En tu carrito" : "Agotada") : inCart ? `Agregar (${inCart})` : "Agregar";
    return el("article", { class: "card" + (it.cantidad ? "" : " soldout"), "data-sku": it.sku },
      el("button", { class: "card-img", type: "button", onclick: () => openDetail(it), "aria-label": "Ver " + it.nombre },
        imageFor(it)),
      el("div", { class: "card-body" },
        el("h3", {}, nombreConEnlace(it)),
        tags(it),
        otrasVersiones(it).length ? el("button", { type: "button", class: "versiones", onclick: () => openDetail(it) },
          `+${otrasVersiones(it).length} ${otrasVersiones(it).length === 1 ? "versión más" : "versiones más"}`) : null,
        el("div", { class: "card-buy" },
          el("span", {}, el("span", { class: "price" }, money(it.precio)), precioTarjeta(it.precio)),
          el("span", { class: "stock" }, it.cantidad ? `${it.cantidad} disp.` : "Agotada")
        ),
        el("div", { class: "card-acciones" },
          el("button", {
            class: "add-btn", type: "button", disabled: left <= 0,
            onclick: (e) => addToCart(it.sku, 1, e.currentTarget.closest(".card")),
            title: inCart ? `Llevas ${inCart} en tu carrito` : null, "aria-label": `${texto}: ${it.nombre}`,
          }, texto),
          corazon(it))
      )
    );
  }

  const NOMBRE_FORMATO = { s: "Standard", p: "Pioneer", m: "Modern", l: "Legacy", v: "Vintage", c: "Commander",
    u: "Pauper", x: "Pauper Commander", e: "PreDH", r: "Premodern", o: "Oathbreaker", b: "Brawl", h: "Historic",
    t: "Timeless", n: "Penny Dreadful", d: "Duel Commander", z: "Old School" };
  // En el detalle se muestran los formatos más jugados
  const formatosLegales = (l) => "spmlvcu".split("").filter((k) => l.includes(k)).map((k) => NOMBRE_FORMATO[k]).join(", ") || "Ninguno de los principales";

  // Lista despegable del detalle con todas las versiones, incluida la abierta. Primero las con precio.
  function selectorVersiones(it) {
    const otras = otrasVersiones(it);
    if (!otras.length) return null;
    const todas = [it, ...otras].sort((a, b) => !a.precio - !b.precio || a.precio - b.precio || a.idx - b.idx);  // orden fijo al cambiar
    const n = otras.length + (it.cantidad > 0 ? 1 : 0);
    return el("label", { class: "version-sel" }, `Versión (${n} ${n === 1 ? "disponible" : "disponibles"})`,
      el("select", { onchange: (e) => openDetail(todas[e.target.selectedIndex]) }, ...todas.map((x) => el("option", { selected: x === it },
        [[x.setName || x.set.toUpperCase(), x.numero ? "#" + x.numero : ""].filter(Boolean).join(" "), x.cond, x.idioma,
          x.foil ? (x.acabado && x.acabado !== "Normal" ? x.acabado : "Foil") : "", money(x.precio),
          x.cantidad > 0 ? `${x.cantidad} disp.` : "Agotada"].filter(Boolean).join(" · ")))));
  }

  function openDetail(it) {
    const body = $("#detail-body");
    // Al redibujar (otra versión, o llegó el texto de la carta) el foco sigue en la lista.
    const enLista = !!document.activeElement?.closest("#detail-body .version-sel");
    body.replaceChildren(
      el("div", { class: "detail-grid" },
        el("div", { class: "detail-img" }, imageFor(it, true)),
        el("div", {},
          el("h2", {}, el("span", { id: "detail-title" }, it.nombre), " ", corazon(it)),
          it.tipo ? el("p", { class: "muted" }, it.tipo) : null,
          it.nombreEn && norm(it.nombreEn) !== norm(it.nombre) ? el("p", { class: "muted" }, "En inglés: " + it.nombreEn) : null,
          it.texto ? el("p", { class: "oracle" }, it.texto) : null,
          tags(it),
          selectorVersiones(it),
          el("dl", {},
            it.setName ? [el("dt", {}, "Edición"), el("dd", {}, `${it.setName} (${it.set.toUpperCase()})`)] : null,
            el("dt", {}, "Condición"), el("dd", {}, COND_LABEL[it.cond] || it.cond),
            el("dt", {}, "Idioma"), el("dd", {}, it.idioma),
            it.foil ? [el("dt", {}, "Acabado"), el("dd", {}, it.acabado || "Foil")] : null,
            it.mana ? [el("dt", {}, "Costo"), el("dd", {}, `${it.mana} (CMC ${it.cmc})`)] : null,
            it.pt ? [el("dt", {}, "P/R"), el("dd", {}, it.pt)] : null,
            it.variante && it.variante.length ? [el("dt", {}, "Variante"), el("dd", {}, it.variante.join(", "))] : null,
            it.legal ? [el("dt", {}, "Legal en"), el("dd", {}, formatosLegales(it.legal))] : null,
            it.artista ? [el("dt", {}, "Artista"), el("dd", {}, it.artista)] : null,
            it.rareza ? [el("dt", {}, "Rareza"), el("dd", {}, RAREZA_ES[it.rareza] || it.rareza)] : null,
            el("dt", {}, "Disponibles"), el("dd", {}, String(it.cantidad)),
            it.notas ? [el("dt", {}, "Notas"), el("dd", {}, it.notas)] : null
          ),
          el("p", { class: "price big" }, money(it.precio)),
          precioTarjeta(it.precio),
          el("button", { class: "add-btn", type: "button", disabled: it.cantidad - (cart[it.sku] || 0) <= 0,
            onclick: () => { addToCart(it.sku, 1, $("#detail-body")); $("#detail").close(); } }, "Agregar al carrito"),
          el("p", { class: "detail-links" },
            el("button", { type: "button", class: "link-btn", onclick: (e) => compartirCarta(it, e.currentTarget) },
              navigator.share ? "Compartir esta carta" : "Copiar enlace a esta carta"),
            it.scryUrl ? el("a", { href: it.scryUrl, target: "_blank", rel: "noopener" }, "Ver en Scryfall") : null)
        )
      )
    );
    // Cada carta tiene su enlace (#carta=SKU): se puede compartir y el botón Atrás cierra el detalle.
    const hash = "#carta=" + encodeURIComponent(it.sku);
    if (!$("#detail").open) {
      $("#detail").showModal();
      if (location.hash !== hash) { history.pushState({ carta: it.sku }, "", hash); detalleConHistoria = true; }
    } else if (location.hash !== hash) history.replaceState({ carta: it.sku }, "", hash);  // cambió de versión
    if (enLista) body.querySelector(".version-sel select")?.focus({ preventScroll: true });
    detalleAbierto = it;
    if (!it.texto && it.scryOk) cargarTextos().then(() => {
      if (it.texto && detalleAbierto === it && $("#detail").open) openDetail(it);
    });
  }
  let detalleAbierto = null;
  let detalleConHistoria = false;  // true si abrir el detalle agregó una entrada al historial

  const enlaceCarta = (it) => location.origin + location.pathname + "#carta=" + encodeURIComponent(it.sku);
  async function compartirCarta(it, btn) {
    const url = enlaceCarta(it);
    if (navigator.share) {
      try { await navigator.share({ title: it.nombre, text: `${it.nombre} · ${money(it.precio)} en ${CFG.nombre}`, url }); return; }
      catch (e) { if (e && e.name === "AbortError") return; }
    }
    copyText(url, btn);
  }
  function alCerrarDetalle() {
    detalleAbierto = null;
    if (!/^#carta=/.test(location.hash)) return;
    if (detalleConHistoria) { detalleConHistoria = false; history.back(); }
    else history.replaceState(null, "", location.pathname + location.search);
  }
  function cartaDelEnlace() {
    const m = /^#carta=(.+)$/.exec(location.hash);
    if (!m) { if ($("#detail").open) { detalleConHistoria = false; $("#detail").close(); } return; }
    const it = bySku(decodeURIComponent(m[1]));
    if (it && !(detalleAbierto === it && $("#detail").open)) { detalleConHistoria = false; openDetail(it); }
    else if (!it) history.replaceState(null, "", location.pathname + location.search);
  }

  function refresh() {
    homeHecha = false;  // el pedido cambió: actualiza los botones de la portada
    render(false);
    if (deckEntries.length) renderDeck();
  }

  function showView(v) {
    for (const b of document.querySelectorAll(".tabs button")) {
      b.classList.toggle("active", b.dataset.view === v);
      b.setAttribute("aria-pressed", String(b.dataset.view === v));
    }
    $("#view-catalogo").hidden = v !== "catalogo";
    $("#view-lista").hidden = v !== "lista";
    $("#view-como").hidden = v !== "como";
    if (v === "como") $(".tabs").scrollIntoView({ block: "start", behavior: "smooth" });
  }

  // ----------------------------------------------------------- Lista de mazo
  // Acepta listas de Moxfield, Manabox, Archidekt o texto simple:
  //   4 Lightning Bolt | 4x Lightning Bolt | 1 Sol Ring (CMM) 410 *F* | Fable of the Mirror-Breaker
  let deckEntries = [];

  function parseDeckList(text) {
    const merged = new Map();
    for (const raw of String(text || "").split(/\r?\n/)) {
      let line = raw.trim();
      if (!line || line.startsWith("//") || line.startsWith("#")) continue;
      if (/^(deck|mazo|sideboard|commander|comandante|maybeboard|companion|main(board)?)\b.*:?$/i.test(line) && !/^\d/.test(line)) continue;
      line = line.replace(/^SB:\s*/i, "");
      let qty = 1;
      const m = line.match(/^(\d+)\s*x?\s+(.+)$/i);
      if (m) { qty = parseInt(m[1], 10); line = m[2]; }
      const foil = /\*[FE]\*/i.test(line);
      line = line.replace(/\s+\*[A-Z]+\*/gi, "").trim();
      let set = "", num = "";
      const sm = line.match(/^(.*?)\s+[(\[]([A-Za-z0-9]{2,6})[)\]](?:\s+(\S+))?$/);
      if (sm) { line = sm[1]; set = sm[2].toLowerCase(); num = sm[3] || ""; }
      const key = front(line);
      if (!key || qty <= 0) continue;
      const prev = merged.get(key);
      if (prev) prev.qty += qty;
      else merged.set(key, { key, name: line.split(/\s+\/\/?\s+/)[0].trim(), qty, set, num, foil });
    }
    return [...merged.values()];
  }

  // Publicaciones en stock para una línea: primero la edición pedida, luego la más barata.
  function deckMatches(entry) {
    return items
      .filter((it) => it.cantidad > 0 && front(it.nombre) === entry.key)
      .sort((a, b) =>
        (b.set === entry.set) - (a.set === entry.set) ||
        (entry.foil ? b.foil - a.foil : a.foil - b.foil) ||
        (a.precio || 1e12) - (b.precio || 1e12));
  }

  function addDeckToCart() {
    for (const e of deckEntries) {
      let need = e.qty - deckMatches(e).reduce((s, it) => s + (cart[it.sku] || 0), 0);
      for (const it of deckMatches(e)) {
        if (need <= 0) break;
        const room = it.cantidad - (cart[it.sku] || 0);
        const take = Math.min(room, need);
        if (take > 0) { cart[it.sku] = (cart[it.sku] || 0) + take; need -= take; }
      }
    }
    saveCart(); renderCart(); refresh(); bump(); openCart(true);
  }

  function renderDeck() {
    const box = $("#deck-results");
    if (!deckEntries.length) {
      box.replaceChildren(el("p", { class: "status" }, "Pega una lista y presiona Buscar."));
      return;
    }
    const rows = deckEntries.map((e) => {
      const m = deckMatches(e);
      return { e, m, have: Math.min(e.qty, m.reduce((s, it) => s + it.cantidad, 0)) };
    });
    const found = rows.filter((r) => r.have > 0);
    const missing = rows.filter((r) => r.have < r.e.qty);
    const wanted = rows.reduce((s, r) => s + r.e.qty, 0);
    const have = rows.reduce((s, r) => s + r.have, 0);
    const missingText = missing.map((r) => `${r.e.qty - r.have} ${r.e.name}`).join("\n");

    box.replaceChildren(
      el("div", { class: "deck-summary" },
        el("p", {}, el("strong", {}, `Tenemos ${have} de ${wanted} cartas`), ` de tu lista (${found.length} de ${rows.length} nombres).`),
        found.length ? el("button", { class: "wa-btn confirmar", type: "button", onclick: addDeckToCart }, "Agregar todo lo disponible al carrito") : null
      ),
      found.length ? el("div", { class: "deck-list" }, ...found.map(({ e, m, have }) =>
        el("article", { class: "deck-row" + (have < e.qty ? " partial" : "") },
          el("button", { class: "deck-thumb", type: "button", onclick: () => openDetail(m[0]), "aria-label": "Ver " + m[0].nombre }, imageFor(m[0])),
          el("div", { class: "deck-info" },
            el("h3", {}, m[0].nombre),
            el("p", { class: "muted" }, `Pides ${e.qty} · Tenemos ${m.reduce((s, it) => s + it.cantidad, 0)}`),
            el("ul", { class: "printings" }, ...m.map((it) => {
              const inCart = cart[it.sku] || 0;
              const texto = inCart ? `+1 (${inCart})` : "Agregar";
              return el("li", { "data-sku": it.sku },
                el("span", {}, describe(it)),
                el("span", { class: "muted" }, `${it.cantidad} disp.`),
                el("strong", { class: "price" }, money(it.precio)),
                el("button", { class: "add-btn small", type: "button", disabled: inCart >= it.cantidad,
                  "aria-label": `${texto}: ${it.nombre}, ${describe(it)}`,
                  onclick: (e) => addToCart(it.sku, 1, e.currentTarget.closest(".deck-row")) }, texto));
            }))
          )
        ))) : null,
      missing.length ? el("div", { class: "deck-missing" },
        el("h3", {}, `No tenemos (${missing.reduce((s, r) => s + r.e.qty - r.have, 0)})`),
        el("pre", {}, missingText),
        el("button", { class: "link-btn", type: "button", onclick: (ev) => copyText(missingText, ev.currentTarget) }, "Copiar faltantes")
      ) : null
    );
  }

  // ---------------------------------------------------------------- Pedido
  function loadCart() {
    try { return JSON.parse(localStorage.getItem(CART_KEY) || "{}") || {}; } catch { return {}; }
  }
  function saveCart() {
    try { localStorage.setItem(CART_KEY, JSON.stringify(cart)); } catch { /* ignore */ }
  }
  const bySku = (sku) => items.find((i) => i.sku === sku);

  // ajusta el pedido guardado al stock actual (por si cambió desde la última visita)
  function reconcileCart() {
    for (const sku of Object.keys(cart)) {
      const it = bySku(sku);
      if (!it || it.cantidad <= 0) delete cart[sku];
      else cart[sku] = Math.min(cart[sku], it.cantidad);
    }
    saveCart();
  }

  // Al volver a dibujar las cartas se pierde el foco del teclado: se devuelve al mismo botón de la misma carta.
  function conFoco(dibujar) {
    const btn = document.activeElement, caja = btn && btn.closest("[data-sku]");
    if (!caja) return dibujar();
    const zona = caja.closest("[id]").id, n = [...caja.querySelectorAll("button, h3 a")].indexOf(btn);
    dibujar();
    if (btn.isConnected) return;
    const nueva = document.querySelector(`#${zona} [data-sku="${CSS.escape(caja.dataset.sku)}"]`);
    const botones = nueva ? [...nueva.querySelectorAll("button, h3 a")] : [];
    const destino = botones[n] && !botones[n].disabled ? botones[n] : botones.find((b) => !b.disabled)
      || nueva?.closest(".deck-row")?.querySelector("button");
    if (destino) destino.focus({ preventScroll: true });
    else if (zona === "cart-items") $("#cart-close").focus();
  }

  // Una copia de la carta vuela al carrito. Solo mueve y achica, así no traba el celular.
  function volar(origen) {
    const img = origen && origen.querySelector("img");
    if (!img || !img.animate || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const a = img.getBoundingClientRect(), b = $("#cart-btn").getBoundingClientRect();
    const copia = el("img", { class: "vuela", src: img.currentSrc || img.src, alt: "" });
    Object.assign(copia.style, { left: a.left + "px", top: a.top + "px", width: a.width + "px", height: a.height + "px" });
    document.body.append(copia);
    const x = b.left + b.width / 2 - a.left - a.width / 2, y = b.top + b.height / 2 - a.top - a.height / 2;
    copia.animate([{ transform: "none", opacity: 1 }, { transform: `translate(${x}px, ${y}px) scale(.12)`, opacity: .4 }],
      { duration: 450, easing: "cubic-bezier(.5, 0, .3, 1)" }).finished.finally(() => copia.remove());
  }

  let avisoT;
  function avisarAgregada(it) {
    if ($("#cart").classList.contains("open")) return;  // con el carrito abierto ya se ve
    clearTimeout(avisoT);
    $("#aviso-txt").textContent = "";
    // Después de cerrar la ficha: mientras está abierta, el lector de pantalla no lee lo de afuera.
    setTimeout(() => { $("#aviso-txt").textContent = `${it.nombre} agregada al carrito`; $("#aviso").classList.add("ver"); }, 60);
    avisoT = setTimeout(() => $("#aviso").classList.remove("ver"), 4500);
  }

  function addToCart(sku, delta = 1, origen = null) {
    const it = bySku(sku);
    if (!it) return;
    volar(origen);
    const n = Math.max(0, Math.min(it.cantidad, (cart[sku] || 0) + delta));
    if (n) cart[sku] = n; else delete cart[sku];
    saveCart();
    conFoco(() => { renderCart(); refresh(); });
    if (delta > 0) { bump(); avisarAgregada(it); }
  }

  function bump() {
    const b = $("#cart-btn");
    b.classList.remove("bump"); void b.offsetWidth; b.classList.add("bump");
  }

  function cartLines() {
    return Object.entries(cart).map(([sku, qty]) => ({ it: bySku(sku), qty })).filter((l) => l.it);
  }

  function renderCart() {
    const lines = cartLines();
    const count = lines.reduce((s, l) => s + l.qty, 0);
    const total = lines.reduce((s, l) => s + l.qty * l.it.precio, 0);
    $("#cart-count").textContent = count;
    const unpriced = lines.some((l) => !l.it.precio);
    $("#cart-total").textContent = CLP.format(total) + (unpriced ? " + cartas a consultar" : "");
    $("#copy-order").disabled = $("#dl-order").disabled = !count;
    $("#send-order").disabled = !count || enviando;
    if (count) cerrarListo();
    pintarPago(total);
    $("#cart-items").replaceChildren(...(lines.length ? lines.map(({ it, qty }) =>
      el("li", { "data-sku": it.sku },
        el("div", { class: "ci-name" }, el("strong", {}, it.nombre), el("small", {}, describe(it))),
        el("div", { class: "ci-qty" },
          el("button", { type: "button", "aria-label": "Quitar uno: " + it.nombre, onclick: () => addToCart(it.sku, -1) }, "−"),
          el("span", {}, String(qty)),
          el("button", { type: "button", "aria-label": "Agregar uno: " + it.nombre, disabled: qty >= it.cantidad, onclick: () => addToCart(it.sku, 1) }, "+")
        ),
        el("span", { class: "ci-price" }, money(qty * it.precio))
      )) : [el("li", { class: "empty" }, "Tu carrito está vacío.")]));
  }

  function describe(it) {
    return [it.set && `${it.set.toUpperCase()}${it.numero ? " #" + it.numero : ""}`, it.cond, it.idioma, it.foil && "Foil"]
      .filter(Boolean).join(" · ");
  }

  function orderText() {
    const lines = cartLines();
    const total = lines.reduce((s, l) => s + l.qty * l.it.precio, 0);
    const unpriced = lines.some((l) => !l.it.precio);
    const name = $("#buyer-name").value.trim();
    const ship = entregaTexto();
    return [
      `Hola ${CFG.nombre}! Quiero hacer este pedido:`,
      "",
      ...lines.map(({ it, qty }) => `• ${qty} x ${it.nombre} (${describe(it)}): ${it.precio ? CLP.format(it.precio) + " c/u" : "precio a consultar"}`),
      "",
      `Total: ${CLP.format(total)}${unpriced ? " + cartas a consultar" : ""}`,
      name && `Nombre: ${name}`,
      ship && `Entrega: ${ship}`,
    ].filter((l) => typeof l === "string").join("\n");
  }

  async function copyText(text, btn) {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const ta = el("textarea", { style: "position:fixed;opacity:0" }); ta.value = text;
      document.body.append(ta); ta.select(); document.execCommand("copy"); ta.remove();
    }
    const old = btn.textContent; btn.textContent = "¡Copiado!"; setTimeout(() => (btn.textContent = old), 1500);
  }

  function downloadOrder() {
    const a = el("a", { href: URL.createObjectURL(new Blob([orderText()], { type: "text/plain;charset=utf-8" })),
      download: `pedido-${new Date().toISOString().slice(0, 10)}.txt` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ------------------------------------------------------------ Entrega
  const ENTREGAS = (Array.isArray(CFG.entregas) ? CFG.entregas : []).filter((e) => e && e.texto);
  const ENTREGA_KEY = "pedido-entrega";
  function entregaActual() { const i = $("#buyer-entrega").value; return i === "" ? null : ENTREGAS[+i] || null; }
  // Lo que va en el WhatsApp, en "Mis pedidos" y en el correo: la forma elegida (y la dirección, si es envío).
  function entregaTexto() {
    const e = entregaActual(), dir = $("#buyer-ship").value.trim();
    if (!e) return ENTREGAS.length ? "" : dir;
    return e.pideDireccion && dir ? `${e.texto}: ${dir}` : e.texto;
  }
  function pintarEntrega() {
    const e = entregaActual(), envio = !!(e && e.pideDireccion);
    $("#buyer-ship-wrap").hidden = !(ENTREGAS.length ? envio : true);
    $("#buyer-ship").required = envio;
    // Efectivo y tarjeta son al retirar en persona: con envío solo queda transferencia.
    const pago = $("#buyer-pago");
    for (const o of pago.options) if (o.value === "efectivo" || o.value === "tarjeta") o.disabled = envio;
    if (envio && pago.value && pago.value !== "transferencia") pago.value = "transferencia";
    pintarPago();
  }
  // Con tarjeta (máquina presencial) se muestra el total con IVA.
  function pintarPago(total = cartLines().reduce((t, l) => t + l.qty * l.it.precio, 0)) {
    const p = $("#pago-iva"), tarjeta = $("#buyer-pago").value === "tarjeta" && total > 0;
    p.hidden = !tarjeta;
    if (tarjeta) p.textContent = `Con tarjeta pagas ${CLP.format(conIva(total))} (incluye 19% de IVA).`;
  }
  function initEntregas() {
    const sel = $("#buyer-entrega");
    if (!ENTREGAS.length) { sel.closest("label").hidden = true; $("#buyer-ship-wrap").firstChild.textContent = "Comuna / forma de entrega "; pintarEntrega(); return; }
    sel.append(...ENTREGAS.map((e, i) => el("option", { value: String(i) }, e.texto)));
    try { const g = localStorage.getItem(ENTREGA_KEY); if (g && ENTREGAS[+g]) sel.value = g; } catch { /* nada */ }
    sel.addEventListener("change", () => {
      pintarEntrega();
      try { localStorage.setItem(ENTREGA_KEY, sel.value); } catch { /* nada */ }
    });
    pintarEntrega();
  }

  // Verificación anti-bots para pedidos sin sesión. Se prepara al abrir el pedido (casi siempre es invisible),
  // así al confirmar no hay que esperar. El token dura 5 minutos y sirve una sola vez.
  let antibots = null;  // { p: promesa del token, listo: cuándo llegó }
  function prepararAntibots() {
    if (!CFG.avisoPedido || !C || !C.activo || C.sesion || !C.captcha) return;
    if (antibots && (!antibots.listo || Date.now() - antibots.listo < 240000)) return;
    const a = antibots = { p: C.captcha($("#ts-slot")), listo: 0 };
    a.p.then(() => { a.listo = Date.now(); }, () => { if (antibots === a) antibots = null; });
  }
  // Usa la verificación ya preparada (o en curso) en vez de abrir una segunda casilla.
  function tokenAntibots() {
    prepararAntibots();
    const a = antibots; antibots = null;
    return a ? a.p : C.captcha($("#ts-slot"));
  }

  // Crea el pedido en la tienda (función "aviso-pedido" de Supabase): aparta las cartas y manda los correos.
  let enviando = false;
  async function crearPedido(ev) {
    ev.preventDefault();
    const lines = cartLines(), sb = CFG.supabase || {}, err = $("#pedido-error");
    if (!lines.length || enviando) return;  // un doble toque no crea dos pedidos
    const tel = $("#buyer-phone");
    tel.setCustomValidity(tel.value.replace(/\D/g, "").length >= 8 ? "" : "Escribe un teléfono de al menos 8 dígitos.");
    if (!ev.currentTarget.reportValidity()) return;
    enviando = true; err.hidden = true; renderCart();
    const btn = $("#send-order"), texto = btn.textContent;
    btn.textContent = "Creando pedido…";
    try {
      if (!CFG.avisoPedido || !sb.url || !C || !C.activo) throw new Error("Pedidos en la tienda desactivados");
      const headers = { "Content-Type": "application/json", apikey: sb.anonKey };
      if (C.sesion && C.token) {
        try { headers.Authorization = "Bearer " + await C.token(); } catch { /* sesión vencida: va como invitado */ }
      }
      if (!headers.Authorization) {
        btn.textContent = "Verificando… (si aparece una casilla, márcala)";
        headers["x-turnstile"] = await tokenAntibots();
        btn.textContent = "Creando pedido…";
      }
      const e = entregaActual();
      const r = await fetch(sb.url.replace(/\/$/, "") + "/functions/v1/aviso-pedido", { method: "POST", headers, body: JSON.stringify({
        nombre: $("#buyer-name").value.trim(), correo: $("#buyer-email").value.trim(), telefono: tel.value.trim(),
        entrega: e ? e.texto : "", envio: !!(e && e.pideDireccion), direccion: $("#buyer-ship").value.trim(),
        pago: $("#buyer-pago").value,
        items: lines.slice(0, 150).map(({ it, qty }) => ({ sku: it.sku, nombre: it.nombre, detalle: describe(it),
          cantidad: qty, precio: it.precio || 0, img: it.img || "" })),
      }) });
      const res = await r.json().catch(() => ({}));
      if (!r.ok || !res.id) throw Object.assign(new Error(res.error || "HTTP " + r.status), { mostrar: r.status < 500 && res.error });  // 4xx: el cliente puede corregirlo
      pedidoListo(res, lines);
    } catch (e) {
      console.warn("No se pudo crear el pedido:", e);
      err.replaceChildren(e.mostrar || (e.captcha ? "No pudimos comprobar que no eres un robot. Intenta de nuevo." : "No pudimos crear el pedido. Intenta de nuevo o "),
        e.mostrar || e.captcha ? "" : el("a", { href: waLink(orderText()), target: "_blank", rel: "noopener" }, "mándalo por WhatsApp"), e.mostrar || e.captcha ? "" : ".");
      err.hidden = false;
    } finally {
      enviando = false; btn.textContent = texto; renderCart();
    }
  }
  const waLink = (msg) => `https://wa.me/${String(CFG.whatsapp).replace(/\D/g, "")}?text=${encodeURIComponent(msg)}`;

  // Pantalla de pedido creado: número, total, cómo pagar y WhatsApp opcional. El carrito se vacía.
  function pedidoListo(res, lines) {
    const pago = $("#buyer-pago").value, total = res.total;
    $("#listo-titulo").textContent = `Pedido #${res.id} creado`;
    $("#listo-texto").textContent = (pago === "transferencia"
      ? `Transfiere ${CLP.format(total)} e indica el pedido #${res.id} en el comentario.`
      : pago === "tarjeta" ? `Pagas ${CLP.format(conIva(total))} con tarjeta al retirar (incluye IVA).`
      : `Pagas ${CLP.format(total)} en efectivo al retirar.`) +
      ` Tus cartas quedan apartadas 7 días. Te enviamos el detalle a ${$("#buyer-email").value.trim()}.`;
    const tr = $("#listo-transferencia");
    tr.textContent = res.transferencia || "";
    tr.hidden = !(pago === "transferencia" && res.transferencia);
    $("#listo-wa").href = waLink(`Hola ${CFG.nombre}! Hice el pedido #${res.id} en la página.`);
    // Lo apartado deja de estar disponible en esta visita (al recargar lo descuenta Supabase).
    aplicarReservas(items, lines.map(({ it, qty }) => ({ sku: it.sku, cantidad: qty })));
    cart = {}; saveCart(); renderCart(); refresh();
    $("#pedido-datos").hidden = true; $("#pedido-listo").hidden = false; $("#cart").classList.add("listo");
    $("#listo-seguir").focus();
  }
  function cerrarListo() { $("#pedido-datos").hidden = false; $("#pedido-listo").hidden = true; $("#cart").classList.remove("listo"); }

  // ------------------------------------------------------------ Mi cuenta
  const C = window.Cuenta;

  const ESTADO = { pendiente: "Pendiente", confirmado: "Confirmado", pagado: "Pagado", enviado: "Enviado", entregado: "Entregado", cancelado: "Cancelado" };
  let correoLogin = "";
  function abrirCuenta() {
    pintarCuenta();
    $("#cuenta").showModal();
  }
  async function pintarCuenta() {
    const box = $("#cuenta-body");
    const msg = el("p", { class: "cuenta-msg", role: "status" });
    if (!C.sesion) {
      if (!correoLogin) {
        const input = el("input", { type: "email", required: true, autocomplete: "email", placeholder: "tu@correo.cl" });
        box.replaceChildren(
          el("h2", {}, "Entrar o crear cuenta"),
          el("p", { class: "muted" }, "Te enviamos un código de 8 dígitos a tu correo. Sin contraseñas."),
          el("form", { class: "cuenta-form", onsubmit: async (e) => {
            e.preventDefault(); msg.textContent = "Enviando código…";
            try { await C.pedirCodigo(input.value); correoLogin = input.value.trim(); pintarCuenta(); }
            catch (err) { msg.textContent = err.captcha ? "No pudimos comprobar que no eres un robot. Intenta de nuevo." : err.status === 429 ? "Espera un minuto antes de pedir otro código." : "No pudimos enviar el código. Revisa el correo e intenta de nuevo."; }
          } }, el("label", {}, "Correo", input), el("button", { class: "add-btn", type: "submit" }, "Enviarme el código")),
          msg);
      } else {
        const input = el("input", { inputmode: "numeric", autocomplete: "one-time-code", maxlength: "10", required: true, placeholder: "123456" });
        box.replaceChildren(
          el("h2", {}, "Revisa tu correo"),
          el("p", { class: "muted" }, `Enviamos un código a ${correoLogin}. Si no llega, revisa spam.`),
          el("form", { class: "cuenta-form", onsubmit: async (e) => {
            e.preventDefault(); msg.textContent = "Verificando…";
            try {
              await C.verificar(correoLogin, input.value); correoLogin = "";
              $("#cuenta").close(); botonCuenta(); await cargarUsuario(); render(false);
            }
            catch { msg.textContent = "Código incorrecto o vencido. Revisa o pide uno nuevo."; }
          } }, el("label", {}, "Código", input), el("button", { class: "add-btn", type: "submit" }, "Entrar")),
          el("button", { type: "button", class: "link-btn", onclick: () => { correoLogin = ""; pintarCuenta(); } }, "Usar otro correo o pedir otro código"),
          msg);
      }
      return;
    }
    location.href = "cuenta.html";  // con sesión: la página completa de Mi cuenta
  }
  let perfilCache = null, dirPrincipal = null;
  let deseadasSet = new Set();   // nombres normalizados que el cliente marcó con ♡
  async function cargarUsuario() {
    if (!C || !C.activo || !C.sesion) return;
    try {
      const [p, d, w] = await Promise.all([
        C.perfil(),
        C.rest("direcciones?select=*&principal=is.true&limit=1").catch(() => []),
        C.rest("deseadas?select=nombre").catch(() => []),
      ]);
      perfilCache = p; dirPrincipal = d && d[0] || null;
      deseadasSet = new Set((w || []).map((x) => norm(x.nombre)));
      prellenar();
    } catch { /* sesión vencida: se pedirá al entrar */ }
  }
  function prellenar() {
    const p = perfilCache || {}, d = dirPrincipal;
    const nombre = (d && d.nombre) || p.nombre;
    if (!$("#buyer-name").value && nombre) $("#buyer-name").value = nombre;
    const tel = (d && d.telefono) || p.telefono;
    if (!$("#buyer-phone").value && tel) $("#buyer-phone").value = tel;
    if (!$("#buyer-email").value && p.email) $("#buyer-email").value = p.email;
    const envio = d ? [d.direccion, d.comuna, d.region].filter(Boolean).join(", ") : [p.direccion, p.comuna].filter(Boolean).join(", ");
    if (!$("#buyer-ship").value && envio) $("#buyer-ship").value = envio;
  }
  const nombreDeseo = (it) => it.nombreEn || it.nombre;
  async function toggleDeseo(it, btn) {
    if (!C || !C.activo) return;
    if (!C.sesion) { abrirCuenta(); return; }
    const n = nombreDeseo(it), k = norm(n);
    try {
      if (deseadasSet.has(k)) {
        await C.rest(`deseadas?nombre=eq.${encodeURIComponent(n)}&edicion=eq.`, { method: "DELETE" });
        deseadasSet.delete(k);
      } else {
        await C.rest("deseadas?on_conflict=usuario,nombre,edicion", { method: "POST", headers: { Prefer: "return=minimal,resolution=ignore-duplicates" }, body: { nombre: n } });
        deseadasSet.add(k);
      }
      if (btn) pintarCorazon(btn, it);
    } catch (e) { console.warn("No se pudo actualizar tus deseadas:", e); }
  }
  function pintarCorazon(btn, it) {
    const on = deseadasSet.has(norm(nombreDeseo(it)));
    btn.textContent = on ? "♥" : "♡";
    btn.classList.toggle("on", on);
    btn.setAttribute("aria-pressed", String(on));
    btn.title = on ? "Quitar de mis cartas deseadas" : "Agregar a mis cartas deseadas";
  }
  function corazon(it) {
    if (!C || !C.activo) return null;
    const b = el("button", { type: "button", class: "deseo-btn", "aria-label": `Mis cartas deseadas: ${it.nombre}`, onclick: (e) => { e.stopPropagation(); toggleDeseo(it, b); } });
    pintarCorazon(b, it);
    return b;
  }
  function botonCuenta() {
    const b = $("#cuenta-btn");
    if (!b) return;
    b.hidden = !(C && C.activo);
    b.textContent = C && C.sesion ? "Mi cuenta" : "Iniciar sesión";
  }
  async function initCuenta() {
    if (!C || !C.activo) return;
    botonCuenta();
    $("#cuenta-btn").addEventListener("click", abrirCuenta);
    $("#cuenta").addEventListener("click", (e) => { if (e.target === e.currentTarget || e.target.hasAttribute("data-close")) $("#cuenta").close(); });
    if (C.sesion) { await cargarUsuario(); render(false); }
  }

  let focoAntesDelCarrito = null;
  function openCart(open) {
    const c = $("#cart");
    if (open === c.classList.contains("open")) return;
    c.classList.toggle("open", open);
    c.setAttribute("aria-hidden", String(!open));
    c.inert = !open;
    $("#backdrop").hidden = !open;
    $("#cart-btn").setAttribute("aria-expanded", String(open));
    if (open) { focoAntesDelCarrito = document.activeElement; $("#cart-close").focus(); if (cartLines().length) prepararAntibots(); }
    else if (focoAntesDelCarrito && c.contains(document.activeElement)) focoAntesDelCarrito.focus();
  }

  // ------------------------------------------------------------------ Init
  // ------------------------------------------------------------- Ajustes
  // ajustes.json lo escribe el panel de administrador. Nunca lo toca la sincronización con Scry.
  let AJ = { precios: {}, cambios: {}, destacadas: [], ocultas: [], extra: [], tienda: {} };
  async function loadAjustes() {
    let ok = false;
    if (window.Cuenta && window.Cuenta.activo) {  // con Supabase configurado, los ajustes viven ahí
      try {
        const r = await window.Cuenta.rest("ajustes?id=eq.1&select=data", { auth: false });
        if (r && r[0] && r[0].data && Object.keys(r[0].data).length) { AJ = Object.assign(AJ, r[0].data); ok = !vacio(r[0].data); }
      } catch (e) { console.warn("No se pudieron leer los ajustes de Supabase:", e); }
    }
    if (!ok && CFG.ajustesUrl) {
      try {
        const res = await fetch(CFG.ajustesUrl, { cache: "no-cache" });  // pregunta si cambió; si no, no baja nada
        if (res.ok) AJ = Object.assign(AJ, await res.json());
      } catch (e) { console.warn("Sin ajustes.json:", e); }
    }
    const t = AJ.tienda || {};
    for (const k of ["lema", "aviso", "notaPedido", "whatsapp", "tasaUSD", "pagoEnvio"]) if (t[k] != null && t[k] !== "") CFG[k] = t[k];
  }
  // Cambios hechos a mano en el panel sobre cartas de Scry (stock, edición, condición, etc.)
  const CAMPOS_SCRYFALL = ["img", "tipo", "colores", "rareza", "edicion_nombre", "cmc", "mana", "ci", "legal", "pt", "variante", "artista", "texto"];
  function aplicarCambios(r) {
    const c = (AJ.cambios || {})[r.sku];
    if (!c) return r;
    const out = Object.assign({}, r, c);
    // Si cambió la impresión, los datos de Scryfall del CSV ya no sirven: la página los busca de nuevo.
    if ((c.edicion != null && c.edicion !== r.edicion) || (c.numero != null && c.numero !== r.numero) ||
        (c.nombre != null && !out.edicion)) for (const k of CAMPOS_SCRYFALL) out[k] = "";
    if (c.acabado != null) out.foil = c.acabado === "Normal" ? "no" : "si";
    return out;
  }

  function vacio(d) {
    return !d || ["precios", "cambios", "tienda"].every((k) => !d[k] || !Object.keys(d[k]).length) &&
      ["destacadas", "ocultas", "extra"].every((k) => !d[k] || !d[k].length);
  }

  function applyAjustes(list) {
    const ocultas = new Set(AJ.ocultas || []);
    const dest = new Set(AJ.destacadas || []);
    const extra = (AJ.extra || []).map((r, i) => Object.assign(normalizeRow(r, list.length + i),
      { llegadaExtra: r.fecha ? Date.parse(r.fecha) / 1000 : 0 }));
    const out = list.concat(extra).filter((it) => !ocultas.has(it.sku));
    for (const it of out) {
      const p = (AJ.precios || {})[it.sku];
      if (p != null && p !== "") { it.precio = parseInt(p, 10) || 0; it.precioRef = false; }
      it.destacada = dest.has(it.sku);
      // Orden de llegada: en Scry el número de publicación crece con cada carta nueva.
      const m = /^SCRY-(\d+)$/.exec(it.sku);
      it.llegada = m ? +m[1] : it.llegadaExtra || 0;  // las cartas agregadas a mano cuentan como recién llegadas
    }
    return out;
  }

  async function init() {
    // El stock (lo más pesado) se pide al mismo tiempo que los ajustes, no después.
    const stockP = leerStock();
    const formatosP = cargarFormatos();
    stockP.catch(() => {});  // el error se muestra más abajo
    const reservasP = leerReservas();
    await loadAjustes();
    document.title = `${CFG.nombre} · ${CFG.lema || "Catálogo"}`;
    $("#store-tagline").textContent = CFG.lema;
    if (CFG.pagoEnvio) $("#como-pago").textContent = CFG.pagoEnvio;
    if (CFG.whatsapp) { const w = $("#como-wa"); w.href = `https://wa.me/${String(CFG.whatsapp).replace(/\D/g, "")}`; w.hidden = false; }
    $(".fine").textContent = CFG.notaPedido || $(".fine").textContent;
    if (CFG.aviso) { $("#notice").textContent = CFG.aviso; $("#notice").hidden = false; }
    // Redes al pie de la página; arriba va el buscador.
    const enlacesRedes = () => (CFG.redes || []).filter((r) => r && r.url)
      .map((r) => el("a", /^https?:/.test(r.url) ? { href: r.url, target: "_blank", rel: "noopener" } : { href: r.url }, r.nombre || "Redes"));
    $("#foot-redes").replaceChildren(...enlacesRedes());

    let deb;
    $("#f-text").addEventListener("input", () => {
      // El buscador está en la cabecera: si estás en otra pestaña, te lleva al catálogo.
      if ($("#view-catalogo").hidden) showView("catalogo");
      clearTimeout(deb); deb = setTimeout(() => { render(); pintarSugerencias(); }, 150);
    });
    $("#f-text").addEventListener("keydown", (e) => {
      if (e.key === "Enter") { clearTimeout(deb); render(); }  // que la lista no se abra después de confirmar
      teclaSugerencias(e);
    });
    $("#f-text").addEventListener("blur", cerrarSugerencias);
    $("#sug").addEventListener("mousedown", (e) => e.preventDefault());  // tocar una sugerencia no saca el foco del buscador
    $("#aviso-ver").addEventListener("click", () => { $("#aviso").classList.remove("ver"); $("#cart-btn").focus(); openCart(true); });
    for (const id of ["#f-game", "#f-set", "#f-cond", "#f-lang", "#f-foil", "#f-color", "#f-sort"])
      $(id).addEventListener("change", render);
    // Búsqueda avanzada
    const setQ = $("#f-set-q");
    const elegirEdicion = () => {
      const q = setQ.value.trim();
      const op = q ? [...$("#f-set").options].find((o) => o.value && (o.textContent === q || o.value === q.toLowerCase())) : null;
      const v = op ? op.value : "";
      if (!q || op) { if ($("#f-set").value !== v) { $("#f-set").value = v; render(); } }
    };
    setQ.addEventListener("change", elegirEdicion);
    setQ.addEventListener("input", () => { if (!setQ.value) elegirEdicion(); else if ([...$("#f-set-lista").options].some((o) => o.value === setQ.value)) elegirEdicion(); });
    // Vista en cuadrícula o en lista (se recuerda en este dispositivo)
    const vista = $("#vista");
    const ponerVista = (lista) => {
      $("#grid").classList.toggle("lista", lista);
      vista.textContent = lista ? "Ver en cuadrícula" : "Ver en lista";
      vista.setAttribute("aria-pressed", String(lista));
      try { localStorage.setItem("vista-catalogo", lista ? "lista" : "grilla"); } catch { /* nada */ }
    };
    let vistaGuardada = null; try { vistaGuardada = localStorage.getItem("vista-catalogo"); } catch { /* nada */ }
    ponerVista(vistaGuardada === "lista");
    vista.addEventListener("click", () => ponerVista(!$("#grid").classList.contains("lista")));
    $("#ver-nuevas").addEventListener("click", () => { $("#f-sort").value = "nuevas"; render(); $("#status").scrollIntoView({ behavior: "smooth" }); });
    $("#banner").addEventListener("click", () => $("#ver-nuevas").click());
    $("#adv-toggle").addEventListener("click", () => {
      const open = $("#adv").hidden;
      $("#adv").hidden = !open;
      $("#adv-toggle").setAttribute("aria-expanded", String(open));
    });
    $("#adv").addEventListener("input", () => { clearTimeout(deb); deb = setTimeout(render, 200); });
    $("#a-texto").addEventListener("input", () => { if ($("#a-texto").value.trim()) cargarTextos().then(() => render()); });
    $("#adv").addEventListener("change", () => render());
    $("#adv-clear").addEventListener("click", () => {
      for (const x of $("#adv").querySelectorAll("input")) { if (x.type === "checkbox") x.checked = false; else x.value = ""; }
      for (const x of $("#adv").querySelectorAll("select")) x.selectedIndex = 0;
      render();
    });
    $("#cart-btn").addEventListener("click", () => openCart(true));
    $("#cart-close").addEventListener("click", () => openCart(false));
    $("#backdrop").addEventListener("click", () => openCart(false));
    $("#cart-clear").addEventListener("click", () => { cart = {}; saveCart(); renderCart(); refresh(); });
    $("#copy-order").addEventListener("click", (e) => copyText(orderText(), e.currentTarget));
    $("#dl-order").addEventListener("click", downloadOrder);
    for (const b of document.querySelectorAll(".tabs button")) b.addEventListener("click", () => showView(b.dataset.view));
    for (const b of document.querySelectorAll("[data-ir]")) b.addEventListener("click", () => showView(b.dataset.ir));
    // Enlaces directos a una pestaña (los usa links.html): #como-comprar y #lista-de-mazo.
    const irComo = () => {
      if (location.hash === "#como-comprar") showView("como");
      else if (location.hash === "#condiciones") { showView("como"); $("#condiciones").scrollIntoView({ block: "start" }); }
      else if (location.hash === "#lista-de-mazo") { showView("lista"); $(".tabs").scrollIntoView({ block: "start" }); }
    };
    window.addEventListener("hashchange", irComo); irComo();
    $("#deck-search").addEventListener("click", () => { deckEntries = parseDeckList($("#deck-text").value); renderDeck(); });
    $("#deck-text").addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) $("#deck-search").click();
    });
    $("#cart-form").addEventListener("submit", crearPedido);
    $("#buyer-pago").addEventListener("change", () => pintarPago());
    $("#listo-seguir").addEventListener("click", () => { cerrarListo(); openCart(false); });
    initEntregas();
    $("#detail").addEventListener("click", (e) => {
      if (e.target === e.currentTarget || e.target.hasAttribute("data-close")) $("#detail").close();
    });
    $("#detail").addEventListener("close", alCerrarDetalle);
    // Filtros plegables en el celular
    const ft = $("#filtros-toggle");
    ft.addEventListener("click", () => {
      const abiertos = !$(".filters").classList.contains("abiertos");
      $(".filters").classList.toggle("abiertos", abiertos);
      ft.setAttribute("aria-expanded", String(abiertos));
    });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") openCart(false); });
    flechasFila($("#destacadas")); flechasFila($("#nuevas"));

    try {
      items = applyAjustes((await stockP).map(aplicarCambios).filter((r) => r.nombre).map(normalizeRow));
      aplicarReservas(items, await reservasP);
      versiones = nombres = null;
    } catch (e) {
      console.error(e);
      $("#grid").replaceChildren();
      $("#status").textContent = "No se pudo cargar el catálogo. Revisa tu conexión y recarga la página.";
      return;
    }
    reconcileCart();
    const h = /^#buscar=(.+)$/.exec(location.hash);
    if (h) { $("#f-text").value = decodeURIComponent(h[1]); history.replaceState(null, "", location.pathname); }
    await formatosP;
    const q = new URLSearchParams(location.search);
    if (q.get("formato")) { seccion = null; abrirSeccion(q.get("formato"), q.get("mazo"), false); }
    cartaDelEnlace();
    window.addEventListener("popstate", () => { seccionDelEnlace(); cartaDelEnlace(); });
    $("#seccion-salir").addEventListener("click", () => abrirSeccion(null));
    $("#seccion-compartir").addEventListener("click", async (e) => {
      const btn = e.currentTarget, url = enlaceSeccion();
      if (navigator.share) {
        try { await navigator.share({ title: $("#seccion-titulo").textContent + " · " + CFG.nombre, url }); return; }
        catch (err) { if (err && err.name === "AbortError") return; }
      }
      copyText(url, btn);
    });
    initCuenta();
    buildFilterOptions();
    render();
    renderCart();
    // Mientras llegan los datos de Scryfall solo se actualizan las cartas visibles, cada ~2 s.
    let ultimo = 0;
    await enrich(items, () => { const t = Date.now(); if (t - ultimo > 2000) { ultimo = t; conFoco(() => render(false)); } });
    nombres = null;  // ahora con los nombres e imágenes que trajo Scryfall
    buildFilterOptions();
    refresh();
  }

  // Exportado solo para pruebas
  window.__catalogo = { parseCSV, normalizeRow, norm, idKey, identifierFor, cardKeys, parseDeckList };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
