"""Prueba de "reflejar / mantener" de sync_scry.py:  python3 prueba_mantener.py"""
from sync_scry import mantener

ANTES = [{"sku": "a", "precio": "1000", "cantidad": "3"}, {"sku": "agotada", "precio": "500", "cantidad": "0"},
         {"sku": "sinprecio", "precio": "", "cantidad": "1"}]


def correr(**modo):
    filas = [{"sku": "a", "precio": "2000", "cantidad": "5"}, {"sku": "agotada", "precio": "700", "cantidad": "4"},
             {"sku": "sinprecio", "precio": "300", "cantidad": "0"}, {"sku": "nueva", "precio": "900", "cantidad": "2"}]
    mantener(filas, ANTES, modo)
    return [(f["precio"], f["cantidad"]) for f in filas]


assert correr() == [("2000", "5"), ("700", "4"), ("300", "0"), ("900", "2")]
assert correr(precios="reflejar", cantidades="reflejar") == correr()
assert correr(precios="mantener") == [("1000", "5"), ("500", "4"), ("300", "0"), ("900", "2")]
assert correr(cantidades="mantener") == [("2000", "3"), ("700", "4"), ("300", "0"), ("900", "2")]
assert correr(precios="mantener", cantidades="mantener") == [("1000", "3"), ("500", "4"), ("300", "0"), ("900", "2")]

# El panel necesita el stock real de Scry cuando la web mantiene otro.
f = {"sku": "a", "precio": "2000", "cantidad": "5"}
mantener([f], ANTES, {"precios": "mantener", "cantidades": "mantener"})
assert (f["precio_scry"], f["cantidad_scry"]) == ("2000", "5")
mantener([f], ANTES, {})
assert (f["precio_scry"], f["cantidad_scry"]) == ("", "")
print("ok")
