/* Lector de listas de cartas para el panel de administrador.
 * Entiende:
 *  - CSV/TSV: ManaBox, Moxfield (colección), Archidekt, el formato de esta tienda y CSV genéricos
 *    (reconoce las columnas por su nombre, en inglés o español; separador coma, punto y coma o tab).
 *  - XML: Cockatrice (.cod), MTGO (.dek) y XML genéricos con nombre y cantidad.
 *  - Texto: listas tipo "4 Lightning Bolt (2XM) 117 *F*", "1x Sol Ring [CMM]" (exportación de
 *    Moxfield, ManaBox, Archidekt, MTG Arena…).
 * Devuelve filas { nombre, edicion, numero, idioma, condicion, acabado, cantidad, precio, aviso }
 * y "omitidas": las líneas que no se pudieron leer, con el motivo, para mostrarlas antes de guardar.
 */
(function (root) {
  "use strict";
  const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

  // ------------------------------------------------------------ Normalizadores
  const IDIOMAS = {
    en: "EN", english: "EN", ingles: "EN", es: "ES", sp: "ES", spanish: "ES", espanol: "ES", ja: "JA", jp: "JA", japanese: "JA",
    japones: "JA", pt: "PT", portuguese: "PT", portugues: "PT", de: "DE", german: "DE", aleman: "DE", fr: "FR", french: "FR",
    frances: "FR", it: "IT", italian: "IT", italiano: "IT", ko: "KO", kr: "KO", korean: "KO", coreano: "KO", ru: "RU",
    russian: "RU", ruso: "RU", zhs: "ZHS", cs: "ZHS", "chinese simplified": "ZHS", "simplified chinese": "ZHS", zht: "ZHT",
    ct: "ZHT", "chinese traditional": "ZHT", "traditional chinese": "ZHT", ph: "PH", phyrexian: "PH",
  };
  function idioma(v) { const k = norm(v); return k ? IDIOMAS[k] || IDIOMAS[k.replace(/_/g, " ")] || k.toUpperCase().slice(0, 3) : "EN"; }

  function condicion(v) {
    const k = norm(v).replace(/[_-]/g, " ");
    if (!k) return "NM";
    if (/^(nm|near mint|mint|m|nearmint|casi nueva|nueva)$/.test(k)) return "NM";
    if (/^(lp|lightly played|light played|ex|excellent|sp|slightly played|levemente jugada)$/.test(k)) return "LP";
    if (/^(mp|moderately played|played|vg|very good|good \(lightly played\)|moderadamente jugada)$/.test(k)) return "MP";
    if (/^(hp|heavily played|heavy played|g|good|poor|muy jugada)$/.test(k)) return "HP";
    if (/^(dmg|d|damaged|danada)$/.test(k)) return "DMG";
    return "NM";
  }

  function acabado(v) {
    const k = norm(v);
    if (!k || /^(no|false|0|normal|nonfoil|non foil|regular|n)$/.test(k)) return "Normal";
    if (k.includes("etched")) return "Etched Foil";
    if (k.includes("surge")) return "Surge Foil";
    if (k.includes("galaxy")) return "Galaxy Foil";
    if (k.includes("textured")) return "Textured Foil";
    return "Foil";
  }

  const entero = (v) => { const n = parseInt(String(v || "").replace(/[^\d-]/g, ""), 10); return Number.isFinite(n) ? n : 0; };
  // Precio en CLP: acepta "$1.500", "1500", "1,500". Ignora decimales tipo USD "2.35".
  function precio(v) {
    const t = String(v || "").trim();
    if (!t) return "";
    if (/^\$?\s*\d{1,3}(\.\d{3})+$/.test(t) || /^\$?\s*\d+$/.test(t)) return String(entero(t));
    return "";
  }

  // ------------------------------------------------------------ CSV
  function filasCSV(text, sep) {
    const rows = []; let row = [], f = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"') q = true;
      else if (c === sep) { row.push(f); f = ""; }
      else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(f); rows.push(row); row = []; f = ""; }
      else f += c;
    }
    if (f !== "" || row.length) { row.push(f); rows.push(row); }
    return rows.filter((r) => r.some((x) => x.trim() !== ""));
  }

  // Nombres de columna conocidos (ManaBox, Moxfield, Archidekt, TCGplayer, Deckbox, esta tienda…)
  const COLUMNAS = {
    nombre: ["name", "card name", "card", "nombre", "carta", "cardname"],
    cantidad: ["quantity", "count", "qty", "cantidad", "amount", "copies", "have"],
    edicion: ["set code", "edition code", "set", "edicion", "edition", "setcode", "set_code", "expansion code"],
    edicionNombre: ["set name", "edition name", "expansion", "edicion nombre"],
    numero: ["collector number", "collector_number", "collector #", "collectornumber", "card number", "cn", "numero", "number", "no", "#"],
    acabado: ["foil", "finish", "printing", "acabado", "foiling", "is foil"],
    condicion: ["condition", "condicion", "cond", "estado"],
    idioma: ["language", "lang", "idioma"],
    precio: ["precio", "price", "sell price", "my price", "precio venta", "selling price"],
    imagen: ["imagen", "image", "image url"],
    notas: ["notas", "notes", "note", "comment", "tags"],
  };
  function mapear(head) {
    const h = head.map((x) => norm(x).replace(/\s+/g, " "));
    const ix = {};
    for (const [campo, nombres] of Object.entries(COLUMNAS)) {
      const i = h.findIndex((x) => nombres.includes(x));
      if (i >= 0) ix[campo] = i;
    }
    return ix;
  }
  function esCSV(text) {
    const linea = text.split(/\r?\n/).find((l) => l.trim()) || "";
    const sep = [",", ";", "\t"].map((s) => [s, linea.split(s).length - 1]).sort((a, b) => b[1] - a[1])[0];
    if (!sep[1]) return null;
    const head = filasCSV(linea, sep[0])[0] || [];
    const ix = mapear(head);
    return ix.nombre != null ? sep[0] : null;
  }
  let omitidas = [];
  function leerCSV(text, sep) {
    const rows = filasCSV(text, sep);
    const ix = mapear(rows.shift());
    const get = (r, k) => (ix[k] != null ? (r[ix[k]] || "").trim() : "");
    const out = [];
    rows.forEach((r, i) => {
      const nombre = get(r, "nombre");
      if (!nombre) { if (r.some((x) => String(x).trim())) omitidas.push({ linea: i + 2, texto: r.join(sep).slice(0, 80), motivo: "no tiene nombre" }); return; }
      let ed = get(r, "edicion");
      // "Edition" de algunas exportaciones trae el nombre completo del set: solo sirve si parece código
      if (ed && !/^[a-z0-9]{2,6}$/i.test(ed)) ed = "";
      const foilTxt = get(r, "acabado");
      out.push({
        nombre, edicion: ed.toLowerCase(), numero: get(r, "numero"), idioma: idioma(get(r, "idioma")),
        condicion: condicion(get(r, "condicion")), acabado: acabado(foilTxt), cantidad: ix.cantidad != null ? entero(get(r, "cantidad")) : 1,
        precio: precio(get(r, "precio")), imagen: get(r, "imagen"), notas: get(r, "notas").slice(0, 200), linea: i + 2,
      });
    });
    return out;
  }

  // ------------------------------------------------------------ XML
  function leerXML(text) {
    const doc = new DOMParser().parseFromString(text, "application/xml");
    if (doc.querySelector("parsererror")) throw new Error("El XML no es válido");
    const out = [];
    const attr = (e, ...ks) => { for (const k of ks) for (const a of e.attributes) if (norm(a.name) === k) return a.value; return ""; };
    const hijo = (e, ...ks) => { for (const c of e.children) if (ks.includes(norm(c.tagName))) return c.textContent.trim(); return ""; };
    for (const e of doc.getElementsByTagName("*")) {
      // Cockatrice: <card number="4" name="..."/> · MTGO: <Cards Quantity="4" Name="..."/> · genérico: <card><name>…</name><quantity>…</quantity></card>
      const nombre = attr(e, "name") || (e.children.length ? hijo(e, "name", "nombre", "cardname") : "");
      if (!nombre || ["deckname", "cockatrice_deck", "deck", "zone", "decklist", "sideboard", "main"].includes(norm(e.tagName))) continue;
      const cant = attr(e, "number", "quantity", "count", "qty", "cantidad") || hijo(e, "quantity", "count", "qty", "number", "cantidad");
      out.push({
        nombre, edicion: (attr(e, "set", "setcode", "edition") || hijo(e, "set", "setcode", "edition", "edicion")).toLowerCase().slice(0, 6),
        numero: attr(e, "collectornumber", "number_in_set", "cn") || hijo(e, "collectornumber", "collector_number", "numero"),
        idioma: idioma(attr(e, "language", "lang") || hijo(e, "language", "lang", "idioma")),
        condicion: condicion(attr(e, "condition") || hijo(e, "condition", "condicion")),
        acabado: acabado(attr(e, "foil", "finish") || hijo(e, "foil", "finish", "acabado")),
        cantidad: cant ? entero(cant) : 1, precio: precio(attr(e, "price", "precio") || hijo(e, "price", "precio")), imagen: "", notas: "",
      });
    }
    return out;
  }

  // ------------------------------------------------------------ Texto
  // "4 Lightning Bolt (2XM) 117 *F*", "1x Sol Ring [CMM] 410", "Counterspell", "2 Opt (ELD) 59 *E*"
  const LINEA = /^\s*(?:(\d+)\s*x?\s+)?(.+?)(?:\s+[([]([A-Za-z0-9]{2,6})[)\]](?:\s+([A-Za-z0-9★-]+))?)?(\s+\*[FE]\*|\s+\(foil\)|\s+foil)?(?:\s+\[[^\]]*\])?(?:\s+\^[^^]*\^)?\s*$/i;
  function leerTexto(text) {
    const out = [];
    text.split(/\r?\n/).forEach((l, i) => {
      l = l.trim();
      if (!l || /^(\/\/|#)/.test(l) || /^(deck|sideboard|commander|companion|maybeboard|mazo|banquillo|about|name)\s*:?$/i.test(l)) return;
      const m = LINEA.exec(l.replace(/^SB:\s*/i, ""));
      if (!m) { omitidas.push({ linea: i + 1, texto: l.slice(0, 80), motivo: "no se entendió" }); return; }
      const marca = (m[5] || "").toLowerCase();
      out.push({
        nombre: m[2].trim(), edicion: (m[3] || "").toLowerCase(), numero: m[4] || "", idioma: "EN", condicion: "NM",
        acabado: marca.includes("*e*") ? "Etched Foil" : marca ? "Foil" : "Normal", cantidad: m[1] ? entero(m[1]) : 1, precio: "", imagen: "", notas: "",
        linea: i + 1,
      });
    });
    return out;
  }

  // ------------------------------------------------------------ Entrada
  function leer(text, archivo = "") {
    text = String(text || "").replace(/^﻿/, "");
    omitidas = [];
    const ext = (archivo.split(".").pop() || "").toLowerCase();
    let filas, formato;
    if (/^\s*</.test(text) || ["xml", "cod", "dek"].includes(ext)) { filas = leerXML(text); formato = "XML"; }
    else {
      const sep = esCSV(text);
      if (sep) { filas = leerCSV(text, sep); formato = sep === "\t" ? "TSV" : "CSV"; }
      else { filas = leerTexto(text); formato = "lista de texto"; }
    }
    // Junta repetidos dentro del mismo archivo (misma carta, edición, número, idioma, condición y acabado)
    const mapa = new Map();
    for (const f of filas) {
      if (!f.nombre || f.cantidad <= 0) {
        if (f.nombre) omitidas.push({ linea: f.linea || "", texto: f.nombre, motivo: "cantidad 0" });
        continue;
      }
      delete f.linea;
      f.nombre = f.nombre.replace(/\s+/g, " ").slice(0, 160);
      const k = [norm(f.nombre), f.edicion, norm(f.numero), f.idioma, f.condicion, f.acabado].join("|");
      if (mapa.has(k)) mapa.get(k).cantidad += f.cantidad; else mapa.set(k, f);
    }
    return { formato, filas: [...mapa.values()], omitidas };
  }

  root.ImportadorCartas = { leer, _: { leerCSV, leerTexto, idioma, condicion, acabado, esCSV, precio } };
})(typeof window !== "undefined" ? window : globalThis);
