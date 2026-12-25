// Supabase Edge Function "sync-scry": el botón "Sincronizar ahora" del panel. Lanza la GitHub Action que lee Scry
// (.github/workflows/sync-scry.yml) y dice en qué etapa va. Solo para administradores.
//   POST               → { id, enCurso }  (si ya hay una corriendo, devuelve esa en vez de lanzar otra)
//   GET  ?id=<corrida> → { etapa: "cola" | "leer" | "guardar" | "publicar" | "listo" | "error", cancelada, resumen, url }
//
// Secreto (Edge Functions > Secrets):
//   GITHUB_SYNC_TOKEN  token "fine-grained" de GitHub, solo sobre este repositorio y solo con Actions: Read and write.
//                      Nunca llega al navegador.
const REPO = "GuruGuruGuru12/StockWatch";
const WORKFLOW = "actions/workflows/sync-scry.yml";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info",
};
const responder = (status: number, data: unknown) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json" } });

class Falla extends Error {
  constructor(public status: number, mensaje: string) { super(mensaje); }
}

async function gh(ruta: string, cuerpo?: unknown) {
  const r = await fetch(`https://api.github.com/repos/${REPO}/${ruta}`, {
    method: cuerpo ? "POST" : "GET", body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "sync-scry",
      Authorization: `Bearer ${(Deno.env.get("GITHUB_SYNC_TOKEN") || "").trim()}` },
    signal: AbortSignal.timeout(15000),
  });
  if (r.ok) return r.status === 204 ? null : r.json();
  console.error("GitHub", r.status, ruta, (await r.text()).slice(0, 300));
  if (r.status === 401) throw new Falla(502, "El token de GitHub venció o no sirve: crea otro y reemplaza GITHUB_SYNC_TOKEN en Supabase.");
  if (r.status === 403) throw new Falla(502, "GitHub rechazó el token: revisa que tenga permiso \"Actions: Read and write\" sobre el repositorio.");
  throw new Falla(r.status === 404 ? 404 : 502, `GitHub respondió ${r.status}.`);
}

// La base decide con la sesión de quien llama (es_admin, supabase/setup.sql).
async function esAdmin(req: Request) {
  const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/rpc/es_admin`, { method: "POST", body: "{}",
    headers: { apikey: Deno.env.get("SUPABASE_ANON_KEY") || "", Authorization: req.headers.get("authorization") || "", "Content-Type": "application/json" } });
  return r.ok && (await r.json()) === true;
}

async function lanzar() {
  const { workflow_runs } = await gh(`${WORKFLOW}/runs?branch=main&per_page=10`);
  const activas = workflow_runs.filter((r: any) => r.status !== "completed");
  const activa = activas.find((r: any) => r.status === "in_progress") || activas[0];
  if (activa) return { id: activa.id, enCurso: true };
  const r = await gh(`${WORKFLOW}/dispatches`, { ref: "main", inputs: { rapido: "true" }, return_run_details: true });
  return { id: r.workflow_run_id, enCurso: false };
}

async function avance(id: string) {
  const run = await gh(`actions/runs/${id}`);
  if (!String(run.path).startsWith(".github/workflows/sync-scry.yml")) throw new Falla(404, "Esa corrida no es de Scry.");
  const { jobs } = await gh(`actions/runs/${id}/jobs`);
  const sync = jobs.find((j: any) => j.name === "sync");
  const pasos = sync?.steps || [];
  const paso = (nombre: string) => pasos.find((p: any) => p.name.startsWith(nombre)) || {};
  const leer = paso("Leer tienda"), guardar = paso("Guardar cambios");
  const base = { url: run.html_url };

  if (guardar.conclusion !== "success") {
    if (run.status === "completed") return { ...base, etapa: "error", cancelada: run.conclusion === "cancelled" };
    if (leer.conclusion === "success") return { ...base, etapa: "guardar" };
    return { ...base, etapa: sync?.status === "in_progress" ? "leer" : "cola" };
  }
  // Ya guardó. Sin commit nuevo no había nada que cambiar; con commit, falta que el job "publicar" lo suba a Cloudflare.
  // El commit puede traer solo páginas de cartas (sin stock.json), así que se busca por su mensaje; el más antiguo es el de esta corrida.
  const commit = (await gh(`commits?sha=main&since=${guardar.started_at}&per_page=100`)).reverse()
    .find((c: any) => c.commit.message.startsWith("Stock actualizado desde Scry"));
  if (!commit) return { ...base, etapa: "listo", resumen: "Sin cambios: la web ya estaba igual a Scry." };
  const resumen = String(commit.commit.message).split("\n")[2] || "";
  const publicar = jobs.find((j: any) => j.name.startsWith("publicar"));
  if (publicar?.conclusion === "success") return { ...base, etapa: "listo", resumen };
  if (run.status === "completed") return { ...base, etapa: "error", cancelada: run.conclusion === "cancelled", resumen };
  return { ...base, etapa: "publicar", resumen };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    if (!(await esAdmin(req))) return responder(403, { error: "Solo un administrador puede sincronizar." });
    if (!Deno.env.get("GITHUB_SYNC_TOKEN")) return responder(503, { error: "Falta el secreto GITHUB_SYNC_TOKEN en Supabase (ver LEEME-sync.md)." });
    if (req.method === "POST") return responder(200, await lanzar());
    const id = new URL(req.url).searchParams.get("id") || "";
    if (!/^\d{1,20}$/.test(id)) return responder(400, { error: "Falta el número de la corrida." });
    return responder(200, await avance(id));
  } catch (e) {
    if (e instanceof Falla) return responder(e.status, { error: e.message });
    console.error(e);
    return responder(502, { error: "No se pudo conectar con GitHub. Intenta de nuevo." });
  }
});
