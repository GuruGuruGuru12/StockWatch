// Supabase Edge Function "aviso-pedido": crea el pedido que el cliente confirma en la tienda (con o sin cuenta),
// aparta sus cartas (supabase/10-pedidos-en-la-tienda.sql), te manda un correo con el detalle y las imágenes, y
// le manda al cliente su confirmación con el número de pedido y cómo pagar.
// Instalación paso a paso en LEEME-cuentas.md ("Pedidos en la tienda").
//
// Secretos (Edge Functions > Secrets):
//   SMTP_USUARIO  Gmail que envía (el mismo de los códigos de acceso)
//   SMTP_CLAVE    contraseña de aplicación de ese Gmail
//   AVISO_CORREO  (opcional) a quién llega el aviso (varios separados por coma); si falta, a SMTP_USUARIO
//   SERVICE_KEY   (opcional) clave secreta de Supabase; si falta se usa la que Supabase pone sola
//   TURNSTILE_SECRET (obligatoria) clave secreta de Cloudflare Turnstile (la misma de
//                 Authentication > Attack Protection). Sin ella, los pedidos sin sesión se rechazan.
//   TIENDA_URL    (opcional) dirección de la tienda, para tomar los precios del catálogo publicado.
// Los datos de transferencia salen del panel (Tienda > "Datos para transferencia").
// Con { cambio: <n.º de pedido> } y la sesión de un administrador, avisa al cliente del último cambio hecho
// con "Editar" en el panel (supabase/14-editar-pedidos.sql): motivo, cartas agregadas/sacadas y total nuevo.
// Con { push: "clave" | "suscribir" } y la sesión de un administrador, activa los avisos de pedido nuevo en su
// celular (supabase/16-avisos-push.sql). Las claves VAPID se crean solas la primera vez y quedan en la base.
import nodemailer from "npm:nodemailer@6.9.16";
import * as webpush from "jsr:@negrel/webpush@0.5.0";

const TIENDA = "High Market TCG";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info, x-turnstile",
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

type Item = { sku: string; nombre: string; detalle: string; cantidad: number; precio: number; img: string;
  catalogo?: number | null };

const PAGOS: Record<string, string> = { transferencia: "Transferencia", efectivo: "Efectivo al retirar", tarjeta: "Tarjeta al retirar (+ IVA)" };
const conIva = (n: number) => Math.round(n * 1.19);

function limpiar(body: any) {
  const items: Item[] = (Array.isArray(body?.items) ? body.items : []).slice(0, 150).map((i: any) => ({
    sku: texto(i?.sku, 80), nombre: texto(i?.nombre, 150), detalle: texto(i?.detalle, 150),
    cantidad: entero(i?.cantidad, 1, 999), precio: entero(i?.precio, 0, 50_000_000), img: imagen(i?.img),
  })).filter((i: Item) => i.nombre);
  return {
    id: 0,
    nombre: texto(body?.nombre, 120),
    correo: texto(body?.correo, 120).toLowerCase(),
    telefono: texto(body?.telefono, 30).replace(/[^0-9+() -]/g, "").trim(),
    entrega: texto(body?.entrega, 120),
    direccion: texto(body?.direccion, 200),
    envio: body?.envio === true,
    pago: PAGOS[body?.pago] ? String(body.pago) : "",
    items,
    total: 0,  // se calcula con los precios del catálogo: no se confía en los de la página
  };
}
type Pedido = ReturnType<typeof limpiar>;

// Lo que el cliente debe completar sí o sí (la página ya lo pide; esto frena a quien llame directo).
function faltante(p: Pedido) {
  if (!p.items.length) return "Tu pedido está vacío.";
  if (!p.nombre) return "Falta tu nombre.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(p.correo)) return "Revisa tu correo.";
  if (p.telefono.replace(/\D/g, "").length < 8) return "Revisa tu teléfono.";
  if (!p.entrega || (p.envio && !p.direccion)) return "Falta cómo recibir el pedido (y la dirección, si es envío).";
  if (!p.pago) return "Falta cómo pagar.";
  if (p.envio && p.pago !== "transferencia") return "Con envío, el pago es por transferencia.";
  return "";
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

type Comprador = { id: string; email: string; nombre: string; telefono: string; direccion: string; pedidos: number };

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
      id: u.id, email: texto(u.email, 120),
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

// Tope de pedidos por conexión y en total (todos llegan acá con sesión o anti-bots aprobado).
async function registrar(origen: string, p: Pedido, confiable: boolean) {
  const { url, h } = servidor();
  const r = await fetch(`${url}/rest/v1/rpc/registrar_aviso_pedido`, {
    method: "POST", headers: h,
    body: JSON.stringify({ p_origen: origen, p_ref: "", p_nombre: p.nombre, p_entrega: p.entrega,
      p_total: p.total, p_items: p.items, p_confiable: confiable }),
  });
  if (!r.ok) throw new Error(`registrar_aviso_pedido: ${r.status} ${await r.text()}`);
  return (await r.json()) === true;
}

// Verificación anti-bots de Cloudflare Turnstile (token que manda la página en el encabezado x-turnstile).
async function turnstileOk(req: Request) {
  const secreto = env("TURNSTILE_SECRET"), token = (req.headers.get("x-turnstile") || "").trim();
  if (!secreto || !token || token.length > 2048) return false;
  try {
    const f = new FormData();
    f.append("secret", secreto); f.append("response", token);
    const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim();
    if (ip) f.append("remoteip", ip);
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: f });
    return r.ok && (await r.json())?.success === true;
  } catch (e) {
    console.error("aviso-pedido (turnstile):", e);
    return false;
  }
}

// Precios del catálogo publicado (stock.json + ajustes del panel): mandan sobre los que manda la página, que
// arma el navegador del cliente y se podrían cambiar a mano. Se guardan 10 minutos en memoria para no bajar el
// stock en cada pedido. Los ajustes (datos de transferencia) se leen siempre, para que un cambio en el panel valga ya.
let catalogo: { t: number; precios: Map<string, number> } | null = null;
async function leerAjustes(): Promise<any> {
  const { url, h } = servidor();
  const ra = await fetch(`${url}/rest/v1/ajustes?id=eq.1&select=data`, { headers: h });
  return ra.ok ? ((await ra.json())[0]?.data || {}) : {};
}
async function preciosCatalogo(aj: any): Promise<Map<string, number> | null> {
  if (catalogo && Date.now() - catalogo.t < 600_000) return catalogo.precios;
  try {
    const base = (env("TIENDA_URL") || "https://highmarket.cl/").replace(/\/?$/, "/");
    const js = await (await fetch(base + "stock.json")).json();
    const precios = new Map<string, number>();
    const cols: string[] = js.cols;
    const iS = cols.indexOf("sku"), iP = cols.indexOf("precio");
    const valor = (j: number, i: number) => {
      if (js.rows) return js.rows[i][j];
      const v = js.data[j][i];
      return js.dic && js.dic[cols[j]] ? js.dic[cols[j]][v] : v;
    };
    const n = js.rows ? js.rows.length : js.n;
    for (let i = 0; i < n; i++) precios.set(String(valor(iS, i)), parseInt(String(valor(iP, i)), 10) || 0);
    for (const e of aj.extra || []) if (e?.sku) precios.set(String(e.sku), parseInt(e.precio, 10) || 0);
    for (const [sku, c] of Object.entries(aj.cambios || {})) {
      const pc = (c as any)?.precio;
      if (pc != null && pc !== "") precios.set(sku, parseInt(pc, 10) || 0);
    }
    for (const [sku, pr] of Object.entries(aj.precios || {})) {
      if (pr != null && pr !== "") precios.set(sku, parseInt(String(pr), 10) || 0);
    }
    catalogo = { t: Date.now(), precios };
    return precios;
  } catch (e) {
    console.error("aviso-pedido (catálogo):", e);
    return null;
  }
}

// Enlace a WhatsApp para un teléfono chileno (9 dígitos que empiezan con 9 → se antepone 56).
const linkTel = (t: string) => {
  const n = t.replace(/\D/g, "");
  if (n.length < 8) return esc(t);
  const wa = `https://wa.me/${n.length === 9 && n.startsWith("9") ? "56" + n : n}`;
  return `<a href="${esc(wa)}" style="color:#fff;">${esc(t)}</a>`;
};

function bloqueComprador(c: Comprador | null) {
  const fila = (k: string, v: string) => v ? `<div style="font-size:14px;margin-top:3px;"><span style="color:#b8b4ab;">${k}:</span> ${v}</div>` : "";
  if (!c) return `<div style="font-size:13px;margin-top:10px;color:#b8b4ab;">Compró sin iniciar sesión.</div>`;
  return `<div style="margin-top:12px;padding:10px 12px;background:#212124;border-radius:10px;">
    <div style="font-size:12px;color:#dda15e;font-weight:700;letter-spacing:1px;">DATOS DE SU CUENTA</div>
    ${fila("Nombre", esc(c.nombre))}
    ${fila("Correo", `<a href="mailto:${esc(c.email)}" style="color:#fff;">${esc(c.email)}</a>`)}
    ${fila("Teléfono de la cuenta", c.telefono ? linkTel(c.telefono) : "")}
    ${fila("Dirección", esc(c.direccion))}
    ${fila("Pedidos en su cuenta", c.pedidos ? String(c.pedidos) : "este es el primero")}
  </div>`;
}

// Tabla de cartas (la usan los dos correos).
function filasCartas(p: Pedido, conAviso: boolean) {
  return p.items.map((i) => `
    <tr>
      <td style="padding:10px 8px;border-top:1px solid #3b3b40;width:92px;vertical-align:top;">
        ${i.img ? `<img src="${esc(i.img)}" width="88" alt="${esc(i.nombre)}" style="display:block;width:88px;height:auto;border-radius:5px;">` : ""}
      </td>
      <td style="padding:10px 8px;border-top:1px solid #3b3b40;vertical-align:top;color:#fff;">
        <b style="font-size:15px;">${esc(i.nombre)}</b><br>
        <span style="color:#b8b4ab;font-size:13px;">${esc(i.detalle)}</span>
        ${conAviso ? `<br><span style="color:#b8b4ab;font-size:12px;">SKU ${esc(i.sku)}</span>` : ""}
      </td>
      <td style="padding:10px 8px;border-top:1px solid #3b3b40;vertical-align:top;text-align:right;color:#fff;white-space:nowrap;">
        ${i.cantidad} × ${i.precio ? clp(i.precio) : "a consultar"}<br>
        <b style="color:#dda15e;">${i.precio ? clp(i.cantidad * i.precio) : ""}</b>
        ${conAviso && i.catalogo == null ? `<br><span style="color:#ff9b8a;font-size:12px;">⚠ no está en el catálogo</span>` : ""}
      </td>
    </tr>`).join("");
}
const marco = (cabeza: string, cuerpo: string, pie: string) => `<!DOCTYPE html><html lang="es"><body style="margin:0;background:#0b0b0c;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#0b0b0c;padding:24px 12px;font-family:Poppins,Segoe UI,Helvetica,Arial,sans-serif;">
  <tr><td align="center">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#161618;border:1px solid #3b3b40;border-radius:14px;">
      <tr><td style="padding:20px 20px 8px;color:#fff;">${cabeza}</td></tr>
      <tr><td style="padding:4px 12px 12px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${cuerpo}</table>
      </td></tr>
      <tr><td style="padding:0 20px 20px;color:#b8b4ab;font-size:13px;">${pie}</td></tr>
    </table>
  </td></tr>
</table></body></html>`;
const totalTexto = (p: Pedido) => clp(p.total) + (p.items.some((i) => !i.precio) ? " + cartas a consultar" : "") +
  (p.pago === "tarjeta" ? ` (con tarjeta: ${clp(conIva(p.total))} con IVA)` : "");
const nCartas = (p: Pedido) => { const n = p.items.reduce((t, i) => t + i.cantidad, 0); return `${n} carta${n === 1 ? "" : "s"}`; };

// Correo para ti.
function correo(p: Pedido, c: Comprador | null) {
  const sinCatalogo = p.items.filter((i) => i.catalogo == null).length;
  const total = totalTexto(p);
  const cabeza = `
        <div style="font-size:13px;color:#dda15e;font-weight:700;letter-spacing:1px;">NUEVO PEDIDO #${p.id}</div>
        <div style="font-size:22px;font-weight:800;margin-top:4px;">${esc(p.nombre)}</div>
        <div style="font-size:15px;margin-top:6px;"><b>Correo:</b> <a href="mailto:${esc(p.correo)}" style="color:#fff;">${esc(p.correo)}</a></div>
        <div style="font-size:15px;margin-top:2px;"><b>Teléfono:</b> ${linkTel(p.telefono)}</div>
        <div style="font-size:15px;margin-top:2px;"><b>Entrega:</b> ${esc(p.envio ? `${p.entrega}: ${p.direccion}` : p.entrega)}</div>
        <div style="font-size:15px;margin-top:2px;"><b>Pago:</b> ${esc(PAGOS[p.pago])}</div>
        <div style="font-size:15px;margin-top:2px;"><b>${nCartas(p)}</b> · Total <b style="color:#dda15e;">${esc(total)}</b></div>
        ${sinCatalogo ? `<div style="margin-top:10px;padding:8px 12px;background:#5a2620;border-radius:10px;font-size:13px;">
          ⚠ ${sinCatalogo === 1 ? "Una carta no está" : sinCatalogo + " cartas no están"} en el catálogo publicado: su precio lo puso la página. Revisa antes de confirmar.</div>` : ""}
        ${bloqueComprador(c)}`;
  const html = marco(cabeza, filasCartas(p, true),
    "Las cartas quedan apartadas en la tienda hasta 7 días mientras el pedido esté Pendiente o Confirmado. Ciérralo o cancélalo en el panel (Pedidos).");
  const txt = [
    `Nuevo pedido #${p.id}`, `Cliente: ${p.nombre}`, `Correo: ${p.correo}`, `Teléfono: ${p.telefono}`,
    `Entrega: ${p.envio ? `${p.entrega}: ${p.direccion}` : p.entrega}`, `Pago: ${PAGOS[p.pago]}`,
    ...(c ? [`Cuenta: ${c.email}`, `Pedidos en su cuenta: ${c.pedidos}`] : ["(Compró sin iniciar sesión)"]),
    "",
    ...p.items.map((i) => `• ${i.cantidad} x ${i.nombre} (${i.detalle}): ${i.precio ? clp(i.precio) + " c/u" : "a consultar"}` +
      (i.catalogo == null ? " [OJO: no está en el catálogo]" : "")),
    "", `Total: ${total}`,
  ].join("\n");
  const asunto = (sinCatalogo ? "⚠ " : "") + `Pedido #${p.id} de ${p.nombre}: ${nCartas(p)}, ${total}`;
  return { asunto: asunto.slice(0, 200), html, txt };
}

// Correo para el cliente: número de pedido, total y cómo pagar.
function correoCliente(p: Pedido, transferencia: string) {
  const total = totalTexto(p);
  const comoPagar = p.pago === "transferencia"
    ? (transferencia ? `Transfiere ${clp(p.total)} a:\n${transferencia}\n\nIndica el pedido #${p.id} en el comentario.`
      : `Te escribiremos con los datos para transferir ${clp(p.total)}.`)
    : p.pago === "tarjeta" ? `Pagas con tarjeta al retirar: ${clp(conIva(p.total))} (incluye IVA).`
    : `Pagas ${clp(p.total)} en efectivo al retirar.`;
  const cabeza = `
        <div style="font-size:13px;color:#dda15e;font-weight:700;letter-spacing:1px;">PEDIDO #${p.id} RECIBIDO</div>
        <div style="font-size:20px;font-weight:800;margin-top:4px;">¡Gracias, ${esc(p.nombre)}!</div>
        <div style="font-size:15px;margin-top:8px;">Tus cartas quedan apartadas por 7 días. Te contactamos para confirmar el stock y coordinar la entrega.</div>
        <div style="font-size:15px;margin-top:8px;"><b>Entrega:</b> ${esc(p.envio ? `${p.entrega}: ${p.direccion}` : p.entrega)}</div>
        <div style="font-size:15px;margin-top:2px;"><b>${nCartas(p)}</b> · Total <b style="color:#dda15e;">${esc(total)}</b></div>
        <div style="margin-top:12px;padding:10px 12px;background:#212124;border-radius:10px;font-size:14px;white-space:pre-line;">${esc(comoPagar)}</div>`;
  const html = marco(cabeza, filasCartas(p, false), `${TIENDA} (antes Juaco's MTG Shop) · Si tienes dudas, responde este correo.`);
  const txt = [`Pedido #${p.id} recibido. ¡Gracias, ${p.nombre}!`,
    "Tus cartas quedan apartadas por 7 días. Te contactamos para confirmar el stock y coordinar la entrega.", "",
    ...p.items.map((i) => `• ${i.cantidad} x ${i.nombre} (${i.detalle}): ${i.precio ? clp(i.precio) + " c/u" : "a consultar"}`),
    "", `Total: ${total}`, "", comoPagar].join("\n");
  return { asunto: `Tu pedido #${p.id} en ${TIENDA}`, html, txt };
}

// Guarda el pedido (el trigger de la base aparta las cartas) y devuelve su número.
async function crearPedido(p: Pedido, usuario: string | null) {
  const { url, h } = servidor();
  const r = await fetch(`${url}/rest/v1/pedidos?select=id`, {
    method: "POST", headers: { ...h, Prefer: "return=representation" },
    body: JSON.stringify({
      usuario, nombre: p.nombre, correo: p.correo, telefono: p.telefono, pago: p.pago, total: p.total,
      comuna: (p.envio ? `${p.entrega}: ${p.direccion}` : p.entrega).slice(0, 250),
      items: p.items.map(({ sku, nombre, detalle, cantidad, precio }) => ({ sku, nombre, detalle, cantidad, precio })),
    }),
  });
  if (!r.ok) throw new Error(`crear pedido: ${r.status} ${await r.text()}`);
  return Number((await r.json())[0].id);
}

// ---------- Aviso de pedido editado (lo pide el panel; los datos se leen de la base, no del navegador)
async function esAdmin(req: Request) {
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token.startsWith("eyJ")) return false;
  const { url, clave, h } = servidor();
  const ru = await fetch(`${url}/auth/v1/user`, { headers: { apikey: clave, Authorization: `Bearer ${token}` } });
  if (!ru.ok) return false;
  const u = await ru.json();
  if (!u?.id || !/^[0-9a-f-]{36}$/i.test(u.id)) return false;
  const rp = await fetch(`${url}/rest/v1/perfiles?id=eq.${u.id}&select=rol`, { headers: h });
  return rp.ok && (await rp.json())[0]?.rol === "admin" ? String(u.id) : false;
}

// ---------- Avisos en el celular (push) de cada pedido nuevo
async function vapid() {
  const { url, h } = servidor();
  const leer = async () => (await (await fetch(`${url}/rest/v1/push_claves?id=eq.1&select=claves`, { headers: h })).json())[0]?.claves;
  let ex = await leer();
  if (!ex) {
    ex = await webpush.exportVapidKeys(await webpush.generateVapidKeys({ extractable: true }));
    // Si dos llamadas las crean a la vez, gana la primera y ambas usan esa.
    await fetch(`${url}/rest/v1/push_claves`, { method: "POST", headers: { ...h, Prefer: "resolution=ignore-duplicates" }, body: JSON.stringify({ id: 1, claves: ex }) });
    ex = await leer();
  }
  return await webpush.importVapidKeys(ex, { extractable: true });
}

async function avisarPush(msg: { title: string; body: string; tag: string }, soloEndpoint?: string) {
  const { url, h } = servidor();
  const filtro = soloEndpoint ? `&endpoint=eq.${encodeURIComponent(soloEndpoint)}` : "";
  const r = await fetch(`${url}/rest/v1/push_subs?select=endpoint,p256dh,auth${filtro}`, { headers: h });
  if (!r.ok) throw new Error(`push_subs: ${r.status}`);  // sin SQL 16
  const subs = await r.json();
  if (!subs.length) return;
  const app = await webpush.ApplicationServer.new({ contactInformation: "mailto:" + env("SMTP_USUARIO"), vapidKeys: await vapid() });
  await Promise.all(subs.map(async (s: any) => {
    try {
      await app.subscribe({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } })
        .pushTextMessage(JSON.stringify(msg), { urgency: webpush.Urgency.High, ttl: 86400 });
    } catch (e) {
      const st = e instanceof webpush.PushMessageError ? e.response.status : 0;
      if (st === 404 || st === 410)  // el celular la dio de baja: se borra
        await fetch(`${url}/rest/v1/push_subs?endpoint=eq.${encodeURIComponent(s.endpoint)}`, { method: "DELETE", headers: h });
      else console.error("aviso-pedido (push):", String(e));
    }
  }));
}

async function suscribirPush(req: Request, body: any) {
  const u = await esAdmin(req);
  if (!u) return responder(403, { error: "Solo administradores" });
  if (body.push === "clave") {
    const k = await vapid();
    return responder(200, { clave: await webpush.exportApplicationServerKey(k) });
  }
  const s = body.sub || {};
  const endpoint = String(s.endpoint || ""), p256dh = String(s.keys?.p256dh || ""), auth = String(s.keys?.auth || "");
  if (!/^https:\/\/[^\s]{1,990}$/.test(endpoint) || !/^[\w-]{20,200}$/.test(p256dh) || !/^[\w-]{10,100}$/.test(auth))
    return responder(400, { error: "Suscripción inválida" });
  const { url, h } = servidor();
  const r = await fetch(`${url}/rest/v1/push_subs?on_conflict=endpoint`, { method: "POST",
    headers: { ...h, Prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ endpoint, p256dh, auth, usuario: u }) });
  if (!r.ok) throw new Error(`guardar push: ${r.status} ${await r.text()}`);
  await avisarPush({ title: "Avisos activos", body: "Así te llegará cada pedido nuevo.", tag: "prueba" }, endpoint);
  return responder(200, { ok: true });
}

function correoCambio(x: any, antes: any, motivo: string, transferencia: string) {
  const items: Item[] = (x.items || []).map((i: any) => ({ sku: texto(i.sku, 80), nombre: texto(i.nombre, 150), detalle: texto(i.detalle, 150),
    cantidad: entero(i.cantidad, 1, 999), precio: entero(i.precio, 0, 50_000_000), img: "" }));
  const p: Pedido = { id: x.id, nombre: texto(x.nombre, 120), correo: x.correo, telefono: x.telefono, entrega: texto(x.comuna, 250),
    direccion: "", envio: false, pago: PAGOS[x.pago] ? x.pago : "", items, total: entero(x.total, 0, 100_000_000) };
  const cuenta = (l: any[]) => { const m = new Map<string, { nombre: string; n: number }>();
    for (const i of l || []) { const k = String(i.sku); const a = m.get(k) || { nombre: texto(i.nombre, 150), n: 0 }; a.n += entero(i.cantidad, 0, 999); m.set(k, a); }
    return m; };
  const va = cuenta(antes?.items), vd = cuenta(x.items), cambios: string[] = [];
  for (const [k, d] of vd) { const n = d.n - (va.get(k)?.n || 0); if (n > 0) cambios.push(`+ ${n} × ${d.nombre}`); }
  for (const [k, a] of va) { const n = a.n - (vd.get(k)?.n || 0); if (n > 0) cambios.push(`− ${n} × ${a.nombre}`); }
  if (antes && antes.total !== x.total) cambios.push(`Total: ${clp(entero(antes.total, 0, 1e9))} → ${clp(p.total)}`);
  const total = totalTexto(p);
  const comoPagar = ["pagado", "enviado", "entregado", "cancelado"].includes(x.estado) ? ""
    : p.pago === "transferencia" ? (transferencia ? `Transfiere ${clp(p.total)} a:\n${transferencia}\n\nIndica el pedido #${p.id} en el comentario.` : "")
    : p.pago === "tarjeta" ? `Pagas con tarjeta al retirar: ${clp(conIva(p.total))} (incluye IVA).`
    : p.pago === "efectivo" ? `Pagas ${clp(p.total)} en efectivo al retirar.` : "";
  const cabeza = `
        <div style="font-size:13px;color:#dda15e;font-weight:700;letter-spacing:1px;">TU PEDIDO #${p.id} CAMBIÓ</div>
        <div style="font-size:20px;font-weight:800;margin-top:4px;">Hola${p.nombre ? ", " + esc(p.nombre) : ""}</div>
        ${motivo ? `<div style="font-size:15px;margin-top:8px;"><b>Motivo:</b> ${esc(motivo)}</div>` : ""}
        ${cambios.length ? `<div style="margin-top:10px;padding:10px 12px;background:#212124;border-radius:10px;font-size:14px;white-space:pre-line;">${esc(cambios.join("\n"))}</div>` : ""}
        <div style="font-size:15px;margin-top:8px;"><b>Entrega:</b> ${esc(p.entrega || "por coordinar")}</div>
        <div style="font-size:15px;margin-top:2px;"><b>${nCartas(p)}</b> · Total <b style="color:#dda15e;">${esc(total)}</b></div>
        ${comoPagar ? `<div style="margin-top:12px;padding:10px 12px;background:#212124;border-radius:10px;font-size:14px;white-space:pre-line;">${esc(comoPagar)}</div>` : ""}`;
  const html = marco(cabeza, filasCartas(p, false), `${TIENDA} (antes Juaco's MTG Shop) · Si tienes dudas, responde este correo.`);
  const txt = [`Tu pedido #${p.id} cambió.`, motivo ? `Motivo: ${motivo}` : "", ...cambios, "",
    ...p.items.map((i) => `• ${i.cantidad} x ${i.nombre}${i.detalle ? ` (${i.detalle})` : ""}: ${i.precio ? clp(i.precio) + " c/u" : "a consultar"}`),
    "", `Total: ${total}`, "", comoPagar].join("\n");
  return { asunto: `Tu pedido #${p.id} en ${TIENDA} cambió`, html, txt };
}

async function avisarCambio(req: Request, id: number, usuario: string, clave: string) {
  if (!(await esAdmin(req))) return responder(403, { error: "Solo un administrador puede avisar cambios" });
  const { url, h } = servidor();
  const leer = async (ruta: string) => { const r = await fetch(`${url}/rest/v1/${ruta}`, { headers: h }); return r.ok ? await r.json() : []; };
  const [ps, cs] = await Promise.all([leer(`pedidos?id=eq.${id}&select=*`), leer(`pedido_cambios?pedido=eq.${id}&order=creado.desc&limit=1&select=motivo,antes`)]);
  const x = ps[0];
  if (!x) return responder(404, { error: "No existe ese pedido" });
  let para = texto(x.correo, 120);
  if (!para && x.usuario) para = texto((await leer(`perfiles?id=eq.${x.usuario}&select=email`))[0]?.email, 120);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(para)) return responder(200, { ok: true, enviado: false });
  const aj = await leerAjustes();
  const m = correoCambio(x, cs[0]?.antes, texto(cs[0]?.motivo, 300), String(aj?.tienda?.transferencia || "").trim().slice(0, 500));
  const transporte = nodemailer.createTransport({
    host: env("SMTP_HOST") || "smtp.gmail.com", port: Number(env("SMTP_PUERTO") || 465), secure: true, auth: { user: usuario, pass: clave } });
  await transporte.sendMail({ from: { name: TIENDA, address: usuario }, to: para, subject: m.asunto, text: m.txt, html: m.html });
  return responder(200, { ok: true, enviado: true, para });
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
  if ((body as any)?.push === "clave" || (body as any)?.push === "suscribir") {
    try { return await suscribirPush(req, body); }
    catch (e) { console.error("aviso-pedido (push):", e); return responder(500, { error: "No se pudieron activar los avisos" }); }
  }
  const cambio = Number((body as any)?.cambio);
  if (Number.isInteger(cambio) && cambio > 0) {
    try { return await avisarCambio(req, cambio, usuario, clave); }
    catch (e) { console.error("aviso-pedido (cambio):", e); return responder(500, { error: "No se pudo mandar el aviso" }); }
  }
  const p = limpiar(body);
  const falta = faltante(p);
  if (falta) return responder(400, { error: falta });

  try {
    const c = await comprador(req);
    // Un pedido aparta cartas: sin sesión, tiene que pasar la verificación anti-bots.
    if (!c && !(await turnstileOk(req))) return responder(403, { error: "No pudimos comprobar que no eres un robot. Intenta de nuevo." });
    if (!(await registrar(await huella(req), p, true))) return responder(429, { error: "Demasiados pedidos seguidos. Espera un rato o escríbenos por WhatsApp." });
    const aj = await leerAjustes();
    const precios = await preciosCatalogo(aj);
    for (const i of p.items) {
      i.catalogo = precios && precios.has(i.sku) ? precios.get(i.sku)! : null;
      if (i.catalogo) i.precio = i.catalogo;  // shortcut: cartas sin precio en el catálogo (precio automático) usan el de la página y el correo lo marca
    }
    p.total = p.items.reduce((t, i) => t + i.cantidad * i.precio, 0);
    p.id = await crearPedido(p, c ? c.id : null);
    const transporte = nodemailer.createTransport({
      host: env("SMTP_HOST") || "smtp.gmail.com", port: Number(env("SMTP_PUERTO") || 465), secure: true,
      auth: { user: usuario, pass: clave },
    });
    const enviar = (para: string, m: { asunto: string; html: string; txt: string }, responderA?: string) =>
      transporte.sendMail({ from: { name: TIENDA, address: usuario }, to: para, replyTo: responderA,
        subject: m.asunto, text: m.txt, html: m.html });
    // El pedido ya existe: si un correo falla, se registra y la respuesta sigue siendo un éxito.
    const transferencia = String(aj?.tienda?.transferencia || "").trim().slice(0, 500);
    const envios = await Promise.allSettled([
      enviar(env("AVISO_CORREO") || usuario, correo(p, c), p.correo),
      enviar(p.correo, correoCliente(p, transferencia)),
      avisarPush({ title: `Pedido #${p.id} · ${clp(p.total)}`, tag: `pedido-${p.id}`,
        body: `${p.nombre} · ${p.items.reduce((n, i) => n + i.cantidad, 0)} cartas · ${PAGOS[p.pago] || p.pago}` }),
    ]);
    for (const e of envios) if (e.status === "rejected") console.error("aviso-pedido (correo/push):", e.reason);
    return responder(200, { ok: true, id: p.id, total: p.total, transferencia });
  } catch (e) {
    console.error("aviso-pedido:", e);
    return responder(500, { error: "No pudimos crear el pedido. Intenta de nuevo o escríbenos por WhatsApp." });
  }
});
