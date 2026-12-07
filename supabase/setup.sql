-- =====================================================================
--  Juaco's MTG Shop: cuentas con código por correo (clientes y administradores),
--  ajustes de la tienda y pedidos.
--  Pégalo completo en Supabase > SQL Editor > New query > Run.
--  ANTES cambia TU_CORREO@ejemplo.com (más abajo) por tu correo: esa cuenta queda como
--  administradora al registrarse. Todas las demás cuentas nuevas son clientes; tú decides
--  en el panel a quién subir a administrador.
--  Se puede correr de nuevo sin perder datos.
-- =====================================================================

-- Perfiles: uno por cada persona que entra con su correo.
create table if not exists public.perfiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  rol text not null default 'cliente' check (rol in ('cliente', 'admin')),
  nombre text not null default '',
  telefono text not null default '',
  comuna text not null default '',
  direccion text not null default '',
  creado timestamptz not null default now()
);

-- Ajustes de la tienda (lo que antes era ajustes.json). Una sola fila, id = 1.
create table if not exists public.ajustes (
  id int primary key default 1 check (id = 1),
  data jsonb not null default '{"precios":{},"cambios":{},"destacadas":[],"ocultas":[],"extra":[],"tienda":{}}',
  actualizado timestamptz not null default now(),
  actualizado_por text
);
insert into public.ajustes (id) values (1) on conflict (id) do nothing;

-- Pedidos que los clientes con cuenta envían por WhatsApp.
create table if not exists public.pedidos (
  id bigint generated always as identity primary key,
  usuario uuid not null default auth.uid() references auth.users(id) on delete cascade,
  items jsonb not null,
  total int not null default 0 check (total >= 0),
  nombre text not null default '',
  comuna text not null default '',
  nota text not null default '',
  estado text not null default 'pendiente'
    check (estado in ('pendiente', 'confirmado', 'pagado', 'enviado', 'entregado', 'cancelado')),
  creado timestamptz not null default now()
);
create index if not exists pedidos_usuario_idx on public.pedidos (usuario, creado desc);

-- ¿El usuario actual es administrador?
create or replace function public.es_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.perfiles where id = auth.uid() and rol = 'admin');
$$;

-- Al registrarse alguien se crea su perfil como cliente (o admin si es el correo de la dueña/o).
create or replace function public.nuevo_perfil() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.perfiles (id, email, rol)
  values (new.id, lower(new.email),
          case when lower(new.email) = lower('TU_CORREO@ejemplo.com') then 'admin' else 'cliente' end)
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists al_registrarse on auth.users;
create trigger al_registrarse after insert on auth.users
  for each row execute function public.nuevo_perfil();

-- Un cliente no puede cambiarse el rol ni el correo, ni cambiar el contenido de un pedido ya enviado.
create or replace function public.proteger_perfil() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (new.rol is distinct from old.rol or new.email is distinct from old.email or new.id is distinct from old.id)
     and not public.es_admin() then
    raise exception 'Solo un administrador puede cambiar el rol';
  end if;
  if new.rol is distinct from old.rol and old.id = auth.uid() then
    raise exception 'No puedes cambiar tu propio rol';
  end if;
  return new;
end $$;
drop trigger if exists proteger_perfil on public.perfiles;
create trigger proteger_perfil before update on public.perfiles
  for each row execute function public.proteger_perfil();

create or replace function public.proteger_pedido() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not public.es_admin() then
    raise exception 'Solo un administrador puede cambiar pedidos';
  end if;
  if new.items is distinct from old.items or new.usuario is distinct from old.usuario or new.total is distinct from old.total then
    raise exception 'El contenido de un pedido no se cambia; solo su estado';
  end if;
  return new;
end $$;
drop trigger if exists proteger_pedido on public.pedidos;
create trigger proteger_pedido before update on public.pedidos
  for each row execute function public.proteger_pedido();

-- Seguridad por fila
alter table public.perfiles enable row level security;
alter table public.ajustes enable row level security;
alter table public.pedidos enable row level security;

drop policy if exists "perfil: ver el propio o admin" on public.perfiles;
create policy "perfil: ver el propio o admin" on public.perfiles
  for select using (id = auth.uid() or public.es_admin());
drop policy if exists "perfil: editar el propio o admin" on public.perfiles;
create policy "perfil: editar el propio o admin" on public.perfiles
  for update using (id = auth.uid() or public.es_admin()) with check (id = auth.uid() or public.es_admin());

drop policy if exists "ajustes: todos leen" on public.ajustes;
create policy "ajustes: todos leen" on public.ajustes for select using (true);
drop policy if exists "ajustes: solo admin cambia" on public.ajustes;
create policy "ajustes: solo admin cambia" on public.ajustes
  for update using (public.es_admin()) with check (public.es_admin());

drop policy if exists "pedidos: ver los propios o admin" on public.pedidos;
create policy "pedidos: ver los propios o admin" on public.pedidos
  for select using (usuario = auth.uid() or public.es_admin());
drop policy if exists "pedidos: crear los propios" on public.pedidos;
create policy "pedidos: crear los propios" on public.pedidos
  for insert with check (usuario = auth.uid() and estado = 'pendiente');
drop policy if exists "pedidos: admin cambia estado" on public.pedidos;
create policy "pedidos: admin cambia estado" on public.pedidos
  for update using (public.es_admin()) with check (public.es_admin());

-- Permisos de tabla (la seguridad real la ponen las políticas de arriba)
revoke all on public.perfiles, public.ajustes, public.pedidos from anon, authenticated;
grant select on public.ajustes to anon, authenticated;
grant update (data, actualizado, actualizado_por) on public.ajustes to authenticated;
grant select on public.perfiles to authenticated;
grant update (nombre, telefono, comuna, direccion, rol) on public.perfiles to authenticated;
grant select, insert on public.pedidos to authenticated;
grant update (estado) on public.pedidos to authenticated;
