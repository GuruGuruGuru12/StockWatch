#!/usr/bin/env python3
"""Copia las ventas pagadas de Scry a Supabase (tabla ventas_scry) para la pestaña Métricas del panel.

Lo corre la Action ventas-scry.yml después de cada sincronización de stock. Primero guarda total y fecha de todas las
ventas; después completa las cartas de cada una, POR_CORRIDA a la vez (Scry permite 30 consultas por minuto).
Una venta que Scry deja de listar (pago revertido) se borra. No guarda datos del comprador: la API no los entrega.

El repositorio y sus registros son públicos: aquí no se imprime cuántas ventas hay ni cuánto suman.
Necesita SUPABASE_SERVICE_KEY, MPS_API_KEY y MPS_API_SECRET, y haber corrido supabase/17-ventas-scry.sql.
"""
import os
import sys
import time

from avisar_deseadas import Supa, leer_config
from sync_scry import API_PAUSA_SEG, api_get

POR_CORRIDA = 100


def listar(tienda):
    """Todas las ventas pagadas, sin sus cartas: {id: venta}."""
    ventas, params = {}, {"limit": 200, **tienda}
    while True:
        pagina = api_get("/api/v1/orders", params)
        ventas.update({v["id"]: v for v in pagina["data"]})
        if not pagina["meta"]["has_more"]:
            return ventas
        params["after_id"] = pagina["meta"]["next_after_id"]
        time.sleep(API_PAUSA_SEG)


def sincronizar(sb, tienda):
    ventas = listar(tienda)
    guardadas = {g["id"]: g for g in sb.todas("ventas_scry?select=id,total,actualizada&order=id")}
    # items vacío = faltan sus cartas. Una venta que cambió se vuelve a leer entera.
    cambiaron = [{"id": i, "total": v["total_clp"], "pedida": v["ordered_at"], "actualizada": v["updated_at"], "items": None}
                 for i, v in ventas.items()
                 if i not in guardadas or (guardadas[i]["total"], guardadas[i]["actualizada"]) != (v["total_clp"], v["updated_at"])]
    for n in range(0, len(cambiaron), 500):
        sb.pedir("ventas_scry", "POST", cambiaron[n:n + 500], {"Prefer": "resolution=merge-duplicates,return=minimal"})
    bajas = [str(i) for i in guardadas if i not in ventas] if ventas else []  # lista vacía: más vale no borrar nada
    for n in range(0, len(bajas), 200):
        sb.pedir(f"ventas_scry?id=in.({','.join(bajas[n:n + 200])})", "DELETE", extra={"Prefer": "return=minimal"})

    faltan = sb.pedir(f"ventas_scry?select=id&items=is.null&order=id.desc&limit={POR_CORRIDA}")
    for f in faltan:
        time.sleep(API_PAUSA_SEG)
        items = api_get(f"/api/v1/orders/{f['id']}", tienda)["data"]["items"]
        sb.pedir(f"ventas_scry?id=eq.{f['id']}", "PATCH", {"items": items}, {"Prefer": "return=minimal"})
    return len(faltan) == POR_CORRIDA


def main():
    clave = os.environ.get("SUPABASE_SERVICE_KEY", "").strip()
    if not (clave and os.environ.get("MPS_API_KEY") and os.environ.get("MPS_API_SECRET")):
        print("Ventas de Scry: falta SUPABASE_SERVICE_KEY, MPS_API_KEY o MPS_API_SECRET. No se hace nada.")
        return
    tienda = {"store_id": os.environ["SCRY_STORE_ID"]} if os.environ.get("SCRY_STORE_ID") else {}
    quedan = sincronizar(Supa(leer_config(), clave), tienda)
    print("Ventas de Scry: " + ("falta el detalle de algunas, sigue en la próxima corrida." if quedan else "al día."))


if __name__ == "__main__":
    sys.exit(main())
