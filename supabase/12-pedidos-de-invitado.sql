-- =====================================================================
--  Juaco's MTG Shop: los pedidos hechos sin cuenta aparecen en "Mi cuenta" de quien entre con ese mismo correo.
--  Requiere haber corrido antes 09-seguridad-y-rendimiento.sql y 10-pedidos-en-la-tienda.sql.
--  Pégalo en Supabase > SQL Editor > New query > Run. Se puede correr de nuevo sin perder datos.
--
--  Es seguro porque solo se entra con un código enviado a ese correo: quien lo ve es dueño del correo del pedido.
--  Solo da permiso de VER; cambiar un pedido sigue siendo solo del administrador.
-- =====================================================================

drop policy if exists "pedidos: ver los propios o admin" on public.pedidos;
create policy "pedidos: ver los propios o admin" on public.pedidos for select to authenticated
  using (
    usuario = (select auth.uid())
    or (usuario is null and correo <> '' and lower(trim(correo)) = lower((select auth.jwt() ->> 'email')))
    or (select public.es_admin())
  );
