-- =====================================================================
--  Juaco's MTG Shop: ajustes de seguridad y rendimiento de la auditoría de diciembre 2026.
--  Requiere haber corrido antes los archivos 01 a 08. Pégalo en Supabase > SQL Editor > Run.
--  Se puede correr de nuevo. No borra datos ni cambia quién puede ver o hacer qué.
--
--  1. Las funciones internas (las que usan los disparadores) dejan de estar expuestas en la API.
--  2. Las reglas por fila preguntan "¿quién eres?" una vez por consulta y no una vez por fila.
--  3. Direcciones y deseadas: una regla por acción (antes había dos que se revisaban siempre).
--  4. Índices que faltaban.
--  5. Aviso de pedidos: los pedidos con sesión o que pasaron el anti-bots tienen su propio tope,
--     así un bot no puede gastar el tope y dejar sin aviso a los clientes reales.
-- =====================================================================

-- 1. Funciones internas: nadie las llama desde la página (los disparadores igual funcionan).
revoke execute on function public.nuevo_perfil(), public.proteger_perfil(), public.proteger_pedido(),
  public.limitar_pedidos(), public.limitar_por_cliente(), public.reservar_pedido(), public.proteger_puntos()
  from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_proc where proname = 'rls_auto_enable' and pronamespace = 'public'::regnamespace) then
    revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end $$;
-- es_admin() la usan las reglas por fila de usuarios con sesión; sin sesión no hace falta.
revoke execute on function public.es_admin() from public, anon;
grant execute on function public.es_admin() to authenticated;

-- 2 y 3. Reglas por fila (mismo resultado que antes).
drop policy if exists "perfil: ver el propio o admin" on public.perfiles;
create policy "perfil: ver el propio o admin" on public.perfiles for select to authenticated
  using (id = (select auth.uid()) or (select public.es_admin()));
drop policy if exists "perfil: editar el propio o admin" on public.perfiles;
create policy "perfil: editar el propio o admin" on public.perfiles for update to authenticated
  using (id = (select auth.uid()) or (select public.es_admin()))
  with check (id = (select auth.uid()) or (select public.es_admin()));

drop policy if exists "ajustes: solo admin cambia" on public.ajustes;
create policy "ajustes: solo admin cambia" on public.ajustes for update to authenticated
  using ((select public.es_admin())) with check ((select public.es_admin()));

drop policy if exists "pedidos: ver los propios o admin" on public.pedidos;
create policy "pedidos: ver los propios o admin" on public.pedidos for select to authenticated
  using (usuario = (select auth.uid()) or (select public.es_admin()));
drop policy if exists "pedidos: crear los propios" on public.pedidos;
create policy "pedidos: crear los propios" on public.pedidos for insert to authenticated
  with check (usuario = (select auth.uid()) and estado = 'pendiente');
drop policy if exists "pedidos: admin cambia estado" on public.pedidos;
create policy "pedidos: admin cambia estado" on public.pedidos for update to authenticated
  using ((select public.es_admin())) with check ((select public.es_admin()));

drop policy if exists "puntos: ver los propios o admin" on public.puntos_movimientos;
create policy "puntos: ver los propios o admin" on public.puntos_movimientos for select to authenticated
  using (usuario = (select auth.uid()) or (select public.es_admin()));

drop policy if exists "reservas: admin" on public.reservas;
create policy "reservas: admin" on public.reservas for all to authenticated
  using ((select public.es_admin())) with check ((select public.es_admin()));

drop policy if exists "avisos_pedido: admin lee" on public.avisos_pedido;
create policy "avisos_pedido: admin lee" on public.avisos_pedido for select to authenticated
  using ((select public.es_admin()));

drop policy if exists "direcciones: las propias" on public.direcciones;
drop policy if exists "direcciones: admin ve" on public.direcciones;
drop policy if exists "direcciones: ver" on public.direcciones;
create policy "direcciones: ver" on public.direcciones for select to authenticated
  using (usuario = (select auth.uid()) or (select public.es_admin()));
drop policy if exists "direcciones: crear" on public.direcciones;
create policy "direcciones: crear" on public.direcciones for insert to authenticated
  with check (usuario = (select auth.uid()));
drop policy if exists "direcciones: editar" on public.direcciones;
create policy "direcciones: editar" on public.direcciones for update to authenticated
  using (usuario = (select auth.uid())) with check (usuario = (select auth.uid()));
drop policy if exists "direcciones: borrar" on public.direcciones;
create policy "direcciones: borrar" on public.direcciones for delete to authenticated
  using (usuario = (select auth.uid()));

drop policy if exists "deseadas: las propias" on public.deseadas;
drop policy if exists "deseadas: admin ve" on public.deseadas;
drop policy if exists "deseadas: ver" on public.deseadas;
create policy "deseadas: ver" on public.deseadas for select to authenticated
  using (usuario = (select auth.uid()) or (select public.es_admin()));
drop policy if exists "deseadas: crear" on public.deseadas;
create policy "deseadas: crear" on public.deseadas for insert to authenticated
  with check (usuario = (select auth.uid()));
drop policy if exists "deseadas: editar" on public.deseadas;
create policy "deseadas: editar" on public.deseadas for update to authenticated
  using (usuario = (select auth.uid())) with check (usuario = (select auth.uid()));
drop policy if exists "deseadas: borrar" on public.deseadas;
create policy "deseadas: borrar" on public.deseadas for delete to authenticated
  using (usuario = (select auth.uid()));

-- 4. Índices
create index if not exists puntos_mov_creado_por_idx on public.puntos_movimientos (creado_por);
create index if not exists reservas_creado_por_idx on public.reservas (creado_por);
create index if not exists reservas_sku_idx on public.reservas (sku, creado desc);

-- 5. Aviso de pedidos con dos topes: "confiables" (con sesión o anti-bots aprobado) y el resto.
alter table public.avisos_pedido add column if not exists confiable boolean not null default false;
drop function if exists public.registrar_aviso_pedido(text, text, text, text, bigint, jsonb);
create or replace function public.registrar_aviso_pedido(
  p_origen text, p_ref text, p_nombre text, p_entrega text, p_total bigint, p_items jsonb,
  p_confiable boolean default false
) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  conf boolean := coalesce(p_confiable, false);
  -- Por conexión: 8 por hora si es confiable, 3 si no.
  tope_origen int := case when coalesce(p_confiable, false) then 8 else 3 end;
  -- En total: 60 confiables por hora y, aparte, 15 sin verificar. Los bots solo gastan el segundo.
  tope_total int := case when coalesce(p_confiable, false) then 60 else 15 end;
begin
  if (select count(*) from public.avisos_pedido
      where origen = p_origen and creado > now() - interval '1 hour') >= tope_origen then
    return false;
  end if;
  if (select count(*) from public.avisos_pedido
      where confiable = conf and creado > now() - interval '1 hour') >= tope_total then
    return false;
  end if;
  delete from public.avisos_pedido where creado < now() - interval '180 days';
  insert into public.avisos_pedido (origen, ref, nombre, entrega, total, items, confiable)
  values (left(coalesce(p_origen, ''), 80), left(coalesce(p_ref, ''), 20), left(coalesce(p_nombre, ''), 120),
          left(coalesce(p_entrega, ''), 300), coalesce(p_total, 0), coalesce(p_items, '[]'::jsonb), conf);
  return true;
end $$;
revoke all on function public.registrar_aviso_pedido(text, text, text, text, bigint, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.registrar_aviso_pedido(text, text, text, text, bigint, jsonb, boolean) to service_role;

notify pgrst, 'reload schema';
