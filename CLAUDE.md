# Instrucciones para Claude en este repositorio

Tienda de cartas sueltas de Magic (https://highmarket.cl): sitio estático en Cloudflare (Workers) + Supabase.
Ver `LEEME.md` para el funcionamiento del sitio.

## Flujo obligatorio de skills

En **cualquier** tarea dentro de este repositorio, ejecuta este flujo automáticamente, sin que te lo pidan,
y **avisa al usuario qué skill estás usando** cada vez que uses una:

1. **/findskills** al iniciar cualquier tarea o integración: busca si hay una skill que sirva
   (`zizi-skills:find-skills` o la búsqueda de skills disponible).
2. **/grillme** antes de escribir código o cambiar arquitectura: cuestiona supuestos y casos borde con el usuario
   (`mattpocock-skills:grilling`). Si el usuario no está disponible, haz las preguntas en una tarjeta de decisión,
   avanza con la opción recomendada y dilo.
3. **/ponytail** durante toda la implementación: el cambio más pequeño que resuelve todo, en orden
   (`ponytail:ponytail`).
4. **/grill** antes de finalizar cualquier entrega: audita el código y corrige fallos
   (`ponytail:ponytail-review` o `code-review`).

Si una de estas skills no está instalada en la sesión, usa la más parecida disponible y avisa cuál usaste.

## Reglas del sitio

- Al cambiar `styles.css` o `app.js`, sube el `?v=` en `index.html`, `cuenta.html` y `admin.html` para que los navegadores no usen la versión vieja.
- Marca: High Market TCG (antes Juaco's MTG Shop; Spark sigue con el nombre antiguo; Instagram es @highmarketcg). Fondo negro con paneles gris carbón, texto crema, ocre y Poppins (servida desde `fonts/`). El ocre es para precios y acciones; el rojo del logo, solo para marca (línea de la cabecera y avisos).
- Pruebas visuales en celular y escritorio antes de abrir un PR; la mayoría de los clientes compra desde el celular.
- Revisor de Impeccable: `.claude/settings.json` lo corre solo al editar si la sesión se abrió en esta carpeta. Si no se activó (pasa en los hilos en la nube), al terminar de editar HTML, CSS o JS corre `.claude/skills/impeccable/scripts/impeccable detect --json --changed`, corrige lo que sea un problema real y avisa lo que dejaste.
