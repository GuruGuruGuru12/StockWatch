# Product

<!-- impeccable:product-schema 1 -->

> Borrador. Lo marcado **[por confirmar]** es una inferencia que falta que el dueño apruebe.

## Platform

web

## Users

- **Principal [por confirmar]:** jugador de Magic en Chile que ya sabe qué cartas le faltan para su mazo y las busca desde el celular, por nombre o pegando su lista.
- Juegan cualquier formato: todos pesan igual. La tienda no está pensada para coleccionistas.
- **Secundario:** el dueño, que administra pedidos, stock, precios y ventas presenciales en `admin.html`.

## Product Purpose

Vender cartas sueltas de Magic: The Gathering en Chile, con precios en pesos, directo en la página. Es el canal de venta principal.
Éxito: un catálogo que se sincroniza bien y una compra lo más simple posible.

## Positioning

**[por confirmar]** Pegas tu lista de mazo, ves al tiro qué hay en stock con precio en pesos y lo pides sin crear una cuenta.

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
- **[por confirmar]** La tienda habla en plural ("te mostramos", "confirmamos"). Hoy algunos textos usan "yo" ("lo que tengo", "escribirme").
- El sitio no está afiliado a Wizards of the Coast y debe decirlo.

## Evidence on Hand

- Stock real: `stock.json`. Mazos por formato: `formatos.json`. Guía de condiciones y formas de pago: `index.html`.
- No hay en el repositorio testimonios, reseñas, cifras de clientes ni prensa: no inventarlos.

## Product Principles

1. Primero el celular: ahí compra la mayoría.
2. La carta, su precio y si hay stock se ven antes que cualquier otra cosa.
3. Comprar no exige cuenta.
4. Nada de sorpresas: IVA, envío por pagar y estado de la carta se dicen antes de confirmar.
5. Ningún formato manda sobre otro.

## Accessibility & Inclusion

Ya se cuida y no debe perderse: foco visible, uso con teclado, textos para lector de pantalla y animaciones que se apagan con "reducir movimiento". No hay un estándar formal definido.
