-- =====================================================================
--  Juaco's MTG Shop: lista de deseados con cantidad de copias.
--  Requiere haber corrido antes setup.sql y 02-mi-cuenta.sql.
--  Pégalo en Supabase > SQL Editor > New query > Run. Se puede correr de nuevo.
--  No borra datos: las cartas que ya estaban en las listas quedan con 1 copia.
--
--  Seguridad: no cambia permisos. Siguen las reglas de 02-mi-cuenta.sql:
--  cada cliente ve y cambia solo su propia lista; los administradores solo pueden leerlas todas.
-- =====================================================================

-- Cuántas copias busca el cliente (1 a 99).
alter table public.deseadas add column if not exists cantidad smallint not null default 1;
alter table public.deseadas drop constraint if exists deseadas_cantidad;
alter table public.deseadas add constraint deseadas_cantidad check (cantidad between 1 and 99);

-- La edición, si viene, es un código corto de Scryfall (ej: mh3). "not valid": no revisa filas antiguas.
alter table public.deseadas drop constraint if exists deseadas_edicion_codigo;
alter table public.deseadas add constraint deseadas_edicion_codigo check (edicion ~ '^[a-z0-9]{0,10}$') not valid;

-- Para que el panel agrupe rápido por carta.
create index if not exists deseadas_nombre_idx on public.deseadas (lower(trim(nombre)));

-- Que PostgREST vea la columna nueva sin esperar.
notify pgrst, 'reload schema';
