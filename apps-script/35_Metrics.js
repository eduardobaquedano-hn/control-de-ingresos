/**
 * Metrics — tiempos por operación, llamadas a servicios y fallas.
 * Para no penalizar cada solicitud con una escritura adicional en Sheets, las
 * métricas se acumulan en caché y el trabajador periódico las vuelca a la hoja
 * METRICAS (posible pérdida de muestras si la caché expira: son métricas, no
 * auditoría). Resumen p50/p95 en Administración → Diagnóstico.
 */
var Metrics = (function () {
  'use strict';
  var _buf = [];
  var KEY = 'metbuf';

  function record(op, ms, ok, usuario, cache) {
    _buf.push({ ts: Util.nowIso(), operacion: op, ms: ms, filas: 0, llamadas: Util.calls(), usuario: usuario || '', ok: !!ok, cache: cache || '', detalle: '' });
  }
  function flush() {
    if (!_buf.length) return;
    try {
      var c = CacheService.getScriptCache();
      var cur = c.get(KEY);
      var arr = cur ? JSON.parse(cur) : [];
      arr = arr.concat(_buf).slice(-400);
      c.put(KEY, JSON.stringify(arr), 21600);
    } catch (e) { /* métricas no críticas */ }
    _buf = [];
  }
  /** Llamado por el trabajador: persiste el búfer en la hoja METRICAS. */
  function persist() {
    var c = CacheService.getScriptCache(), cur = c.get(KEY);
    if (!cur) return 0;
    c.remove(KEY);
    var arr = JSON.parse(cur);
    Repo.table('METRICAS').append(arr);
    return arr.length;
  }
  function summary(dias) {
    var desde = Utilities.formatDate(new Date(Date.now() - (dias || 7) * 86400000), Config.TZ, "yyyy-MM-dd'T'HH:mm:ss");
    var rows = Repo.table('METRICAS').where(function (r) { return r.ts >= desde; });
    var by = {};
    rows.forEach(function (r) { (by[r.operacion] = by[r.operacion] || []).push(r); });
    return Object.keys(by).sort().map(function (op) {
      var ms = by[op].map(function (r) { return r.ms; }).sort(function (a, b) { return a - b; });
      var q = function (p) { return ms.length ? ms[Math.min(ms.length - 1, Math.floor(p * (ms.length - 1) + 0.5))] : null; };
      return { operacion: op, n: ms.length, p50: q(0.5), p95: q(0.95), max: ms[ms.length - 1], fallas: by[op].filter(function (r) { return !r.ok; }).length, cacheHits: by[op].filter(function (r) { return r.cache === 'HIT'; }).length };
    });
  }
  return { record: record, flush: flush, persist: persist, summary: summary };
})();
