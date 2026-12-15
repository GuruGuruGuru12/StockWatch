"""Formato compacto de stock.json (versión 2), compartido por sync_scry.py y avisar_deseadas.py.

La página baja stock.json en cada visita, así que se guarda por columnas y los valores que se
repiten mucho (edición, tipo, condición, idioma, artista...) se guardan una sola vez en "dic"
y en las filas va solo su posición. La imagen se guarda como el id de Scryfall, sin la ruta.
Pesa ~35% menos comprimido. stock-json.js hace lo mismo en el navegador.

  {"v": 2, "n": <filas>, "cols": [...], "dic": {"col": [valores]}, "data": [[valores de la col 0], ...]}
"""
import json
import re

_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
_IMG = re.compile(r"front/[0-9a-f]/[0-9a-f]/(" + _UUID.pattern + r")\.jpg")


def codificar(cols, filas):
    """filas: lista de listas (una por carta, en el orden de cols)."""
    n = len(filas)
    data, dic = [], {}
    for j, c in enumerate(cols):
        col = [f[j] if j < len(f) else "" for f in filas]
        if c == "img":
            col = [(m.group(1) if (m := _IMG.fullmatch(v or "")) else v) for v in col]
        distintos = list(dict.fromkeys(col))
        if c not in ("sku", "img") and len(distintos) < n * 0.5:
            pos = {v: i for i, v in enumerate(distintos)}
            dic[c] = distintos
            col = [pos[v] for v in col]
        data.append(col)
    return {"v": 2, "n": n, "cols": list(cols), "dic": dic, "data": data}


def decodificar(js):
    """Devuelve (cols, filas) para la versión 2 y también para la antigua {"cols", "rows"}."""
    cols = js["cols"]
    if "rows" in js:
        return cols, js["rows"]
    columnas = []
    for c, col in zip(cols, js["data"]):
        if c in js.get("dic", {}):
            d = js["dic"][c]
            col = [d[i] for i in col]
        if c == "img":
            col = [f"front/{v[0]}/{v[1]}/{v}.jpg" if _UUID.fullmatch(v or "") else v for v in col]
        columnas.append(col)
    return cols, [list(f) for f in zip(*columnas)] if columnas else []


def leer(path):
    """Lista de dicts (una por carta) desde un stock.json, o [] si no existe."""
    try:
        with open(path, encoding="utf-8") as f:
            cols, filas = decodificar(json.load(f))
    except FileNotFoundError:
        return []
    return [dict(zip(cols, f)) for f in filas]
