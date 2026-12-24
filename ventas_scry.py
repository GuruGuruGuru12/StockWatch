#!/usr/bin/env python3
"""Copia las ventas pagadas de Scry a Supabase (tabla ventas_scry) para las pestañas Pedidos y Métricas del panel,
y las compras propias completadas en Scry (tabla compras_scry).

Lo corre la Action ventas-scry.yml después de cada sincronización de stock. Primero guarda total y fecha de todas las
ventas; después completa las cartas de cada una, POR_CORRIDA a la vez (Scry permite 30 consultas por minuto).
Una venta que Scry deja de listar (pago revertido) se borra. No guarda datos del comprador: la API no los entrega.
De los chats guarda solo cuántos mensajes hay sin leer, y solo si la tienda activó su lectura en Scry.

El repositorio y sus registros son públicos: aquí no se imprime cuántas ventas hay ni cuánto suman.
Necesita SUPABASE_SERVICE_KEY, MPS_API_KEY y MPS_API_SECRET, y haber corrido supabase/17-ventas-scry.sql y 18-pedidos-scry.sql.
"""
import os
import sys
import time

from avisar_deseadas import Supa, leer_config
from sync_scry import API_PAUSA_SEG, api_get

POR_CORRIDA = 100


def listar(tienda):
    """Todas las ventas pagadas, sin sus cartas: {id: venta}."""
    ventas, params = {}, {"limit": 200, "include": "shipment", **tienda}
    while True:
        pagina = api_get("/api/v1/orders", params)
        ventas.update({v["id"]: v for v in pagina["data"]})
        if not pagina["meta"]["has_more"]:
            return ventas
        params["after_id"] = pagina["meta"]["next_after_id"]
        time.sleep(API_PAUSA_SEG)


def sincronizar(sb, tienda):
    ventas = listar(tienda)
    guardadas = {g["id"]: g for g in sb.todas("ventas_scry?select=id,total,actualizada,referencia,estado,envio,sin_leer&order=id")}
    cambiaron, movidas = [], []
    for i, v in ventas.items():
        g = guardadas.get(i)
        fila = {"id": i, "total": v["total_clp"], "pedida": v["ordered_at"], "actualizada": v["updated_at"],
                "referencia": v["reference"], "estado": v["order_status"], "envio": v.get("shipment")}
        if not g or (g["total"], g["actualizada"]) != (fila["total"], fila["actualizada"]):
            cambiaron.append({**fila, "items": None})  # items vacío = faltan sus cartas: se vuelven a leer
        elif any(g[k] != fila[k] for k in ("referencia", "estado", "envio")):
            movidas.append(fila)  # el envío avanza sin cambiar la fecha del pedido: sus cartas siguen iguales
    for filas in (cambiaron, movidas):
        for n in range(0, len(filas), 500):
            sb.pedir("ventas_scry", "POST", filas[n:n + 500], {"Prefer": "resolution=merge-duplicates,return=minimal"})
    bajas = [str(i) for i in guardadas if i not in ventas] if ventas else []  # lista vacía: más vale no borrar nada
    for n in range(0, len(bajas), 200):
        sb.pedir(f"ventas_scry?id=in.({','.join(bajas[n:n + 200])})", "DELETE", extra={"Prefer": "return=minimal"})

    faltan = sb.pedir(f"ventas_scry?select=id&items=is.null&order=id.desc&limit={POR_CORRIDA}")
    for f in faltan:
        time.sleep(API_PAUSA_SEG)
        items = api_get(f"/api/v1/orders/{f['id']}", tienda)["data"]["items"]
        sb.pedir(f"ventas_scry?id=eq.{f['id']}", "PATCH", {"items": items}, {"Prefer": "return=minimal"})
    sin_leer(sb, tienda, {i: guardadas.get(i, {}).get("sin_leer", 0) for i in ventas})
    compras(sb)
    return len(faltan) == POR_CORRIDA


def paginas(ruta, params, cursor):
    """Listas de a 20 (chats y compras). None si la credencial no tiene ese permiso; la copia de ventas sigue igual."""
    filas = []
    while True:
        time.sleep(API_PAUSA_SEG)
        try:
            pagina = api_get(ruta, {"limit": 20, **params})
        except SystemExit:
            return None
        filas += pagina["data"]
        if not pagina["meta"]["has_more"]:
            return filas
        params = {**params, **cursor(filas)}


def sin_leer(sb, tienda, antes):
    """antes = {id de venta: mensajes sin leer guardados}."""
    chats = paginas("/api/v1/conversations", {"channel": "chat", "unread_only": 1, **tienda}, lambda f: {"before_id": f[-1]["id"]})
    if chats is None:
        return
    ahora = {c["order_id"]: c["unread_count"] for c in chats}
    for i, n in antes.items():
        if ahora.get(i, 0) != n:
            sb.pedir(f"ventas_scry?id=eq.{i}", "PATCH", {"sin_leer": ahora.get(i, 0)}, {"Prefer": "return=minimal"})


def compras(sb):
    filas = paginas("/api/v1/purchases", {}, lambda f: {"offset": len(f)})
    if filas:
        sb.pedir("compras_scry", "POST", [{"id": c["id"], "referencia": c["reference"], "total": c["total_clp"], "pedida": c["ordered_at"][:10]}
                                          for c in filas], {"Prefer": "resolution=merge-duplicates,return=minimal"})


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
