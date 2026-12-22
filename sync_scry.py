#!/usr/bin/env python3
"""
Lee las publicaciones de TU tienda en marketplace.scry.cl y genera stock.csv
con el formato que usa el catálogo (app.js).

Uso:
  python sync_scry.py <tienda> [--salida stock.csv] [--extra stock-extra.csv]
  python sync_scry.py --html pagina.html            (prueba con un HTML guardado)

- <tienda> es el nombre en la URL: marketplace.scry.cl/<tienda>
- Lee las páginas una por una, con pausa entre ellas, y se identifica.
- Si algo falla (bloqueo, página rara, 0 cartas, caída brusca del total),
  NO toca el stock.csv anterior y termina con error.
- stock-extra.csv (opcional) se agrega al final: útil para cartas de otros
  TCG o cosas que no publicas en Scry.

Solo usa la biblioteca estándar de Python 3.9+.
"""
import argparse
import csv
import io
import json
import os
import re
import sys
import time
import unicodedata
import urllib.request
from html.parser import HTMLParser

import stock_json

BASE = "https://marketplace.scry.cl"
POR_PAGINA = 50            # Scry pagina de 50 en 50: /<tienda>/pagina/50, /pagina/100...
PAUSA_SEG = 1              # pausa entre páginas (una página a la vez), para no cargar el sitio
MAX_PAGINAS = 400          # tope de seguridad (= 20.000 publicaciones)
CAIDA_MAXIMA = 0.2         # si el total cae más de 20% vs. la lectura anterior, no se sobrescribe (--forzar si es real)
MAX_RAROS = 0.05           # si más de 5% de las cartas viene sin precio, sin stock o sin entenderse, no se publica
USER_AGENT = "catalogo-stock-sync/1.1 (lectura de la tienda propia cada 6 horas)"

COLUMNAS = ["juego", "nombre", "edicion", "numero", "idioma", "condicion",
            "foil", "precio", "cantidad", "imagen", "notas", "sku",
            # Datos de Scryfall, para que la página no tenga que pedirlos (ahorra memoria):
            "img", "tipo", "colores", "rareza", "edicion_nombre",
            # Para la búsqueda avanzada:
            "acabado", "cmc", "mana", "ci", "legal", "pt", "variante", "artista", "texto", "nombre_en",
            # Lo que dice Scry, solo cuando la web mantiene otra cosa (ver mantener):
            "precio_scry", "cantidad_scry"]
CAMPOS_SCRYFALL = ["img", "tipo", "colores", "rareza", "edicion_nombre", "cmc", "mana", "ci",
                   "legal", "pt", "variante", "artista", "texto", "nombre_en"]

# Formatos de la búsqueda avanzada: letra que se guarda en la columna "legal"
FORMATOS = {"standard": "s", "pioneer": "p", "modern": "m", "legacy": "l", "vintage": "v",
            "commander": "c", "pauper": "u", "premodern": "r", "oathbreaker": "o", "brawl": "b",
            "historic": "h", "timeless": "t", "penny": "n", "duel": "d", "paupercommander": "x",
            "oldschool": "z", "predh": "e"}

# Foils especiales según los "promo_types" de Scryfall
FOILS = {"surgefoil": "Surge Foil", "galaxyfoil": "Galaxy Foil", "textured": "Textured Foil",
         "halofoil": "Halo Foil", "confettifoil": "Confetti Foil", "oilslick": "Oil Slick Foil",
         "rainbowfoil": "Rainbow Foil", "stepandcompleat": "Step-and-Compleat Foil",
         "doublerainbow": "Double Rainbow Foil", "gilded": "Gilded Foil", "fracturefoil": "Fracture Foil",
         "ripplefoil": "Ripple Foil", "raisedfoil": "Raised Foil", "neonink": "Neon Ink Foil",
         "silverfoil": "Silver Foil", "dragonscalefoil": "Dragonscale Foil", "singularityfoil": "Singularity Foil",
         "cosmicfoil": "Cosmic Foil", "manafoil": "Mana Foil", "firstplacefoil": "First Place Foil",
         "chocobotrackfoil": "Chocobo Track Foil", "invisibleink": "Invisible Ink Foil",
         "headliner": "Headliner Foil", "draculaseries": "Dracula Foil", "sunmoonfoil": "Sun & Moon Foil"}

SCRYFALL = "https://api.scryfall.com/cards/collection"
IMG_PREFIJO = "https://cards.scryfall.io/normal/"  # se guarda solo lo que sigue, ej: front/e/8/<id>.jpg?123

# Scry usa NM/EX/VG/G; el catálogo usa NM/LP/MP/HP/DMG.
CONDICION = {"nm": "NM", "ex": "LP", "vg": "MP", "g": "HP", "p": "DMG"}

# slug: <nombre>-<edicion>-<numero>-<idioma>-<condicion>[-f]
# (The List usa números como "KTK-1" o "2XM-52"; algunas traen el acabado: ...-es-nonfoil-nm)
SLUG_RE = re.compile(
    r"^(?P<nombre>.+)-(?P<set>[a-z0-9]{2,6})-(?P<num>(?:[A-Z0-9]*[A-Z][A-Z0-9]*-)?[A-Za-z0-9★]+)-"
    r"(?P<lang>[a-z]{2,3})(?:-(?P<acabado>nonfoil|foil|etched|foil-etched))?"
    r"-(?P<cond>nm|ex|vg|g|p)(?P<foil>-f|-fe|-e)?$")


class TiendaParser(HTMLParser):
    """Extrae cada <div class="store-listing-card"> de una página de tienda."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.items = []
        self.cur = None
        self.depth = 0          # profundidad de <div> dentro de la tarjeta
        self.campo = None       # qué texto estamos leyendo
        self.paginas = set()

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        cls = a.get("class", "") or ""
        if tag == "a" and "/pagina/" in (a.get("href") or ""):
            m = re.search(r"/pagina/(\d+)", a["href"])
            if m:
                self.paginas.add(int(m.group(1)))
        if self.cur is None:
            if tag == "div" and "store-listing-card" in cls.split():
                self.cur = {"href": "", "titulo": "", "stock": "", "precio": "",
                            "idioma": "", "acabado": "", "img": ""}
                self.depth = 1
            return
        if tag == "div":
            self.depth += 1
        if tag == "a" and not self.cur["href"] and "publicacion=" in (a.get("href") or ""):
            self.cur["href"] = a["href"]
        if tag == "img" and not self.cur["img"] and "card-img-top" in cls:
            self.cur["img"] = a.get("src", "")
        if tag == "img" and "/flags/" in (a.get("src") or ""):
            self.cur["idioma"] = (a.get("alt") or "").strip()
        if tag == "p" and "store-listing-title" in cls:
            self.campo = "titulo"
        elif tag == "span" and "js-store-stock" in cls:
            self.campo = "stock"
        elif tag == "span" and "store-listing-price" in cls:
            self.campo = "precio"
        elif tag == "span" and "store-card-finish-pill" in cls:
            self.campo = "acabado"

    def handle_endtag(self, tag):
        if self.cur is None:
            return
        if tag in ("p", "span"):
            self.campo = None
        if tag == "div":
            self.depth -= 1
            if self.depth == 0:
                self.items.append(self.cur)
                self.cur = None

    def handle_data(self, data):
        if self.cur is not None and self.campo:
            self.cur[self.campo] += data


def a_fila(it):
    """Convierte una tarjeta de Scry en una fila del catálogo (o None si no se entiende)."""
    slug = it["href"].split("?")[0].split("#")[0].rstrip("/").split("/")[-1]
    m = SLUG_RE.match(slug)
    if not m:
        print(f"  aviso: no entendí la publicación {slug!r}, se omite", file=sys.stderr)
        return None
    pid = re.search(r"publicacion=(\d+)", it["href"])
    acabado = it["acabado"].strip().lower()
    slug_foil = m.group("foil") or (m.group("acabado") or "nonfoil") != "nonfoil"
    foil = "si" if (("foil" in acabado and "non" not in acabado) or slug_foil) else "no"
    notas = "Foil Etched" if "etched" in acabado else ""
    acab = "Etched Foil" if ("etched" in acabado or m.group("acabado") in ("etched", "foil-etched")) \
        else "Foil" if foil == "si" else "Normal"
    return {
        "juego": "MTG",
        "nombre": " ".join(it["titulo"].split()),
        "edicion": m.group("set"),
        "numero": m.group("num"),
        "idioma": (it["idioma"] or m.group("lang")).upper(),
        "condicion": CONDICION[m.group("cond")],
        "foil": foil,
        "precio": re.sub(r"\D", "", it["precio"]),
        "cantidad": re.sub(r"\D", "", it["stock"]) or "0",
        "imagen": "",   # el catálogo pone la imagen de Scryfall a partir de edición + número
        "notas": notas,
        "sku": f"SCRY-{pid.group(1)}" if pid else "",
        "acabado": acab,
    }


def parsear(html):
    p = TiendaParser()
    p.feed(html)
    filas = [f for f in (a_fila(i) for i in p.items) if f]
    return filas, p.paginas, len(p.items)


_conexiones = {}


def descargar(url, intentos=3):
    """GET con conexión reutilizada (keep-alive) y gzip: menos espera y menos datos."""
    import gzip
    import http.client
    import urllib.parse
    u = urllib.parse.urlsplit(url)
    ruta = u.path + (f"?{u.query}" if u.query else "")
    for n in range(intentos):
        con = _conexiones.get(u.netloc)
        if con is None:
            con = _conexiones[u.netloc] = http.client.HTTPSConnection(u.netloc, timeout=30)
        try:
            con.request("GET", ruta, headers={"User-Agent": USER_AGENT, "Accept-Language": "es-CL,es",
                                               "Accept-Encoding": "gzip", "Connection": "keep-alive"})
            r = con.getresponse()
            datos = r.read()
            if r.status >= 500 or r.status == 429:
                raise OSError(f"HTTP {r.status}")
            if r.status != 200:
                raise SystemExit(f"{url} respondió HTTP {r.status}: no se cambia nada.")
            if r.getheader("Content-Encoding") == "gzip":
                datos = gzip.decompress(datos)
            return datos.decode("utf-8", "replace")
        except (OSError, http.client.HTTPException) as e:
            con.close()
            _conexiones.pop(u.netloc, None)
            if n == intentos - 1:
                raise
            espera = 5 * (n + 1)
            print(f"  reintento en {espera}s ({e})", flush=True)
            time.sleep(espera)


def filas_anteriores(path):
    """Lo publicado en la lectura anterior: el CSV si está (al correrlo en tu computador) o, si no,
    stock.json + textos.json, que son los que guarda el repositorio."""
    try:
        with open(path, newline="", encoding="utf-8") as f:
            return list(csv.DictReader(f))
    except FileNotFoundError:
        pass
    carpeta = os.path.dirname(os.path.abspath(path))
    filas = stock_json.leer(os.path.join(carpeta, "stock.json"))
    try:
        with open(os.path.join(carpeta, "textos.json"), encoding="utf-8") as f:
            textos = json.load(f)
    except (FileNotFoundError, ValueError):
        textos = {}
    for r in filas:
        r["nombre_en"] = r.get("nombre_en") or (r.get("nombre", "") if r.get("img") else "")
        r["texto"] = textos.get(r.get("sku"), "")
    return filas


def cache_scryfall(anteriores):
    """Datos de Scryfall que ya estaban en la lectura anterior, por (edición, número)."""
    cache = {}
    for r in anteriores:
        if r.get("edicion") and r.get("numero") and r.get("nombre_en"):
            d = cache.setdefault((r["edicion"].lower(), r["numero"].lower()),
                                 {k: r.get(k, "") for k in CAMPOS_SCRYFALL})
            # foil especial de la impresión (ej: Surge Foil), que Scry publica como "Foil"
            if r.get("acabado") not in ("", "Normal", "Foil", "Etched Foil"):
                d["foil_especial"] = r["acabado"]
    return cache


def leer_tienda(tienda):
    """Devuelve (filas, tarjetas): las publicaciones entendidas y cuántas tarjetas traía la página."""
    filas, vistos, total = [], set(), 0
    offset = 0
    for n in range(MAX_PAGINAS):
        url = f"{BASE}/{tienda}" + (f"/pagina/{offset}" if offset else "")
        print(f"Leyendo {url}", flush=True)
        html = descargar(url)
        nuevas, paginas, tarjetas = parsear(html)
        total += tarjetas
        if n == 0 and tarjetas == 0:
            raise SystemExit("La primera página no trae publicaciones: ¿nombre de tienda "
                             "correcto, o Scry mostró un desafío anti-bots? No se cambia nada.")
        nuevas = [f for f in nuevas if f["sku"] not in vistos]
        if not nuevas:
            break
        vistos.update(f["sku"] for f in nuevas)
        filas.extend(nuevas)
        siguientes = [p for p in paginas if p > offset]
        if not siguientes:
            break
        offset = min(siguientes)
        time.sleep(PAUSA_SEG)
    return filas, total


API_PAUSA_SEG = 2.1         # la API permite 30 consultas por minuto por credencial


def api_get(ruta, params, intentos=4):
    """GET a la API privada de Scry con HTTP Basic (MPS_API_KEY / MPS_API_SECRET). Respeta Retry-After."""
    import base64
    import urllib.error
    import urllib.parse
    par = f"{os.environ['MPS_API_KEY']}:{os.environ['MPS_API_SECRET']}".encode()
    req = urllib.request.Request(f"{BASE}{ruta}?{urllib.parse.urlencode(params)}", headers={
        "Authorization": "Basic " + base64.b64encode(par).decode(), "User-Agent": USER_AGENT,
        "Accept": "application/json"})
    for n in range(intentos):
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                raise SystemExit(f"La API de Scry rechazó la credencial (HTTP {e.code}): revisa los secretos "
                                 "MPS_API_KEY y MPS_API_SECRET. No se cambia nada.")
            if e.code not in (429, 503) or n == intentos - 1:
                raise SystemExit(f"La API de Scry respondió HTTP {e.code} en {ruta}: no se cambia nada.")
            espera = int(e.headers.get("Retry-After") or 10 * (n + 1))
        except (OSError, ValueError) as e:
            if n == intentos - 1:
                raise SystemExit(f"No se pudo leer la API de Scry ({e}): no se cambia nada.")
            espera = 10 * (n + 1)
        print(f"  reintento en {espera}s", flush=True)
        time.sleep(espera)


def api_a_fila(it):
    """Convierte una carta de /api/v1/inventory en una fila del catálogo (o None si no se entiende)."""
    cond = CONDICION.get(str(it.get("condition", "")).lower())
    if not cond or not it.get("set_code") or not it.get("collector_number"):
        print(f"  aviso: no entendí la carta {it.get('id')} ({it.get('name')!r}), se omite", file=sys.stderr)
        return None
    acabado = str(it.get("finish", "")).lower()
    foil = "si" if ("foil" in acabado and "non" not in acabado) or "etched" in acabado else "no"
    idioma = str(it.get("language", "")).upper()
    return {
        "juego": "MTG",
        "nombre": " ".join(str(it["name"]).split()),
        "edicion": it["set_code"].lower(),
        "numero": it["collector_number"],
        "idioma": "ES" if idioma == "SP" else idioma,   # Scry usa "sp" como alias histórico de español
        "condicion": cond,
        "foil": foil,
        "precio": str(it.get("price_clp") or ""),
        "cantidad": str(it.get("stock_available") or 0),
        "imagen": "",
        "notas": "Foil Etched" if "etched" in acabado else "",
        "sku": f"SCRY-{it['id']}",
        "acabado": "Etched Foil" if "etched" in acabado else "Foil" if foil == "si" else "Normal",
    }


def leer_api():
    """Lee el catálogo completo por la API (inventory, paginado por ID). Devuelve (filas, tarjetas)
    igual que leer_tienda: solo las cartas disponibles, como las mostraba la página pública."""
    params = {"limit": 200}
    if os.environ.get("SCRY_STORE_ID"):
        params["store_id"] = os.environ["SCRY_STORE_ID"]
    filas, total = [], 0
    for _ in range(MAX_PAGINAS):
        pagina = api_get("/api/v1/inventory", params)
        datos = [it for it in pagina["data"] if (it.get("stock_available") or 0) > 0]
        total += len(datos)
        filas += [f for f in map(api_a_fila, datos) if f]
        print(f"API: {total} cartas disponibles hasta el id {params.get('after_id', 0)}", flush=True)
        if not pagina["meta"]["has_more"]:
            break
        params["after_id"] = pagina["meta"]["next_after_id"]
        time.sleep(API_PAUSA_SEG)
    if not total:
        raise SystemExit("La API de Scry no trae cartas disponibles: no se cambia nada.")
    return filas, total


def completar_scryfall(filas, cache=None, completo=False):
    """Agrega imagen, tipo, colores, rareza y nombre de la edición desde Scryfall.
    Si Scryfall falla, las filas quedan sin esos datos y la página los busca sola."""
    import json
    claves = {}
    for f in filas:
        if f.get("juego", "MTG") == "MTG" and f.get("edicion") and f.get("numero"):
            claves.setdefault((f["edicion"].lower(), f["numero"].lower()), None)
    cache = cache or {}
    reusadas = 0
    if not completo:
        for k in claves:
            if k in cache:
                claves[k] = cache[k]
                reusadas += 1
    ids = [k for k, v in claves.items() if v is None]
    print(f"Scryfall: {reusadas} impresiones reusadas del CSV anterior, {len(ids)} por consultar", flush=True)
    for i in range(0, len(ids), 75):
        lote = [{"set": s, "collector_number": n} for s, n in ids[i:i + 75]]
        req = urllib.request.Request(SCRYFALL, data=json.dumps({"identifiers": lote}).encode(),
                                     headers={"User-Agent": USER_AGENT, "Accept": "application/json",
                                              "Content-Type": "application/json"})
        datos = None
        for intento in range(4):
            try:
                with urllib.request.urlopen(req, timeout=60) as r:
                    datos = json.load(r)
                break
            except Exception as e:  # noqa: BLE001 - sin Scryfall se sigue con lo guardado
                espera = 10 * (intento + 1)
                print(f"  aviso: Scryfall falló ({e}); reintento en {espera}s", file=sys.stderr, flush=True)
                time.sleep(espera)
        if datos is None:
            print("  Scryfall no respondió: se usan los datos ya guardados", file=sys.stderr)
            break
        for c in datos.get("data", []):
            cara = c if c.get("image_uris") else (c.get("card_faces") or [{}])[0]
            url = (cara.get("image_uris") or {}).get("normal", "")
            colores = c.get("colors")
            if colores is None:
                colores = sorted({x for f in c.get("card_faces", []) for x in f.get("colors", [])})
            caras = c.get("card_faces") or [c]
            def unir(campo):
                return " // ".join(x.get(campo, "") for x in caras if x.get(campo))
            leg = c.get("legalities") or {}
            variantes = []
            if c.get("border_color") == "borderless":
                variantes.append("Borderless")
            efectos = c.get("frame_effects") or []
            if "showcase" in efectos:
                variantes.append("Showcase")
            if "extendedart" in efectos:
                variantes.append("Extended Art")
            if c.get("full_art"):
                variantes.append("Full Art")
            if c.get("frame") in ("1993", "1997"):
                variantes.append("Marco antiguo")
            if c.get("promo"):
                variantes.append("Promo")
            if "serialized" in (c.get("promo_types") or []):
                variantes.append("Serializada")
            especial = next((FOILS[t] for t in (c.get("promo_types") or []) if t in FOILS), "")
            pt = caras[0].get("power"), caras[0].get("toughness")
            claves[(c["set"].lower(), c["collector_number"].lower())] = {
                "foil_especial": especial,
                "nombre_en": c.get("name", ""),  # nombre en inglés (para cartas deseadas y búsquedas)
                "cmc": ("%g" % c["cmc"]) if c.get("cmc") is not None else "",
                "mana": c.get("mana_cost") or unir("mana_cost"),
                "ci": "".join(c.get("color_identity") or []) or "C",
                "legal": "".join(l for f, l in FORMATOS.items() if leg.get(f) in ("legal", "restricted")),
                "pt": f"{pt[0]}/{pt[1]}" if pt[0] is not None else "",
                "variante": ",".join(variantes),
                "artista": c.get("artist") or unir("artist"),
                "texto": (c.get("oracle_text") or unir("oracle_text")).replace("\n", " "),
                "img": url[len(IMG_PREFIJO):] if url.startswith(IMG_PREFIJO) else "",
                "tipo": c.get("type_line") or cara.get("type_line", ""),
                "colores": "".join(colores) or "C",
                "rareza": c.get("rarity", ""),
                "edicion_nombre": c.get("set_name", ""),
            }
        time.sleep(0.6)  # /cards/collection admite ~2 consultas por segundo
    # Lo que Scryfall no devolvió (o si falló) se completa con lo del CSV anterior.
    for k, v in claves.items():
        if v is None and k in cache:
            claves[k] = cache[k]
    ok = 0
    for f in filas:
        info = claves.get((f.get("edicion", "").lower(), f.get("numero", "").lower()))
        if info:
            info = dict(info)
            especial = info.pop("foil_especial", "")
            if especial and f.get("acabado") == "Foil":
                f["acabado"] = especial   # ej: una publicación foil de una impresión Surge Foil
            f.update(info)
            ok += 1
    print(f"Scryfall completó {ok} de {len(filas)} filas")


def escribir_json(filas, carpeta):
    """Versión liviana para la página: stock.json (sin el texto de reglas) y textos.json aparte,
    que la página pide solo al buscar por texto o abrir una carta. JSON se lee mucho más rápido
    que CSV en el celular."""
    import json
    cols = [c for c in COLUMNAS if c != "texto"]
    def valor(f, c):
        v = f.get(c) or ""
        if c == "img":
            v = v.split("?")[0]          # Scryfall sirve la imagen igual sin el "?fecha"
        elif c == "nombre_en" and v == f.get("nombre"):
            v = ""                       # la página usa el nombre cuando está vacío
        return v
    datos = stock_json.codificar(cols, [[valor(f, c) for c in cols] for f in filas])
    textos = {f["sku"]: f["texto"] for f in filas if f.get("texto") and f.get("sku")}
    for nombre, obj in (("stock.json", datos), ("textos.json", textos)):
        ruta = os.path.join(carpeta, nombre)
        with open(ruta + ".tmp", "w", encoding="utf-8") as fh:
            json.dump(obj, fh, ensure_ascii=False, separators=(",", ":"))
        os.replace(ruta + ".tmp", ruta)


def revisar(filas, tarjetas):
    """Frena la publicación si la lectura se ve rara (por ejemplo, si Scry cambió su página y
    el precio o el stock dejaron de leerse). Devuelve la lista de problemas."""
    n = len(filas)
    problemas = []
    sin_precio = sum(1 for f in filas if not f.get("precio") or f["precio"] == "0")
    sin_stock = sum(1 for f in filas if not f.get("cantidad") or f["cantidad"] == "0")
    no_entendidas = max(0, tarjetas - n)
    for cuantas, que in ((sin_precio, "sin precio"), (sin_stock, "sin stock"), (no_entendidas, "que no se entendieron")):
        if tarjetas and cuantas > tarjetas * MAX_RAROS:
            problemas.append(f"{cuantas} de {tarjetas} publicaciones {que}")
    return problemas


def resumen(anteriores, filas):
    """Qué cambió desde la lectura anterior, para el mensaje del commit y el aviso por correo."""
    antes = {r.get("sku"): r for r in anteriores if r.get("sku", "").startswith("SCRY-")}
    ahora = {r["sku"]: r for r in filas if r.get("sku")}
    entran = [k for k in ahora if k not in antes]
    salen = [k for k in antes if k not in ahora]
    precio = [k for k in ahora if k in antes and str(antes[k].get("precio")) != str(ahora[k].get("precio"))]
    cantidad = [k for k in ahora if k in antes and str(antes[k].get("cantidad")) != str(ahora[k].get("cantidad"))]
    linea = (f"{len(ahora)} publicaciones: {len(entran)} nuevas, {len(salen)} se fueron, "
             f"{len(precio)} cambiaron de precio, {len(cantidad)} cambiaron de cantidad")
    detalle = [linea, ""]
    for titulo, lista, fuente in (("Nuevas", entran, ahora), ("Se fueron", salen, antes)):
        if lista:
            detalle.append(f"{titulo}:")
            detalle += [f"- {fuente[k].get('nombre')} ({str(fuente[k].get('edicion', '')).upper()}) "
                        f"${fuente[k].get('precio') or '?'}" for k in lista[:60]]
            if len(lista) > 60:
                detalle.append(f"- … y {len(lista) - 60} más")
            detalle.append("")
    if precio:
        detalle.append("Cambios de precio:")
        detalle += [f"- {ahora[k].get('nombre')} ({str(ahora[k].get('edicion', '')).upper()}): "
                    f"${antes[k].get('precio')} → ${ahora[k].get('precio')}" for k in precio[:60]]
    return "\n".join(detalle).strip() + "\n"


# Precio mínimo (Guru, dic 2026) para cartas que se juegan: en mazos Tier A/B (o 1/2) de formatos de 60 cartas
# (formatos.json: vigilante-mtg y MTGTop8) o en los 100 comandantes de EDHREC (edhrec.json). Un precio puesto a mano
# en el panel sigue mandando: la página y aviso-pedido lo aplican encima de stock.json.
PRECIO_MINIMO = 590
FORMATOS_60 = {"standard", "pioneer", "modern", "legacy", "vintage", "pauper", "premodern"}


def clave_nombre(n):
    """Igual que claveNombre en app.js: cara frontal, sin tildes ni mayúsculas."""
    s = unicodedata.normalize("NFD", str(n or "").split(" // ")[0])
    return "".join(c for c in s if not unicodedata.combining(c)).lower().strip()


def cartas_jugadas(carpeta):
    nombres = []
    try:
        with open(os.path.join(carpeta, "formatos.json"), encoding="utf-8") as f:
            # Tier C (mazos de nicho de vigilante-mtg) no sube precios (Guru, dic 2026)
            nombres += [c for fm in json.load(f)["formatos"] if fm["id"] in FORMATOS_60
                        for m in fm["mazos"] if m.get("tier") != "C" for c in m["cartas"]]
    except FileNotFoundError:
        pass
    try:
        with open(os.path.join(carpeta, "edhrec.json"), encoding="utf-8") as f:
            nombres += json.load(f)["cartas"]
    except FileNotFoundError:
        pass
    return {clave_nombre(n) for n in nombres}


def precio_minimo(filas, jugadas):
    """Sube a PRECIO_MINIMO las cartas jugadas que valen menos. Sin precio (0, a consultar) no se toca."""
    for f in filas:
        p = int(f.get("precio") or 0)
        if 0 < p < PRECIO_MINIMO and clave_nombre(f.get("nombre_en") or f.get("nombre")) in jugadas:
            f["precio"] = str(PRECIO_MINIMO)


def leer_modo(intentos=3):
    """Qué mantiene la web en vez de reflejar Scry (panel > Cartas): {"precios": "mantener", "cantidades": "mantener"}.
    Si no se puede leer no se publica: suponer "reflejar" borraría los precios y cantidades que se querían mantener."""
    from paginas_seo import leer_ajustes_supabase
    for n in range(intentos):
        try:
            return leer_ajustes_supabase().get("scry") or {}
        except Exception as e:  # noqa: BLE001 - cualquier falla termina igual: no publicar
            if n == intentos - 1:
                raise SystemExit(f"No se pudieron leer los ajustes del panel ({e}): no se cambia nada.")
            time.sleep(10 * (n + 1))


def mantener(filas, anteriores, modo):
    """Deja el precio o la cantidad que ya tenía la web, según el modo. Las cartas nuevas entran con lo de Scry."""
    antes = {r["sku"]: r for r in anteriores if r.get("sku")}
    for f in filas:
        a = antes.get(f["sku"], {})
        precio, cantidad = int(a.get("precio") or 0), int(a.get("cantidad") or 0)
        de_scry = f["precio"], f["cantidad"]
        if modo.get("precios") == "mantener" and precio:
            f["precio"] = str(precio)
        # La cantidad no sube, pero sí baja: si no, lo vendido volvería a aparecer. Una agotada que vuelve entra con lo de Scry.
        if modo.get("cantidades") == "mantener" and cantidad:
            f["cantidad"] = str(min(cantidad, int(f["cantidad"])))
        # El panel los usa: el CSV para Scry debe restar del stock de Scry, no del que mantiene la web.
        f["precio_scry"] = de_scry[0] if f["precio"] != de_scry[0] else ""
        f["cantidad_scry"] = de_scry[1] if f["cantidad"] != de_scry[1] else ""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("tienda", nargs="?", default=os.environ.get("SCRY_TIENDA"))
    ap.add_argument("--salida", default="stock.csv")
    ap.add_argument("--extra", default="stock-extra.csv")
    ap.add_argument("--html", help="probar con un HTML guardado en vez de descargar")
    ap.add_argument("--solo-json", action="store_true", help="solo regenerar stock.json y textos.json desde el CSV")
    ap.add_argument("--forzar", action="store_true", help="escribir aunque el total caiga mucho")
    ap.add_argument("--resumen", help="guardar aquí el resumen de cambios (para el mensaje del commit)")
    ap.add_argument("--scryfall-completo", action="store_true",
                    help="volver a consultar todas las impresiones en Scryfall (si no, reusa el CSV anterior)")
    args = ap.parse_args()

    if args.solo_json:
        with open(args.salida, newline="", encoding="utf-8") as f:
            escribir_json(list(csv.DictReader(f)), os.path.dirname(os.path.abspath(args.salida)))
        return

    if args.html:
        with open(args.html, encoding="utf-8") as f:
            filas, _, tarjetas = parsear(f.read())
    elif os.environ.get("MPS_API_KEY") and os.environ.get("MPS_API_SECRET"):
        filas, tarjetas = leer_api()
    elif args.tienda:
        filas, tarjetas = leer_tienda(args.tienda.strip().strip("/").split("/")[-1])
    else:
        ap.error("indica la tienda (o define SCRY_TIENDA)")

    if not filas:
        raise SystemExit("0 cartas leídas: no se cambia stock.csv.")

    anteriores = filas_anteriores(args.salida)
    # Solo las que tenían stock: las que se fueron de Scry quedan guardadas con 0.
    anterior = sum(1 for r in anteriores if r.get("sku", "").startswith("SCRY-") and str(r.get("cantidad", "")) not in ("", "0"))
    if anterior and len(filas) < anterior * (1 - CAIDA_MAXIMA) and not args.forzar:
        raise SystemExit(f"Se leyeron {len(filas)} cartas y antes había {anterior}. "
                         "Parece una lectura incompleta: no se cambia el stock (usa --forzar si es real).")
    # Los SKU (SCRY-<id>) amarran reservas, pedidos y avisos: si casi ninguno coincide con la lectura
    # anterior, los ID cambiaron (por ejemplo, la API numera distinto que la página) y no se publica.
    previos = {r["sku"] for r in anteriores if r.get("sku", "").startswith("SCRY-")}
    if previos and len(previos & {f["sku"] for f in filas}) < 0.5 * len(filas) and not args.forzar:
        raise SystemExit("Menos de la mitad de los SKU leídos existía antes: los ID de Scry cambiaron. "
                         "No se cambia el stock (revisar antes de usar --forzar).")
    problemas = revisar(filas, tarjetas)
    if problemas and not args.forzar:
        raise SystemExit("La lectura se ve rara (" + "; ".join(problemas) + "). Puede que Scry haya cambiado "
                         "su página: no se cambia el stock (usa --forzar si está bien).")

    if not args.html:
        completar_scryfall(filas, cache_scryfall(anteriores), completo=args.scryfall_completo)
    # Lo que ya no está en Scry no se borra: queda con stock 0 (no se muestra ni se compra) y
    # recupera su stock si vuelve a Scry (pedido de Guru, 19 dic 2026).
    leidas = {f["sku"] for f in filas}
    agotadas = [dict(r, cantidad="0") for r in anteriores if r.get("sku", "").startswith("SCRY-") and r["sku"] not in leidas]
    filas += agotadas
    if not args.html:
        mantener(filas, anteriores, leer_modo())
    precio_minimo(filas, cartas_jugadas(os.path.dirname(os.path.abspath(__file__))))
    if args.resumen:
        with open(args.resumen, "w", encoding="utf-8") as f:
            f.write(resumen(anteriores, filas))

    extra = []
    if os.path.exists(args.extra):
        with open(args.extra, newline="", encoding="utf-8") as f:
            extra = list(csv.DictReader(f))

    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=COLUMNAS, extrasaction="ignore", lineterminator="\n")
    w.writeheader()
    w.writerows(filas)
    w.writerows(extra)
    tmp = args.salida + ".tmp"
    with open(tmp, "w", newline="", encoding="utf-8") as f:
        f.write(buf.getvalue())
    os.replace(tmp, args.salida)
    escribir_json(filas + extra, os.path.dirname(os.path.abspath(args.salida)))
    print(f"Listo: {len(filas)} publicaciones de Scry + {len(extra)} extra → {args.salida}")


if __name__ == "__main__":
    main()
