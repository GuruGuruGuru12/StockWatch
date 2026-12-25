"""Prueba de las páginas por edición y los enlaces entre cartas de paginas_seo.py:  python3 prueba_paginas_seo.py"""
import json
import os
import re
import tempfile

import paginas_seo as p

# Anillo: da la vuelta, nunca se incluye a sí misma y con pocas cartas no repite.
anillo = list("abcdefghij")
assert p.vecinas(anillo, "a") == list("bcdefghi")
assert p.vecinas(anillo, "h") == list("ijabcdef")
assert p.vecinas(list("abc"), "c") == ["a", "b"]
assert p.vecinas(["a"], "a") == []
# Casa chica: primero las de la casa, se completa con la edición, sin repetir.
assert p.mas_cartas("a", ["a", "c"], list("abcd"), 3) == ["c", "b", "d"]
assert p.mas_cartas("a", ["a"], ["a"]) == []

# Sitio completo con un stock de mentira: "The List" (PLST, 5 cartas) tiene página, "Chica" (4) no.
filas = [[f"g{i}", f"Carta {i}", "1000", "2", "PLST", ""] for i in range(5)]
filas += [[f"c{i}", f"Otra {i}", "500", "1", "abc", "Chica"] for i in range(3)]
filas += [["x", "Carta 0", "300", "1", "abc", "Chica"]]  # su versión barata es de una edición sin página
with tempfile.TemporaryDirectory() as tmp:
    os.chdir(tmp)
    json.dump({"cols": ["sku", "nombre", "precio", "cantidad", "edicion", "edicion_nombre"], "rows": filas},
              open("stock.json", "w"))
    json.dump({"formatos": []}, open("formatos.json", "w"))
    p.leer_ajustes = lambda: {}
    os.makedirs("edicion/vieja")
    p.main()
    assert os.listdir("edicion") == ["the-list"], os.listdir("edicion")  # umbral de 5, y las páginas viejas se borran

    enlaces, docs = 0, {}
    for base, _, archivos in os.walk("."):
        for a in archivos:
            if a.endswith(".html"):
                docs[os.path.join(base, a)] = doc = open(os.path.join(base, a), encoding="utf-8").read()
                for ruta in re.findall(r'href="/((?:carta|edicion)/[^"]+|ediciones/)"', doc):
                    enlaces += 1
                    assert os.path.isfile(os.path.join(ruta, "index.html")), (a, base, ruta)
    assert enlaces > 30
    # Carta 0 usa la edición que sí tiene página; las de "Chica" caen en "Más cartas" sin edición.
    assert 'Más cartas de <a href="/edicion/the-list/">The List</a>' in docs["./carta/carta-0/index.html"]
    otra = docs["./carta/otra-0/index.html"]
    assert "<h2>Más cartas</h2>" in otra and 'href="/carta/otra-0/"' not in otra.split("<h2>Más cartas</h2>")[1]
    assert "https://highmarket.cl/edicion/the-list/" in open("sitemap.xml", encoding="utf-8").read()
    os.chdir("/")
print("ok")
