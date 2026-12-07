// =====================================================================
//  CONFIGURACIÓN DE LA TIENDA: lo único que necesitas editar.
// =====================================================================
window.TIENDA = {
  // Nombre que aparece arriba en la página y en el mensaje de WhatsApp.
  nombre: "Juaco's MTG Shop",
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

  // Texto que se agrega al final de cada pedido de WhatsApp.
  notaPedido: "Pago por transferencia. Envío por Starken/Chilexpress o retiro a coordinar.",

  // Aviso destacado arriba del catálogo (déjalo en "" para no mostrar nada).
  aviso: "Confirmamos edición, idioma y foil de cada carta antes de cerrar la venta.",

  // Enlaces a tus redes, se muestran arriba a la derecha.
  redes: [
    // { nombre: "Instagram", url: "https://instagram.com/tu_tienda" },
    // { nombre: "Facebook", url: "https://facebook.com/tu_tienda" },
  ],

  // Precio automático: si dejas "precio" vacío en la planilla, se calcula con el
  // precio de referencia en USD de Scryfall × esta tasa, redondeado hacia arriba.
  // Pon 0 para desactivarlo (las cartas sin precio dirán "A consultar").
  tasaUSD: 700,
  redondeo: 100,

  // Mostrar cartas con cantidad 0 como "Agotada" (true) u ocultarlas (false).
  mostrarAgotadas: false,
};
