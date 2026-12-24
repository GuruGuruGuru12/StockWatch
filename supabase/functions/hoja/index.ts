// Supabase Edge Function "hoja": entrega a Google Sheets, como CSV, los gastos, ingresos y cartas vendidas del año
// (supabase/19-gastos.sql). En una celda: =IMPORTDATA("<URL>/functions/v1/hoja?hoja=gastos&ano=2026&clave=<clave>")
//   hoja   gastos | ingresos | cartas | top (las 15 cartas más vendidas del mes: &mes=1 a 12) | inventario (sin ano)
//   clave  la del panel (Gastos > "Conectar con Google Sheets")
//
// Se despliega con verify_jwt DESACTIVADO (supabase functions deploy hoja --no-verify-jwt): Google Sheets no manda
// ninguna sesión; lo que protege los datos es la clave.
//
// Secreto (opcional): SERVICE_KEY, clave secreta de Supabase; si falta se usa la que Supabase pone sola.
const COLUMNAS: Record<string, number> = { gastos: 13, ingresos: 13, cartas: 9, top: 4, inventario: 5 };
const env = (k: string) => (Deno.env.get(k) || "").trim();

// Un texto que parte con = + - @ tab o salto se lee como fórmula en una hoja: va con un ' delante. Los números no.
function celda(v: unknown) {
  let s = String(v ?? "");
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// IMPORTDATA falla con un texto vacío: sin filas va una con el aviso y las mismas columnas.
function csv(filas: unknown[][], columnas: number, ano: string) {
  const f = filas.length ? filas : [[`Sin registros en ${ano}`, ...Array(columnas - 1).fill("")]];
  return f.map((fila) => fila.map(celda).join(",")).join("\r\n") + "\r\n";
}

const responder = (status: number, cuerpo: string, tipo = "text/plain") =>
  new Response(cuerpo, { status, headers: { "Content-Type": `${tipo}; charset=utf-8`, "Cache-Control": "no-store" } });

// Las 15 cartas más vendidas del mes, desde las filas de "cartas": [puesto, carta, cantidad, monto].
export function top(filas: any[][], mes: number) {
  const por = new Map<string, [string, number, number]>();
  for (const f of filas) {
    if (Number(String(f[0]).slice(5, 7)) !== mes) continue;
    const c = por.get(f[4]) || [f[4], 0, 0];
    c[1] += Number(f[5]); c[2] += Number(f[6]);
    por.set(f[4], c);
  }
  return [...por.values()].sort((a, b) => b[1] - a[1] || b[2] - a[2] || a[0].localeCompare(b[0], "es"))
    .slice(0, 15).map((c, i) => [i + 1, ...c]);
}

// Una fila: [hoy, publicaciones con stock, unidades, valor, promedio mensual de los 6 meses cerrados anteriores].
// shortcut: usa stock.json tal cual, sin los ajustes a mano del panel (precios, cambios, cartas extra), sin reservas
// ni precios de referencia (sin precio vale 0); aplicarlos aquí si el valor se aleja del que muestra la tienda.
export function inventario(js: any, ingresos: any[][], hoy: string) {
  // Mismo formato que lee stock-json.js: por columnas y con valores repetidos en "dic".
  const col = (c: string): number[] => {
    const j = js.cols.indexOf(c), d = js.dic?.[c];
    if (j < 0) throw new Error(`stock.json sin columna ${c}`);
    const v: any[] = js.rows ? js.rows.map((r: any[]) => r[j]) : d ? js.data[j].map((i: number) => d[i]) : js.data[j];
    return v.map((x) => parseInt(String(x || "").replace(/[^\d-]/g, ""), 10) || 0);
  };
  const precio = col("precio");
  let publicaciones = 0, unidades = 0, valor = 0;
  col("cantidad").forEach((n, i) => { if (n > 0) { publicaciones++; unidades += n; valor += precio[i] * n; } });
  const [a, m] = hoy.split("-").map(Number);
  const meses = new Set([1, 2, 3, 4, 5, 6].map((i) => new Date(Date.UTC(a, m - 1 - i, 1)).toISOString().slice(0, 7)));
  const ventas = ingresos.reduce((t, f) => t + (meses.has(String(f[1]).slice(0, 7)) ? Number(f[11]) : 0), 0);
  return [[hoy, publicaciones, unidades, valor, Math.round(ventas / 6)]];
}

class ClaveMala extends Error {}
// Filas de rpc/hoja_datos, que es también quien revisa la clave.
async function datos(clave: string, hoja: string, ano: number) {
  const url = env("SUPABASE_URL"), llave = env("SERVICE_KEY") || env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !llave) throw new Error("Falta SUPABASE_URL o la clave secreta");
  const h: Record<string, string> = { apikey: llave, "Content-Type": "application/json" };
  if (llave.startsWith("eyJ")) h.Authorization = `Bearer ${llave}`;  // la service_role antigua es un JWT
  const r = await fetch(`${url}/rest/v1/rpc/hoja_datos`, { method: "POST", headers: h,
    body: JSON.stringify({ p_clave: clave, p_hoja: hoja, p_ano: ano }), signal: AbortSignal.timeout(15000) });
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    if (e.code === "42501" && e.message === "Clave incorrecta") throw new ClaveMala();
    throw new Error(`hoja_datos ${r.status} ${e.code || ""}`);
  }
  return await r.json();
}

Deno.serve(async (req) => {
  const q = new URL(req.url).searchParams;
  const hoja = q.get("hoja") || "", ano = q.get("ano") || "", clave = q.get("clave") || "";
  const mes = q.get("mes") || "";
  if (!Object.hasOwn(COLUMNAS, hoja) || (hoja !== "inventario" && !/^20\d\d$/.test(ano)) || !/^[0-9a-f]{32,128}$/.test(clave) ||
      (hoja === "top" && !/^(0?[1-9]|1[0-2])$/.test(mes))) {
    return responder(400, "Faltan datos o están mal: hoja (gastos, ingresos, cartas, top o inventario), ano, clave y, en top, mes (1 a 12).");
  }
  try {
    let filas;
    if (hoja === "inventario") {
      const hoy = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago" }).format(new Date());
      const a = Number(hoy.slice(0, 4));
      const ingresos = (await Promise.all([a - 1, a].map((x) => datos(clave, "ingresos", x)))).flat();  // antes que nada: la clave
      const r = await fetch("https://highmarket.cl/stock.json", { signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error(`stock.json ${r.status}`);
      filas = inventario(await r.json(), ingresos, hoy);
    } else {
      filas = await datos(clave, hoja === "top" ? "cartas" : hoja, Number(ano));
      if (hoja === "top") filas = top(filas, Number(mes));
    }
    return responder(200, csv(filas, COLUMNAS[hoja], ano), "text/csv");
  } catch (e) {
    if (e instanceof ClaveMala) return responder(403, "Clave incorrecta.");
    console.error("hoja:", hoja, ano, (e as Error).message);
    return responder(502, "No se pudieron leer los datos. Intenta de nuevo.");
  }
});
