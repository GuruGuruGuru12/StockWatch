-- =====================================================================
--  High Market TCG: ventas pagadas de Scry para la pestaña Métricas del panel.
--  Requiere haber corrido antes setup.sql.
--  Pégalo en Supabase > SQL Editor > New query > Run. Se puede correr de nuevo sin perder datos.
--
--  La tabla la llena la GitHub Action ventas-scry.yml con la clave secreta. Desde la página solo la lee un
--  administrador, y nadie la edita. No guarda datos del comprador (la API de Scry no los entrega).
-- =====================================================================

create table if not exists public.ventas_scry (
  id bigint primary key,       -- número de la venta en Scry
  total int not null,
  pedida timestamptz,
  actualizada text,            -- tal como la entrega Scry: solo se compara para saber si la venta cambió
  items jsonb                  -- vacío = todavía falta traer sus cartas
);
create index if not exists ventas_scry_pedida_idx on public.ventas_scry (pedida);

alter table public.ventas_scry enable row level security;
drop policy if exists "ventas_scry: admin lee" on public.ventas_scry;
create policy "ventas_scry: admin lee" on public.ventas_scry
  for select to authenticated using ((select public.es_admin()));
revoke all on public.ventas_scry from anon, authenticated;
grant select on public.ventas_scry to authenticated;
grant select, insert, update, delete on public.ventas_scry to service_role;

-- Mismos períodos que metricas_tienda (04-metricas.sql), para poder sumar los dos canales.
create or replace function public.metricas_scry(dias int default 30) returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare
  tz constant text := 'America/Santiago';
  desde timestamptz;
  previo timestamptz;
  res jsonb;
begin
  if not public.es_admin() then
    raise exception 'Solo un administrador puede ver las métricas' using errcode = '42501';
  end if;
  if dias is not null and (dias < 1 or dias > 3660) then
    raise exception 'Período inválido';
  end if;
  desde := case when dias is null then null
                else date_trunc('day', now() at time zone tz) at time zone tz - make_interval(days => dias - 1) end;
  previo := desde - make_interval(days => dias);

  with v as (select * from public.ventas_scry where desde is null or pedida >= desde),
  cartas as (
    select i->>'name' as nombre, (i->>'quantity')::int as cant, coalesce((i->>'subtotal_clp')::bigint, 0) as monto
    from v, jsonb_array_elements(coalesce(v.items, '[]'::jsonb)) i
  )
  select jsonb_build_object(
    'ventas', (select coalesce(sum(total), 0) from v),
    'pedidos', (select count(*) from v),
    'sin_detalle', (select count(*) from v where items is null),
    'unidades', (select coalesce(sum(cant), 0) from cartas),
    'ventas_antes', case when previo is null then null else
      (select coalesce(sum(total), 0) from public.ventas_scry where pedida >= previo and pedida < desde) end,
    'top_cartas', coalesce((select jsonb_agg(t) from (
      select nombre, sum(cant) as unidades, sum(monto) as monto from cartas
      group by nombre order by sum(cant) desc, sum(monto) desc limit 10) t), '[]')
  ) into res;
  return res;
end $$;
revoke all on function public.metricas_scry(int) from public, anon;
grant execute on function public.metricas_scry(int) to authenticated;

notify pgrst, 'reload schema';
