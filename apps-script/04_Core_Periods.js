/**
 * Core_Periods — meses, encabezados y fechas (fechas como 'YYYY-MM-DD',
 * interpretadas en America/Tegucigalpa; nunca se asigna día 30/31 por defecto
 * a un corte BI).
 */
var Periods = (function () {
  'use strict';
  var MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto',
    'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  var ABREV = { ENE: 1, FEB: 2, MAR: 3, ABR: 4, MAY: 5, JUN: 6, JUL: 7, AGO: 8, SEP: 9, SEPT: 9, SET: 9, OCT: 10, NOV: 11, DIC: 12 };

  function nombreMes(m) { return MESES[m - 1] || ('Mes ' + m); }

  /** "Enero 2026" / "ENERO-2026" / "Ene 2026" → {month, year} ; null si no aplica */
  function parseMonthHeader(v) {
    if (v === null || v === undefined || v === '') return null;
    var k = TextNorm.key(v);
    var m = /^([A-Z]+)\s*(\d{4})?$/.exec(k);
    if (!m) return null;
    var w = m[1], month = 0;
    for (var i = 0; i < MESES.length; i++) {
      if (TextNorm.key(MESES[i]) === w) { month = i + 1; break; }
    }
    if (!month && ABREV[w]) month = ABREV[w];
    if (!month && w === 'SETIEMBRE') month = 9;
    if (!month) return null;
    return { month: month, year: m[2] ? parseInt(m[2], 10) : null };
  }

  function isIsoDate(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && validDate_(s); }
  function validDate_(s) {
    var p = s.split('-').map(Number);
    return p[1] >= 1 && p[1] <= 12 && p[2] >= 1 && p[2] <= daysInMonth(p[0], p[1]);
  }
  function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
  function lastDayIso(y, m) { return y + '-' + pad2(m) + '-' + pad2(daysInMonth(y, m)); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function iso(y, m, d) { return y + '-' + pad2(m) + '-' + pad2(d); }
  function fmtFecha(isoStr) {
    if (!isIsoDate(isoStr)) return 'N/D';
    var p = isoStr.split('-');
    return p[2] + '/' + p[1] + '/' + p[0];
  }

  /**
   * Sugerencia (NO certificación) de fecha a partir del nombre del archivo:
   * "10SEP26" → 2026-09-10 ; "30SEPT26" → 2026-09-30.
   */
  function suggestDateFromName(name) {
    var k = TextNorm.key(name).replace(/\s+/g, ' ');
    var re = /(\d{1,2})\s?(ENE|FEB|MAR|ABR|MAY|JUN|JUL|AGO|SEPT|SEP|SET|OCT|NOV|DIC)\s?(\d{2,4})/g, m, last = null;
    while ((m = re.exec(k)) !== null) last = m;
    if (!last) return null;
    var y = parseInt(last[3], 10); if (y < 100) y += 2000;
    var mo = ABREV[last[2]], d = parseInt(last[1], 10);
    if (d < 1 || d > daysInMonth(y, mo)) return null;
    return { fecha: iso(y, mo, d), texto: last[0], certificada: false };
  }

  /** ¿La lista de meses es exactamente 1..M? */
  function isJanToM(months) {
    var s = months.slice().sort(function (a, b) { return a - b; });
    for (var i = 0; i < s.length; i++) if (s[i] !== i + 1) return false;
    return s.length > 0;
  }
  function range(a, b) { var r = []; for (var i = a; i <= b; i++) r.push(i); return r; }
  function describeMonths(months) {
    var s = months.slice().sort(function (a, b) { return a - b; });
    if (!s.length) return '—';
    if (isJanToM(s)) return s.length === 1 ? nombreMes(1) : 'Enero–' + nombreMes(s[s.length - 1]);
    // agrupa tramos contiguos
    var parts = [], start = s[0], prev = s[0];
    for (var i = 1; i <= s.length; i++) {
      if (i < s.length && s[i] === prev + 1) { prev = s[i]; continue; }
      parts.push(start === prev ? nombreMes(start) : nombreMes(start) + '–' + nombreMes(prev));
      if (i < s.length) { start = s[i]; prev = s[i]; }
    }
    return parts.join(', ');
  }

  return {
    MESES: MESES, nombreMes: nombreMes, parseMonthHeader: parseMonthHeader,
    isIsoDate: isIsoDate, daysInMonth: daysInMonth, lastDayIso: lastDayIso, iso: iso, pad2: pad2,
    fmtFecha: fmtFecha, suggestDateFromName: suggestDateFromName, isJanToM: isJanToM,
    range: range, describeMonths: describeMonths
  };
})();
