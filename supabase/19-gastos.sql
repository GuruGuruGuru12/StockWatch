-- =====================================================================
--  High Market TCG: gastos y otros ingresos (pestaña Gastos del panel) y los datos para Google Sheets.
--  Requiere haber corrido antes setup.sql, 15-venta-presencial.sql y 17-ventas-scry.sql.
--  Pégalo en Supabase > SQL Editor > New query > Run. Se puede correr de nuevo sin perder datos.
--
--  Solo un administrador lee y escribe. La hoja de cálculo entra por la función "hoja" con una clave
--  (tabla finanzas), que se ve y se cambia en el panel.
-- =====================================================================

create table if not exists public.gastos (
  id bigint generated always as identity primary key,
  tipo text not null default 'gasto' check (tipo in ('gasto', 'ingreso')),  -- ingreso: vendido fuera de la web y de Scry
  fecha date not null default ((now() at time zone 'America/Santiago')::date),
  monto int not null check (monto > 0),
  categoria text not null check (length(categoria) between 1 and 60),       -- en un ingreso: el canal de venta
  detalle text not null default '' check (length(detalle) <= 300),
  proveedor text not null default '' check (length(proveedor) <= 120),      -- en un ingreso: el cliente
  fijo boolean not null default false,
  metodo text not null default '' check (length(metodo) <= 40),
  documento text not null default '' check (documento in ('', 'Boleta', 'Factura', 'Recibo / Comprobante', 'Sin Documento')),
  numero text not null default '' check (length(numero) <= 40),
  pendiente boolean not null default false,
  creado timestamptz not null default now()
);
create index if not exists gastos_fecha_idx on public.gastos (fecha);

alter table public.gastos enable row level security;
drop policy if exists "gastos: solo admin" on public.gastos;
create policy "gastos: solo admin" on public.gastos for all to authenticated
  using ((select public.es_admin())) with check ((select public.es_admin()));
revoke all on public.gastos from anon, authenticated;
grant select, insert, update, delete on public.gastos to authenticated;

-- Una sola fila: costo estimado de las cartas, clave de la hoja y desde cuándo se cuentan solas las ventas.
create table if not exists public.finanzas (
  id int primary key default 1 check (id = 1),
  costo_pct int not null default 40 check (costo_pct between 0 and 100),
  clave text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
    check (length(clave) between 32 and 128),
  auto_desde date not null default '2026-12-01'  -- antes de esta fecha las ventas van como "Otro ingreso"
);
insert into public.finanzas (id) values (1) on conflict (id) do nothing;
-- Dirección del Apps Script de la hoja (botón "Actualizar Google Sheets"). Aparte: sirve en una base ya instalada.
alter table public.finanzas add column if not exists hoja_url text not null default ''
  check (hoja_url ~ '^(https://script\.google\.com/macros/s/[A-Za-z0-9_-]+/exec)?$');

alter table public.finanzas enable row level security;
drop policy if exists "finanzas: admin lee" on public.finanzas;
create policy "finanzas: admin lee" on public.finanzas for select to authenticated using ((select public.es_admin()));
drop policy if exists "finanzas: admin cambia" on public.finanzas;
create policy "finanzas: admin cambia" on public.finanzas for update to authenticated
  using ((select public.es_admin())) with check ((select public.es_admin()));
revoke all on public.finanzas from anon, authenticated;
grant select on public.finanzas to authenticated;
grant update (costo_pct, clave, hoja_url) on public.finanzas to authenticated;

-- Una fila por venta contada como ingreso. Sin datos del comprador de la web.
-- El filtro de current_user es porque un cliente puede leer sus propios pedidos: aquí no le toca ver nada.
-- (hoja_datos la lee como dueña de la base, sin sesión.)
create or replace view public.ingresos with (security_invoker = true) as
select v.* from (
  select 'WEB-' || p.id as codigo, (p.creado at time zone 'America/Santiago')::date as fecha,
         case when p.comuna = 'Venta presencial' then 'Venta Presencial / Eventos' else 'highmarket.cl' end as canal,
         'Pedido #' || p.id as referencia,
         case when jsonb_typeof(p.items) = 'array' then jsonb_array_length(p.items) || ' ítems' else '' end as detalle,
         initcap(p.pago) as metodo, '' as documento, p.total, false as pendiente
  from public.pedidos p
  where p.estado in ('pagado', 'enviado', 'entregado')
    and (p.creado at time zone 'America/Santiago')::date >= (select auto_desde from public.finanzas)
  union all
  select 'SCRY-' || s.id, (s.pedida at time zone 'America/Santiago')::date, 'Marketplace Scry',
         'Venta Scry #' || s.id,
         case when jsonb_typeof(s.items) = 'array' then jsonb_array_length(s.items) || ' ítems' else '' end,
         '', '', s.total, false
  from public.ventas_scry s
  where (s.pedida at time zone 'America/Santiago')::date >= (select auto_desde from public.finanzas)
  union all
  select 'I-' || g.id, g.fecha, g.categoria, g.proveedor, g.detalle, g.metodo,
         trim(g.documento || ' ' || g.numero), g.monto, g.pendiente
  from public.gastos g where g.tipo = 'ingreso'
) v
where current_user not in ('anon', 'authenticated') or (select public.es_admin());
revoke all on public.ingresos from anon, authenticated;
grant select on public.ingresos to authenticated;

-- Resumen de un mes para el panel.
create or replace function public.finanzas_mes(p_mes date) returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare
  desde date;
  hasta date;
  res jsonb;
begin
  if not public.es_admin() then
    raise exception 'Solo un administrador puede ver las finanzas' using errcode = '42501';
  end if;
  if p_mes is null then
    raise exception 'Mes inválido';
  end if;
  desde := date_trunc('month', p_mes)::date;
  hasta := (desde + interval '1 month')::date;

  with
  i as (select * from public.ingresos where fecha >= desde and fecha < hasta),
  g as (select * from public.gastos where tipo = 'gasto' and fecha >= desde and fecha < hasta)
  select jsonb_build_object(
    'ventas', (select coalesce(sum(total), 0) from i),
    'por_canal', coalesce((select jsonb_agg(t order by t.monto desc, t.canal) from (
      select canal, sum(total) as monto, count(*) as n from i group by canal) t), '[]'),
    'gastos', (select coalesce(sum(monto), 0) from g),
    'compras', (select coalesce(sum(monto), 0) from g where categoria = 'Cartas Inventario'),
    'por_categoria', coalesce((select jsonb_agg(t order by t.monto desc, t.categoria) from (
      select categoria, sum(monto) as monto from g group by categoria) t), '[]'),
    'por_pagar', (select coalesce(sum(monto), 0) from g where pendiente),
    'costo_pct', (select costo_pct from public.finanzas)
  ) into res;
  return res;
end $$;
revoke all on function public.finanzas_mes(date) from public, anon;
grant execute on function public.finanzas_mes(date) to authenticated;

-- Filas de cada pestaña de la hoja de cálculo. Solo la llama la función "hoja" con la clave secreta.
create or replace function public.hoja_datos(p_clave text, p_hoja text, p_ano int) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  meses constant text[] := array['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
    'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  desde date;
  hasta date;
  res jsonb;
begin
  if p_clave is null or not exists (select 1 from public.finanzas where clave = p_clave) then
    raise exception 'Clave incorrecta' using errcode = '42501';
  end if;
  desde := make_date(p_ano, 1, 1);
  hasta := make_date(p_ano + 1, 1, 1);

  if p_hoja = 'gastos' then
    select jsonb_agg(jsonb_build_array(
        'G-' || lpad(id::text, greatest(3, length(id::text)), '0'), fecha, meses[extract(month from fecha)::int],
        categoria, detalle, proveedor, case when fijo then 'Fijo' else 'Variable' end, metodo,
        trim(documento || ' ' || numero), '', '', monto, case when pendiente then 'Pendiente' else 'Pagado' end)
      order by fecha, id) into res
    from public.gastos where tipo = 'gasto' and fecha >= desde and fecha < hasta;

  elsif p_hoja = 'ingresos' then
    select jsonb_agg(jsonb_build_array(
        codigo, fecha, meses[extract(month from fecha)::int], canal, 'Singles / Cartas Sueltas', referencia, detalle,
        metodo, documento, '', '', total, case when pendiente then 'Pendiente' else 'Cobrado' end)
      order by fecha, codigo) into res
    from public.ingresos where fecha >= desde and fecha < hasta;

  elsif p_hoja = 'cartas' then
    with
    ventas as (
      select 'WEB' as origen, id, (creado at time zone 'America/Santiago')::date as fecha,
             case when comuna = 'Venta presencial' then 'Venta Presencial / Eventos' else 'highmarket.cl' end as canal,
             total, items
      from public.pedidos where estado in ('pagado', 'enviado', 'entregado')
      union all
      select 'SCRY', id, (pedida at time zone 'America/Santiago')::date, 'Marketplace Scry', total, items
      from public.ventas_scry
    ),
    lineas as (
      select v.origen, v.id, v.fecha, v.canal, v.total, x.pos,
             coalesce(nullif(trim(x.i->>(case v.origen when 'WEB' then 'nombre' else 'name' end)), ''), '(sin nombre)') as nombre,
             case when (x.i->>(case v.origen when 'WEB' then 'cantidad' else 'quantity' end)) ~ '^\d{1,6}$'
                  then (x.i->>(case v.origen when 'WEB' then 'cantidad' else 'quantity' end))::int else 0 end as cant,
             case when v.origen = 'WEB' then
               case when (x.i->>'cantidad') ~ '^\d{1,6}$' and (x.i->>'precio') ~ '^\d{1,9}$'
                    then (x.i->>'cantidad')::numeric * (x.i->>'precio')::numeric else 0 end
             else case when (x.i->>'subtotal_clp') ~ '^\d{1,9}$' then (x.i->>'subtotal_clp')::numeric else 0 end end as linea
      from ventas v,
           jsonb_array_elements(case when jsonb_typeof(v.items) = 'array' then v.items else '[]'::jsonb end)
             with ordinality x(i, pos)
      where v.fecha >= desde and v.fecha < hasta
    ),
    -- Los precios de las cartas van antes de descuentos: si el total es menor que la suma, se prorratea.
    prorrata as (
      select *, round(linea * coalesce(least(1, total / nullif(sum(linea) over (partition by origen, id), 0)), 1))::bigint as monto
      from lineas
    ),
    costeadas as (
      select p.*, round(p.monto * f.costo_pct / 100.0)::bigint as costo from prorrata p, public.finanzas f
    )
    select jsonb_agg(jsonb_build_array(
        fecha, meses[extract(month from fecha)::int], canal, origen || '-' || id, nombre, cant, monto, costo, monto - costo)
      order by fecha, origen, id, pos) into res
    from costeadas where cant > 0;

  else
    raise exception 'Hoja desconocida';
  end if;
  return coalesce(res, '[]'::jsonb);
end $$;
revoke all on function public.hoja_datos(text, text, int) from public, anon, authenticated;
grant execute on function public.hoja_datos(text, text, int) to service_role;

notify pgrst, 'reload schema';
