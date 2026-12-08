-- =====================================================================
--  Juaco's MTG Shop: puntos de clientes (1 punto = $1 CLP).
--  Requiere haber corrido antes setup.sql. Pégalo en Supabase > SQL Editor > New query > Run.
--  Se puede correr de nuevo sin perder datos.
--
--  Cómo funciona:
--  - Cada cuenta tiene un saldo de puntos (perfiles.puntos), que parte en 0 y nunca queda negativo.
--  - Cada vez que se suman o quitan puntos queda un movimiento en puntos_movimientos:
--    cuánto, por qué, quién lo hizo, cuándo y con qué saldo quedó.
--  - El saldo SOLO cambia con la función ajustar_puntos, que rechaza a cualquiera que no sea
--    administrador. Un cliente no puede cambiar su saldo ni escribir movimientos, aunque
--    manipule la página: lo impide la base de datos, no el navegador.
-- =====================================================================

-- Saldo actual de cada cuenta.
alter table public.perfiles add column if not exists puntos int not null default 0;
alter table public.perfiles drop constraint if exists perfiles_puntos_no_negativos;
alter table public.perfiles add constraint perfiles_puntos_no_negativos check (puntos >= 0);

-- Historial de movimientos (no se edita ni se borra desde la página).
create table if not exists public.puntos_movimientos (
  id bigint generated always as identity primary key,
  usuario uuid not null references auth.users(id) on delete cascade,
  monto int not null check (monto <> 0 and monto between -100000000 and 100000000),
  saldo int not null check (saldo >= 0),
  motivo text not null default '' check (length(motivo) <= 200),
  creado_por uuid references auth.users(id) on delete set null,
  creado timestamptz not null default now()
);
create index if not exists puntos_mov_usuario_idx on public.puntos_movimientos (usuario, creado desc);

alter table public.puntos_movimientos enable row level security;
drop policy if exists "puntos: ver los propios o admin" on public.puntos_movimientos;
create policy "puntos: ver los propios o admin" on public.puntos_movimientos
  for select using (usuario = auth.uid() or public.es_admin());

-- Solo lectura desde la página: insertar, cambiar o borrar movimientos no está permitido a nadie.
revoke all on public.puntos_movimientos from anon, authenticated;
grant select on public.puntos_movimientos to authenticated;

-- Segunda barrera: aunque algún día alguien dé permiso de escribir la columna "puntos",
-- el saldo solo cambia dentro de ajustar_puntos.
create or replace function public.proteger_puntos() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.puntos is distinct from old.puntos
     and coalesce(current_setting('tienda.ajustando_puntos', true), '') <> 'si' then
    raise exception 'Los puntos solo se cambian desde el panel de administrador' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists proteger_puntos on public.perfiles;
create trigger proteger_puntos before update on public.perfiles
  for each row execute function public.proteger_puntos();

-- Sumar (monto positivo) o quitar (monto negativo) puntos a una cuenta. Devuelve el saldo nuevo.
create or replace function public.ajustar_puntos(cuenta uuid, monto int, motivo text default '') returns int
language plpgsql security definer set search_path = public as $$
declare
  actual int;
  nuevo int;
  razon text := left(trim(coalesce(motivo, '')), 200);
begin
  if not public.es_admin() then
    raise exception 'Solo un administrador puede cambiar puntos' using errcode = '42501';
  end if;
  if monto is null or monto = 0 or monto not between -10000000 and 10000000 then
    raise exception 'Monto inválido (máximo 10.000.000 por movimiento)' using errcode = '22023';
  end if;

  select puntos into actual from public.perfiles where id = cuenta for update;
  if not found then
    raise exception 'Cuenta no encontrada' using errcode = 'P0002';
  end if;
  nuevo := actual + monto;
  if nuevo < 0 then
    raise exception 'No puedes quitar más puntos de los que tiene (saldo: %)', actual using errcode = '22023';
  end if;
  if nuevo > 1000000000 then
    raise exception 'Saldo demasiado alto' using errcode = '22023';
  end if;

  perform set_config('tienda.ajustando_puntos', 'si', true);
  update public.perfiles set puntos = nuevo where id = cuenta;
  perform set_config('tienda.ajustando_puntos', '', true);

  insert into public.puntos_movimientos (usuario, monto, saldo, motivo, creado_por)
  values (cuenta, monto, nuevo, razon, auth.uid());
  return nuevo;
end $$;

revoke all on function public.ajustar_puntos(uuid, int, text) from public, anon;
grant execute on function public.ajustar_puntos(uuid, int, text) to authenticated;
