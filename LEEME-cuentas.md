# Cuentas con código por correo

Clientes y administradores entran con su correo y un código de 8 dígitos (sin contraseñas).
- **Clientes**: guardan nombre, teléfono, comuna y dirección; ven "Mis pedidos". Los pedidos que envían por
  WhatsApp con la sesión iniciada quedan registrados.
- **Administradores**: entran a `admin.html`. Toda cuenta nueva es cliente; solo un administrador puede subir a
  otra cuenta a administrador (pestaña Usuarios).
- Los ajustes del panel (precios, destacadas, cambios, cartas extra, textos) pasan a guardarse en Supabase.
  La primera vez se copian desde `ajustes.json`.

## Puesta en marcha (una sola vez)

### 1. Supabase (gratis)
1. Crea una cuenta en https://supabase.com y un proyecto (ej: `juacos-shop`, región São Paulo). Guarda la
   contraseña de la base de datos en un lugar seguro (no se usa en la página).
2. **SQL Editor › New query**: pega `supabase/setup.sql`, cambia `TU_CORREO@ejemplo.com` por tu correo y presiona Run.
   Después corre también `supabase/02-mi-cuenta.sql` y `supabase/03-limites.sql` (límites contra abuso:
   tamaño de pedidos, 10 pedidos por hora por cliente, máximo de deseadas y direcciones) y
   `supabase/04-metricas.sql` (los números del Dashboard del panel; solo los administradores pueden verlos) y
   `supabase/05-lista-deseados.sql` (cuántas copias busca cada cliente en su lista de deseados).
3. **Authentication › Sign In / Providers › Email**: deja Email activado. Activa "Confirm email".
4. **Authentication › Emails › Templates**: en **Magic Link** y en **Confirm signup**, reemplaza el cuerpo por:

       <h2>Tu código para Juaco's MTG Shop</h2>
       <p>Escribe este código en la página: <b style="font-size:24px;letter-spacing:4px">{{ .Token }}</b></p>
       <p>Vence en 1 hora. Si no lo pediste, ignora este correo.</p>

   Asunto sugerido: `Tu código: {{ .Token }}`.

### 2. Correo de envío (Gmail, gratis)
El correo propio de Supabase solo envía a los miembros de tu equipo, así que para clientes hace falta SMTP.
1. En tu cuenta de Google activa la **verificación en 2 pasos**.
2. Crea una **contraseña de aplicación** en https://myaccount.google.com/apppasswords (nombre: "Supabase").
3. En Supabase **Authentication › Emails › SMTP Settings** activa "Custom SMTP":
   - Sender email: tu Gmail · Sender name: `Juaco's MTG Shop`
   - Host: `smtp.gmail.com` · Port: `465` · Username: tu Gmail · Password: la contraseña de aplicación
4. **Authentication › Rate Limits**: sube "emails per hour" (ej: 100).

### 3. Conectar la página
Copia de **Project Settings › API** la "Project URL" y la clave "anon public" en `config.js`, dentro de `supabase`.
Desde ese momento:
- La tienda muestra el botón "Entrar" / "Mi cuenta".
- `admin.html` pide correo y código en vez del token de GitHub (tu correo ya es administrador).

## Seguridad
- No hay contraseñas guardadas en ningún lado. La clave "anon" es pública: lo que protege los datos son las
  reglas de `setup.sql` (cada cliente ve solo lo suyo; solo administradores cambian ajustes, pedidos y roles).
- Un cliente no puede cambiarse a administrador ni modificar un pedido ya enviado.
- El panel avisa en rojo cuando un pedido trae un total o precios distintos a los actuales: el precio lo
  calcula el navegador del cliente, así que revísalo antes de cobrar.
- Las páginas declaran una política de seguridad (Content-Security-Policy, en el `<head>` de `index.html`,
  `cuenta.html` y `admin.html`): solo se cargan scripts de este sitio y de Cloudflare Turnstile, y solo se
  conecta con Supabase, Scryfall, GitHub y Google Sheets. Si agregas otro servicio, súmalo ahí en las tres.
