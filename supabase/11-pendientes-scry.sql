-- =====================================================================
--  Juaco's MTG Shop: cartas vendidas pendientes de bajar en Scry.
--  Requiere haber corrido antes 10-pedidos-en-la-tienda.sql.
--  Pégalo en Supabase > SQL Editor > New query > Run. Se puede correr de nuevo sin perder datos.
--
--  Una venta (pedido Pagado/Enviado/Entregado, o "Vendí 1" del panel) queda en la lista "Pendientes de bajar
--  en Scry" del panel hasta que marcas "Listo". Mientras tanto la tienda la sigue apartando; desde que marcas
--  "Listo", "horas" más (config.js > horasReserva), lo que tarda la sincronización en traer el cambio de Scry.
-- =====================================================================

alter table public.reservas add column if not exists bajada timestamptz;  -- cuándo se marcó "Listo, bajada en Scry"
grant update (bajada) on public.reservas to authenticated;  -- la política "reservas: admin" deja hacerlo solo al admin

-- Las ventas de antes de este cambio siguen como hasta ahora: cuentan "horas" desde que se crearon.
update public.reservas r set bajada = r.creado
where r.bajada is null and not exists (
  select 1 from public.pedidos p where p.id = r.pedido and p.estado in ('pendiente', 'confirmado'));

create or replace function public.stock_reservado(horas int default 12)
returns table (sku text, cantidad int)
language sql stable security definer set search_path = public as $$
  select r.sku, sum(r.cantidad)::int
  from public.reservas r left join public.pedidos p on p.id = r.pedido
  where case when p.estado in ('pendiente', 'confirmado') then p.creado > now() - interval '7 days'
             when r.bajada is not null then r.bajada > now() - make_interval(hours => least(greatest(coalesce(horas, 12), 1), 72))
             -- shortcut: una venta nunca marcada deja de contar a los 30 días; si pasa seguido, avisar en el panel
             else r.creado > now() - interval '30 days' end
  group by r.sku;
$$;
revoke all on function public.stock_reservado(int) from public;
grant execute on function public.stock_reservado(int) to anon, authenticated;

notify pgrst, 'reload schema';
