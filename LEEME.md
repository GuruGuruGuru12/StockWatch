# Catálogo de cartas con pedido por WhatsApp

Página estática (sin servidor ni base de datos) que muestra tu stock de cartas sueltas, con buscador,
filtros e imágenes de Scryfall, y un pedido que el cliente te envía por WhatsApp. Cobras por transferencia.

## Archivos

| Archivo | Para qué sirve |
|---|---|
| `config.js` | **Lo único que editas**: nombre de la tienda, tu WhatsApp y de dónde se lee el stock. |
| `stock.csv` | Tu stock (trae 11 cartas de ejemplo; reemplázalas). |
| `index.html`, `app.js`, `styles.css` | La página. No necesitas tocarlos. |

## 1. Configura tu tienda

Abre `config.js` y cambia:
- `nombre` y `lema`.
- `whatsapp`: tu número con código de país, sin `+` ni espacios. Ej: `56912345678`.
- `notaPedido`: el texto que aparece bajo el botón del pedido.
- `aviso`: mensaje destacado arriba del catálogo (o `""` para ocultarlo).
- `redes`: enlaces a tu Instagram, Facebook, etc.
- `tasaUSD` y `redondeo`: para el precio automático (ver abajo).

## 2. Carga tu stock

Cada fila es una publicación: misma carta, edición, condición, idioma y foil.

| Columna | Qué poner | Ejemplo |
|---|---|---|
| `juego` | `MTG` (otros juegos funcionan sin imagen automática) | `MTG` |
| `nombre` | Nombre en inglés, tal como en Scryfall | `Lightning Bolt` |
| `edicion` | Código de la edición (3-5 letras, el de Scryfall) | `2x2` |
| `numero` | Número de colección | `117` |
| `idioma` | `EN`, `ES`, `JP`, … | `EN` |
| `condicion` | `NM`, `LP`, `MP`, `HP` o `DMG` | `NM` |
| `foil` | `si` o `no` | `no` |
| `precio` | CLP, sin puntos. Vacío = precio automático | `1500` |
| `cantidad` | Unidades disponibles (0 = se oculta) | `8` |
| `imagen` | Opcional: URL de una imagen propia (útil para otros TCG o fotos reales) | |
| `notas` | Opcional: texto libre | `Arte retro` |
| `sku` | Opcional: código propio. Si lo omites se genera solo. | |

**Truco**: busca la carta en scryfall.com; la URL tiene la forma `scryfall.com/card/2x2/117/lightning-bolt`
→ edición `2x2`, número `117`. Si dejas edición y número vacíos se usa la impresión más reciente.
Si una edición/número no coincide con el nombre, la consola del navegador (F12) lo avisa.

### Precio automático
Si dejas `precio` vacío, la página usa el precio de referencia en USD que publica Scryfall
(el de foil si la carta es foil) × `tasaUSD`, redondeado hacia arriba a `redondeo` pesos.
Con `tasaUSD: 700` una carta de US$0,35 queda en $300. Se actualiza cada día.
Si Scryfall no tiene precio, la carta dice "A consultar". Un precio escrito en la planilla siempre manda.

### Opción recomendada: Google Sheets
Así actualizas el stock desde el celular y la página lo refleja al recargar, sin volver a publicar.
1. Crea una hoja con las mismas columnas (puedes importar `stock.csv`: Archivo > Importar).
2. Archivo > Compartir > **Publicar en la Web** > elige la hoja > formato **Valores separados por comas (.csv)** > Publicar.
3. Copia el enlace y pégalo en `stockUrl` dentro de `config.js`.

Google tarda unos minutos en refrescar el CSV publicado después de editar.

## 3. Publica la página (gratis)

La forma más simple es **Netlify Drop**: entra a app.netlify.com/drop y arrastra la carpeta completa.
Te da un enlace `algo.netlify.app`; luego puedes conectar tu dominio `.cl` (NIC Chile, ~$10.000 al año).
También sirven Cloudflare Pages o GitHub Pages.

Para probarla en tu computador, no abras `index.html` con doble clic (el navegador bloquea la lectura del CSV).
Usa un servidor local, por ejemplo en esta carpeta: `python -m http.server` y abre http://localhost:8000.

## Buscar por lista de mazo
En la pestaña "Buscar por lista de mazo" el cliente pega la lista que exporta de Moxfield, Manabox,
Archidekt o escrita a mano (`4 Lightning Bolt`, `1 Sol Ring (CMM) 410 *F*`). La página le muestra
cuántas tienes de cada una, en qué versiones y a qué precio, le deja agregar todo lo disponible al
pedido con un botón y le lista lo que te falta para que lo copie.

## Secciones por formato

La portada muestra "Lo que se juega en cada formato". Cada formato tiene su enlace para mandárselo a un cliente,
por ejemplo `?formato=modern` o `?formato=pauper`, y cada mazo el suyo: `?formato=modern&mazo=boros-aggro`.
El botón "Compartir esta sección" copia el enlace (o abre el menú de compartir en el celular).

Los datos están en `formatos.json`. Standard, Pioneer, Modern, Legacy, Vintage y Pauper salen de
[vigilante-mtg](https://github.com/GuruGuruGuru12/vigilante-mtg): todos los mazos de MTGO y Melee de los últimos
30 días agrupados en arquetipos (Tier A: 5% o más del metagame, B: 2% o más, C: el resto con al menos 5 mazos),
y de cada uno las cartas del main que juega al menos el 10% de sus listas (sin tierras básicas). La tienda muestra
solo los mazos que tienen alguna carta en stock. Las cartas de mazos Tier C no suben al precio mínimo.
La Action `formatos.yml` lo actualiza todos los días (necesita el secreto `VIGILANTE_TOKEN`, ver abajo). A mano:

```bash
gh release download data -R GuruGuruGuru12/vigilante-mtg -p mtgwatch.sqlite
python formatos_vigilante.py mtgwatch.sqlite
```

`VIGILANTE_TOKEN`: en https://github.com/settings/personal-access-tokens/new crea un token con acceso solo a
`vigilante-mtg` y permiso *Contents: Read-only*; guárdalo en este repositorio en Settings > Secrets and variables >
Actions > New repository secret.

Premodern, cEDH y Duel Commander siguen saliendo de MTGTop8 (últimos 2 meses; Duel Commander, últimos 6): Tier 1
(los mazos que suman la mitad del metagame) y Tier 2 (el resto con al menos 1%), con las cartas que juega al menos
el 20% de sus 20 listas más recientes. Para actualizarlos hay que volver a leer MTGTop8 desde el navegador, porque
la nube no llega a ese sitio.

Commander sale de `edhrec.json`: cada uno de los 100 comandantes más jugados de EDHREC (último año) es un mazo,
con las cartas que están en al menos el 20% de sus mazos. Lo actualiza la Action `edhrec.yml` cada lunes.

Formatos: `standard`, `pioneer`, `modern`, `legacy`, `vintage`, `pauper`, `premodern`, `commander`, `cedh`, `duel-commander`.

## Cómo funciona el pedido
El cliente agrega cartas (nunca más que tu stock), escribe su nombre y comuna, y el botón abre WhatsApp con
el detalle y el total ya escritos. También puede copiar o descargar el pedido como texto. El pedido queda guardado en su navegador si cierra la página.
**El stock no se descuenta solo**: cuando confirmes una venta, baja la cantidad en tu planilla.

## Pensado para crecer
- Otros TCG: usa otro valor en `juego` (ej. `POKEMON`) y la columna `imagen`; aparece un filtro por juego.
- Stock compartido con otros portales: el `sku` de cada fila sirve como identificador común para sincronizar
  más adelante.

## Páginas para Google (SEO)

El catálogo se dibuja con JavaScript, y Google ve esa portada casi vacía. Por eso `paginas_seo.py` arma páginas
HTML simples, sin JavaScript, que sí se pueden indexar:

- `carta/<nombre>/`: una por carta con stock (ej. `/carta/lightning-bolt/`), con sus versiones, precios y un botón
  "Comprar" que abre esa carta en la tienda.
- `edicion/<nombre>/`: una por edición con 5 o más cartas en stock (ej. `/edicion/the-list/`), y `ediciones/` con
  el índice. Cada página de carta enlaza a otras 8 cartas de su edición, y en la tienda el nombre de cada carta
  es un enlace a su página (el clic normal sigue abriendo el detalle).
- `formato/<id>/`: una por formato (Modern, Pauper, Commander...), con los mazos y qué cartas hay en stock.
- `cartas/`: índice A-Z de todas las cartas, y `sitemap.xml` con todas las páginas.

Lo corre la Action "Sincronizar stock desde Scry" después de cada lectura, con los precios del panel incluidos.
No hay que tocar nada. Cuando una carta se agota, su página se borra. Los estilos están en `seo.css`.
`robots.txt` y `llms.txt` dicen a buscadores y asistentes qué hay en el sitio.

Después de publicar, agrega el sitio en [Google Search Console](https://search.google.com/search-console)
y envía `https://highmarket.cl/sitemap.xml` (Sitemaps > Agregar). Google tarda semanas en indexar.

## Pestaña Pedidos del panel (Astryx)

La pestaña Pedidos de `admin.html` usa [Astryx](https://github.com/facebook/astryx) (React). El código está en `panel-pedidos/`;
`pedidos-ui.js` y `pedidos-ui.css` se generan, no se editan a mano. Para cambiarla (necesita Node):

```bash
cd panel-pedidos && npm ci && npm run armar
```

Después sube el `?v=` de `pedidos-ui.js` y `pedidos-ui.css` en `admin.html`. Los datos y reglas de los pedidos siguen en `admin.js`.
