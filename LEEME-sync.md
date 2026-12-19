# Sincronizar el stock desde Scry

`sync_scry.py` lee las publicaciones de tu tienda en marketplace.scry.cl (carta, edición, número,
idioma, condición, foil, precio y cantidad), las completa con Scryfall y escribe `stock.json`
(lo que lee la página) y `textos.json` (texto de reglas, que se baja solo al buscar por texto).

**Estado:** se pide cada 3 horas (Scry está al tanto mientras prepara su API). GitHub atrasa o se salta
muchas ejecuciones programadas, así que en la práctica pasan varias horas entre una y otra; por eso las
reservas de pedidos duran 48 h (`horasReserva` en config.js) y el panel avisa si la última sincronización
tiene más de 12 horas. Tu tienda es `juaco-s-mtg-shop` (~9.000 publicaciones, ~180 páginas: unos 8 minutos).
Cuando salga la API de Scry, conviene cambiar el script para usarla.

## Qué hace
- Lee `marketplace.scry.cl/<tu-tienda>`, `/pagina/50`, `/pagina/100`… una página a la vez, con 1 segundo de pausa, conexión reutilizada y gzip. Los datos de Scryfall se reusan de la lectura anterior y se refrescan completos una vez al día.
- Condiciones: NM→NM, EX→LP, VG→MP, G→HP. Foil Etched queda como foil con nota "Foil Etched".
- `sku` = `SCRY-<id de publicación>`, para cruzar con otros portales más adelante.
- Si agregas `stock-extra.csv` (mismas columnas), esas filas se suman al final (otros TCG, cartas fuera de Scry).
- `stock.json` va en formato compacto por columnas (ver `stock_json.py` y `stock-json.js`): pesa ~35% menos.
- `stock.csv` se sigue escribiendo para usarlo en tu computador, pero ya **no se guarda en el repositorio**.
- El mensaje de cada commit "Stock actualizado desde Scry" trae el resumen: cartas nuevas, las que se fueron y los cambios de precio.

## Cuándo NO publica (y te avisa por correo)
No toca el stock publicado si:
- la primera página no trae publicaciones (nombre de tienda mal o bloqueo anti-bots),
- el total cae más de 20% respecto de la lectura anterior,
- más de 5% de las publicaciones viene sin precio, sin stock o no se entiende (señal de que Scry cambió su página).

En esos casos la Action termina en rojo y `avisar_falla.py` te manda un correo con el enlace (usa los
secretos `SMTP_USUARIO` y `SMTP_CLAVE`; `AVISO_CORREO` opcional). Si el cambio es real, córrelo a mano con `--forzar`.

## Probar en tu computador
    python sync_scry.py juaco-s-mtg-shop --salida stock.csv --resumen resumen.txt

## Dejarlo automático y gratis (GitHub + GitHub Pages)
1. En el repo: Settings > Secrets and variables > Actions > pestaña Variables > New variable:
   `SCRY_TIENDA` = `juaco-s-mtg-shop`.
2. Actions > "Sincronizar stock desde Scry" > Run workflow, para probar.
3. Desde ahí corre solo. Para cambiar la frecuencia edita la línea `cron` en `.github/workflows/sync-scry.yml`;
   para apagarlo, ponle `#` a `schedule` y `cron`.
4. GitHub Pages publica cada cambio de `stock.json`. En `config.js` deja `stockUrl: "stock.csv"`
   (la página entiende que debe leer `stock.json`).

## Reemplazar o dejar lo que no coincide
En el panel, pestaña **Tienda** > "Al sincronizar con Scry":
- **Reemplazar el stock** (por defecto): la tienda queda igual a Scry; lo que ya no está en Scry sale de la tienda.
- **Dejar lo que no coincide**: las publicaciones que desaparecen de Scry siguen en la tienda con sus datos
  anteriores. Ojo: si se vendieron en Scry, se siguen mostrando hasta que vuelvas a "Reemplazar".
  En este modo no se frena la publicación cuando el total cae más de 20%, porque nada se borra.
