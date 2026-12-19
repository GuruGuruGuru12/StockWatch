"""Cartas que se juegan en los 100 comandantes más populares de EDHREC → edhrec.json.

sync_scry.py lo usa para el precio mínimo (ver PRECIO_MINIMO) y la tienda para la sección Commander
(un mazo por comandante, con sus cartas). Lo corre la Action edhrec.yml una vez
por semana: la nube de Claude no llega a EDHREC. Regla (Guru, dic 2026): el comandante y toda carta que
esté en al menos 20% de sus mazos, sin tierras básicas.
"""
import datetime
import json
import os
import sys
import time
import urllib.request

BASE = "https://json.edhrec.com/pages/"
TOP = 100
MIN_INCLUSION = 0.20
BASICAS = {"Plains", "Island", "Swamp", "Mountain", "Forest", "Wastes", "Snow-Covered Plains", "Snow-Covered Island",
           "Snow-Covered Swamp", "Snow-Covered Mountain", "Snow-Covered Forest", "Snow-Covered Wastes"}


def bajar(ruta, intentos=3):
    for i in range(intentos):
        try:
            req = urllib.request.Request(BASE + ruta, headers={"User-Agent": "Mozilla/5.0 (tienda-stock)"})
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)
        except Exception as e:
            if i == intentos - 1:
                raise SystemExit(f"No se pudo leer {BASE + ruta}: {e}")
            time.sleep(5 * (i + 1))


def listas(d):
    """Las listas de cartas de una página de EDHREC (la primera página trae 'container', las siguientes no)."""
    return d.get("container", {}).get("json_dict", {}).get("cardlists") or [d]


def comandantes():
    out, ruta = [], "commanders/year.json"
    while ruta and len(out) < TOP:
        lista = listas(bajar(ruta))[0]
        out += [c for c in lista.get("cardviews", []) if c.get("url") and c["url"] not in {o["url"] for o in out}]
        ruta = lista.get("more")
        ruta = ruta and ruta.lstrip("/").removeprefix("pages/")
    return out[:TOP]


def main():
    salida = sys.argv[1] if len(sys.argv) > 1 else "edhrec.json"
    top = comandantes()
    if len(top) < TOP:
        raise SystemExit(f"EDHREC devolvió {len(top)} comandantes (se esperaban {TOP}): no se cambia {salida}.")
    cartas, mazos = set(), []
    for c in top:
        suyas = [c["name"]]  # la tienda muestra cada comandante como un mazo de la sección Commander
        for lista in listas(bajar(c["url"].lstrip("/") + ".json")):
            for v in lista.get("cardviews", []):
                n, p = v.get("num_decks") or 0, v.get("potential_decks") or 0
                if p and n / p >= MIN_INCLUSION and v["name"] not in BASICAS and v["name"] not in suyas:
                    suyas.append(v["name"])
        mazos.append({"nombre": c["name"], "mazos": c.get("num_decks"), "cartas": suyas})
        cartas.update(suyas)
        time.sleep(0.5)  # sin apurar a EDHREC
    cartas -= BASICAS
    if len(cartas) < 1000:  # cada comandante aporta decenas: menos que esto es una lectura rota
        raise SystemExit(f"Solo {len(cartas)} cartas: parece que EDHREC cambió su formato. No se cambia {salida}.")
    datos = {"actualizado": datetime.date.today().isoformat(), "fuente": "EDHREC (último año)",
             "regla": f"top {TOP} comandantes y cartas en ≥{MIN_INCLUSION:.0%} de sus mazos",
             "cartas": sorted(cartas), "mazos": mazos}
    with open(salida + ".tmp", "w", encoding="utf-8") as f:
        json.dump(datos, f, ensure_ascii=False, indent=0)
    os.replace(salida + ".tmp", salida)
    print(f"Listo: {len(cartas)} cartas de {len(top)} comandantes → {salida}")


if __name__ == "__main__":
    main()
