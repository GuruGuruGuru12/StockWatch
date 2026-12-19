-- =====================================================================
--  Juaco's MTG Shop: avisos en el celular (notificaciones) de cada pedido nuevo.
--  Pégalo en Supabase > SQL Editor > New query > Run. Se puede correr de nuevo sin perder datos.
--
--  Solo la función "aviso-pedido" (con la clave secreta) lee y escribe estas tablas:
--  push_subs guarda los celulares del panel que activaron los avisos (botón "Activar avisos").
--  push_claves guarda las claves VAPID; la función las crea sola la primera vez.
-- =====================================================================

create table if not exists public.push_subs (
  endpoint text primary key check (endpoint like 'https://%' and length(endpoint) <= 1000),
  p256dh text not null check (length(p256dh) <= 200),
  auth text not null check (length(auth) <= 100),
  usuario uuid not null,
  creado timestamptz not null default now()
);
alter table public.push_subs enable row level security;
revoke all on public.push_subs from anon, authenticated;

create table if not exists public.push_claves (
  id int primary key default 1 check (id = 1),
  claves jsonb not null
);
alter table public.push_claves enable row level security;
revoke all on public.push_claves from anon, authenticated;
