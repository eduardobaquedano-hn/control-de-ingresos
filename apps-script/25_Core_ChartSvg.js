/**
 * Core_ChartSvg — gráficas SVG generadas en servidor (sin canvas del navegador).
 * Paleta oficial Institución demo: coral #FF6B3D (serie actual), gris urbano #3B4048 /
 * gris neutro #7A8089 (serie base), carbón #1A1E23 (texto), #ECEFF2 (rejilla).
 * Las diferencias se indican con signo y texto, no solo con color.
 */
var ChartSvg = (function () {
  'use strict';
  var C = { coral: '#FF6B3D', coralDark: '#C2410C', carbon: '#1A1E23', urbano: '#3B4048', neutro: '#7A8089', claro: '#ECEFF2', blanco: '#FFFFFF', texto2: '#5B616B' };
  var FONT = "Inter, 'Source Sans 3', Arial, sans-serif";
  var FONT_T = "Montserrat, Poppins, Arial, sans-serif";

  function esc(s) { return String(s === null || s === undefined ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  /** Rótulo de eje sin abreviaturas ambiguas: "L 250 millones", "L 1,000 millones", "L 500 mil". */
  function shortL(c) {
    if (c === null || c === undefined) return 'N/D';
    var a = Math.abs(c) / 100, s;
    var grp = function (x) { return String(x).replace(/\B(?=(\d{3})+(?!\d))/g, ','); };
    var num = function (x) { return Math.abs(x - Math.round(x)) < 1e-9 ? grp(Math.round(x)) : grp(Math.floor(x)) + '.' + String(Math.round((x - Math.floor(x)) * 10)).slice(0, 1); };
    if (a === 0) s = '0';
    else if (a >= 1e6) s = num(a / 1e6) + ' millones';
    else if (a >= 1e3) s = num(a / 1e3) + ' mil';
    else s = num(a);
    return (c < 0 ? '-' : '') + 'L ' + s;
  }
  function niceMax_(v) {
    if (v <= 0) return 1;
    var p = Math.pow(10, Math.floor(Math.log(v) / Math.LN10)), n = v / p;
    var m = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
    return m * p;
  }

  /**
   * Barras horizontales agrupadas: acumulado actual vs meta anual por unidad.
   * @param {Object} d {titulo, subtitulo, pie, filas:[{nombre, actual, base, avanceDisplay}], serieA, serieB}
   */
  function groupedBars(d, opts) {
    opts = opts || {};
    var W = opts.width || 1000, labelW = 230, rightPad = 150, top = 92, rowH = 64, barH = 20, gap = 4;
    var H = top + d.filas.length * rowH + 46;
    var maxV = 0;
    d.filas.forEach(function (f) { maxV = Math.max(maxV, Math.abs(f.actual || 0), Math.abs(f.base || 0)); });
    var vmax = niceMax_(maxV), plotW = W - labelW - rightPad;
    var x = function (v) { return labelW + Math.max(0, (v || 0)) / vmax * plotW; };
    var s = [];
    s.push('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + esc(d.titulo) + '" font-family="' + esc(FONT) + '">');
    s.push('<rect width="' + W + '" height="' + H + '" fill="' + C.blanco + '"/>');
    s.push('<text x="16" y="28" font-family="' + esc(FONT_T) + '" font-size="19" font-weight="700" fill="' + C.carbon + '">' + esc(d.titulo) + '</text>');
    if (d.subtitulo) s.push('<text x="16" y="50" font-size="13" fill="' + C.texto2 + '">' + esc(d.subtitulo) + '</text>');
    // leyenda
    var lx = 16, ly = 70;
    s.push('<rect x="' + lx + '" y="' + (ly - 10) + '" width="14" height="12" rx="2" fill="' + C.coral + '"/><text x="' + (lx + 20) + '" y="' + ly + '" font-size="12.5" fill="' + C.carbon + '">' + esc(d.serieA) + '</text>');
    var lx2 = lx + 30 + d.serieA.length * 7;
    s.push('<rect x="' + lx2 + '" y="' + (ly - 10) + '" width="14" height="12" rx="2" fill="' + C.urbano + '"/><text x="' + (lx2 + 20) + '" y="' + ly + '" font-size="12.5" fill="' + C.carbon + '">' + esc(d.serieB) + '</text>');
    // rejilla
    for (var g = 0; g <= 4; g++) {
      var gx = labelW + plotW * g / 4;
      s.push('<line x1="' + gx + '" y1="' + (top - 6) + '" x2="' + gx + '" y2="' + (top + d.filas.length * rowH) + '" stroke="' + C.claro + '" stroke-width="1"/>');
      s.push('<text x="' + gx + '" y="' + (top + d.filas.length * rowH + 16) + '" font-size="11" fill="' + C.neutro + '" text-anchor="middle">' + esc(shortL(Math.round(vmax * g / 4))) + '</text>');
    }
    d.filas.forEach(function (f, i) {
      var y0 = top + i * rowH + 6;
      s.push('<text x="' + (labelW - 12) + '" y="' + (y0 + barH + 2) + '" font-size="13" font-weight="600" fill="' + C.carbon + '" text-anchor="end">' + esc(f.nombre) + '</text>');
      if (f.avanceDisplay) s.push('<text x="' + (labelW - 12) + '" y="' + (y0 + barH + 18) + '" font-size="11.5" fill="' + C.texto2 + '" text-anchor="end">Avance ' + esc(f.avanceDisplay) + '</text>');
      [[f.actual, C.coral, 0], [f.base, C.urbano, 1]].forEach(function (b) {
        var yy = y0 + b[2] * (barH + gap);
        if (b[0] === null || b[0] === undefined) {
          s.push('<text x="' + (labelW + 4) + '" y="' + (yy + 14) + '" font-size="11.5" fill="' + C.neutro + '">N/D</text>');
          return;
        }
        var w = Math.max(1.5, x(b[0]) - labelW);
        s.push('<rect x="' + labelW + '" y="' + yy + '" width="' + w.toFixed(1) + '" height="' + barH + '" rx="3" fill="' + b[1] + '"/>');
        s.push('<text x="' + (labelW + w + 6).toFixed(1) + '" y="' + (yy + 14.5) + '" font-size="11.5" fill="' + C.carbon + '">' + esc(Money.format(b[0])) + '</text>');
      });
    });
    if (d.pie) s.push('<text x="16" y="' + (H - 10) + '" font-size="12.5" font-weight="600" fill="' + C.carbon + '">' + esc(d.pie) + '</text>');
    s.push('</svg>');
    return s.join('');
  }

  /** Columnas mensuales A vs B (tendencia). */
  function monthlyColumns(d, opts) {
    opts = opts || {};
    var W = opts.width || 1000, H = 300, L = 70, R = 20, T = 56, B = 40;
    var maxV = 0;
    d.puntos.forEach(function (p) { maxV = Math.max(maxV, p.a || 0, p.b || 0); });
    var vmax = niceMax_(maxV), pw = W - L - R, ph = H - T - B, slot = pw / 12, bw = Math.min(26, slot / 2 - 4);
    var y = function (v) { return T + ph - Math.max(0, v) / vmax * ph; };
    var s = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + esc(d.titulo) + '" font-family="' + esc(FONT) + '">'];
    s.push('<rect width="' + W + '" height="' + H + '" fill="#fff"/>');
    s.push('<text x="12" y="22" font-family="' + esc(FONT_T) + '" font-size="15" font-weight="700" fill="' + C.carbon + '">' + esc(d.titulo) + '</text>');
    s.push('<rect x="12" y="34" width="12" height="10" fill="' + C.coral + '"/><text x="28" y="43" font-size="11.5">' + esc(d.serieA) + '</text>');
    s.push('<rect x="' + (40 + d.serieA.length * 6.5) + '" y="34" width="12" height="10" fill="' + C.urbano + '"/><text x="' + (56 + d.serieA.length * 6.5) + '" y="43" font-size="11.5">' + esc(d.serieB) + '</text>');
    for (var g = 0; g <= 4; g++) {
      var gy = T + ph * g / 4;
      s.push('<line x1="' + L + '" x2="' + (W - R) + '" y1="' + gy + '" y2="' + gy + '" stroke="' + C.claro + '"/>');
      s.push('<text x="' + (L - 6) + '" y="' + (gy + 4) + '" font-size="10.5" fill="' + C.neutro + '" text-anchor="end">' + esc(shortL(Math.round(vmax * (4 - g) / 4))) + '</text>');
    }
    d.puntos.forEach(function (p, i) {
      var cx = L + slot * i + slot / 2;
      if (p.a !== null && p.a !== undefined) s.push('<rect x="' + (cx - bw - 1) + '" y="' + y(p.a) + '" width="' + bw + '" height="' + (T + ph - y(p.a)) + '" fill="' + C.coral + '"><title>' + esc(Periods.nombreMes(p.mes) + ': ' + Money.format(p.a)) + '</title></rect>');
      if (p.b !== null && p.b !== undefined) s.push('<rect x="' + (cx + 1) + '" y="' + y(p.b) + '" width="' + bw + '" height="' + (T + ph - y(p.b)) + '" fill="' + C.urbano + '"><title>' + esc(Periods.nombreMes(p.mes) + ': ' + Money.format(p.b)) + '</title></rect>');
      s.push('<text x="' + cx + '" y="' + (H - B + 16) + '" font-size="11" fill="' + C.urbano + '" text-anchor="middle">' + esc(Periods.nombreMes(p.mes).slice(0, 3)) + '</text>');
      if (p.marca) s.push('<text x="' + cx + '" y="' + (H - B + 30) + '" font-size="9.5" fill="' + C.neutro + '" text-anchor="middle">' + esc(p.marca) + '</text>');
    });
    s.push('</svg>');
    return s.join('');
  }

  /** Barras horizontales simples con signo (participación o diferencias BI/Tesorería). */
  function signedBars(d, opts) {
    opts = opts || {};
    var W = opts.width || 1000, L = 240, R = 170, T = 44, rowH = 34;
    var H = T + d.filas.length * rowH + 16;
    var maxA = 0;
    d.filas.forEach(function (f) { maxA = Math.max(maxA, Math.abs(f.valor || 0)); });
    var vmax = niceMax_(maxA), pw = W - L - R, hasNeg = d.filas.some(function (f) { return (f.valor || 0) < 0; });
    var zero = hasNeg ? L + pw / 2 : L, scale = hasNeg ? pw / 2 / vmax : pw / vmax;
    var s = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + esc(d.titulo) + '" font-family="' + esc(FONT) + '">'];
    s.push('<rect width="' + W + '" height="' + H + '" fill="#fff"/>');
    s.push('<text x="12" y="24" font-family="' + esc(FONT_T) + '" font-size="15" font-weight="700" fill="' + C.carbon + '">' + esc(d.titulo) + '</text>');
    s.push('<line x1="' + zero + '" x2="' + zero + '" y1="' + (T - 4) + '" y2="' + (H - 10) + '" stroke="' + C.neutro + '"/>');
    d.filas.forEach(function (f, i) {
      var yy = T + i * rowH;
      s.push('<text x="' + (L - 10) + '" y="' + (yy + 15) + '" font-size="12.5" fill="' + C.carbon + '" text-anchor="end">' + esc(f.nombre) + '</text>');
      if (f.valor === null || f.valor === undefined) { s.push('<text x="' + (zero + 6) + '" y="' + (yy + 15) + '" font-size="11.5" fill="' + C.neutro + '">N/D</text>'); return; }
      var w = Math.max(1.5, Math.abs(f.valor) * scale), neg = f.valor < 0;
      var bx = neg ? zero - w : zero;
      s.push('<rect x="' + bx.toFixed(1) + '" y="' + (yy + 3) + '" width="' + w.toFixed(1) + '" height="18" rx="3" fill="' + (neg ? C.urbano : C.coral) + '"/>');
      var label = (f.texto || (neg ? '▼ ' : '▲ ') + Money.format(f.valor, { signoExplicito: true }));
      s.push('<text x="' + (neg ? bx - 6 : bx + w + 6).toFixed(1) + '" y="' + (yy + 16) + '" font-size="11.5" fill="' + C.carbon + '" text-anchor="' + (neg ? 'end' : 'start') + '">' + esc(label) + '</text>');
    });
    s.push('</svg>');
    return s.join('');
  }

  return { groupedBars: groupedBars, monthlyColumns: monthlyColumns, signedBars: signedBars, COLORS: C, shortL: shortL };
})();
