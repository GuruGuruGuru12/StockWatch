# Sincronizar el stock desde Scry

`sync_scry.py` lee las publicaciones de tu tienda en marketplace.scry.cl (carta, edición, número,
idioma, condición, foil, precio y cantidad) y escribe `stock.csv` con el formato del catálogo.

**Estado:** lectura cada 6 horas activada (Scry está al tanto mientras prepara su API). Tu tienda es
`juaco-s-mtg-shop` (~9.000 publicaciones, ~180 páginas: cada lectura toma unos 12 minutos).
Cuando salga la API de Scry, conviene cambiar el script para usarla.

## Qué hace
- Lee `marketplace.scry.cl/<tu-tienda>`, `/pagina/50`, `/pagina/100`… una página a la vez, con 1 segundo de pausa, conexión reutilizada y gzip. Los datos de Scryfall se reusan del CSV anterior y se refrescan completos una vez al día.
- Condiciones: NM→NM, EX→LP, VG→MP, G→HP. Foil Etched queda como foil con nota "Foil Etched".
- `sku` = `SCRY-<id de publicación>`, para cruzar con otros portales más adelante.
- Si agregas `stock-extra.csv` (mismas columnas), esas filas se suman al final (otros TCG, cartas fuera de Scry).
- Ojo: **reemplaza** las 11 cartas de ejemplo de `stock.csv` con tu stock de Scry.
- Si falla algo (bloqueo, 0 cartas o el total cae más de la mitad) **no toca** el `stock.csv` anterior.

## Probar en tu computador
    python sync_scry.py juaco-s-mtg-shop --salida stock.csv

## Dejarlo automático y gratis (GitHub + GitHub Pages / Netlify / Cloudflare Pages)
1. Sube la carpeta `catalogo` completa a un repositorio de GitHub (incluye `sync_scry.py` y la
   carpeta oculta `.github`, que ya están en la raíz junto a `index.html`).
2. En el repo: Settings > Secrets and variables > Actions > pestaña Variables > New variable:
   `SCRY_TIENDA` = `juaco-s-mtg-shop`.
3. Actions > "Sincronizar stock desde Scry" > Run workflow, para probar.
4. Desde ahí corre solo cada 6 horas: 00:17, 06:17, 12:17 y 18:17 de Chile (horario de verano). Para cambiar la hora,
   edita la línea `cron` en `.github/workflows/sync-scry.yml`. Para apagarlo, ponle `#` a `schedule` y `cron`.
5. Publica el repo con GitHub Pages (o conecta Netlify/Cloudflare Pages) para que cada cambio
   de `stock.csv` se vea en la página. En `config.js` deja `stockUrl: "stock.csv"`.
