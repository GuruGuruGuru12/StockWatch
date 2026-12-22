// =====================================================================
//  CONFIGURACIÓN DE LA TIENDA: lo único que necesitas editar.
// =====================================================================
window.TIENDA = {
  // Nombre que aparece en la pestaña y en los mensajes de WhatsApp (el logo de arriba es img/logo.svg).
  nombre: "High Market TCG",
  lema: "Cartas sueltas de Magic: The Gathering en Chile",

  // Tu número de WhatsApp con código de país, sin "+", espacios ni guiones.
  // Ejemplo Chile: 56912345678
  whatsapp: "56978105680",

  // De dónde se lee el stock:
  //  - "stock.csv" para usar el archivo que está junto a la página, o
  //  - el enlace CSV de tu Google Sheets publicado
  //    (Archivo > Compartir > Publicar en la Web > formato CSV).
  stockUrl: "stock.csv",

  // Ajustes que haces desde el panel de administrador (admin.html): precios, destacadas,
  // cartas ocultas, cartas extra y textos. La sincronización diaria con Scry nunca los toca.
  ajustesUrl: "ajustes.json",
  // Repositorio donde el panel de administrador guarda los ajustes.
  repo: "GuruGuruGuru12/StockWatch",

  // Cuentas con código por correo (clientes y administradores). Ver LEEME-cuentas.md.
  // Ambos datos están en Supabase > Project Settings > API. La clave "anon" es pública por diseño.
  // Mientras estén vacíos, el panel usa el token de GitHub y la tienda no muestra "Entrar".
  supabase: {
    url: "https://bsregiypkftzynrcwmaj.supabase.co",
    anonKey: "sb_publishable_Gr9kmEmTFyiyWKyQlhqXpQ_fTFA1u1v",
    // Largo del código que envía Supabase (Authentication > Providers > Email > Email OTP Length).
    digitos: 8,
    // Clave pública (Site Key) de Cloudflare Turnstile: protege el envío de códigos contra bots.
    turnstile: "0x4AAAAAAGk1XWvXzWPlmI87",
  },

  // Texto que se muestra al pie del pedido.
  notaPedido: "Tus cartas quedan apartadas 7 días. Te llega un correo con el número de pedido y cómo pagar; confirmamos stock antes de cobrar.",

  // Formas de entrega que elige el cliente en el pedido. "pideDireccion: true" muestra el campo de comuna y dirección.
  entregas: [
    { texto: "Envío por pagar con Starken o Blue Express", pideDireccion: true },
    { texto: "Retiro a coordinar en Metro Santa Isabel" },
    { texto: "Retiro a coordinar en Magic4ever (martes desde las 18:00)" },
  ],

  // Pedidos creados en la tienda (función "aviso-pedido" de Supabase, ver LEEME-cuentas.md): aparta las cartas
  // y manda el correo a ti y al cliente. Si está en false o la función falla, el cliente puede mandarlo por WhatsApp.
  avisoPedido: true,

  // Aviso destacado arriba del catálogo (déjalo en "" para no mostrar nada).
  aviso: "Juaco's MTG Shop ahora es High Market TCG. Es la misma tienda: tu cuenta, tus puntos y tus pedidos siguen igual.",

  // Enlaces a tus redes, se muestran arriba a la derecha.
  redes: [
    { nombre: "Instagram", url: "https://instagram.com/latiendadeljuacomtg" },
    { nombre: "Scry", url: "https://marketplace.scry.cl/juaco-s-mtg-shop" },
    { nombre: "Spark TCG", url: "https://sparktcg.store/stores/juacos-mtg-shop" },
    { nombre: "Más enlaces", url: "links.html" },
  ],

  // Precio automático: si dejas "precio" vacío en la planilla, se calcula con el
  // precio de referencia en USD de Scryfall × esta tasa, redondeado hacia arriba.
  // Pon 0 para desactivarlo (las cartas sin precio dirán "A consultar").
  tasaUSD: 700,
  redondeo: 100,

  // Horas que la tienda descuenta las cartas de un pedido confirmado (o una venta marcada en el panel),
  // mientras las descuentas en Scry y la sincronización lo trae. GitHub a veces atrasa la sincronización
  // programada hasta ~20 horas, por eso 48 (máximo 72). Pon 0 para desactivarlo.
  horasReserva: 48,

  // Contador de visitas de Cloudflare Web Analytics (gratis, sin cookies). Pega aquí el "token"
  // que te da Cloudflare (ver LEEME-cuentas.md). Vacío = sin contador.
  analytics: "",

  // Mostrar cartas con cantidad 0 como "Agotada" (true) u ocultarlas (false).
  mostrarAgotadas: false,
};
