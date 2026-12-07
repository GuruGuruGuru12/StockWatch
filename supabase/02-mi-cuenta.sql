-- =====================================================================
--  Juaco's MTG Shop: direcciones y cartas deseadas para la página "Mi cuenta".
--  Requiere haber corrido antes setup.sql. Pégalo en SQL Editor y presiona Run.
--  Se puede correr de nuevo sin perder datos.
-- =====================================================================

-- Direcciones de envío (cada cliente puede tener varias; una es la principal).
create table if not exists public.direcciones (
  id bigint generated always as identity primary key,
  usuario uuid not null default auth.uid() references auth.users(id) on delete cascade,
  alias text not null default '' check (length(alias) <= 40),
  nombre text not null default '' check (length(nombre) <= 120),
  telefono text not null default '' check (length(telefono) <= 30),
  direccion text not null check (length(direccion) between 3 and 200),
  comuna text not null default '' check (length(comuna) <= 80),
  region text not null default '' check (length(region) <= 80),
  notas text not null default '' check (length(notas) <= 200),
  principal boolean not null default false,
  creado timestamptz not null default now()
);
create index if not exists direcciones_usuario_idx on public.direcciones (usuario);
-- Solo una principal por cliente
create unique index if not exists direcciones_una_principal on public.direcciones (usuario) where principal;

-- Cartas deseadas (por nombre; la edición es opcional).
create table if not exists public.deseadas (
  id bigint generated always as identity primary key,
  usuario uuid not null default auth.uid() references auth.users(id) on delete cascade,
  nombre text not null check (length(nombre) between 1 and 160),
  edicion text not null default '' check (length(edicion) <= 10),
  nota text not null default '' check (length(nota) <= 200),
  creado timestamptz not null default now(),
  unique (usuario, nombre, edicion)
);
create index if not exists deseadas_usuario_idx on public.deseadas (usuario);

alter table public.direcciones enable row level security;
alter table public.deseadas enable row level security;

drop policy if exists "direcciones: las propias" on public.direcciones;
create policy "direcciones: las propias" on public.direcciones
  for all using (usuario = auth.uid()) with check (usuario = auth.uid());
drop policy if exists "direcciones: admin ve" on public.direcciones;
create policy "direcciones: admin ve" on public.direcciones for select using (public.es_admin());

drop policy if exists "deseadas: las propias" on public.deseadas;
create policy "deseadas: las propias" on public.deseadas
  for all using (usuario = auth.uid()) with check (usuario = auth.uid());
drop policy if exists "deseadas: admin ve" on public.deseadas;
create policy "deseadas: admin ve" on public.deseadas for select using (public.es_admin());

revoke all on public.direcciones, public.deseadas from anon, authenticated;
grant select, insert, update, delete on public.direcciones to authenticated;
grant select, insert, update, delete on public.deseadas to authenticated;

-- Marcar una dirección como principal (desmarca la anterior en un solo paso).
create or replace function public.direccion_principal(dir_id bigint) returns void
language plpgsql security invoker set search_path = public as $$
begin
  update public.direcciones set principal = false where usuario = auth.uid() and principal and id <> dir_id;
  update public.direcciones set principal = true where usuario = auth.uid() and id = dir_id;
end $$;
revoke all on function public.direccion_principal(bigint) from public, anon;
grant execute on function public.direccion_principal(bigint) to authenticated;
