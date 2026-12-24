# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Principal: el que sabe a lo que viene.** Jugador de Magic en Chile que ya tiene claro qué cartas quiere. Las busca por nombre o pega su lista de mazo, casi siempre desde el celular, y quiere terminar rápido.
- **Segundo: el que hojea.** Le gusta mirar el catálogo sin una carta en mente: destacadas, recién llegadas, ediciones y formatos.
- Si los dos chocan, gana el que sabe a lo que viene.
- Juegan cualquier formato: todos pesan igual. La tienda no está pensada para coleccionistas.
- **Interno:** el dueño, que administra pedidos, stock, precios y ventas presenciales en `admin.html`.

## Product Purpose

Vender cartas sueltas de Magic: The Gathering en Chile, con precios en pesos, directo en la página. Es el canal de venta principal.
Éxito: un catálogo que se sincroniza bien y una compra lo más simple posible.

## Positioning

El pedido más rápido: buscas la carta o pegas tu lista de mazo, ves qué hay en stock con precio en pesos y lo pides sin crear una cuenta.

## Operating Context

- El stock viene de Scry y se sincroniza solo; puede tener hasta un día de atraso. Por eso se confirma el stock antes de cobrar.
- El cliente confirma el pedido en la página, las cartas quedan apartadas 7 días y le llega un correo. El dueño cierra cada pedido a mano.
- Pago por transferencia, en efectivo o con tarjeta al retirar (con tarjeta se suma 19% de IVA, y ambos precios se muestran).
- Entrega: envío por pagar con Starken o Blue Express, o retiro coordinado en Santiago. Los puntos de retiro vigentes están en `config.js`.

## Capabilities and Constraints

- Catálogo con búsqueda, sugerencias, filtros, búsqueda avanzada, secciones por formato, lista de mazo, carrito, cuenta con código por correo, deseados y puntos.
- Solo venta (no se compran cartas) y solo Magic por ahora.
- Sitio estático en GitHub Pages, sin framework ni compilación en la tienda, con Supabase para cuentas y pedidos. La política de seguridad (CSP) solo permite scripts propios y los de Cloudflare.
- Las imágenes y los datos de las cartas vienen de Scryfall y pueden no cargar.
- Términos: "carrito", "pedido", "lista de mazo", "edición", "foil", y condición NM, LP, MP, HP o DMG. Los nombres de cartas van en inglés.
- Sin decidir: pago en línea (se anuncia como "Próximamente") y cómo se canjean los puntos en la página.

## Brand Commitments

- Nombre: **High Market TCG** (antes Juaco's MTG Shop). Logo: `img/logo.svg`. Instagram: @highmarketcg.
- Español de Chile, trato de "tú", frases cortas y directas.
- La tienda siempre habla como "nosotros" ("te mostramos", "confirmamos"), nunca como "yo".
- El sitio no está afiliado a Wizards of the Coast y debe decirlo.

## Evidence on Hand

- Stock real: `stock.json`. Mazos por formato: `formatos.json`. Guía de condiciones y formas de pago: `index.html`.
- No hay en el repositorio testimonios, reseñas, cifras de clientes ni prensa: no inventarlos.

## Product Principles

1. El pedido más rápido es mejor: cada paso, campo o clic de más tiene que justificarse. Comprar no exige cuenta.
2. Primero el celular: ahí compra la mayoría.
3. La carta, su precio y si hay stock se ven antes que cualquier otra cosa. Hojear suma, pero no estorba al que busca.
4. Nada de sorpresas: IVA, envío por pagar y estado de la carta se dicen antes de confirmar.
5. Ningún formato manda sobre otro.

## Accessibility & Inclusion

Ya se cuida y no debe perderse: foco visible, uso con teclado, textos para lector de pantalla y animaciones que se apagan con "reducir movimiento". No hay un estándar formal definido.
