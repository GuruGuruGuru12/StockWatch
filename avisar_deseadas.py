#!/usr/bin/env python3
"""Avisa por correo a los clientes cuando llega una carta de su lista de deseados.

Lo corre la GitHub Action después de cada sincronización con Scry. Para cada carta deseada:
  - si hay stock y todavía no se avisó, la junta en un correo para ese cliente;
  - si ya no hay stock, borra la marca de aviso, para avisar de nuevo cuando vuelva a llegar.
Cada cliente recibe un solo correo por corrida, con todas sus cartas que llegaron.

Necesita estos secretos del repositorio (Settings > Secrets and variables > Actions):
  SUPABASE_SERVICE_KEY  clave secreta de Supabase (Settings > API Keys: "Secret key" sb_secret_..., o la
                        "service_role" de la pestaña Legacy). Es secreta: nunca en la página.
  SMTP_USUARIO          correo que envía (el mismo Gmail de los códigos de acceso).
  SMTP_CLAVE            contraseña de aplicación de ese Gmail.
Opcionales: SMTP_HOST (smtp.gmail.com), SMTP_PUERTO (465), MAX_CORREOS (40 por corrida).
Sin los secretos no hace nada. Con --prueba muestra qué enviaría, sin enviar ni marcar nada.
"""
import argparse
import html
import json
import os
import re
import smtplib
import stock_json
import ssl
import sys
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from email.message import EmailMessage
from email.utils import formataddr

TIENDA_URL = "https://highmarket.cl/"
NOMBRE_TIENDA = "High Market TCG"


def norm(s):
    s = unicodedata.normalize("NFD", str(s or ""))
    s = "".join(c for c in s if not unicodedata.combining(c))
    return re.sub(r"\s+", " ", s.lower().strip())


def leer_config():
    """URL de Supabase desde config.js (es pública)."""
    txt = open("config.js", encoding="utf-8").read()
    m = re.search(r'url:\s*"(https://[^"]+)"', txt)
    return m.group(1).rstrip("/") if m else ""


class Supa:
    def __init__(self, url, clave):
        self.url, self.clave = url, clave

    def pedir(self, ruta, metodo="GET", cuerpo=None, extra=None):
        h = {"apikey": self.clave, "Content-Type": "application/json"}
        # Las claves nuevas (sb_secret_...) van solo en "apikey"; la service_role antigua (un JWT) también en Authorization.
        if self.clave.startswith("eyJ"):
            h["Authorization"] = f"Bearer {self.clave}"
        h.update(extra or {})
        data = json.dumps(cuerpo).encode() if cuerpo is not None else None
        req = urllib.request.Request(f"{self.url}/rest/v1/{ruta}", data=data, method=metodo, headers=h)
        with urllib.request.urlopen(req, timeout=30) as r:
            txt = r.read().decode()
            return json.loads(txt) if txt else None

    def todas(self, ruta, paso=1000):
        out, desde = [], 0
        while True:
            parte = self.pedir(ruta, extra={"Range-Unit": "items", "Range": f"{desde}-{desde + paso - 1}"}) or []
            out += parte
            if len(parte) < paso:
                return out
            desde += paso


def stock_disponible(ajustes):
    """Mapa nombre normalizado -> filas con stock (sin ocultas, con precios del panel y cartas agregadas a mano)."""
    filas = stock_json.leer("stock.json")
    cambios = ajustes.get("cambios") or {}
    filas = [dict(r, **(cambios.get(r.get("sku")) or {})) for r in filas]
    filas += [dict(r) for r in (ajustes.get("extra") or [])]
    ocultas = set(ajustes.get("ocultas") or [])
    precios = ajustes.get("precios") or {}
    por_nombre = {}
    for r in filas:
        try:
            cant = int(str(r.get("cantidad") or "0").strip() or 0)
        except ValueError:
            cant = 0
        if cant <= 0 or r.get("sku") in ocultas:
            continue
        try:
            precio = int(precios.get(r.get("sku")) or str(r.get("precio") or "0").strip() or 0)
        except ValueError:
            precio = 0
        fila = {"nombre": r.get("nombre", ""), "edicion": str(r.get("edicion") or "").lower(), "cantidad": cant, "precio": precio}
        en = str(r.get("nombre_en") or "")
        for n in {norm(r.get("nombre")), norm(en), norm(en.split(" // ")[0])}:
            if n:
                por_nombre.setdefault(n, []).append(fila)
    return por_nombre


def clp(n):
    return "$" + f"{n:,}".replace(",", ".")


def armar_correo(cartas):
    filas_txt, filas_html = [], []
    for c in cartas:
        ed = f" ({c['edicion'].upper()})" if c["edicion"] else ""
        desde = f", desde {clp(c['precio'])}" if c["precio"] else ""
        uds = f"{c['unidades']} {'unidad' if c['unidades'] == 1 else 'unidades'}"
        link = TIENDA_URL + "#buscar=" + urllib.parse.quote(c["buscar"])
        filas_txt.append(f"- {c['nombre']}{ed}: {uds}{desde}\n  {link}")
        filas_html.append(
            f'<tr><td style="padding:10px 0;border-bottom:1px solid #3b3b40;color:#f6ecd9;">'
            f'<a href="{html.escape(link)}" style="color:#dda15e;font-weight:700;text-decoration:none;">{html.escape(c["nombre"])}</a>'
            f'{html.escape(ed)}<br><span style="color:#b8b4ab;font-size:13px;">{html.escape(uds + desde)}</span></td></tr>')
    una = len(cartas) == 1
    asunto = f"Llegó {cartas[0]['nombre']} a {NOMBRE_TIENDA}" if una else f"Llegaron {len(cartas)} cartas de tu lista a {NOMBRE_TIENDA}"
    intro = "Llegó una carta de tu lista de deseados:" if una else "Llegaron cartas de tu lista de deseados:"
    texto = (f"¡Hola!\n\n{intro}\n\n" + "\n".join(filas_txt) +
             "\n\nEl stock es limitado y se vende por orden de llegada. Para pedirla, agrégala al pedido en la tienda "
             "y envíalo por WhatsApp.\n\nSi ya no la buscas, sácala de tu lista en Mi cuenta y no te avisaremos más.\n\n"
             f"{NOMBRE_TIENDA} (antes Juaco's MTG Shop)\n{TIENDA_URL}")
    cuerpo = f"""<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0b0b0c;padding:24px 12px;font-family:Poppins,Segoe UI,Helvetica,Arial,sans-serif;"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#161618;border:1px solid #3b3b40;border-radius:14px;overflow:hidden;">
<tr><td style="padding:0;line-height:0;"><img src="{TIENDA_URL}img/email/banner.jpg" width="520" alt="{html.escape(NOMBRE_TIENDA)}" style="display:block;width:100%;max-width:520px;height:auto;border:0;"></td></tr>
<tr><td style="padding:26px 28px 6px;color:#f6ecd9;font-size:16px;line-height:1.5;">
<p style="margin:0 0 6px;font-size:20px;font-weight:700;color:#dda15e;">{html.escape(intro)}</p></td></tr>
<tr><td style="padding:0 28px;color:#f6ecd9;font-size:15px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">{''.join(filas_html)}</table></td></tr>
<tr><td style="padding:18px 28px 8px;" align="center"><a href="{TIENDA_URL}" style="display:inline-block;background:#dda15e;color:#1a1408;font-weight:700;padding:12px 22px;border-radius:999px;text-decoration:none;">Ir a la tienda</a></td></tr>
<tr><td style="padding:14px 28px 24px;color:#b8b4ab;font-size:13px;line-height:1.5;">
<p style="margin:0 0 6px;">El stock es limitado y se vende por orden de llegada. Agrégala al pedido y envíalo por WhatsApp.</p>
<p style="margin:0;">Si ya no la buscas, sácala de tu lista en <a href="{TIENDA_URL}cuenta.html" style="color:#dda15e;">Mi cuenta</a> y no te avisaremos más.</p>
<p style="margin:6px 0 0;">{html.escape(NOMBRE_TIENDA)}, antes Juaco's MTG Shop.</p></td></tr>
</table></td></tr></table>"""
    return asunto, texto, cuerpo


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--prueba", action="store_true", help="muestra qué enviaría, sin enviar ni marcar")
    args = ap.parse_args()

    clave = os.environ.get("SUPABASE_SERVICE_KEY", "").strip()
    usuario = os.environ.get("SMTP_USUARIO", "").strip()
    pase = os.environ.get("SMTP_CLAVE", "").strip()
    url = leer_config()
    if not (clave and url and (args.prueba or (usuario and pase))):
        print("Avisos de deseadas: faltan los secretos SUPABASE_SERVICE_KEY, SMTP_USUARIO o SMTP_CLAVE. No se envía nada.")
        return 0
    sb = Supa(url, clave)
    try:
        aj = (sb.pedir("ajustes?select=data&id=eq.1") or [{}])[0].get("data") or {}
    except Exception as e:  # sin ajustes igual sirve el stock de Scry
        print("No se pudieron leer los ajustes:", e)
        aj = {}
    stock = stock_disponible(aj)
    try:
        deseadas = sb.todas("deseadas?select=id,usuario,nombre,edicion,avisada&order=id")
    except urllib.error.HTTPError as e:
        print("No se pudo leer la lista de deseados (¿se corrió supabase/07-reservas-y-avisos.sql?):", e.code, e.read().decode()[:200])
        return 0

    por_usuario, reabrir = {}, []
    for d in deseadas:
        filas = [r for r in stock.get(norm(d["nombre"]), []) if not d.get("edicion") or r["edicion"] == d["edicion"].lower()]
        if not filas:
            if d.get("avisada"):
                reabrir.append(d["id"])
            continue
        if d.get("avisada"):
            continue
        por_usuario.setdefault(d["usuario"], []).append({
            "id": d["id"], "nombre": filas[0]["nombre"] or d["nombre"], "buscar": d["nombre"].strip(),
            "edicion": (d.get("edicion") or "").lower(), "unidades": sum(r["cantidad"] for r in filas),
            "precio": min((r["precio"] for r in filas if r["precio"]), default=0)})

    if reabrir and not args.prueba:
        for i in range(0, len(reabrir), 200):
            sb.pedir(f"deseadas?id=in.({','.join(map(str, reabrir[i:i + 200]))})", "PATCH", {"avisada": None},
                     {"Prefer": "return=minimal"})
    print(f"Deseadas: {len(deseadas)} · clientes por avisar: {len(por_usuario)} · sin stock otra vez: {len(reabrir)}")
    if not por_usuario:
        return 0

    ids = list(por_usuario)
    perfiles = []
    for i in range(0, len(ids), 100):
        perfiles += sb.pedir(f"perfiles?select=id,email&id=in.({','.join(ids[i:i + 100])})") or []
    correo_de = {p["id"]: p["email"] for p in perfiles if p.get("email")}

    maximo = int(os.environ.get("MAX_CORREOS") or 40)
    enviados = 0
    smtp = None
    try:
        for uid, cartas in por_usuario.items():
            email = correo_de.get(uid)
            if not email:
                continue
            if enviados >= maximo:
                print(f"Se llegó al máximo de {maximo} correos; el resto sale en la próxima corrida.")
                break
            asunto, texto, cuerpo = armar_correo(cartas)
            if args.prueba:
                print(f"\n--- Para {email}: {asunto}\n{texto}")
                enviados += 1
                continue
            if smtp is None:
                host = os.environ.get("SMTP_HOST") or "smtp.gmail.com"
                smtp = smtplib.SMTP_SSL(host, int(os.environ.get("SMTP_PUERTO") or 465), context=ssl.create_default_context(), timeout=30)
                smtp.login(usuario, pase)
            msg = EmailMessage()
            msg["Subject"] = asunto
            msg["From"] = formataddr((NOMBRE_TIENDA, usuario))
            msg["To"] = email
            msg.set_content(texto)
            msg.add_alternative(cuerpo, subtype="html")
            try:
                smtp.send_message(msg)
            except smtplib.SMTPRecipientsRefused:
                print("Correo rechazado para un cliente; se marca igual para no reintentar.")
            ahora = datetime.now(timezone.utc).isoformat()
            sb.pedir(f"deseadas?id=in.({','.join(str(c['id']) for c in cartas)})", "PATCH", {"avisada": ahora},
                     {"Prefer": "return=minimal"})
            enviados += 1
    finally:
        if smtp is not None:
            smtp.quit()
    print(f"Correos {'que se enviarían' if args.prueba else 'enviados'}: {enviados}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
