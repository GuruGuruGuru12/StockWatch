-- =====================================================================
--  Juaco's MTG Shop: métricas para el Dashboard del panel de administrador.
--  Requiere haber corrido antes setup.sql y 02-mi-cuenta.sql.
--  Pégalo en Supabase > SQL Editor > New query > Run. Se puede correr de nuevo.
--  No crea tablas ni cambia datos: solo agrega una función de lectura.
--
--  Seguridad: la función corre con los permisos de quien la llama (security invoker),
--  así que las políticas de seguridad por fila siguen aplicando, y además rechaza
--  a cualquiera que no sea administrador antes de calcular nada.
-- =====================================================================

create or replace function public.metricas_tienda(dias int default 30) returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare
  tz constant text := 'America/Santiago';
  desde timestamptz;
  previo timestamptz;
  por_mes boolean;
  res jsonb;
begin
  if not public.es_admin() then
    raise exception 'Solo un administrador puede ver las métricas' using errcode = '42501';
  end if;
  if dias is not null and (dias < 1 or dias > 3660) then
    raise exception 'Período inválido';
  end if;

  desde := case when dias is null then '-infinity'::timestamptz
                else date_trunc('day', now() at time zone tz) at time zone tz - make_interval(days => dias - 1) end;
  previo := case when dias is null then null else desde - make_interval(days => dias) end;
  por_mes := dias is null or dias > 90;

  with
  p as (select * from public.pedidos where creado >= desde),
  vivos as (select * from p where estado <> 'cancelado'),
  cobrados as (select * from p where estado in ('pagado', 'enviado', 'entregado')),
  ant as (select * from public.pedidos where previo is not null and creado >= previo and creado < desde),
  items as (
    select coalesce(nullif(trim(i->>'nombre'), ''), '(sin nombre)') as nombre,
           case when (i->>'cantidad') ~ '^\d{1,6}$' then (i->>'cantidad')::int else 0 end as cant,
           case when (i->>'precio') ~ '^\d{1,9}$' then (i->>'precio')::bigint else 0 end as precio
    from vivos, jsonb_array_elements(case when jsonb_typeof(vivos.items) = 'array' then vivos.items else '[]'::jsonb end) i
  ),
  serie as (
    select date_trunc(case when por_mes then 'month' else 'day' end, creado at time zone tz)::date as dia,
           count(*) as pedidos, coalesce(sum(total), 0) as monto
    from vivos group by 1
  )
  select jsonb_build_object(
    'dias', dias,
    'desde', case when dias is null then null else desde end,
    'agrupado', case when por_mes then 'mes' else 'dia' end,
    'resumen', jsonb_build_object(
      'pedidos', (select count(*) from vivos),
      'monto_pedidos', (select coalesce(sum(total), 0) from vivos),
      'ventas', (select coalesce(sum(total), 0) from cobrados),
      'pedidos_cobrados', (select count(*) from cobrados),
      'cancelados', (select count(*) from p where estado = 'cancelado'),
      'unidades', (select coalesce(sum(cant), 0) from items),
      'compradores', (select count(distinct usuario) from vivos),
      'pendientes', (select count(*) from public.pedidos where estado = 'pendiente'),
      'clientes_total', (select count(*) from public.perfiles where rol = 'cliente'),
      'clientes_nuevos', (select count(*) from public.perfiles where rol = 'cliente' and creado >= desde),
      'recurrentes', (select count(*) from (select usuario from public.pedidos where estado <> 'cancelado'
                                            group by usuario having count(*) >= 2) r),
      'deseadas', (select count(*) from public.deseadas)
    ),
    'anterior', case when previo is null then null else jsonb_build_object(
      'pedidos', (select count(*) from ant where estado <> 'cancelado'),
      'monto_pedidos', (select coalesce(sum(total), 0) from ant where estado <> 'cancelado'),
      'ventas', (select coalesce(sum(total), 0) from ant where estado in ('pagado', 'enviado', 'entregado')),
      'clientes_nuevos', (select count(*) from public.perfiles where rol = 'cliente' and creado >= previo and creado < desde)
    ) end,
    'serie', coalesce((select jsonb_agg(jsonb_build_object('dia', dia, 'pedidos', pedidos, 'monto', monto) order by dia) from serie), '[]'),
    'estados', coalesce((select jsonb_object_agg(estado, jsonb_build_object('n', n, 'monto', monto))
                         from (select estado, count(*) n, coalesce(sum(total), 0) monto from p group by estado) e), '{}'),
    'top_cartas', coalesce((select jsonb_agg(t) from (
                    select nombre, sum(cant) as unidades, sum(cant * precio) as monto
                    from items group by nombre having sum(cant) > 0 order by sum(cant) desc, sum(cant * precio) desc limit 10) t), '[]'),
    'top_clientes', coalesce((select jsonb_agg(t) from (
                    select coalesce(nullif(pf.nombre, ''), pf.email, '(cuenta borrada)') as nombre, pf.email,
                           count(*) as pedidos, sum(v.total) as monto
                    from vivos v left join public.perfiles pf on pf.id = v.usuario
                    group by pf.nombre, pf.email order by sum(v.total) desc limit 5) t), '[]'),
    'top_deseadas', coalesce((select jsonb_agg(t) from (
                    select trim(nombre) as nombre, count(*) as clientes
                    from public.deseadas group by trim(nombre) order by count(*) desc, trim(nombre) limit 5) t), '[]')
  ) into res;
  return res;
end $$;

revoke all on function public.metricas_tienda(int) from public, anon;
grant execute on function public.metricas_tienda(int) to authenticated;
