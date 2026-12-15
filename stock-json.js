/* Lee stock.json en su formato compacto (versión 2, ver stock_json.py) y lo devuelve como
 * { cols, rows }, igual que la versión antigua, para que el resto del código no cambie. */
(function () {
  "use strict";
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  window.stockFilas = function (js) {
    if (!js || js.rows) return js;           // versión antigua: ya viene por filas
    const { cols, data, dic = {} } = js;
    const n = js.n != null ? js.n : (data[0] || []).length;
    const columnas = cols.map((c, j) => {
      let col = data[j];
      if (dic[c]) { const d = dic[c]; col = col.map((i) => d[i]); }
      if (c === "img") col = col.map((v) => (UUID.test(v) ? `front/${v[0]}/${v[1]}/${v}.jpg` : v));
      return col;
    });
    const rows = new Array(n);
    for (let i = 0; i < n; i++) { const r = new Array(cols.length); for (let j = 0; j < cols.length; j++) r[j] = columnas[j][i]; rows[i] = r; }
    return { cols, rows };
  };
})();
