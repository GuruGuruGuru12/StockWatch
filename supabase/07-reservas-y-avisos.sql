-- =====================================================================
--  Juaco's MTG Shop: stock reservado por pedidos confirmados y avisos de cartas deseadas.
--  Requiere haber corrido antes setup.sql, 02-mi-cuenta.sql y 05-lista-deseados.sql.
--  Pégalo en Supabase > SQL Editor > New query > Run. Se puede correr de nuevo sin perder datos.
--
--  1. Reservas: cuando un pedido pasa a Confirmado (o Pagado, Enviado, Entregado), sus cartas
--     quedan reservadas y la tienda las descuenta del stock por unas horas, mientras tú las
--     descuentas en Scry y la sincronización lo trae. Si el pedido se cancela, la reserva se borra.
--     El panel también puede reservar a mano ventas hechas sin cuenta (botón "Vendí 1").
--  2. Avisos: la columna deseadas.avisada guarda cuándo se le avisó al cliente que su carta llegó,
--     para no repetir el correo. La llena la GitHub Action (avisar_deseadas.py).
--
--  Seguridad: la tienda solo puede leer cuántas unidades de cada SKU están reservadas
--  (función stock_reservado), nunca quién las pidió. Solo un administrador crea o borra reservas.
-- =====================================================================

create table if not exists public.reservas (
  id bigint generated always as identity primary key,
  sku text not null check (length(sku) between 1 and 80),
  cantidad int not null check (cantidad between 1 and 999),
  pedido bigint references public.pedidos(id) on delete cascade,  -- vacío = reserva hecha a mano
  creado_por uuid references auth.users(id) on delete set null,
  creado timestamptz not null default now()
);
create index if not exists reservas_creado_idx on public.reservas (creado desc);
create index if not exists reservas_pedido_idx on public.reservas (pedido);

alter table public.reservas enable row level security;
drop policy if exists "reservas: admin" on public.reservas;
create policy "reservas: admin" on public.reservas
  for all using (public.es_admin()) with check (public.es_admin());
revoke all on public.reservas from anon, authenticated;
grant select, insert, delete on public.reservas to authenticated;

-- Al confirmar un pedido se reservan sus cartas (una sola vez por pedido). Al cancelarlo se liberan.
create or replace function public.reservar_pedido() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.estado = 'cancelado' then
    delete from public.reservas where pedido = new.id;
  elsif new.estado in ('confirmado', 'pagado', 'enviado', 'entregado')
        and old.estado in ('pendiente', 'cancelado')
        and not exists (select 1 from public.reservas where pedido = new.id) then
    insert into public.reservas (sku, cantidad, pedido, creado_por)
    select left(i->>'sku', 80), least(greatest((i->>'cantidad')::int, 1), 999), new.id, auth.uid()
    from jsonb_array_elements(new.items) as i
    where coalesce(i->>'sku', '') <> '' and (i->>'cantidad') ~ '^[0-9]+$';
  end if;
  return new;
end $$;
drop trigger if exists reservar_pedido on public.pedidos;
create trigger reservar_pedido after update of estado on public.pedidos
  for each row when (old.estado is distinct from new.estado)
  execute function public.reservar_pedido();

-- Lo que lee la tienda: unidades reservadas por SKU en las últimas "horas" (entre 1 y 72).
create or replace function public.stock_reservado(horas int default 12)
returns table (sku text, cantidad int)
language sql stable security definer set search_path = public as $$
  select r.sku, sum(r.cantidad)::int
  from public.reservas r
  where r.creado > now() - make_interval(hours => least(greatest(coalesce(horas, 12), 1), 72))
  group by r.sku;
$$;
revoke all on function public.stock_reservado(int) from public;
grant execute on function public.stock_reservado(int) to anon, authenticated;

-- Avisos de cartas deseadas: cuándo se avisó por correo (vacío = todavía no).
alter table public.deseadas add column if not exists avisada timestamptz;

-- Que PostgREST vea la tabla, la función y la columna nuevas sin esperar.
notify pgrst, 'reload schema';
