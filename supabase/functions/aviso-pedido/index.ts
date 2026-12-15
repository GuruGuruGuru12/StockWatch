// Supabase Edge Function "aviso-pedido": te manda un correo cada vez que alguien envía un pedido por WhatsApp
// desde la tienda, con las cartas, cantidades, precios, la entrega elegida y la imagen de cada carta.
// Instalación paso a paso en LEEME-cuentas.md ("Aviso por correo de pedidos por WhatsApp").
//
// Secretos (Edge Functions > Secrets):
//   SMTP_USUARIO  Gmail que envía (el mismo de los códigos de acceso)
//   SMTP_CLAVE    contraseña de aplicación de ese Gmail
//   AVISO_CORREO  (opcional) a quién llega el aviso (varios separados por coma); si falta, a SMTP_USUARIO
//   SERVICE_KEY   (opcional) clave secreta de Supabase; si falta se usa la que Supabase pone sola
import nodemailer from "npm:nodemailer@6.9.16";

const TIENDA = "Juaco's MTG Shop";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info",
};
const env = (k: string) => (Deno.env.get(k) || "").trim();
const responder = (status: number, data: unknown) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const texto = (s: unknown, max: number) => String(s ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
const entero = (n: unknown, min: number, max: number) => {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? Math.min(Math.max(v, min), max) : min;
};
const clp = (n: number) => "$" + n.toLocaleString("es-CL", { maximumFractionDigits: 0 }).replace(/,/g, ".");
const imagen = (u: unknown) => {
  const s = String(u ?? "");
  return /^https:\/\/[^\s"'<>]{1,400}$/.test(s) ? s : "";
};

type Item = { sku: string; nombre: string; detalle: string; cantidad: number; precio: number; img: string };

function limpiar(body: any) {
  const items: Item[] = (Array.isArray(body?.items) ? body.items : []).slice(0, 150).map((i: any) => ({
    sku: texto(i?.sku, 80), nombre: texto(i?.nombre, 150), detalle: texto(i?.detalle, 150),
    cantidad: entero(i?.cantidad, 1, 999), precio: entero(i?.precio, 0, 50_000_000), img: imagen(i?.img),
  })).filter((i: Item) => i.nombre);
  return {
    ref: texto(body?.ref, 20).replace(/[^A-Za-z0-9-]/g, ""),
    nombre: texto(body?.nombre, 120),
    telefono: texto(body?.telefono, 30).replace(/[^0-9+() -]/g, "").trim(),
    entrega: texto(body?.entrega, 300),
    items,
    total: items.reduce((t, i) => t + i.cantidad * i.precio, 0),  // se recalcula: no se confía en el de la página
  };
}

async function huella(req: Request) {
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "sin-ip";
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("aviso-pedido:" + ip));
  return [...new Uint8Array(h)].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function servidor() {
  const url = env("SUPABASE_URL"), clave = env("SERVICE_KEY") || env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !clave) throw new Error("Falta SUPABASE_URL o la clave secreta");
  const h: Record<string, string> = { apikey: clave, "Content-Type": "application/json" };
  if (clave.startsWith("eyJ")) h.Authorization = `Bearer ${clave}`;  // la service_role antigua es un JWT
  return { url, clave, h };
}

type Comprador = { email: string; nombre: string; telefono: string; direccion: string; pedidos: number };

// Si el cliente tiene la sesión iniciada, la página manda su token: se verifica con Supabase y se leen sus datos.
// Sin sesión (o con un token inválido) el correo sale igual, solo con el nombre que escribió en el pedido.
async function comprador(req: Request): Promise<Comprador | null> {
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token.startsWith("eyJ")) return null;  // la clave pública (sb_publishable_...) no es una sesión
  try {
    const { url, clave, h } = servidor();
    const ru = await fetch(`${url}/auth/v1/user`, { headers: { apikey: clave, Authorization: `Bearer ${token}` } });
    if (!ru.ok) return null;
    const u = await ru.json();
    if (!u?.id || !/^[0-9a-f-]{36}$/i.test(u.id)) return null;
    const leer = async (ruta: string) => {
      const r = await fetch(`${url}/rest/v1/${ruta}`, { headers: h });
      return r.ok ? await r.json() : [];
    };
    const [perfiles, dirs, peds] = await Promise.all([
      leer(`perfiles?id=eq.${u.id}&select=nombre,telefono,comuna,direccion`),
      leer(`direcciones?usuario=eq.${u.id}&principal=eq.true&select=nombre,telefono,direccion,comuna,region&limit=1`),
      leer(`pedidos?usuario=eq.${u.id}&estado=neq.cancelado&select=id`),
    ]);
    const pf = perfiles[0] || {}, d = dirs[0] || null;
    return {
      email: texto(u.email, 120),
      nombre: texto((d && d.nombre) || pf.nombre, 120),
      telefono: texto((d && d.telefono) || pf.telefono, 30),
      direccion: texto(d ? [d.direccion, d.comuna, d.region].filter(Boolean).join(", ")
        : [pf.direccion, pf.comuna].filter(Boolean).join(", "), 250),
      pedidos: Array.isArray(peds) ? peds.length : 0,
    };
  } catch (e) {
    console.error("aviso-pedido (datos del comprador):", e);
    return null;
  }
}

async function registrar(origen: string, p: ReturnType<typeof limpiar>) {
  const { url, h } = servidor();
  const r = await fetch(`${url}/rest/v1/rpc/registrar_aviso_pedido`, {
    method: "POST", headers: h,
    body: JSON.stringify({ p_origen: origen, p_ref: p.ref, p_nombre: p.nombre, p_entrega: p.entrega,
      p_total: p.total, p_items: p.items }),
  });
  if (!r.ok) throw new Error(`registrar_aviso_pedido: ${r.status} ${await r.text()}`);
  return (await r.json()) === true;
}

// Enlace a WhatsApp para un teléfono chileno (9 dígitos que empiezan con 9 → se antepone 56).
const linkTel = (t: string) => {
  const n = t.replace(/\D/g, "");
  if (n.length < 8) return esc(t);
  const wa = `https://wa.me/${n.length === 9 && n.startsWith("9") ? "56" + n : n}`;
  return `<a href="${esc(wa)}" style="color:#fff;">${esc(t)}</a>`;
};

function bloqueComprador(c: Comprador | null) {
  const fila = (k: string, v: string) => v ? `<div style="font-size:14px;margin-top:3px;"><span style="color:#b9d3cf;">${k}:</span> ${v}</div>` : "";
  if (!c) return `<div style="font-size:13px;margin-top:10px;color:#b9d3cf;">Compró sin iniciar sesión.</div>`;
  return `<div style="margin-top:12px;padding:10px 12px;background:#17302d;border-radius:10px;">
    <div style="font-size:12px;color:#dda15e;font-weight:700;letter-spacing:1px;">DATOS DE SU CUENTA</div>
    ${fila("Nombre", esc(c.nombre))}
    ${fila("Correo", `<a href="mailto:${esc(c.email)}" style="color:#fff;">${esc(c.email)}</a>`)}
    ${fila("Teléfono de la cuenta", c.telefono ? linkTel(c.telefono) : "")}
    ${fila("Dirección", esc(c.direccion))}
    ${fila("Pedidos en su cuenta", c.pedidos ? String(c.pedidos) : "este es el primero")}
  </div>`;
}

function correo(p: ReturnType<typeof limpiar>, c: Comprador | null) {
  const cartas = p.items.reduce((t, i) => t + i.cantidad, 0);
  const consultar = p.items.some((i) => !i.precio);
  const total = clp(p.total) + (consultar ? " + cartas a consultar" : "");
  const filas = p.items.map((i) => `
    <tr>
      <td style="padding:10px 8px;border-top:1px solid #44706a;width:92px;vertical-align:top;">
        ${i.img ? `<img src="${esc(i.img)}" width="88" alt="${esc(i.nombre)}" style="display:block;width:88px;height:auto;border-radius:5px;">` : ""}
      </td>
      <td style="padding:10px 8px;border-top:1px solid #44706a;vertical-align:top;color:#fff;">
        <b style="font-size:15px;">${esc(i.nombre)}</b><br>
        <span style="color:#b9d3cf;font-size:13px;">${esc(i.detalle)}</span><br>
        <span style="color:#b9d3cf;font-size:12px;">SKU ${esc(i.sku)}</span>
      </td>
      <td style="padding:10px 8px;border-top:1px solid #44706a;vertical-align:top;text-align:right;color:#fff;white-space:nowrap;">
        ${i.cantidad} × ${i.precio ? clp(i.precio) : "a consultar"}<br>
        <b style="color:#dda15e;">${i.precio ? clp(i.cantidad * i.precio) : ""}</b>
      </td>
    </tr>`).join("");
  const html = `<!DOCTYPE html><html lang="es"><body style="margin:0;background:#2e4f4b;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#2e4f4b;padding:24px 12px;font-family:Poppins,Segoe UI,Helvetica,Arial,sans-serif;">
  <tr><td align="center">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#23403d;border:1px solid #44706a;border-radius:14px;">
      <tr><td style="padding:20px 20px 8px;color:#fff;">
        <div style="font-size:13px;color:#dda15e;font-weight:700;letter-spacing:1px;">NUEVO PEDIDO POR WHATSAPP${p.ref ? " · REF " + esc(p.ref) : ""}</div>
        <div style="font-size:22px;font-weight:800;margin-top:4px;">${esc(p.nombre || "Cliente sin nombre")}</div>
        ${p.telefono ? `<div style="font-size:15px;margin-top:6px;"><b>Teléfono:</b> ${linkTel(p.telefono)}</div>` : ""}
        <div style="font-size:15px;margin-top:6px;"><b>Entrega:</b> ${esc(p.entrega || "No indicó")}</div>
        <div style="font-size:15px;margin-top:2px;"><b>${cartas} carta${cartas === 1 ? "" : "s"}</b> · Total <b style="color:#dda15e;">${esc(total)}</b></div>
        ${bloqueComprador(c)}
      </td></tr>
      <tr><td style="padding:4px 12px 12px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${filas}</table>
      </td></tr>
      <tr><td style="padding:0 20px 20px;color:#b9d3cf;font-size:12px;">
        El cliente debería escribirte por WhatsApp con este mismo pedido. Si no llega el mensaje, puede que no lo haya enviado.
      </td></tr>
    </table>
  </td></tr>
</table></body></html>`;
  const txt = [
    `Nuevo pedido por WhatsApp${p.ref ? " (Ref " + p.ref + ")" : ""}`,
    `Cliente: ${p.nombre || "sin nombre"}`, ...(p.telefono ? [`Teléfono: ${p.telefono}`] : []), `Entrega: ${p.entrega || "no indicó"}`,
    ...(c ? [`Correo: ${c.email}`, c.telefono && `Teléfono de la cuenta: ${c.telefono}`, c.direccion && `Dirección: ${c.direccion}`,
      `Pedidos en su cuenta: ${c.pedidos}`].filter(Boolean) as string[] : ["(Compró sin iniciar sesión)"]),
    "",
    ...p.items.map((i) => `• ${i.cantidad} x ${i.nombre} (${i.detalle}): ${i.precio ? clp(i.precio) + " c/u" : "a consultar"}`),
    "", `Total: ${total}`,
  ].join("\n");
  const asunto = `Pedido ${p.ref ? p.ref + " " : ""}de ${p.nombre || "cliente"}: ${cartas} carta${cartas === 1 ? "" : "s"}, ${total}`;
  return { asunto: asunto.slice(0, 200), html, txt };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return responder(405, { error: "Solo POST" });
  const usuario = env("SMTP_USUARIO"), clave = env("SMTP_CLAVE").replace(/\s+/g, "");
  if (!usuario || !clave) return responder(503, { error: "Faltan SMTP_USUARIO / SMTP_CLAVE" });

  let body: unknown;
  try {
    const raw = await req.text();
    if (raw.length > 120_000) return responder(413, { error: "Pedido demasiado grande" });
    body = JSON.parse(raw);
  } catch { return responder(400, { error: "JSON inválido" }); }
  const p = limpiar(body);
  if (!p.items.length) return responder(400, { error: "Pedido vacío" });

  try {
    if (!(await registrar(await huella(req), p))) return responder(429, { error: "Demasiados avisos seguidos" });
    const { asunto, html, txt } = correo(p, await comprador(req));
    const transporte = nodemailer.createTransport({
      host: env("SMTP_HOST") || "smtp.gmail.com", port: Number(env("SMTP_PUERTO") || 465), secure: true,
      auth: { user: usuario, pass: clave },
    });
    await transporte.sendMail({
      from: { name: TIENDA, address: usuario },
      to: env("AVISO_CORREO") || usuario,
      subject: asunto, text: txt, html,
    });
    return responder(200, { ok: true });
  } catch (e) {
    console.error("aviso-pedido:", e);
    return responder(500, { error: "No se pudo enviar el aviso" });
  }
});
