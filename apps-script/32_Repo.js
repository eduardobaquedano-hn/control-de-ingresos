/**
 * Repo — acceso a tablas en Google Sheets por BLOQUES (getValues/setValues).
 * Todas las columnas tienen formato texto plano (@) para evitar que Sheets
 * convierta fechas/códigos; los tipos se restauran al leer según el esquema.
 * Particiones: OBSERVACIONES (un libro por año), AGREGADOS (una hoja por año
 * en el libro principal), AUDITORIA (un libro por año, una hoja por mes).
 */
var Repo = (function () {
  'use strict';
  var _ss = {}, _memo = {};

  function openSs_(id) {
    if (!_ss[id]) { _ss[id] = SpreadsheetApp.openById(id); Util.countCall(); }
    return _ss[id];
  }

  function encode_(v, t) {
    if (v === null || v === undefined) return '';
    if (t === 'j') return JSON.stringify(v);
    if (t === 'a') return Array.isArray(v) ? v.join(',') : String(v);
    if (t === 'b') return v === true || v === 'TRUE' || v === 'true' ? 'TRUE' : 'FALSE';
    var s = String(v);
    if (s.charAt(0) === '=') s = "'" + s;
    if (s.length > 49000) throw appError_('CELDA_GRANDE', 'Valor demasiado largo para una celda (' + s.length + ' caracteres).');
    return s;
  }
  function decode_(v, t) {
    if (t === 's') return v === null || v === undefined ? '' : (v instanceof Date ? Utilities.formatDate(v, Config.TZ, "yyyy-MM-dd'T'HH:mm:ss") : String(v));
    if (t === 'n') { if (v === '' || v === null) return null; var n = Number(v); return isFinite(n) ? n : null; }
    if (t === 'b') return v === true || String(v).toUpperCase() === 'TRUE';
    if (t === 'j') { if (v === '' || v === null) return null; try { return JSON.parse(v); } catch (e) { return null; } }
    if (t === 'a') return v === '' || v === null ? [] : String(v).split(',').map(Number).filter(function (x) { return isFinite(x); });
    return v;
  }

  function ensureRows_(sh, needLast, ncols) {
    var max = sh.getMaxRows();
    if (needLast > max) {
      var add = Math.max(needLast - max, 500);
      sh.insertRowsAfter(max, add);
      sh.getRange(max + 1, 1, add, ncols).setNumberFormat('@');
      Util.countCall(2);
    }
  }

  /** Crea un objeto tabla sobre una hoja concreta. */
  function makeTable_(key, sheetGetter, schema) {
    var cols = schema.map(function (c) { return c[0]; });
    var types = schema.map(function (c) { return c[1]; });

    function sheet() { return sheetGetter(); }
    function all() {
      if (_memo[key]) return _memo[key];
      var sh = sheet(), last = sh.getLastRow();
      Util.countCall();
      var out = [];
      if (last >= 2) {
        var vals = sh.getRange(2, 1, last - 1, cols.length).getValues();
        Util.countCall();
        for (var i = 0; i < vals.length; i++) {
          var row = vals[i], o = { _row: i + 2 }, empty = true;
          for (var j = 0; j < cols.length; j++) { o[cols[j]] = decode_(row[j], types[j]); if (row[j] !== '') empty = false; }
          if (!empty) out.push(o);
        }
      }
      _memo[key] = out;
      return out;
    }
    function toRow_(o) { return cols.map(function (c, j) { return encode_(o[c], types[j]); }); }
    /** Append concurrente-seguro: lectura FRESCA de la última fila y escritura dentro del lock. */
    function append(objs) {
      if (!objs.length) return;
      Util.withLock(function () {
        var sh = sheet(), last = Math.max(1, sh.getLastRow());
        Util.countCall();
        ensureRows_(sh, last + objs.length, cols.length);
        Util.chunks(objs, 2000).forEach(function (part, k) {
          sh.getRange(last + 1 + k * 2000, 1, part.length, cols.length).setValues(part.map(toRow_));
          Util.countCall();
        });
        delete _memo[key];
      });
    }
    /** Localiza la fila real de un objeto (verifica la clave; si la fila se movió, la busca). */
    function locate_(sh, o) {
      var k0 = cols[0];
      var cur = sh.getRange(o._row, 1, 1, 1).getValues()[0][0];
      Util.countCall();
      if (o._row >= 2 && String(cur) === String(encode_(o[k0], types[0])).replace(/^'/, '')) return o._row;
      var last = sh.getLastRow();
      if (last < 2) return 0;
      var v = sh.getRange(2, 1, last - 1, 1).getValues();
      Util.countCall();
      var hits = [];
      for (var i = 0; i < v.length; i++) if (String(v[i][0]) === String(o[k0])) hits.push(i + 2);
      return hits.length === 1 ? hits[0] : 0;
    }
    function update(o) {
      if (!o._row) throw new Error('update sin _row');
      Util.withLock(function () {
        var sh = sheet(), r = locate_(sh, o);
        if (!r) throw appError_('CONCURRENCIA', 'El registro ' + o[cols[0]] + ' cambió de posición o no existe en ' + key + '; reintente.', { transitorio: true });
        o._row = r;
        sh.getRange(r, 1, 1, cols.length).setValues([toRow_(o)]);
        Util.countCall();
        delete _memo[key];
      });
    }
    function updateMany(objs) { if (!objs.length) return; Util.withLock(function () { objs.forEach(update); }); }
    function find(field, value) { var a = all(); for (var i = 0; i < a.length; i++) if (a[i][field] === value) return a[i]; return null; }
    function where(pred) { return all().filter(pred); }
    /** Cuenta filas cuyo campo = valor leyendo UNA columna (recuperación de commits). */
    function countWhere(field, value) {
      var sh = sheet(), last = sh.getLastRow();
      if (last < 2) return 0;
      var c = cols.indexOf(field) + 1;
      var v = sh.getRange(2, c, last - 1, 1).getValues();
      Util.countCall();
      var n = 0; for (var i = 0; i < v.length; i++) if (String(v[i][0]) === value) n++;
      return n;
    }
    /** Elimina filas por predicado reescribiendo el bloque (bajo lock, lectura fresca). */
    function rewriteWithout(pred) {
      return Util.withLock(function () {
        delete _memo[key];
        var all0 = all(), keep = all0.filter(function (o) { return !pred(o); });
        var sh = sheet(), last = sh.getLastRow();
        if (last >= 2) sh.getRange(2, 1, last - 1, cols.length).clearContent();
        delete _memo[key];
        append(keep);
        return all0.length - keep.length;
      });
    }
    function invalidate() { delete _memo[key]; }
    return { all: all, append: append, update: update, updateMany: updateMany, find: find, where: where, countWhere: countWhere, rewriteWithout: rewriteWithout, invalidate: invalidate, sheet: sheet, cols: cols };
  }

  function ensureSheet_(ss, name, schema) {
    var sh = ss.getSheetByName(name);
    if (!sh) {
      sh = ss.insertSheet(name);
      Util.countCall();
    }
    var width = Math.max(schema.length, sh.getLastColumn() || 0);
    if (sh.getMaxColumns() < width) sh.insertColumnsAfter(sh.getMaxColumns(), width - sh.getMaxColumns());
    var hdr = sh.getRange(1, 1, 1, width).getValues()[0];
    if (hdr[0] !== schema[0][0]) {
      sh.getRange(1, 1, sh.getMaxRows(), schema.length).setNumberFormat('@');
      sh.getRange(1, 1, 1, schema.length).setValues([schema.map(function (c) { return c[0]; })]).setFontWeight('bold').setBackground('#1A1E23').setFontColor('#FFFFFF');
      sh.setFrozenRows(1);
      Util.countCall(3);
    } else {
      // Migración de esquema: se permiten columnas NUEVAS al final (nunca renombrar ni reordenar).
      for (var i = 0; i < schema.length; i++) {
        if (hdr[i] === schema[i][0]) continue;
        if (hdr[i] === '' || hdr[i] === undefined) {
          if (sh.getMaxColumns() < i + 1) sh.insertColumnsAfter(sh.getMaxColumns(), i + 1 - sh.getMaxColumns());
          sh.getRange(1, i + 1, sh.getMaxRows(), 1).setNumberFormat('@');
          sh.getRange(1, i + 1).setValue(schema[i][0]);
          Util.countCall(2);
          continue;
        }
        throw appError_('ESQUEMA', 'La hoja ' + name + ' tiene encabezados distintos al esquema (' + hdr[i] + ' ≠ ' + schema[i][0] + '). Ejecute diagnostico().');
      }
    }
    return sh;
  }

  function table(name) {
    var schema = Config.SCHEMA[name];
    if (!schema) throw new Error('Tabla desconocida: ' + name);
    return makeTable_(name, function () {
      var sh = openSs_(Config.dbId()).getSheetByName(name);
      if (!sh) throw appError_('NO_INSTALADO', 'Falta la hoja ' + name + '. Ejecute setup().');
      return sh;
    }, schema);
  }

  /** Libro de partición por año (OBSERVACIONES / AUDITORIA); se crea si no existe. */
  function partitionSs_(kind, anio, create) {
    var p = Config.particiones(), k = kind + '_' + anio;
    if (p[k]) return openSs_(p[k]);
    if (!create) return null;
    return Util.withLock(function () {
      p = Config.particiones();
      if (p[k]) return openSs_(p[k]);
      var ss = SpreadsheetApp.create('MSPS_' + kind + '_' + anio);
      Util.countCall();
      var f = DriveApp.getFileById(ss.getId());
      f.moveTo(DriveApp.getFolderById(Config.folders().Datos || Config.prop(Config.PROP.ROOT_ID)));
      p[k] = ss.getId();
      Config.setParticiones(p);
      _ss[ss.getId()] = ss;
      return ss;
    }, 30000);
  }

  function observaciones(anio, create) {
    var ss = partitionSs_('OBSERVACIONES', anio, create !== false);
    if (!ss) return null;
    var sh = ensureSheet_(ss, 'OBSERVACIONES', Config.PART.OBSERVACIONES);
    var def = ss.getSheetByName('Hoja 1') || ss.getSheetByName('Sheet1');
    if (def && ss.getSheets().length > 1) ss.deleteSheet(def);
    return makeTable_('OBS_' + anio, function () { return sh; }, Config.PART.OBSERVACIONES);
  }

  function agregados(anio, create) {
    var ss = openSs_(Config.dbId()), name = 'AGREGADOS_' + anio;
    var sh = ss.getSheetByName(name);
    if (!sh) { if (create === false) return null; sh = ensureSheet_(ss, name, Config.PART.AGREGADOS); }
    return makeTable_(name, function () { return sh; }, Config.PART.AGREGADOS);
  }
  function aniosAgregados() {
    var ss = openSs_(Config.dbId());
    return ss.getSheets().map(function (s) { return s.getName(); }).filter(function (n) { return /^AGREGADOS_\d{4}$/.test(n); }).map(function (n) { return Number(n.slice(10)); }).sort();
  }

  function auditoria(anio, mes) {
    var ss = partitionSs_('AUDITORIA', anio, true);
    var name = 'AUD_' + anio + '_' + Periods.pad2(mes);
    var sh = ss.getSheetByName(name) || ensureSheet_(ss, name, Config.PART.AUDITORIA);
    var def = ss.getSheetByName('Hoja 1') || ss.getSheetByName('Sheet1');
    if (def && ss.getSheets().length > 1) ss.deleteSheet(def);
    return makeTable_(name, function () { return sh; }, Config.PART.AUDITORIA);
  }

  function resetMemo() { _memo = {}; }

  return { table: table, observaciones: observaciones, agregados: agregados, aniosAgregados: aniosAgregados, auditoria: auditoria, ensureSheet: ensureSheet_, openSs: openSs_, resetMemo: resetMemo };
})();
