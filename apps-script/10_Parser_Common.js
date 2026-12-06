/**
 * Parser_Common — utilidades compartidas por los importadores.
 * Entrada estándar de todos los parsers ("libro normalizado"):
 *   { nombreArchivo, hojas: [ { nombre, valores: any[][], formulas?: string[][] } ] }
 * donde `valores` es exactamente lo que devuelve Range.getValues() de la copia
 * convertida a Google Sheets ('' = celda en blanco) y `formulas` lo que devuelve
 * Range.getFormulas() ('' = sin fórmula).
 */
var ParserCommon = (function () {
  'use strict';

  function colLetter(idx0) {
    var n = idx0 + 1, s = '';
    while (n > 0) { var r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
    return s;
  }
  function a1(r0, c0) { return colLetter(c0) + (r0 + 1); }

  function cell(hoja, r, c) {
    var row = hoja.valores[r];
    if (!row) return '';
    var v = row[c];
    return v === undefined || v === null ? '' : v;
  }
  function formula(hoja, r, c) {
    if (!hoja.formulas || !hoja.formulas[r]) return '';
    var f = hoja.formulas[r][c];
    return f === undefined || f === null ? '' : String(f);
  }
  function isBlank(v) { return v === '' || v === null || v === undefined || (typeof v === 'string' && v.trim() === ''); }
  function textKey(v) { return isBlank(v) ? '' : TextNorm.key(v); }

  function findSheet(libro, pred) {
    for (var i = 0; i < libro.hojas.length; i++) if (pred(libro.hojas[i])) return libro.hojas[i];
    return null;
  }
  function sheetByName(libro, name) {
    var k = TextNorm.key(name);
    return findSheet(libro, function (h) { return TextNorm.key(h.nombre) === k; });
  }
  function maxCols(hoja) {
    var m = 0;
    for (var i = 0; i < hoja.valores.length; i++) m = Math.max(m, hoja.valores[i].length);
    return m;
  }

  /** Crea un acumulador de validaciones. */
  function validator() {
    var list = [];
    function add(nivel, codigo, mensaje, evidencia, extra) {
      var v = { nivel: nivel, codigo: codigo, mensaje: mensaje, evidencia: evidencia || null };
      if (extra) for (var k in extra) v[k] = extra[k];
      list.push(v);
      return v;
    }
    return {
      error: function (c, m, e, x) { return add('ERROR', c, m, e, x); },
      warn: function (c, m, e, x) { return add('ADVERTENCIA', c, m, e, x); },
      info: function (c, m, e, x) { return add('INFO', c, m, e, x); },
      list: list,
      hasBlocking: function () { return list.some(function (v) { return v.nivel === 'ERROR'; }); }
    };
  }

  /** Compara un total calculado vs declarado (centavos) con tolerancia de redondeo. */
  function compareTotals(V, ctx, calc, decl, nDetalles, evidencia) {
    var diff = calc - decl;
    if (diff === 0) return 0;
    var tol = Math.max(1, nDetalles); // ≤ 1 centavo por fila de detalle: posible redondeo
    if (Math.abs(diff) <= tol) {
      V.warn('DIF_REDONDEO', ctx + ': diferencia de ' + diff + ' centavo(s) entre suma de detalle y total declarado (tolerancia ' + tol + ' ¢).', evidencia,
        { calculado: calc, declarado: decl, diferencia: diff });
    } else {
      V.error('DIF_TOTAL', ctx + ': la suma de detalle (' + Money.format(calc) + ') no coincide con el total declarado (' + Money.format(decl) + '); diferencia ' + Money.format(diff) + '.', evidencia,
        { calculado: calc, declarado: decl, diferencia: diff, anulable: true });
    }
    return diff;
  }

  /** Estructura de agregados por mes/unidad/componente a partir de observaciones DETALLE. */
  function aggregate(observaciones, unidadIds) {
    var acc = {};
    observaciones.forEach(function (o) {
      if (o.tipo !== 'DETALLE' && o.tipo !== 'UNIDAD_DECLARADA') return;
      if (!o.unidadId) return;
      var k = o.anio + '|' + o.mes + '|' + o.unidadId;
      var a = acc[k] || (acc[k] = { anio: o.anio, mes: o.mes, unidadId: o.unidadId, centavos: 0, componentes: {}, nDetalle: 0, metodo: o.tipo === 'DETALLE' ? 'SUMA_DETALLE' : 'UNIDAD_DECLARADA' });
      a.centavos = Money.add(a.centavos, o.centavos);
      a.componentes[o.componenteId] = Money.add(a.componentes[o.componenteId] || 0, o.centavos);
      a.nDetalle++;
    });
    var out = Object.keys(acc).map(function (k) { return acc[k]; });
    var order = {}; unidadIds.forEach(function (u, i) { order[u] = i; });
    out.sort(function (x, y) { return x.anio - y.anio || x.mes - y.mes || order[x.unidadId] - order[y.unidadId]; });
    return out;
  }

  return {
    colLetter: colLetter, a1: a1, cell: cell, formula: formula, isBlank: isBlank, textKey: textKey,
    findSheet: findSheet, sheetByName: sheetByName, maxCols: maxCols, validator: validator,
    compareTotals: compareTotals, aggregate: aggregate
  };
})();
