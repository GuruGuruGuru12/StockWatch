"""Pasa a formatos.json los arquetipos de vigilante-mtg (mazos de MTGO y Melee de los últimos 30 días).

Uso: python formatos_vigilante.py mtgwatch.sqlite
La base es el archivo del release "data" de vigilante-mtg:
  gh release download data -R GuruGuruGuru12/vigilante-mtg -p mtgwatch.sqlite
Reemplaza Standard, Pioneer, Modern, Legacy, Vintage y Pauper; Premodern, cEDH y Duel Commander
siguen con lo que ya había (MTGTop8), porque vigilante-mtg no los agrupa en arquetipos.
"""
import json
import sqlite3
import sys

BASICAS = {"Plains", "Island", "Swamp", "Mountain", "Forest", "Wastes", "Snow-Covered Plains",
           "Snow-Covered Island", "Snow-Covered Swamp", "Snow-Covered Mountain", "Snow-Covered Forest"}
FUENTE, PERIODO = "MTGO y Melee", "últimos 30 días"


def mazos(con):
    """{formato: [mazo]} de mayor a menor % del metagame; cartas (main) y sideboard de la más a la menos jugada."""
    out, dia = {}, None
    filas = con.execute("SELECT day, format, archetype, tier, share, decks, name, inclusion FROM archetypes "
                        "ORDER BY format, share DESC, archetype, inclusion DESC, name")
    for dia, fmt, arq, tier, share, decks, carta, _ in filas:
        lista = out.setdefault(fmt, [])
        if not lista or lista[-1]["nombre"] != arq:
            lista.append({"nombre": arq, "tier": tier, "meta": share, "mazos": decks, "cartas": []})
        if carta not in BASICAS:
            lista[-1]["cartas"].append(carta)
    # Sideboard aparte: la tienda solo lo usa para el precio mínimo; las páginas de mazos muestran el main.
    if con.execute("SELECT 1 FROM sqlite_master WHERE name='archetype_side'").fetchone():
        por_mazo = {(fmt, m["nombre"]): m for fmt, lista in out.items() for m in lista}
        for fmt, arq, carta in con.execute("SELECT format, archetype, name FROM archetype_side "
                                           "ORDER BY format, archetype, inclusion DESC, name"):
            m = por_mazo.get((fmt, arq))
            if m is not None and carta not in BASICAS:
                m.setdefault("sideboard", []).append(carta)
    return out, dia


def main(db, destino="formatos.json"):
    with sqlite3.connect(db) as con:
        nuevos, dia = mazos(con)
    if not nuevos:
        sys.exit("La base no tiene arquetipos (tabla archetypes vacía): no se cambia nada.")
    with open(destino, encoding="utf-8") as f:
        d = json.load(f)
    for fm in d["formatos"]:
        if fm["id"] in nuevos:
            fm.update(mazos=nuevos[fm["id"]], fuente=FUENTE, periodo=PERIODO, actualizado=dia)
        else:  # conserva de dónde salió lo que no se toca
            fm.setdefault("fuente", d.get("fuente"))
            fm.setdefault("periodo", d.get("periodo"))
            fm.setdefault("actualizado", d.get("actualizado"))
    d["actualizado"] = dia
    js = lambda o: json.dumps(o, ensure_ascii=False)
    fmts = [js({k: v for k, v in fm.items() if k != "mazos"})[:-1] + ', "mazos": [\n  '
            + ",\n  ".join(map(js, fm["mazos"])) + "]}" for fm in d["formatos"]]
    with open(destino, "w", encoding="utf-8") as f:  # un mazo por línea, como el archivo original
        f.write(js({k: v for k, v in d.items() if k != "formatos"})[:-1] + ', "formatos": [\n'
                + ",\n".join(fmts) + "]}\n")
    print(", ".join(f"{k} {len(v)} mazos" for k, v in sorted(nuevos.items())))


if __name__ == "__main__":
    main(*sys.argv[1:])
