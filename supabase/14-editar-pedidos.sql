-- =====================================================================
--  Juaco's MTG Shop: el administrador edita un pedido completo desde el panel (datos, cartas y estado),
--  con historial de cambios y motivo obligatorio al cambiar cartas.
--  Requiere haber corrido antes 11-pendientes-scry.sql y 13-pedidos-a-mano.sql.
--  Pégalo en Supabase > SQL Editor > New query > Run. Se puede correr de nuevo sin perder datos.
--
--  - Todo cambio pasa por editar_pedido(): solo administradores; el total se recalcula con las cartas.
--  - Las cartas apartadas se ajustan por diferencia: lo agregado se aparta (y si el pedido ya está vendido,
--    queda en "Pendientes de bajar en Scry"); lo sacado se libera, primero lo que aún no se bajó en Scry.
--    Lo que ya se había bajado en Scry se devuelve en "devolver" para avisar que hay que subirlo de nuevo.
--  - Cada edición queda en pedido_cambios (antes, después, motivo, quién). Solo lo ve el administrador.
--  - Editar no reinicia el plazo de 7 días del apartado.
-- =====================================================================

create table if not exists public.pedido_cambios (
  id bigint generated always as identity primary key,
  pedido bigint not null references public.pedidos(id) on delete cascade,
  creado timestamptz not null default now(),
  por uuid default auth.uid(),
  motivo text not null default '' check (length(motivo) <= 300),
  antes jsonb not null,
  despues jsonb not null
);
create index if not exists pedido_cambios_pedido_idx on public.pedido_cambios (pedido, creado desc);
alter table public.pedido_cambios enable row level security;
drop policy if exists "pedido_cambios: admin" on public.pedido_cambios;
create policy "pedido_cambios: admin" on public.pedido_cambios for select to authenticated
  using ((select public.es_admin()));
revoke all on public.pedido_cambios from anon, authenticated;
grant select on public.pedido_cambios to authenticated;

-- El contenido (cartas, total, cliente) solo cambia dentro de editar_pedido.
create or replace function public.proteger_pedido() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not public.es_admin() then
    raise exception 'Solo un administrador puede cambiar pedidos';
  end if;
  if coalesce(current_setting('tienda.editando_pedido', true), '') <> 'si' and (
     new.items is distinct from old.items or new.usuario is distinct from old.usuario or new.total is distinct from old.total) then
    raise exception 'El contenido de un pedido se cambia con "Editar" en el panel';
  end if;
  return new;
end $$;

-- Cartas en la forma que guarda la tienda: sku, nombre, detalle, cantidad 1–999, precio ≥ 0.
create or replace function public.normalizar_items(x jsonb) returns jsonb
language sql immutable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'sku', left(i->>'sku', 80), 'nombre', left(coalesce(i->>'nombre', ''), 150), 'detalle', left(coalesce(i->>'detalle', ''), 150),
           'cantidad', (i->>'cantidad')::int, 'precio', coalesce((i->>'precio')::int, 0)) order by n), '[]'::jsonb)
  from jsonb_array_elements(case when jsonb_typeof(x) = 'array' then x else '[]'::jsonb end) with ordinality as e(i, n)
  where coalesce(i->>'sku', '') <> '' and (i->>'cantidad') ~ '^[0-9]{1,3}$' and (i->>'cantidad')::int >= 1
    and coalesce(i->>'precio', '0') ~ '^[0-9]{1,8}$';
$$;

create or replace function public.editar_pedido(p_id bigint, p_datos jsonb, p_motivo text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  viejo public.pedidos; nuevo public.pedidos;
  v_items jsonb; v_total int; motivo text := btrim(coalesce(p_motivo, ''));
  cuenta uuid := nullif(p_datos->>'usuario', '')::uuid;
  v_estado text := coalesce(nullif(p_datos->>'estado', ''), 'pendiente');
  s record; r record; falta int; quita int; devolver jsonb := '[]'::jsonb;
begin
  if not public.es_admin() then raise exception 'Solo un administrador puede editar pedidos' using errcode = '42501'; end if;
  select * into viejo from public.pedidos where id = p_id for update;
  if not found then raise exception 'No existe el pedido #%', p_id using errcode = '22023'; end if;

  v_items := public.normalizar_items(p_datos->'items');
  select coalesce(sum((i->>'cantidad')::int * (i->>'precio')::int), 0) into v_total from jsonb_array_elements(v_items) i;
  if jsonb_array_length(v_items) = 0 then raise exception 'El pedido necesita al menos una carta' using errcode = '22023'; end if;
  if v_items is distinct from public.normalizar_items(viejo.items) and motivo = '' then
    raise exception 'Escribe el motivo del cambio de cartas' using errcode = '22023';
  end if;
  if v_estado not in ('pendiente', 'confirmado', 'pagado', 'enviado', 'entregado', 'cancelado') then
    raise exception 'Estado inválido' using errcode = '22023';
  end if;
  if cuenta is not null and not exists (select 1 from public.perfiles where id = cuenta) then
    raise exception 'Esa cuenta no existe' using errcode = '22023';
  end if;

  perform set_config('tienda.editando_pedido', 'si', true);
  update public.pedidos set
    usuario = cuenta, items = v_items, total = v_total,
    nombre = left(coalesce(p_datos->>'nombre', ''), 120), correo = left(lower(btrim(coalesce(p_datos->>'correo', ''))), 120),
    telefono = left(coalesce(p_datos->>'telefono', ''), 30), comuna = left(coalesce(p_datos->>'comuna', ''), 250),
    nota = left(coalesce(p_datos->>'nota', ''), 300),
    pago = case when p_datos->>'pago' in ('transferencia', 'efectivo', 'tarjeta') then p_datos->>'pago' else '' end
  where id = p_id;
  perform set_config('tienda.editando_pedido', '', true);

  -- Apartado por diferencia (un pedido cancelado no tiene cartas apartadas: al reabrirlo se apartan las nuevas).
  if viejo.estado <> 'cancelado' then
    for s in
      select coalesce(q.sku, h.sku) sku, coalesce(q.n, 0) quiero, coalesce(h.n, 0) tengo
      from (select i->>'sku' sku, sum((i->>'cantidad')::int) n from jsonb_array_elements(v_items) i group by 1) q
      full join (select sku, sum(cantidad) n from public.reservas where pedido = p_id group by 1) h on h.sku = q.sku
    loop
      if s.quiero > s.tengo then
        insert into public.reservas (sku, cantidad, pedido, creado_por) values (s.sku, s.quiero - s.tengo, p_id, auth.uid());
      elsif s.quiero < s.tengo then
        falta := s.tengo - s.quiero;
        for r in select * from public.reservas where pedido = p_id and sku = s.sku
                 order by (bajada is not null), creado desc loop
          exit when falta = 0;
          quita := least(falta, r.cantidad);
          if quita = r.cantidad then delete from public.reservas where id = r.id;
          else update public.reservas set cantidad = cantidad - quita where id = r.id; end if;
          if r.bajada is not null then
            devolver := devolver || jsonb_build_object('sku', s.sku, 'cantidad', quita,
              'nombre', coalesce((select i->>'nombre' from jsonb_array_elements(viejo.items) i where i->>'sku' = s.sku limit 1), s.sku));
          end if;
          falta := falta - quita;
        end loop;
      end if;
    end loop;
  end if;

  -- El estado va aparte para que el trigger de siempre aparte o libere las cartas.
  if v_estado <> viejo.estado then update public.pedidos set estado = v_estado where id = p_id; end if;

  select * into nuevo from public.pedidos where id = p_id;
  insert into public.pedido_cambios (pedido, motivo, antes, despues)
  values (p_id, left(motivo, 300), to_jsonb(viejo), to_jsonb(nuevo));
  return jsonb_build_object('devolver', devolver);
end $$;
revoke all on function public.editar_pedido(bigint, jsonb, text) from public, anon;
grant execute on function public.editar_pedido(bigint, jsonb, text) to authenticated;

notify pgrst, 'reload schema';
