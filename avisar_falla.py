#!/usr/bin/env python3
"""Manda un correo cuando la sincronización con Scry falla (lo llama la Action con "if: failure()").

Secretos: SMTP_USUARIO y SMTP_CLAVE (los mismos de los avisos). AVISO_CORREO (opcional): a quién
le llega, varios separados por coma; si falta, a SMTP_USUARIO. Sin secretos no hace nada.
"""
import os
import smtplib
import ssl
from email.message import EmailMessage

usuario = os.environ.get("SMTP_USUARIO", "").strip()
clave = "".join(os.environ.get("SMTP_CLAVE", "").split())
if not usuario or not clave:
    print("Sin SMTP_USUARIO / SMTP_CLAVE: no se avisa por correo.")
    raise SystemExit(0)
para = [d.strip() for d in (os.environ.get("AVISO_CORREO") or usuario).split(",") if d.strip()]
url = os.environ.get("RUN_URL", "")

msg = EmailMessage()
msg["Subject"] = "La sincronización con Scry falló"
msg["From"] = usuario
msg["To"] = ", ".join(para)
msg.set_content(
    "La sincronización del stock con Scry no terminó bien, así que la tienda sigue mostrando el stock anterior.\n\n"
    f"Qué pasó (abre el paso que está en rojo): {url}\n\n"
    "Si el motivo dice que la lectura se ve rara o que el total cayó mucho, revisa tu tienda en Scry. "
    "Si todo está bien allá, vuelve a correrla con el botón Run workflow.\n")
with smtplib.SMTP_SSL(os.environ.get("SMTP_HOST") or "smtp.gmail.com", int(os.environ.get("SMTP_PUERTO") or 465),
                      context=ssl.create_default_context(), timeout=30) as s:
    s.login(usuario, clave)
    s.send_message(msg)
print("Aviso de falla enviado a", ", ".join(para))
