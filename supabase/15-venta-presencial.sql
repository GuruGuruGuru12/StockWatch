-- =====================================================================
--  Juaco's MTG Shop: ventas presenciales desde el panel (cupón y puntos).
--  Requiere haber corrido antes 06-puntos.sql y 14-editar-pedidos.sql.
--  Pégalo en Supabase > SQL Editor > New query > Run. Se puede correr de nuevo sin perder datos.
--
--  - venta_presencial() crea el pedido y descuenta los puntos en un solo paso: si falta saldo, no se crea nada.
--  - total = cartas − cupón − puntos (sin IVA; con tarjeta el panel muestra el total + 19%).
--  - Editar el pedido después mantiene el cupón y los puntos ya usados.
-- =====================================================================

alter table public.pedidos add column if not exists cupon text not null default '';
alter table public.pedidos add column if not exists descuento int not null default 0;  -- cupón en $
alter table public.pedidos add column if not exists puntos int not null default 0;     -- puntos usados ($1 c/u)
alter table public.pedidos drop constraint if exists pedidos_descuentos;
alter table public.pedidos add constraint pedidos_descuentos check (length(cupon) <= 60 and descuento >= 0 and puntos >= 0);

create or replace function public.venta_presencial(p_datos jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_items jsonb; v_sub int; v_desc int; v_pts int; v_id bigint;
  cuenta uuid := nullif(p_datos->>'usuario', '')::uuid;
  v_estado text := coalesce(nullif(p_datos->>'estado', ''), 'entregado');
begin
  if not public.es_admin() then raise exception 'Solo un administrador puede vender' using errcode = '42501'; end if;
  v_items := public.normalizar_items(p_datos->'items');
  if jsonb_array_length(v_items) = 0 then raise exception 'La venta necesita al menos una carta' using errcode = '22023'; end if;
  select coalesce(sum((i->>'cantidad')::int * (i->>'precio')::int), 0) into v_sub from jsonb_array_elements(v_items) i;
  v_desc := least(greatest(coalesce((p_datos->>'descuento')::int, 0), 0), v_sub);
  v_pts := greatest(coalesce((p_datos->>'puntos')::int, 0), 0);
  if v_pts > v_sub - v_desc then raise exception 'Los puntos superan el total' using errcode = '22023'; end if;
  if v_pts > 0 and cuenta is null then raise exception 'Para usar puntos el cliente necesita cuenta' using errcode = '22023'; end if;
  if v_estado not in ('pendiente', 'confirmado', 'pagado', 'enviado', 'entregado') then raise exception 'Estado inválido' using errcode = '22023'; end if;

  insert into public.pedidos (usuario, items, total, cupon, descuento, puntos, nombre, correo, telefono, comuna, nota, pago, estado)
  values (cuenta, v_items, v_sub - v_desc - v_pts, left(btrim(coalesce(p_datos->>'cupon', '')), 60), v_desc, v_pts,
    left(coalesce(p_datos->>'nombre', ''), 120), left(lower(btrim(coalesce(p_datos->>'correo', ''))), 120),
    left(coalesce(p_datos->>'telefono', ''), 30), left(coalesce(p_datos->>'comuna', ''), 250), left(coalesce(p_datos->>'nota', ''), 300),
    case when p_datos->>'pago' in ('transferencia', 'efectivo', 'tarjeta') then p_datos->>'pago' else '' end, v_estado)
  returning id into v_id;
  -- ajustar_puntos rechaza si no alcanza el saldo, y entonces se deshace también el pedido.
  if v_pts > 0 then perform public.ajustar_puntos(cuenta, -v_pts, 'Venta presencial #' || v_id); end if;
  return v_id;
end $$;
revoke all on function public.venta_presencial(jsonb) from public, anon;
grant execute on function public.venta_presencial(jsonb) to authenticated;

-- editar_pedido (SQL 14) recalculaba el total solo con las cartas: ahora resta el cupón y los puntos ya usados.
create or replace function public.mantener_descuentos() returns trigger
language plpgsql set search_path = public as $$
begin
  if coalesce(current_setting('tienda.editando_pedido', true), '') = 'si' and (new.descuento > 0 or new.puntos > 0) then
    new.total := greatest(new.total - new.descuento - new.puntos, 0);
  end if;
  return new;
end $$;
drop trigger if exists mantener_descuentos on public.pedidos;
create trigger mantener_descuentos before update on public.pedidos
  for each row execute function public.mantener_descuentos();

notify pgrst, 'reload schema';
