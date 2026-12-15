-- =====================================================================
--  Juaco's MTG Shop: aviso por correo de cada pedido enviado por WhatsApp.
--  Pégalo en Supabase > SQL Editor > New query > Run. Se puede correr de nuevo sin perder datos.
--
--  La función "aviso-pedido" (supabase/functions/aviso-pedido) llama a registrar_aviso_pedido antes de
--  mandar el correo. Así queda un registro de cada pedido (también de los hechos sin cuenta) y se frena el
--  abuso: máximo 8 avisos por hora desde una misma conexión y 40 por hora en total.
--  Nadie la puede llamar desde la página: solo la función, con la clave secreta.
-- =====================================================================

create table if not exists public.avisos_pedido (
  id bigint generated always as identity primary key,
  creado timestamptz not null default now(),
  origen text not null default '',          -- huella (hash) de la conexión, nunca la IP
  ref text not null default '' check (length(ref) <= 20),
  nombre text not null default '' check (length(nombre) <= 120),
  entrega text not null default '' check (length(entrega) <= 300),
  total bigint not null default 0,
  items jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array' and octet_length(items::text) <= 120000)
);
create index if not exists avisos_pedido_creado_idx on public.avisos_pedido (creado desc);
create index if not exists avisos_pedido_origen_idx on public.avisos_pedido (origen, creado desc);

alter table public.avisos_pedido enable row level security;
drop policy if exists "avisos_pedido: admin lee" on public.avisos_pedido;
create policy "avisos_pedido: admin lee" on public.avisos_pedido for select using (public.es_admin());
revoke all on public.avisos_pedido from anon, authenticated;
grant select on public.avisos_pedido to authenticated;

-- Guarda el pedido y dice si se puede mandar el correo (false = pasó el límite, no se guarda).
create or replace function public.registrar_aviso_pedido(
  p_origen text, p_ref text, p_nombre text, p_entrega text, p_total bigint, p_items jsonb
) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from public.avisos_pedido where origen = p_origen and creado > now() - interval '1 hour') >= 8
     or (select count(*) from public.avisos_pedido where creado > now() - interval '1 hour') >= 40 then
    return false;
  end if;
  delete from public.avisos_pedido where creado < now() - interval '180 days';
  insert into public.avisos_pedido (origen, ref, nombre, entrega, total, items)
  values (left(coalesce(p_origen, ''), 80), left(coalesce(p_ref, ''), 20), left(coalesce(p_nombre, ''), 120),
          left(coalesce(p_entrega, ''), 300), coalesce(p_total, 0), coalesce(p_items, '[]'::jsonb));
  return true;
end $$;
revoke all on function public.registrar_aviso_pedido(text, text, text, text, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.registrar_aviso_pedido(text, text, text, text, bigint, jsonb) to service_role;

notify pgrst, 'reload schema';
