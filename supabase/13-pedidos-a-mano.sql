-- =====================================================================
--  Juaco's MTG Shop: el administrador crea pedidos a mano desde el panel (venta por WhatsApp o en persona).
--  Requiere haber corrido antes 10-pedidos-en-la-tienda.sql.
--  Pégalo en Supabase > SQL Editor > New query > Run. Se puede correr de nuevo sin perder datos.
--
--  Solo un administrador puede insertar pedidos desde el navegador. Al crearse, el trigger del SQL 10
--  aparta sus cartas igual que un pedido de la tienda (y si nace Pagado/Entregado, pasa a "Pendientes de bajar en Scry").
-- =====================================================================

drop policy if exists "pedidos: admin crea" on public.pedidos;
create policy "pedidos: admin crea" on public.pedidos for insert to authenticated
  with check ((select public.es_admin()));

notify pgrst, 'reload schema';
