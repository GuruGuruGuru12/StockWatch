"""Prueba de ventas_scry.py con Scry y Supabase simulados:  python3 prueba_ventas_scry.py"""
import ventas_scry as v

v.time.sleep = lambda s: None
v.POR_CORRIDA = 2
TABLA, COMPRAS, PEDIDOS = {}, {}, {}
SIN_COMPRAS = False


class Sb:
    def todas(self, ruta):
        return [dict(r) for r in TABLA.values()]

    def pedir(self, ruta, metodo="GET", cuerpo=None, extra=None):
        if metodo == "POST":
            tabla = COMPRAS if ruta == "compras_scry" else TABLA
            for r in cuerpo:  # como Supabase: lo que no viene en la fila queda igual
                tabla[r["id"]] = {**tabla.get(r["id"], {}), **r}
        elif metodo == "PATCH":
            TABLA[int(ruta.split("eq.")[1])].update(cuerpo)
        elif metodo == "DELETE":
            for i in ruta.split("(")[1][:-1].split(","):
                del TABLA[int(i)]
        else:
            return sorted((r for r in TABLA.values() if r["items"] is None), key=lambda r: -r["id"])[:v.POR_CORRIDA]


def api(ruta, params):
    if ruta.endswith("/purchases"):  # páginas de a 1
        if SIN_COMPRAS:
            raise SystemExit("sin permiso")
        n = params.get("offset", 0)
        return {"data": [{"id": n + 1, "reference": f"MPS-{n}", "total_clp": 5, "ordered_at": "2026-12-01 23:30:00"}], "meta": {"has_more": n < 2}}
    if ruta.endswith("/orders"):  # páginas de a 2
        ids = [i for i in sorted(PEDIDOS) if i > params.get("after_id", 0)]
        return {"data": [PEDIDOS[i] for i in ids[:2]], "meta": {"has_more": len(ids) > 2, "next_after_id": (ids[:2] or [None])[-1]}}
    return {"data": {"items": [{"name": "Sol Ring", "quantity": PEDIDOS[int(ruta.split("/")[-1])]["total_clp"]}]}}


v.api_get = api
pedido = lambda i, total, fecha="a": {"id": i, "total_clp": total, "ordered_at": "2026-12-01T00:00:00Z", "updated_at": fecha,
                                       "reference": f"MPS-{i}", "order_status": "Coordinando entrega", "shipment": None}
PEDIDOS.update({i: pedido(i, i * 10) for i in (1, 2, 3)})
assert v.sincronizar(Sb(), {}) is True and [TABLA[i]["items"] is None for i in (1, 2, 3)] == [True, False, False]  # totales al tiro
assert v.sincronizar(Sb(), {}) is False and TABLA[1]["items"]
assert sorted(COMPRAS) == [1, 2, 3] and COMPRAS[1]["pedida"] == "2026-12-01"
PEDIDOS[1] |= {"order_status": "Completado", "shipment": {"status": "delivered"}}  # avanza sin cambiar de fecha
antes = TABLA[1]["items"]
v.sincronizar(Sb(), {})
assert (TABLA[1]["estado"], TABLA[1]["envio"], TABLA[1]["items"]) == ("Completado", {"status": "delivered"}, antes)
SIN_COMPRAS = True              # sin permiso de compras: la copia de ventas sigue
PEDIDOS[1]["order_status"] = "Enviado"
v.sincronizar(Sb(), {})
assert TABLA[1]["estado"] == "Enviado"
PEDIDOS[2] = pedido(2, 99)      # ampliación pagada sin cambio de fecha
del PEDIDOS[3]                  # pago revertido
v.sincronizar(Sb(), {})
assert sorted(TABLA) == [1, 2] and TABLA[2]["items"][0]["quantity"] == 99
PEDIDOS.clear()
v.sincronizar(Sb(), {})
assert sorted(TABLA) == [1, 2]  # Scry no devolvió nada: no se borra
print("ok")
