# Sincronizar el stock desde Scry

`sync_scry.py` lee las publicaciones de tu tienda en marketplace.scry.cl (carta, edición, número,
idioma, condición, foil, precio y cantidad), las completa con Scryfall y escribe `stock.json`
(lo que lee la página) y `textos.json` (texto de reglas, que se baja solo al buscar por texto).

**Estado:** desde dic 2026 lee por la **API privada de Scry** (`/api/v1/inventory`, tienda 175) cuando están
los secretos `MPS_API_KEY` y `MPS_API_SECRET`; tarda ~2 minutos y corre cada hora. Sin esos secretos vuelve a
leer la página pública (`juaco-s-mtg-shop`, ~8 minutos). La API entrega `stock_available`, que ya descuenta
pausas y apartados del punto de venta de Scry. Las reservas de pedidos duran 48 h (`horasReserva` en
config.js) y el panel avisa si la última sincronización tiene más de 12 horas.

### Conectar la API (una vez)
1. En Scry: Cuenta → API e integraciones → Generar credencial. Copia la API key y el API secret
   (el secret se ve una sola vez). No los pegues en el chat, correos ni capturas.
2. En GitHub: Settings > Secrets and variables > Actions > pestaña **Secrets** > New repository secret:
   `MPS_API_KEY` = la API key, y otro `MPS_API_SECRET` = el API secret.
3. Actions > "Sincronizar stock desde Scry" > Run workflow. En el registro debe decir "API: … cartas disponibles".
4. Si alguna vez se filtran: en Scry, Revocar credencial, genera otra y reemplaza los dos secretos.

## Qué hace
- Con la API: pide el catálogo de 200 en 200 (paginación por ID), con 2 segundos de pausa (Scry permite 30 consultas por minuto). Solo publica lo que tiene `stock_available` mayor a 0, y respeta `Retry-After` si Scry pide esperar.
- Sin la API: lee `marketplace.scry.cl/<tu-tienda>`, `/pagina/50`, `/pagina/100`… una página a la vez, con 1 segundo de pausa, conexión reutilizada y gzip. Los datos de Scryfall se reusan de la lectura anterior y se refrescan completos una vez al día.
- Condiciones: NM→NM, EX→LP, VG→MP, G→HP. Foil Etched queda como foil con nota "Foil Etched".
- `sku` = `SCRY-<id de publicación>`, para cruzar con otros portales más adelante.
- Si agregas `stock-extra.csv` (mismas columnas), esas filas se suman al final (otros TCG, cartas fuera de Scry).
- `stock.json` va en formato compacto por columnas (ver `stock_json.py` y `stock-json.js`): pesa ~35% menos.
- `stock.csv` se sigue escribiendo para usarlo en tu computador, pero ya **no se guarda en el repositorio**.
- El mensaje de cada commit "Stock actualizado desde Scry" trae el resumen: cartas nuevas, las que se fueron y los cambios de precio.

## Botón "Sincronizar ahora" y reflejar o mantener (panel > Cartas)
- **Sincronizar ahora** lanza esta misma Action y muestra en qué etapa va (turno, lectura, guardado, publicación).
  Lo hace la función `sync-scry` de Supabase, solo para administradores: el token de GitHub nunca llega al navegador.
  Dentro de cada etapa la barra avanza por tiempo estimado, porque GitHub solo avisa al cambiar de etapa.
- **Precios** y **Cantidades** se eligen por separado: reflejar Scry o mantener lo que ya tiene la web. Vale para el botón y
  para la sincronización automática. Las cartas nuevas siempre entran con lo de Scry. Al mantener cantidades la web no sube
  el stock, pero sí lo baja cuando baja en Scry; una carta agotada que vuelve entra con la cantidad de Scry.
- El precio mínimo de cartas jugadas se aplica igual al mantener precios. Lo puesto a mano en una carta sigue mandando.
- Al volver a "Reflejar", la siguiente sincronización trae todo lo de Scry.
- `python3 prueba_mantener.py` prueba esas reglas.

### Conectar el botón (una vez)
1. En GitHub: Settings > Developer settings > Personal access tokens > Fine-grained tokens > Generate new token.
   Repository access: *Only select repositories* > StockWatch. Permissions > Repository > **Actions: Read and write**. Nada más.
2. En Supabase: Edge Functions > Secrets > `GITHUB_SYNC_TOKEN` = ese token. No lo pegues en el chat ni en el código.
3. Publica la función `supabase/functions/sync-scry/index.ts` con el nombre `sync-scry` (con "Verify JWT" activado).
Cuando el token venza, el panel lo dice: crea otro y reemplaza el secreto.

## Ventas de Scry en Pedidos y Métricas
Al terminar cada sincronización, la Action "Traer ventas de Scry" (`ventas_scry.py`) copia las ventas pagadas a la tabla
`ventas_scry` de Supabase, que solo lee un administrador. La primera vez trae los totales de inmediato y las cartas de 100
ventas por corrida (Scry permite 30 consultas por minuto); para apurarla, Actions > Traer ventas de Scry > Run workflow.
En Pedidos aparecen con su estado y el envío de Blue Express, solo para mirar. También copia tus compras completadas en Scry
(`compras_scry`).
Requiere correr `supabase/17-ventas-scry.sql` y `supabase/18-pedidos-scry.sql` una vez, y el secreto `SUPABASE_SERVICE_KEY` en GitHub.
`python3 prueba_ventas_scry.py` prueba la copia.

## Cuándo NO publica (y te avisa por correo)
No toca el stock publicado si:
- la primera página no trae publicaciones (nombre de tienda mal o bloqueo anti-bots),
- el total cae más de 20% respecto de la lectura anterior,
- menos de la mitad de los SKU leídos existía antes (los ID de Scry cambiaron: reservas y avisos quedarían descolgados),
- la API rechaza la credencial (401/403) o no responde,
- no se pudieron leer los ajustes del panel (no se sabría si había que mantener precios o cantidades),
- más de 5% de las publicaciones viene sin precio, sin stock o no se entiende (señal de que Scry cambió su página).

En esos casos la Action termina en rojo y `avisar_falla.py` te manda un correo con el enlace (usa los
secretos `SMTP_USUARIO` y `SMTP_CLAVE`; `AVISO_CORREO` opcional). Si el cambio es real, córrelo a mano con `--forzar`.

## Probar en tu computador
    python sync_scry.py juaco-s-mtg-shop --salida stock.csv --resumen resumen.txt

## Dejarlo automático y gratis (GitHub + Cloudflare)
1. En el repo: Settings > Secrets and variables > Actions > pestaña Variables > New variable:
   `SCRY_TIENDA` = `juaco-s-mtg-shop`.
2. Actions > "Sincronizar stock desde Scry" > Run workflow, para probar.
3. Desde ahí corre solo. Para cambiar la frecuencia edita la línea `cron` en `.github/workflows/sync-scry.yml`;
   para apagarlo, ponle `#` a `schedule` y `cron`.
4. En `config.js` deja `stockUrl: "stock.csv"` (la página entiende que debe leer `stock.json`).

### Publicación (Cloudflare)
La Action "Publicar en Cloudflare" (`.github/workflows/publicar.yml`) sube la web en cada cambio a `main` y después de
cada sincronización. Necesita dos secretos en GitHub (Settings > Secrets and variables > Actions > **Secrets**):
`CLOUDFLARE_API_TOKEN` y `CLOUDFLARE_ACCOUNT_ID`. Mientras falten, no publica nada y termina en verde.
Los archivos que no son de la web van en `.assetsignore`.
highmarket.cl apunta a Cloudflare desde el 25-12-2026; GitHub Pages quedó solo de respaldo.


## Cartas agotadas
Lo que desaparece de Scry no se borra de la tienda: queda con stock 0 (no se muestra ni se puede comprar,
salvo que actives `mostrarAgotadas` en config.js). Si vuelve a Scry, recupera su stock en la siguiente lectura.
