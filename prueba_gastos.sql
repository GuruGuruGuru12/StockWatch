-- Prueba de supabase/19-gastos.sql en una base PostgreSQL desechable y vacía, desde la raíz del repositorio:
--   psql -v ON_ERROR_STOP=1 -d <base de prueba> -f prueba_gastos.sql
-- NUNCA en la base de la tienda: crea tablas y datos inventados.
\set QUIET 1
create role anon; create role authenticated; create role service_role;
grant usage on schema public to anon, authenticated, service_role;
create function es_admin() returns boolean language sql stable as $$ select current_setting('prueba.admin', true) = '1' $$;
revoke execute on function es_admin() from public;
grant execute on function es_admin() to authenticated;
create table pedidos (id bigint primary key, items jsonb, total int, comuna text default '', pago text default '', estado text, creado timestamptz);
create table ventas_scry (id bigint primary key, total int, pedida timestamptz, items jsonb);
-- un cliente ve sus propios pedidos, como en la base real
alter table pedidos enable row level security;
create policy propios on pedidos for select using (true);
alter table ventas_scry enable row level security;
create policy admin on ventas_scry for select using (es_admin());
grant select on pedidos, ventas_scry to authenticated;

\i supabase/19-gastos.sql

insert into pedidos values
 (1, '[{"nombre":"A","cantidad":2,"precio":500},{"nombre":"B","cantidad":1,"precio":1000},{"nombre":"mala","cantidad":"x","precio":9}]', 1500, '', 'transferencia', 'pagado', '2026-12-05 12:00Z'),
 (2, '[{"nombre":"C","cantidad":1,"precio":0}]', 300, 'Venta presencial', '', 'entregado', '2026-12-01 03:00Z'),  -- 00:00 en Santiago
 (3, '[{"nombre":"D","cantidad":1,"precio":700}]', 700, '', '', 'entregado', '2026-12-01 02:59Z'),               -- 30 de noviembre
 (4, '[{"nombre":"E","cantidad":1,"precio":900}]', 900, '', '', 'pendiente', '2026-12-06 12:00Z');
insert into ventas_scry values (7, 2000, '2026-12-07 12:00Z', '[{"name":"S","quantity":2,"subtotal_clp":2000}]'), (8, 100, '2026-11-07 12:00Z', null);
insert into gastos (fecha, monto, categoria) values ('2026-12-02', 400, 'Cartas Inventario'), ('2026-11-02', 50, 'Insumos');
insert into gastos (fecha, monto, categoria, pendiente, documento, numero) values ('2026-12-03', 100, 'Insumos', true, 'Boleta', '9');
insert into gastos (tipo, fecha, monto, categoria) values ('ingreso', '2026-11-20', 5000, 'Redes Sociales / Directo');
update finanzas set clave = repeat('a', 64);

\i supabase/19-gastos.sql

do $$
declare r jsonb; k text := repeat('a', 64); malo text;
begin
  assert (select clave from finanzas) = k, 'correr de nuevo conserva la clave';
  assert (select count(*) from gastos) = 4, 'correr de nuevo conserva los gastos';
  r := hoja_datos(k, 'ingresos', 2026);
  assert (select jsonb_agg(x->>0) from jsonb_array_elements(r) x) = '["I-4","WEB-2","WEB-1","SCRY-7"]', r::text;
  r := hoja_datos(k, 'gastos', 2026);
  assert jsonb_array_length(r) = 3 and jsonb_array_length(r->0) = 13 and r->2->>0 = 'G-003' and r->2->>8 = 'Boleta 9'
    and r->2->>12 = 'Pendiente' and r->0->>2 = 'Noviembre', r::text;
  r := hoja_datos(k, 'cartas', 2026);
  -- incluye noviembre; el descuento de WEB-1 (2000 -> 1500) se reparte; costo 40%
  assert jsonb_array_length(r) = 5 and jsonb_array_length(r->0) = 9, r::text;
  assert (select jsonb_agg(jsonb_build_array(x->4, x->6, x->7, x->8)) from jsonb_array_elements(r) x where x->>3 = 'WEB-1')
    = '[["A",750,300,450],["B",750,300,450]]', r::text;
  assert hoja_datos(k, 'gastos', 2020) = '[]';
  foreach malo in array array[repeat('b', 64), '', null] loop
    begin perform hoja_datos(malo, 'gastos', 2026); raise 'entró con clave mala';
    exception when insufficient_privilege then null; end;
  end loop;
  begin perform hoja_datos(k, 'otra', 2026); raise 'aceptó hoja desconocida';
  exception when raise_exception then if sqlerrm <> 'Hoja desconocida' then raise; end if; end;
end $$;
do $$ begin
  perform setval(pg_get_serial_sequence('gastos', 'id'), 1234);
  insert into gastos (fecha, monto, categoria) values ('2028-01-01', 1, 'Insumos');
  assert hoja_datos(repeat('a', 64), 'gastos', 2028)->0->>0 = 'G-1235', 'ids largos sin cortar';
end $$;

-- administrador
set role authenticated;
set prueba.admin = '1';
do $$
declare r jsonb := finanzas_mes('2026-12-15');
begin
  assert r->>'ventas' = '3800' and r->>'gastos' = '500' and r->>'compras' = '400' and r->>'por_pagar' = '100'
    and r->>'costo_pct' = '40' and jsonb_array_length(r->'por_canal') = 3, r::text;
  assert finanzas_mes('2026-11-01')->>'ventas' = '5000', 'antes del corte solo cuentan los ingresos a mano';
  update finanzas set costo_pct = 50;
  update finanzas set hoja_url = 'https://script.google.com/macros/s/Ab_c-1/exec';  -- el admin puede (grant)
  begin update finanzas set hoja_url = 'https://otro.example/exec'; raise 'aceptó otra dirección';
  exception when check_violation then null; end;
  update finanzas set hoja_url = '';
  begin update finanzas set auto_desde = '2020-01-01'; raise 'cambió auto_desde';
  exception when insufficient_privilege then null; end;
  begin perform hoja_datos(repeat('a', 64), 'gastos', 2026); raise 'el navegador no llama hoja_datos';
  exception when insufficient_privilege then null; end;
end $$;

-- cliente con cuenta: nada
set prueba.admin = '0';
do $$
declare n int;
begin
  assert (select count(*) from gastos) = 0 and (select count(*) from finanzas) = 0 and (select count(*) from ingresos) = 0;
  update finanzas set costo_pct = 1; get diagnostics n = row_count; assert n = 0;
  begin insert into gastos (monto, categoria) values (1, 'x'); raise 'un cliente anotó un gasto';
  exception when insufficient_privilege then null; end;
  begin perform finanzas_mes('2026-12-01'); raise 'un cliente vio las finanzas';
  exception when insufficient_privilege then null; end;
  begin perform hoja_datos(repeat('a', 64), 'gastos', 2026); raise 'un cliente llamó hoja_datos';
  exception when insufficient_privilege then null; end;
end $$;

reset role; set role anon;
do $$
declare q text;
begin
  foreach q in array array['select * from gastos', 'select * from finanzas', 'select * from ingresos',
      'select finanzas_mes(current_date)', $q$select hoja_datos(repeat('a', 64), 'gastos', 2026)$q$] loop
    begin execute q; raise 'anon entró: %', q;
    exception when insufficient_privilege then null; end;
  end loop;
end $$;

reset role; set role service_role;
do $$ begin assert jsonb_typeof(hoja_datos(repeat('a', 64), 'ingresos', 2026)) = 'array'; end $$;
\echo OK: 19-gastos.sql
