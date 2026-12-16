-- =====================================================================
--  Juaco's MTG Shop: pedidos creados en la tienda (también sin cuenta).
--  Requiere haber corrido antes setup.sql y 07-reservas-y-avisos.sql.
--  Pégalo en Supabase > SQL Editor > New query > Run. Se puede correr de nuevo sin perder datos.
--
--  1. Los pedidos los crea la función "aviso-pedido" (con o sin cuenta), con correo, teléfono y forma de pago.
--  2. Al crearse, sus cartas quedan apartadas mientras el pedido está Pendiente o Confirmado,
--     hasta 7 días. Pasado ese plazo sin pago, vuelven solas a la tienda.
--  3. Al pasar a Pagado, Enviado o Entregado, el apartado dura "horas" (config.js > horasReserva)
--     desde ese momento, mientras lo descuentas en Scry y la sincronización lo trae.
-- =====================================================================

alter table public.pedidos alter column usuario drop not null;  -- vacío = pedido de invitado
alter table public.pedidos add column if not exists correo text not null default '';
alter table public.pedidos add column if not exists telefono text not null default '';
alter table public.pedidos add column if not exists pago text not null default '';
alter table public.pedidos drop constraint if exists pedidos_contacto;
alter table public.pedidos add constraint pedidos_contacto check (
  length(correo) <= 120 and length(telefono) <= 30 and pago in ('', 'transferencia', 'efectivo', 'tarjeta')
) not valid;
-- Solo la función crea pedidos (verifica anti-bots y precios); nadie los inserta directo desde el navegador.
drop policy if exists "pedidos: crear los propios" on public.pedidos;

-- Aparta las cartas al crear el pedido (los creados por clientes con cuenta también).
create or replace function public.apartar_pedido(p public.pedidos) returns void
language sql security definer set search_path = public as $$
  insert into public.reservas (sku, cantidad, pedido, creado_por)
  select left(i->>'sku', 80), least(greatest((i->>'cantidad')::int, 1), 999), p.id, auth.uid()
  from jsonb_array_elements(p.items) as i
  where coalesce(i->>'sku', '') <> '' and (i->>'cantidad') ~ '^[0-9]{1,6}$';
$$;
revoke all on function public.apartar_pedido(public.pedidos) from public, anon, authenticated;

create or replace function public.reservar_pedido_nuevo() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.estado <> 'cancelado' then perform public.apartar_pedido(new); end if;
  return new;
end $$;
revoke all on function public.reservar_pedido_nuevo() from public, anon, authenticated;
drop trigger if exists reservar_pedido_nuevo on public.pedidos;
create trigger reservar_pedido_nuevo after insert on public.pedidos
  for each row execute function public.reservar_pedido_nuevo();

-- Al cancelar se liberan; al reabrir se vuelven a apartar; al pasar a vendido el reloj de "horas" parte de cero.
create or replace function public.reservar_pedido() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.estado = 'cancelado' then
    delete from public.reservas where pedido = new.id;
  elsif not exists (select 1 from public.reservas where pedido = new.id) then
    perform public.apartar_pedido(new);
  end if;
  if new.estado in ('pagado', 'enviado', 'entregado') and old.estado not in ('pagado', 'enviado', 'entregado') then
    update public.reservas set creado = now() where pedido = new.id;
  end if;
  return new;
end $$;
revoke all on function public.reservar_pedido() from public, anon, authenticated;

-- Lo que lee la tienda: unidades apartadas por SKU.
create or replace function public.stock_reservado(horas int default 12)
returns table (sku text, cantidad int)
language sql stable security definer set search_path = public as $$
  select r.sku, sum(r.cantidad)::int
  from public.reservas r left join public.pedidos p on p.id = r.pedido
  where case when p.estado in ('pendiente', 'confirmado') then p.creado > now() - interval '7 days'
             else r.creado > now() - make_interval(hours => least(greatest(coalesce(horas, 12), 1), 72)) end
  group by r.sku;
$$;
revoke all on function public.stock_reservado(int) from public;
grant execute on function public.stock_reservado(int) to anon, authenticated;

-- Los pedidos de clientes con cuenta que ya estaban pendientes quedan apartados desde ahora.
insert into public.reservas (sku, cantidad, pedido)
select left(i->>'sku', 80), least(greatest((i->>'cantidad')::int, 1), 999), p.id
from public.pedidos p, jsonb_array_elements(p.items) i
where p.estado in ('pendiente', 'confirmado') and p.creado > now() - interval '7 days'
  and not exists (select 1 from public.reservas r where r.pedido = p.id)
  and coalesce(i->>'sku', '') <> '' and (i->>'cantidad') ~ '^[0-9]{1,6}$';

notify pgrst, 'reload schema';
