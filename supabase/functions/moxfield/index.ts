// Supabase Edge Function "moxfield": lee un mazo público de Moxfield para la pestaña Importar del panel.
// Moxfield no deja que el navegador lea sus mazos directo (CORS), así que este paso lo hace el servidor.
// Uso: GET /functions/v1/moxfield?link=https://moxfield.com/decks/<id>  →  { nombre, lineas: "4 Lightning Bolt (2XM) 117 *F*\n…" }
// Sin secretos. Publicada con verify_jwt: pide la sesión de Supabase (el panel la manda).
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info",
};
const responder = (status: number, data: unknown) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// Zonas del mazo que se importan (sin maybeboard ni tokens)
const ZONAS = ["commanders", "companions", "mainboard", "sideboard", "signatureSpells", "attractions", "stickers", "contraptions", "planes", "schemes"];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const link = new URL(req.url).searchParams.get("link") || "";
  const id = (/moxfield\.com\/decks\/([A-Za-z0-9_-]{5,40})/.exec(link) || /^([A-Za-z0-9_-]{5,40})$/.exec(link.trim()) || [])[1];
  if (!id) return responder(400, { error: "Ese link no parece de un mazo de Moxfield (moxfield.com/decks/…)." });

  let r: Response;
  try {
    r = await fetch(`https://api2.moxfield.com/v3/decks/all/${id}`, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    return responder(502, { error: "No se pudo conectar con Moxfield. Intenta de nuevo." });
  }
  if (r.status === 404) return responder(404, { error: "Moxfield no encontró ese mazo. ¿Es público?" });
  if (!r.ok) return responder(502, { error: `Moxfield respondió ${r.status}. Prueba exportando el mazo como texto y pegándolo.` });

  const deck = await r.json().catch(() => null);
  const boards = deck?.boards || {};
  const lineas: string[] = [];
  for (const z of ZONAS) {
    for (const e of Object.values(boards[z]?.cards || {}) as any[]) {
      const c = e?.card || {};
      const nombre = String(c.name || "").replace(/[\r\n]+/g, " ").trim();
      if (!nombre) continue;  // también salta entradas nulas, así e.finish más abajo es seguro
      const set = String(c.set || "").toUpperCase();
      const marca = e.finish === "foil" ? " *F*" : e.finish === "etched" ? " *E*" : "";
      lineas.push(`${Math.max(1, Number(e.quantity) || 1)} ${nombre}${set ? ` (${set})${c.cn ? " " + c.cn : ""}` : ""}${marca}`);
    }
  }
  if (!lineas.length) return responder(422, { error: "El mazo no tiene cartas (o Moxfield cambió su formato)." });
  return responder(200, { nombre: String(deck?.name || ""), lineas: lineas.join("\n") });
});
