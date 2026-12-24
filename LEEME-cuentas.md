# Cuentas con código por correo

Clientes y administradores entran con su correo y un código de 8 dígitos (sin contraseñas).
- **Clientes**: guardan nombre, teléfono, comuna y dirección; ven "Mis pedidos". Los pedidos que envían por
  WhatsApp con la sesión iniciada quedan registrados.
- **Administradores**: entran a `admin.html`. Toda cuenta nueva es cliente; solo un administrador puede subir a
  otra cuenta a administrador (pestaña Clientes).
- **Puntos** (1 punto = $1): en Clientes, el botón "pts" de cada cuenta abre una ventana para sumar o quitar
  puntos con un motivo. El cliente ve su saldo y sus movimientos en Mi cuenta › Mis puntos.
  Requiere correr una vez `supabase/06-puntos.sql` en el SQL Editor.
- Los ajustes del panel (precios, destacadas, cambios, cartas extra, textos) pasan a guardarse en Supabase.
  La primera vez se copian desde `ajustes.json`.

## Puesta en marcha (una sola vez)

### 1. Supabase (gratis)
1. Crea una cuenta en https://supabase.com y un proyecto (ej: `juacos-shop`, región São Paulo). Guarda la
   contraseña de la base de datos en un lugar seguro (no se usa en la página).
2. **SQL Editor › New query**: pega `supabase/setup.sql`, cambia `TU_CORREO@ejemplo.com` por tu correo y presiona Run.
   Después corre también `supabase/02-mi-cuenta.sql` y `supabase/03-limites.sql` (límites contra abuso:
   tamaño de pedidos, 10 pedidos por hora por cliente, máximo de deseadas y direcciones) y
   `supabase/04-metricas.sql` (los números de la pestaña Métricas del panel; solo los administradores pueden verlos) y
   `supabase/05-lista-deseados.sql` (cuántas copias busca cada cliente en su lista de deseados).
   Los archivos siguientes, en orden, suman funciones; `supabase/12-pedidos-de-invitado.sql` hace que los pedidos
   hechos sin cuenta aparezcan en Mi cuenta de quien entre con ese mismo correo.
3. **Authentication › Sign In / Providers › Email**: deja Email activado. Activa "Confirm email".
4. **Authentication › Emails › Templates**: en **Magic Link** y en **Confirm signup**, reemplaza el cuerpo por:

       <h2>Tu código para High Market TCG</h2>
       <p>Escribe este código en la página: <b style="font-size:24px;letter-spacing:4px">{{ .Token }}</b></p>
       <p>Vence en 1 hora. Si no lo pediste, ignora este correo.</p>

   Asunto sugerido: `Tu código: {{ .Token }}`.

### 2. Correo de envío (Gmail, gratis)
El correo propio de Supabase solo envía a los miembros de tu equipo, así que para clientes hace falta SMTP.
1. En tu cuenta de Google activa la **verificación en 2 pasos**.
2. Crea una **contraseña de aplicación** en https://myaccount.google.com/apppasswords (nombre: "Supabase").
3. En Supabase **Authentication › Emails › SMTP Settings** activa "Custom SMTP":
   - Sender email: tu Gmail · Sender name: `High Market TCG`
   - Host: `smtp.gmail.com` · Port: `465` · Username: tu Gmail · Password: la contraseña de aplicación
4. **Authentication › Rate Limits**: sube "emails per hour" (ej: 100).

### 3. Conectar la página
Copia de **Project Settings › API** la "Project URL" y la clave "anon public" en `config.js`, dentro de `supabase`.
Desde ese momento:
- La tienda muestra el botón "Entrar" / "Mi cuenta".
- `admin.html` pide correo y código en vez del token de GitHub (tu correo ya es administrador).

## Stock reservado por pedidos confirmados
Corre `supabase/07-reservas-y-avisos.sql` una vez en el SQL Editor. Desde ahí:
- Al pasar un pedido a **Confirmado** (o Pagado, Enviado, Entregado) en el panel, sus cartas se descuentan de la
  tienda por 12 horas (`horasReserva` en `config.js`). En ese rato descuéntalas también en Scry; la
  sincronización (cada 6 horas) trae el stock real. Si cancelas el pedido, las cartas vuelven.
- Para ventas sin cuenta (WhatsApp, en persona), en la pestaña **Cartas** del panel usa **Vendí 1**.
  **Deshacer** borra la última venta marcada a mano.
- La tienda solo puede leer cuántas unidades de cada SKU están reservadas, nunca de quién es el pedido.

## Gastos, resumen del mes y Google Sheets
La pestaña **Gastos** del panel guarda compras y boletas, y ventas hechas fuera de la web y de Scry ("Otro ingreso").
Muestra ventas, gastos, utilidad y el margen estimado de cada mes. Las ventas de la web (pagadas, enviadas o
entregadas) y las de Scry con pago confirmado ahí se cuentan solas desde diciembre 2026 (una pagada por fuera se anota a mano); los meses anteriores se anotan como "Otro ingreso".

Instalación (una sola vez):
1. **SQL Editor › New query**: pega `supabase/19-gastos.sql` y presiona Run (antes deben estar corridos los SQL 15 y 17).
2. **Edge Functions › Deploy a new function › Via Editor**: nombre `hoja`, pega `supabase/functions/hoja/index.ts`
   y presiona Deploy. (Con la terminal: `supabase functions deploy hoja --no-verify-jwt`.)
3. En la función, pestaña **Details**: desactiva **Verify JWT with legacy secret** (Google Sheets no manda sesión;
   los datos los protege la clave) y guarda.
4. En el panel: **Gastos › Conectar con Google Sheets y costo estimado › Copiar clave**.
5. En la hoja de cálculo, en la primera celda bajo los encabezados de cada pestaña (cambia la dirección del
   proyecto, el año y la clave; `hoja` puede ser `gastos`, `ingresos` o `cartas`):

       =IMPORTDATA("https://TU-PROYECTO.supabase.co/functions/v1/hoja?hoja=gastos&ano=2026&clave=TU_CLAVE")

   Las columnas que llegan, en orden:
   - `gastos`: ID, fecha, mes, categoría, detalle, proveedor, fijo o variable, método, documento, (vacía), (vacía), monto, estado.
   - `ingresos`: ID, fecha, mes, canal, línea, referencia, detalle, método, documento, (vacía), (vacía), monto, estado.
   - `cartas`: fecha, mes, canal, venta, carta, cantidad, venta en $, costo estimado, margen estimado.

   Las celdas bajo la fórmula tienen que estar vacías. Google la vuelve a leer sola cada cierto rato (alrededor de una hora).

Hay dos hojas más:
- `top`: las 15 cartas más vendidas de un mes (agrega `&mes=12`): puesto, carta, cantidad, venta en $.
- `inventario` (no necesita `ano`): una fila con fecha, publicaciones con stock, unidades, valor del stock y promedio
  mensual de ventas de los últimos 6 meses cerrados (un mes sin ventas anotadas cuenta como 0). Sale de `stock.json`,
  sin los ajustes a mano del panel.

Si ya tenías esto instalado: corre de nuevo `supabase/19-gastos.sql` y vuelve a desplegar la función `hoja`.

**Botón "Actualizar Google Sheets"** (panel, pestaña Gastos). Google no deja forzar `IMPORTDATA` desde fuera, así que el
botón avisa a un pequeño script de tu hoja. La clave va en la celda B19 de la pestaña `Configuracion`.
1. En la hoja: **Extensiones › Apps Script**, pega esto y presiona **Guardar**:

   ```js
   function doPost(e) {
     const c = SpreadsheetApp.getActive().getSheetByName('Configuracion');
     if (!e.postData || e.postData.contents !== String(c.getRange('B19').getValue())) return ContentService.createTextOutput('clave');
     c.getRange('B21').setValue(new Date());
     return ContentService.createTextOutput('ok');
   }
   ```
2. **Implementar › Nueva implementación › Aplicación web**: ejecutar como **Yo**, acceso **Cualquier usuario**;
   presiona Implementar y autoriza.
3. Copia la dirección que termina en `/exec` y guárdala en el panel: **Gastos › Conectar con Google Sheets y costo
   estimado › Dirección del botón (Apps Script)**.

Las fórmulas llevan `&v=` con la fecha de B21: al presionar el botón cambia esa fecha, cambia la dirección y por eso
Google vuelve a pedir los datos.

    =IMPORTDATA("https://TU-PROYECTO.supabase.co/functions/v1/hoja?hoja=top&ano=2026&mes=12&clave="&Configuracion!B19&"&v="&N(Configuracion!B21))

Quien tenga la clave puede leer esos datos: no compartas la hoja con "cualquiera con el enlace". Si se filtra,
usa **Cambiar clave** en el panel y pega la nueva en las fórmulas.

## Aviso por correo de cartas deseadas
Después de cada sincronización con Scry, la GitHub Action revisa las listas de deseados y manda un correo a
cada cliente con las cartas de su lista que llegaron (un correo por cliente, máximo 40 por corrida). No repite el
aviso; si la carta se agota y vuelve a llegar, avisa de nuevo. Requiere `07-reservas-y-avisos.sql` y tres
secretos en GitHub (**Settings › Secrets and variables › Actions › New repository secret**):
- `SUPABASE_SERVICE_KEY`: una clave secreta de Supabase. En **Settings › API Keys**, pestaña
  "Publishable and secret API keys", sección **Secret keys** (empieza con `sb_secret_`; si no hay, crea una con
  "Add new secret key"). También sirve la `service_role` de la pestaña de claves Legacy. Es secreta: nunca la
  pongas en `config.js` ni en la página.
- `SMTP_USUARIO`: el Gmail que ya envía los códigos.
- `SMTP_CLAVE`: la contraseña de aplicación de ese Gmail (la misma del paso 2 sirve).

Sin los secretos, ese paso no hace nada. Para ver qué enviaría sin enviar: `python3 avisar_deseadas.py --prueba`
con `SUPABASE_SERVICE_KEY` en el entorno.

## Contador de visitas (Cloudflare Web Analytics)
Gratis y sin cookies. En https://dash.cloudflare.com (la misma cuenta del CAPTCHA) entra a
**Analytics & Logs › Web Analytics › Add a site**, escribe `highmarket.cl` y elige la opción manual
(sin cambiar DNS). Copia el valor de `token` del código que te muestra y pégalo en `analytics` de `config.js`.
Cuenta las visitas de la tienda, Mi cuenta y la página de enlaces, y muestra de dónde llegan.

## Seguridad
- No hay contraseñas guardadas en ningún lado. La clave "anon" es pública: lo que protege los datos son las
  reglas de `setup.sql` (cada cliente ve solo lo suyo; solo administradores cambian ajustes, pedidos y roles).
- Un cliente no puede cambiarse a administrador ni modificar un pedido ya enviado.
- Los puntos solo los cambia la función `ajustar_puntos` de la base de datos, que rechaza a quien no sea
  administrador. Cada cambio queda en un historial (cuánto, motivo, quién y cuándo) que no se puede editar ni
  borrar desde la página, y el saldo nunca queda negativo.
- El panel avisa en rojo cuando un pedido trae un total o precios distintos a los actuales: el precio lo
  calcula el navegador del cliente, así que revísalo antes de cobrar.
- Las páginas declaran una política de seguridad (Content-Security-Policy, en el `<head>` de `index.html`,
  `cuenta.html` y `admin.html`): solo se cargan scripts de este sitio, de Cloudflare Turnstile y del contador de
  Cloudflare, y solo se conecta con Supabase, Scryfall, GitHub, Google Sheets y Cloudflare. Si agregas otro servicio, súmalo ahí en las tres.

## Pedidos en la tienda (función `aviso-pedido`)
Cuando el cliente toca "Confirmar pedido" (con o sin cuenta), la función `aviso-pedido` de Supabase crea el pedido,
toma los precios del catálogo publicado (no los que manda la página), aparta las cartas, te manda un correo con el
detalle y las imágenes, y le manda al cliente su confirmación con el número de pedido y cómo pagar (los datos de
transferencia salen del panel: Tienda > "Datos para transferencia"). Sin sesión, el pedido tiene que pasar la
verificación anti-bots de Turnstile. Límite contra abuso: 8 pedidos por hora desde una misma conexión y 60 en total.
Pendiente y Confirmado apartan las cartas hasta 7 días; Pagado, Enviado y Entregado, `horasReserva` horas más.
Requiere `supabase/10-pedidos-en-la-tienda.sql`. Si la función falla, el cliente ve un enlace para mandarlo por WhatsApp.

Instalación (una sola vez):
1. **SQL Editor › New query**: pega `supabase/08-aviso-pedidos.sql` y presiona Run; luego lo mismo con `supabase/10-pedidos-en-la-tienda.sql`.
2. **Edge Functions › Deploy a new function › Via Editor**: nombre `aviso-pedido`, pega el contenido de
   `supabase/functions/aviso-pedido/index.ts` y presiona Deploy.
   (Con la terminal: `supabase functions deploy aviso-pedido --no-verify-jwt`.)
3. En la función, pestaña **Details**: desactiva **Verify JWT with legacy secret** (la página llama con la clave
   pública `sb_publishable_...`, que no es un JWT) y guarda.
4. **Edge Functions › Secrets**: agrega
   - `SMTP_USUARIO`: tu Gmail
   - `SMTP_CLAVE`: la contraseña de aplicación de ese Gmail (la misma de SMTP Settings)
   - `AVISO_CORREO` (opcional): dónde llegan los avisos, si no es solo el mismo Gmail. Para varios, sepáralos
     con coma (ej: `tienda@gmail.com, otro@gmail.com`); incluye también tu Gmail si lo quieres seguir recibiendo.
   - `TURNSTILE_SECRET`: la clave secreta de Cloudflare Turnstile (la misma de Authentication › Attack Protection).
     **Obligatoria**: sin ella, los pedidos sin sesión se rechazan.
5. Prueba: arma un pedido en la tienda y toca "Confirmar pedido". Si no llega, mira
   **Edge Functions › aviso-pedido › Logs**.

Los avisos quedan guardados en la tabla `avisos_pedido` (180 días). Para apagarlo, pon `avisoPedido: false` en `config.js`.
Las formas de entrega del pedido (envío, retiro en Metro Santa Isabel, retiro en Magic4ever) se cambian en `entregas`
dentro de `config.js`.
