// Supabase Edge Function "hoja": entrega a Google Sheets, como CSV, los gastos, ingresos y cartas vendidas del año
// (supabase/19-gastos.sql). En una celda: =IMPORTDATA("<URL>/functions/v1/hoja?hoja=gastos&ano=2026&clave=<clave>")
//   hoja   gastos | ingresos | cartas
//   clave  la del panel (Gastos > "Conectar con Google Sheets")
//
// Se despliega con verify_jwt DESACTIVADO (supabase functions deploy hoja --no-verify-jwt): Google Sheets no manda
// ninguna sesión; lo que protege los datos es la clave.
//
// Secreto (opcional): SERVICE_KEY, clave secreta de Supabase; si falta se usa la que Supabase pone sola.
const COLUMNAS: Record<string, number> = { gastos: 13, ingresos: 13, cartas: 9 };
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

Deno.serve(async (req) => {
  const q = new URL(req.url).searchParams;
  const hoja = q.get("hoja") || "", ano = q.get("ano") || "", clave = q.get("clave") || "";
  if (!Object.hasOwn(COLUMNAS, hoja) || !/^20\d\d$/.test(ano) || !/^[0-9a-f]{32,128}$/.test(clave)) {
    return responder(400, "Faltan datos o están mal: hoja (gastos, ingresos o cartas), ano y clave.");
  }
  try {
    const url = env("SUPABASE_URL"), llave = env("SERVICE_KEY") || env("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !llave) throw new Error("Falta SUPABASE_URL o la clave secreta");
    const h: Record<string, string> = { apikey: llave, "Content-Type": "application/json" };
    if (llave.startsWith("eyJ")) h.Authorization = `Bearer ${llave}`;  // la service_role antigua es un JWT
    const r = await fetch(`${url}/rest/v1/rpc/hoja_datos`, { method: "POST", headers: h,
      body: JSON.stringify({ p_clave: clave, p_hoja: hoja, p_ano: Number(ano) }), signal: AbortSignal.timeout(15000) });
    if (!r.ok) {
      const e = await r.json().catch(() => ({}));
      if (e.code === "42501" && e.message === "Clave incorrecta") return responder(403, "Clave incorrecta.");
      throw new Error(`hoja_datos ${r.status} ${e.code || ""}`);
    }
    return responder(200, csv(await r.json(), COLUMNAS[hoja], ano), "text/csv");
  } catch (e) {
    console.error("hoja:", hoja, ano, (e as Error).message);
    return responder(502, "No se pudieron leer los datos. Intenta de nuevo.");
  }
});
