#!/usr/bin/env python3
"""Arma páginas HTML simples para que Google y los asistentes encuentren las cartas.

El catálogo (index.html) se dibuja con JavaScript, así que un buscador ve la portada sin cartas.
Este script escribe, a partir de stock.json, textos.json, formatos.json y los ajustes del panel:
  carta/<nombre>/index.html    una página por carta con stock: versiones, precios y botón a la tienda
  formato/<id>/index.html      una por formato: mazos y las cartas que hay en stock
  edicion/<nombre>/index.html  una por edición con 5 o más cartas en stock
  ediciones/index.html         índice de esas ediciones
  cartas/index.html            índice A-Z de todas las cartas (para que el buscador llegue a cada una)
  sitemap.xml                  con todas las anteriores
Lo corre la Action de Scry después de cada sincronización. Las páginas no llevan fecha ni hora,
así una carta que no cambió no genera cambios en el repositorio.
"""
import html
import json
import os
import re
import shutil
import unicodedata
import urllib.parse
import urllib.request

import stock_json
from avisar_deseadas import leer_config, norm

SITIO = "https://highmarket.cl/"
TIENDA = "High Market TCG"
SCRY_IMG = "https://cards.scryfall.io/"
MIN_EDICION = 5  # con menos cartas la página de la edición quedaría demasiado corta ("thin"): no se crea
COND = {"NM": "Near Mint", "LP": "Lightly Played", "MP": "Moderately Played", "HP": "Heavily Played", "DMG": "Dañada"}
CSP = ("default-src 'self'; script-src 'none'; style-src 'self'; img-src 'self' https://cards.scryfall.io; "
       "font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'")
e = html.escape


def slug(s):
    s = unicodedata.normalize("NFD", s or "")
    s = "".join(c for c in s if not unicodedata.combining(c)).lower()
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-") or "carta"


def clp(n):
    return "$" + f"{n:,}".replace(",", ".")


def clave(nombre):
    """Mismo criterio que la página: nombre normalizado, solo la primera cara."""
    return norm(str(nombre).split(" // ")[0])


def edicion(r):
    cod = (r.get("edicion") or "").upper()
    return r.get("edicion_nombre") or ("The List" if cod == "PLST" else cod)


def acabado(r):
    return r.get("acabado") or ("Foil" if str(r.get("foil")).lower() in ("si", "sí") else "Normal")


def orden(r):
    """De la versión más barata a la más cara; las sin precio al final."""
    return r["precio"] <= 0, r["precio"], edicion(r)


def mas_barata(filas):
    return min((r["precio"] for r in filas if r["precio"] > 0), default=0)


def precio_lista(n):
    return f' <b class="s-precio">{clp(n)}</b>' if n else ""


def agrupar_ediciones(rutas, grupos):
    """{slug: (nombre, {slug de carta: filas de esa edición})}, solo las que tendrán página.
    Las cartas van ordenadas por slug. Dos ediciones con el mismo slug se juntan."""
    eds = {}
    for s, n in sorted(rutas.items()):
        for r in grupos[n]:
            if edicion(r):
                eds.setdefault(slug(edicion(r)), (edicion(r), {}))[1].setdefault(s, []).append(r)
    return {k: v for k, v in eds.items() if len(v[1]) >= MIN_EDICION}


def vecinas(anillo, s, n=8):
    """Las n que siguen a s, dando la vuelta, sin repetir ni incluir a s."""
    i = anillo.index(s)
    return (anillo[i + 1:] + anillo[:i])[:n]


def edicion_casa(filas, eds):
    """La edición con página de la versión más barata de la carta, o None."""
    return next((slug(edicion(r)) for r in sorted(filas, key=orden) if edicion(r) and slug(edicion(r)) in eds), None)


def mas_cartas(s, anillo, todas, n=8):
    """Las que siguen en el anillo de las cartas de su misma "casa" (así todas reciben la misma cantidad de
    enlaces); si el anillo es chico, se completa con las siguientes de la edición."""
    otras = vecinas(anillo, s, n)
    if len(otras) < n:
        otras += [x for x in vecinas(todas, s, len(todas)) if x not in otras][:n - len(otras)]
    return otras


def con_iva(n):
    return round(n * 1.19)


def leer_ajustes_supabase():
    """Ajustes del panel, con la clave pública. Lanza un error si no se pueden leer."""
    txt = open("config.js", encoding="utf-8").read()
    clave = re.search(r'anonKey:\s*"([^"]+)"', txt).group(1)
    req = urllib.request.Request(leer_config() + "/rest/v1/ajustes?id=eq.1&select=data", headers={"apikey": clave})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode())[0]["data"]


def leer_ajustes():
    """Ajustes del panel (precios a mano, ocultas, cartas agregadas). Viven en Supabase; se leen con la
    clave pública, igual que la página. Si no se puede, se usa ajustes.json."""
    try:
        d = leer_ajustes_supabase()
        if d:
            return d
    except Exception as ex:  # noqa: BLE001  sin Supabase igual se arman las páginas
        print("Páginas SEO: no se pudieron leer los ajustes de Supabase, uso ajustes.json:", ex)
    try:
        return json.load(open("ajustes.json", encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def entero(v):
    try:
        return int(str(v or "0").strip() or 0)
    except ValueError:
        return 0


def cartas_en_stock(ajustes):
    """Agrupa las publicaciones con stock por nombre en inglés: {nombre: [filas]} (mismo criterio que la página)."""
    filas = stock_json.leer("stock.json")
    cambios = ajustes.get("cambios") or {}
    filas = [dict(r, **(cambios.get(r.get("sku")) or {})) for r in filas] + [dict(r) for r in ajustes.get("extra") or []]
    ocultas = set(ajustes.get("ocultas") or [])
    precios = ajustes.get("precios") or {}
    grupos = {}
    for r in filas:
        r["cantidad"] = entero(r.get("cantidad"))
        if r["cantidad"] <= 0 or r.get("sku") in ocultas or (r.get("juego") or "MTG").upper() != "MTG":
            continue
        p = precios.get(r.get("sku"))
        r["precio"] = entero(p if p not in (None, "") else r.get("precio"))
        nombre = (r.get("nombre_en") or r.get("nombre") or "").strip()
        if nombre:
            grupos.setdefault(nombre, []).append(r)
    return grupos


def plantilla(titulo, desc, ruta, cuerpo, extra_head="", img=SITIO + "img/compartir.jpg"):
    url = SITIO + ruta
    return f"""<!DOCTYPE html>
<html lang="es-CL">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="{CSP}">
<title>{e(titulo)}</title>
<meta name="description" content="{e(desc)}">
<link rel="canonical" href="{e(url)}">
<meta name="theme-color" content="#0b0b0c">
<link rel="icon" type="image/png" sizes="192x192" href="/img/favicon-192.png">
<link rel="icon" type="image/png" sizes="48x48" href="/img/favicon.png">
<meta property="og:type" content="website">
<meta property="og:locale" content="es_CL">
<meta property="og:site_name" content="{e(TIENDA)}">
<meta property="og:url" content="{e(url)}">
<meta property="og:title" content="{e(titulo)}">
<meta property="og:description" content="{e(desc)}">
<meta property="og:image" content="{e(img)}">
<link rel="stylesheet" href="/seo.css?v=4">
{extra_head}</head>
<body>
<header class="s-top"><a class="s-marca" href="/"><img src="/img/logo.svg" width="112" height="40" alt="{e(TIENDA)}"></a>
<a class="s-btn" href="/">Ver catálogo</a></header>
<main class="s-main">
{cuerpo}
</main>
<footer class="s-pie">
<p>Juaco's MTG Shop ahora es <b>High Market TCG</b>.</p>
<p><b>Envíos a todo Chile</b> por Starken o Blue Express (por pagar) · <b>Retiro en Santiago</b> en Metro Santa Isabel o Magic4ever ·
<b>Pago</b> por transferencia, efectivo o tarjeta al retirar (+ IVA).</p>
<p><a href="/cartas/">Todas las cartas</a> · <a href="/ediciones/">Ediciones</a> · <a href="/#como-comprar">Cómo comprar</a> · <a href="/links.html">Contacto</a></p>
<p>Imágenes y datos de cartas: <a href="https://scryfall.com">Scryfall</a>. Magic: The Gathering es marca de Wizards of the Coast.
Este sitio no está afiliado a Wizards of the Coast.</p>
</footer>
</body>
</html>
"""


def ld(obj):
    # "</" dentro del JSON cerraría el <script>: se escapa.
    return '<script type="application/ld+json">' + json.dumps(obj, ensure_ascii=False).replace("</", "<\\/") + "</script>\n"


def migas(*pasos):
    return ld({"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [
        {"@type": "ListItem", "position": i + 1, "name": n, "item": SITIO + r} for i, (n, r) in enumerate(pasos)]})


def pagina_carta(nombre, filas, textos, formatos_de, eds, casas, rutas, grupos):
    ruta = f"carta/{slug(nombre)}/"
    filas = sorted(filas, key=orden)
    con_precio = [r["precio"] for r in filas if r["precio"] > 0]
    desde = min(con_precio) if con_precio else 0
    unidades = sum(r["cantidad"] for r in filas)
    ediciones = list(dict.fromkeys(edicion(r) for r in filas))
    espanol = sorted({r["nombre"] for r in filas if r.get("nombre") and r["nombre"] != nombre})
    r0 = filas[0]
    img = SCRY_IMG + "normal/" + r0["img"] if r0.get("img") else ""
    texto = next((textos[r["sku"]] for r in filas if textos.get(r.get("sku"))), "")

    titulo = f"{nombre} · Magic en Chile" + (f" desde {clp(desde)}" if desde else "") + f" | {TIENDA}"
    desc = (f"Compra {nombre} de Magic: The Gathering en Chile" + (f", desde {clp(desde)}" if desde else "") +
            f". {unidades} {'unidad' if unidades == 1 else 'unidades'} en stock" +
            (f" ({', '.join(ediciones[:3])}{'…' if len(ediciones) > 3 else ''})" if ediciones else "") +
            ". Envíos a todo Chile o retiro en Santiago.")
    filas_html = []
    for r in filas:
        ed = e(edicion(r))
        if slug(edicion(r)) in eds:
            ed = f'<a href="/edicion/{slug(edicion(r))}/">{ed}</a>'
        num = f" #{r['numero']}" if r.get("numero") else ""
        precio = (f'<b class="s-precio">{clp(r["precio"])}</b><small>Con tarjeta {clp(con_iva(r["precio"]))}</small>'
                  if r["precio"] > 0 else '<b class="s-precio">A consultar</b>')
        filas_html.append(
            f'<tr><td>{ed}{e(num)}</td><td>{e(r.get("idioma") or "EN")}</td>'
            f'<td><abbr title="{e(COND.get(r.get("condicion") or "NM", ""))}">{e(r.get("condicion") or "NM")}</abbr></td>'
            f'<td>{e(acabado(r))}</td><td>{r["cantidad"]}</td><td>{precio}</td>'
            f'<td><a class="s-btn" href="/#carta={e(urllib.parse.quote(r["sku"]))}">Comprar</a></td></tr>')
    tabla = f"""<div class="s-tabla"><table>
<thead><tr><th>Edición</th><th>Idioma</th><th>Estado</th><th>Acabado</th><th>Stock</th><th>Precio</th><th></th></tr></thead>
<tbody>
{chr(10).join(filas_html)}
</tbody></table></div>"""
    if len(filas) > 1:  # <details> funciona sin JavaScript (la página no permite scripts)
        tabla = f'<details class="s-versiones"><summary>Ver las {len(filas)} versiones disponibles</summary>\n{tabla}\n</details>'
    fmts = formatos_de.get(clave(nombre), [])
    k = edicion_casa(filas, eds)
    cartas_k = eds[k][1] if k else None
    otras = mas_cartas(slug(nombre), casas[k], list(cartas_k) if k else sorted(rutas))
    mas = "".join(f'<li><a href="/carta/{s}/">{e(rutas[s])}</a>'
                  f'{precio_lista(mas_barata(cartas_k[s] if k else grupos[rutas[s]]))}</li>' for s in otras)
    if mas:
        titulo_mas = f'Más cartas de <a href="/edicion/{k}/">{e(eds[k][0])}</a>' if k else "Más cartas"
        mas = f'\n<h2>{titulo_mas}</h2>\n<ul class="s-lista">{mas}</ul>'
    cuerpo = f"""<nav class="s-migas"><a href="/">Inicio</a> › <a href="/cartas/">Cartas</a> › {e(nombre)}</nav>
<article class="s-carta">
{f'<img class="s-img" src="{e(img)}" width="488" height="680" alt="Carta {e(nombre)}">' if img else ''}
<div>
<h1>{e(nombre)}</h1>
{f'<p class="s-alt">En español: {e(", ".join(espanol))}</p>' if espanol else ''}
<p class="s-tipo">{e(r0.get("tipo") or "")}{(" · " + e(r0["mana"])) if r0.get("mana") else ""}</p>
{f'<p class="s-oracle">{e(texto)}</p>' if texto else ''}
<p class="s-resumen">{"Desde <b class='s-precio'>" + clp(desde) + "</b> · " if desde else ""}{unidades} en stock en {len(filas)} {'versión' if len(filas) == 1 else 'versiones'}.</p>
{('<p>Se juega en: ' + ", ".join(f'<a href="/formato/{e(i)}/">{e(n)}</a>' for i, n in fmts) + "</p>") if fmts else ''}
</div>
</article>
<h2>Versiones disponibles</h2>
{tabla}
<p class="s-nota">El stock se actualiza varias veces al día. Confirmamos edición, idioma y estado antes de cobrar.</p>{mas}"""
    ofertas = [{"@type": "Offer", "price": r["precio"], "priceCurrency": "CLP", "availability": "https://schema.org/InStock",
                "url": SITIO + ruta, "sku": r["sku"]} for r in filas if r["precio"] > 0]
    prod = {"@context": "https://schema.org", "@type": "Product", "name": nombre, "description": desc,
            "brand": {"@type": "Brand", "name": "Magic: The Gathering"}, "category": "Cartas coleccionables"}
    if img:
        prod["image"] = img
    if ofertas:
        prod["offers"] = {"@type": "AggregateOffer", "priceCurrency": "CLP", "lowPrice": min(con_precio),
                          "highPrice": max(con_precio), "offerCount": len(ofertas), "offers": ofertas}
    head = ld(prod) + migas(("Inicio", ""), ("Cartas", "cartas/"), (nombre, ruta))
    return ruta, plantilla(titulo, desc, ruta, cuerpo, head, img or SITIO + "img/compartir.jpg")


def pagina_formato(fm, desde_de):
    ruta = f"formato/{fm['id']}/"
    nombre = fm["nombre"]
    bloques, total = [], set()
    for m in fm.get("mazos") or []:
        items = []
        for c in m.get("cartas") or []:
            if clave(c) in desde_de:
                total.add(c)
                nombre_carta, d = desde_de[clave(c)]
                items.append(f'<li><a href="/carta/{slug(nombre_carta)}/">{e(c)}</a>{" <b class=s-precio>" + clp(d) + "</b>" if d else ""}</li>')
            else:
                items.append(f"<li class='s-falta'>{e(c)}</li>")
        tier = f" · Tier {e(str(m['tier']))}" if m.get("tier") else ""
        mid = slug(m["nombre"])
        bloques.append(f'<section class="s-mazo"><h2>{e(m["nombre"])}<small>{tier}</small></h2>'
                       f'<p><a class="s-btn" href="/?formato={e(fm["id"])}&amp;mazo={e(mid)}">Ver el mazo en la tienda</a></p>'
                       f'<ul class="s-lista">{"".join(items)}</ul></section>')
    titulo = f"Cartas de {nombre} en Chile · mazos del meta | {TIENDA}"
    desc = (f"Las cartas más jugadas de {nombre} ({fm.get('periodo', '')}) y cuáles tenemos en stock en Chile: "
            f"{len(total)} cartas disponibles en {len(fm.get('mazos') or [])} mazos. Envíos a todo Chile.")
    cuerpo = (f'<nav class="s-migas"><a href="/">Inicio</a> › Formatos › {e(nombre)}</nav>'
              f'<h1>Cartas de {e(nombre)} en Chile</h1>'
              f'<p>Mazos más jugados en {e(nombre)} según {e(fm.get("fuente", ""))} ({e(fm.get("periodo", ""))}). '
              f'Las cartas con enlace están en stock; las grises no.</p>' + "\n".join(bloques))
    head = migas(("Inicio", ""), (nombre, ruta))
    return ruta, plantilla(titulo, desc, ruta, cuerpo, head)


def pagina_edicion(k, nombre, cartas, rutas):
    ruta = f"edicion/{k}/"
    filas = [r for fs in cartas.values() for r in fs]
    unidades = sum(r["cantidad"] for r in filas)
    precios = [r["precio"] for r in filas if r["precio"] > 0]
    foil = sum(any(acabado(r) != "Normal" for r in fs) for fs in cartas.values())
    rango = ""
    if precios:
        a, b = min(precios), max(precios)
        rango = f"desde {clp(a)} hasta {clp(b)}" if a != b else f"a {clp(a)}"
    resumen = (f"{len(cartas)} cartas distintas de {nombre} en stock ({unidades} unidades)" +
               (f", {rango}" if rango else "") + (f"; {foil} en versión foil" if foil else "") + ".")
    items = "".join(f'<li><a href="/carta/{s}/">{e(rutas[s])}</a>{precio_lista(mas_barata(cartas[s]))}</li>'
                    for s in sorted(cartas))
    cuerpo = (f'<nav class="s-migas"><a href="/">Inicio</a> › <a href="/ediciones/">Ediciones</a> › {e(nombre)}</nav>'
              f'<h1>Cartas de {e(nombre)} en Chile</h1><p>{e(resumen)} Los precios son los de esta edición. '
              f'Envíos a todo Chile o retiro en Santiago.</p><ul class="s-lista">{items}</ul>'
              f'<p><a href="/ediciones/">Ver las otras ediciones</a></p>')
    head = migas(("Inicio", ""), ("Ediciones", "ediciones/"), (nombre, ruta))
    return ruta, plantilla(f"Cartas de {nombre} en Chile | {TIENDA}", f"{resumen} Envíos a todo Chile.", ruta, cuerpo, head)


def pagina_ediciones(eds):
    items = "".join(f'<li><a href="/edicion/{k}/">{e(n)}</a> ({len(c)} cartas)</li>'
                    for k, (n, c) in sorted(eds.items()))
    cuerpo = (f'<nav class="s-migas"><a href="/">Inicio</a> › Ediciones</nav><h1>Cartas de Magic por edición</h1>'
              f'<p>{len(eds)} ediciones con {MIN_EDICION} o más cartas en stock. Las demás están en '
              f'<a href="/cartas/">la lista completa</a>.</p><ul class="s-lista">{items}</ul>')
    desc = f"Cartas sueltas de Magic: The Gathering en Chile ordenadas por edición: {len(eds)} ediciones con stock."
    head = migas(("Inicio", ""), ("Ediciones", "ediciones/"))
    return "ediciones/", plantilla(f"Cartas de Magic por edición | {TIENDA}", desc, "ediciones/", cuerpo, head)


def pagina_indice(nombres, desde_de, formatos):
    letras = {}
    for n in sorted(nombres, key=lambda s: slug(s)):
        k = slug(n)[0].upper()
        letras.setdefault(k if k.isalpha() else "#", []).append(n)
    nav = " ".join(f'<a href="#l-{e(k)}">{e(k)}</a>' for k in letras)
    secciones = "".join(
        f'<section id="l-{e(k)}"><h2>{e(k)}</h2><ul class="s-cols">' +
        "".join(f'<li><a href="/carta/{slug(n)}/">{e(n)}</a></li>' for n in ns) + "</ul></section>"
        for k, ns in letras.items())
    fmts = " · ".join(f'<a href="/formato/{e(f["id"])}/">{e(f["nombre"])}</a>' for f in formatos)
    cuerpo = (f'<nav class="s-migas"><a href="/">Inicio</a> › Cartas</nav><h1>Todas las cartas de Magic en stock</h1>'
              f'<p>{len(nombres)} cartas distintas en stock. Por formato: {fmts}</p><p><a href="/ediciones/">Ver por edición</a></p><p class="s-letras">{nav}</p>{secciones}')
    desc = f"Lista de las {len(nombres)} cartas sueltas de Magic: The Gathering que tenemos en stock en Chile, de la A a la Z."
    return "cartas/", plantilla(f"Todas las cartas de Magic en stock | {TIENDA}", desc, "cartas/", cuerpo)


def escribir(ruta, contenido):
    os.makedirs(ruta, exist_ok=True)
    p = os.path.join(ruta, "index.html")
    try:
        if open(p, encoding="utf-8").read() == contenido:
            return
    except OSError:
        pass
    with open(p, "w", encoding="utf-8") as f:
        f.write(contenido)


def limpiar(carpeta, vigentes):
    """Borra las páginas de cartas que ya no tienen stock.
    shortcut: la URL de una carta agotada da 404 hasta que vuelva; si importa, dejarla con "Agotada" y noindex."""
    if not os.path.isdir(carpeta):
        return
    for d in os.listdir(carpeta):
        if d not in vigentes:
            shutil.rmtree(os.path.join(carpeta, d))


def main():
    ajustes = leer_ajustes()
    grupos = cartas_en_stock(ajustes)
    try:
        textos = json.load(open("textos.json", encoding="utf-8"))
    except (OSError, ValueError):
        textos = {}
    formatos = json.load(open("formatos.json", encoding="utf-8")).get("formatos") or []
    try:  # Commander sale de edhrec.json, igual que en la página
        edh = json.load(open("edhrec.json", encoding="utf-8"))
        if edh.get("mazos"):
            i = next((i for i, f in enumerate(formatos) if f["id"] == "cedh"), len(formatos))
            formatos.insert(i, {"id": "commander", "nombre": "Commander", "fuente": "EDHREC",
                                "periodo": "top 100 comandantes del último año", "mazos": edh["mazos"]})
    except (OSError, ValueError):
        pass

    formatos_de = {}
    for fm in formatos:
        for c in {c for m in fm.get("mazos") or [] for c in m.get("cartas") or []}:
            formatos_de.setdefault(clave(c), []).append((fm["id"], fm["nombre"]))
    desde_de = {}
    for n, fs in grupos.items():
        ps = [r["precio"] for r in fs if r["precio"] > 0]
        desde_de[clave(n)] = (n, min(ps) if ps else 0)

    # Dos cartas con el mismo slug (raro): gana la primera, la otra sigue en la tienda.
    rutas = {}
    for n in sorted(grupos):
        rutas.setdefault(slug(n), n)
    eds = agrupar_ediciones(rutas, grupos)
    casas = {}  # {edición (o None): cartas que muestran "Más cartas" de ella}
    for s in sorted(rutas):
        casas.setdefault(edicion_casa(grupos[rutas[s]], eds), []).append(s)
    urls = [""]
    for s, n in rutas.items():
        ruta, doc = pagina_carta(n, grupos[n], textos, formatos_de, eds, casas, rutas, grupos)
        escribir(ruta, doc)
        urls.append(ruta)
    limpiar("carta", set(rutas))
    for k, (n, cartas) in sorted(eds.items()):
        ruta, doc = pagina_edicion(k, n, cartas, rutas)
        escribir(ruta, doc)
        urls.append(ruta)
    limpiar("edicion", set(eds))
    ruta, doc = pagina_ediciones(eds)
    escribir(ruta, doc)
    urls.append(ruta)
    for fm in formatos:
        ruta, doc = pagina_formato(fm, desde_de)
        escribir(ruta, doc)
        urls.append(ruta)
    limpiar("formato", {fm["id"] for fm in formatos})
    ruta, doc = pagina_indice(list(rutas.values()), desde_de, formatos)
    escribir(ruta, doc)
    urls += [ruta, "links.html"]

    with open("sitemap.xml", "w", encoding="utf-8") as f:
        f.write('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n')
        f.writelines(f"  <url><loc>{e(SITIO + u)}</loc></url>\n" for u in urls)
        f.write("</urlset>\n")
    print(f"Páginas SEO: {len(rutas)} cartas, {len(eds)} ediciones, {len(formatos)} formatos.")


if __name__ == "__main__":
    main()
