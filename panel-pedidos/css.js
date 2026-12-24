// Junta el CSS de Astryx en ../pedidos-ui.css. El orden de las capas está en admin.html.
import { readFileSync, writeFileSync } from "node:fs";
import { transformSync } from "esbuild";
const leer = (r) => readFileSync(new URL(r, import.meta.url), "utf8");
const cambiar = (css, antes, despues) => {
  if (!css.includes(antes)) throw new Error(`Astryx cambió y ya no trae: ${antes}`);
  return css.replace(antes, despues);
};
// El reset y los estilos de texto del tema se limitan a Pedidos (.p-ui), para no cambiar las otras pestañas del panel.
const reset = cambiar(leer("node_modules/@astryxdesign/core/src/reset.css"), "@layer reset, astryx-base, astryx-theme;", "");
const tema = cambiar(leer("high-market.css"), '@scope ([data-astryx-theme="high-market"]) to ([data-astryx-theme])', "@scope (.p-ui)");
const css = `@scope (.p-ui) {\n${reset}\n}\n` + leer("node_modules/@astryxdesign/core/dist/astryx.css") + tema;
writeFileSync(new URL("../pedidos-ui.css", import.meta.url),
  "/* Astryx, MIT (c) Meta Platforms. Generado por panel-pedidos/css.js: no editar a mano. */\n" + transformSync(css, { loader: "css", minify: true }).code);
