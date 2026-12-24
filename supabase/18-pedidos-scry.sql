-- =====================================================================
--  High Market TCG: pedidos de Scry en la pestaña Pedidos del panel, y compras propias en Scry.
--  Requiere haber corrido antes 17-ventas-scry.sql.
--  Pégalo en Supabase > SQL Editor > New query > Run. Se puede correr de nuevo sin perder datos.
--
--  Lo llena ventas_scry.py con la clave secreta. Desde la página solo lo lee un administrador.
-- =====================================================================

alter table public.ventas_scry
  add column if not exists referencia text,                 -- la que se ve en Scry, ej. MPS-72
  add column if not exists estado text,                     -- tal como lo escribe Scry, ej. "Coordinando entrega"
  add column if not exists envio jsonb,                     -- seguimiento de Blue Express; vacío si no hay
  add column if not exists sin_leer int not null default 0; -- mensajes del comprador sin leer (el texto no se guarda)

create table if not exists public.compras_scry (
  id bigint primary key,
  referencia text,
  total int not null,
  pedida date
);
alter table public.compras_scry enable row level security;
drop policy if exists "compras_scry: admin lee" on public.compras_scry;
create policy "compras_scry: admin lee" on public.compras_scry
  for select to authenticated using ((select public.es_admin()));
revoke all on public.compras_scry from anon, authenticated;
grant select on public.compras_scry to authenticated;
grant select, insert, update, delete on public.compras_scry to service_role;

notify pgrst, 'reload schema';
