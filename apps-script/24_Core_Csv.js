/**
 * Core_Csv — CSV adicional (no sustituye al XLSX). Protegido contra inyección
 * de fórmulas: todo TEXTO que empiece con = + - @ TAB o CR se antepone con
 * apóstrofo. Los números se exportan como números (punto decimal).
 */
var CsvSafe = (function () {
  'use strict';
  function cell(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') return isFinite(v) ? String(v) : '';
    var s = String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    if (/[",\n\r;]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }
  function build(rows) { return '﻿' + rows.map(function (r) { return r.map(cell).join(','); }).join('\r\n'); }
  return { cell: cell, build: build };
})();
