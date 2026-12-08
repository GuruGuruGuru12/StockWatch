-- =====================================================================
--  Juaco's MTG Shop: límites contra abuso en pedidos y perfiles.
--  Requiere haber corrido antes setup.sql. Pégalo en SQL Editor y presiona Run.
--  Se puede correr de nuevo sin problema. No borra ni cambia datos existentes.
-- =====================================================================

-- Tamaños máximos de lo que un cliente puede guardar en un pedido.
-- ("not valid": no revisa pedidos antiguos, solo los nuevos)
alter table public.pedidos drop constraint if exists pedidos_limites;
alter table public.pedidos add constraint pedidos_limites check (
  jsonb_typeof(items) = 'array'
  and jsonb_array_length(items) between 1 and 300
  and octet_length(items::text) <= 100000
  and length(nombre) <= 120
  and length(comuna) <= 250
  and length(nota) <= 300
  and total <= 100000000
) not valid;

alter table public.perfiles drop constraint if exists perfiles_limites;
alter table public.perfiles add constraint perfiles_limites check (
  length(nombre) <= 120 and length(telefono) <= 30 and length(comuna) <= 80 and length(direccion) <= 200
) not valid;

-- Máximo 10 pedidos por hora por cliente (los administradores no tienen límite).
create or replace function public.limitar_pedidos() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not public.es_admin() and (
    select count(*) from public.pedidos
    where usuario = new.usuario and creado > now() - interval '1 hour'
  ) >= 10 then
    raise exception 'Demasiados pedidos seguidos. Espera un rato o escríbenos por WhatsApp.';
  end if;
  return new;
end $$;
drop trigger if exists limitar_pedidos on public.pedidos;
create trigger limitar_pedidos before insert on public.pedidos
  for each row execute function public.limitar_pedidos();

-- Máximo 300 cartas deseadas y 10 direcciones por cliente.
create or replace function public.limitar_por_cliente() returns trigger
language plpgsql security definer set search_path = public as $$
declare n int; tope int := case tg_table_name when 'deseadas' then 300 else 10 end;
begin
  execute format('select count(*) from public.%I where usuario = $1', tg_table_name) into n using new.usuario;
  if n >= tope then
    raise exception 'Llegaste al máximo permitido (%).', tope;
  end if;
  return new;
end $$;
drop trigger if exists limitar_deseadas on public.deseadas;
create trigger limitar_deseadas before insert on public.deseadas
  for each row execute function public.limitar_por_cliente();
drop trigger if exists limitar_direcciones on public.direcciones;
create trigger limitar_direcciones before insert on public.direcciones
  for each row execute function public.limitar_por_cliente();

-- ---------------------------------------------------------------------
-- Revisión: ¿quién queda como administrador automático al registrarse?
-- Corre esta línea sola. Debe aparecer TU correo, no "TU_CORREO@ejemplo.com".
--   select prosrc from pg_proc where proname = 'nuevo_perfil';
-- ---------------------------------------------------------------------
