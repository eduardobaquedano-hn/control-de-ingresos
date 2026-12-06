/**
 * Audit — bitácora de eventos (partición por año/mes). Registra lo OBSERVABLE:
 * solicitudes, resultados, denegaciones y fallas. No registra tokens ni
 * secretos; la sesión se identifica con un prefijo de su hash. No se inventa
 * IP (Apps Script no la expone de forma fiable). Un "CLIC_DESCARGA" es un clic
 * observado en la app, NO una descarga completada.
 */
var Audit = (function () {
  'use strict';
  var _buf = [];

  function log(ev) {
    _buf.push({
      ts: Util.nowIso(), correlationId: ev.correlationId || '', email: ev.email || '', rol: ev.rol || '',
      sesion: ev.sesion ? String(ev.sesion).slice(0, 12) : '', accion: ev.accion, entidad: ev.entidad || '', entidadId: ev.entidadId || '',
      resultado: ev.resultado || 'OK', detalle: ev.detalle ? JSON.stringify(Util.sanitize(ev.detalle)).slice(0, 45000) : '', ms: ev.ms || 0
    });
  }

  /**
   * Persiste los eventos. Si Sheets falla, los eventos NO se descartan: se guardan en
   * un búfer persistente (Script Properties, fragmentos ≤ 8 KB) y se reintentan en el
   * siguiente flush. Solo si el búfer excede su capacidad se incrementa un contador
   * explícito de eventos perdidos (visible como FAIL en el diagnóstico).
   */
  var PREF = 'MSPS_AUD_PEND_', MAX_FRAG = 40;
  function readPending_() {
    var p = PropertiesService.getScriptProperties().getProperties(), out = [], keys = [];
    Object.keys(p).filter(function (k) { return k.indexOf(PREF) === 0; }).sort().forEach(function (k) {
      keys.push(k);
      try { out = out.concat(JSON.parse(p[k])); } catch (e) { /* fragmento ilegible: se conserva para revisión */ keys.pop(); }
    });
    return { rows: out, keys: keys };
  }
  function savePending_(rows) {
    var props = PropertiesService.getScriptProperties();
    var existing = readPending_();
    var all = existing.rows.concat(rows), frags = [], cur = [];
    all.forEach(function (r) {
      var t = cur.concat([r]);
      if (JSON.stringify(t).length > 8000 && cur.length) { frags.push(cur); cur = [r]; } else cur = t;
    });
    if (cur.length) frags.push(cur);
    var lost = 0;
    if (frags.length > MAX_FRAG) { frags.slice(MAX_FRAG).forEach(function (f) { lost += f.length; }); frags = frags.slice(0, MAX_FRAG); }
    existing.keys.forEach(function (k) { props.deleteProperty(k); });
    var map = {};
    frags.forEach(function (f, i) { map[PREF + ('000' + i).slice(-3)] = JSON.stringify(f); });
    props.setProperties(map);
    if (lost) {
      var n = Number(props.getProperty(Config.PROP.AUDIT_PERDIDOS) || '0') + lost;
      props.setProperty(Config.PROP.AUDIT_PERDIDOS, String(n));
      console.error('AUDITORIA: búfer persistente lleno; ' + lost + ' evento(s) no pudieron conservarse (total ' + n + ').');
    }
  }
  function flush() {
    var pend;
    try { pend = readPending_(); } catch (e) { pend = { rows: [], keys: [] }; }
    if (!_buf.length && !pend.rows.length) return;
    var rows = pend.rows.concat(_buf); _buf = [];
    var byPart = {}, failed = [];
    rows.forEach(function (r) { var k = r.ts.slice(0, 7); (byPart[k] = byPart[k] || []).push(r); });
    Object.keys(byPart).forEach(function (k) {
      try { Repo.auditoria(Number(k.slice(0, 4)), Number(k.slice(5, 7))).append(byPart[k]); }
      catch (e) { console.error('No se pudo escribir auditoría ' + k + ' (se conserva en búfer persistente): ' + e.message); failed = failed.concat(byPart[k]); }
    });
    try {
      var props = PropertiesService.getScriptProperties();
      pend.keys.forEach(function (k) { props.deleteProperty(k); });
      if (failed.length) savePending_(failed);
    } catch (e2) { console.error('AUDITORIA: fallo del búfer persistente: ' + e2.message + ' · eventos: ' + JSON.stringify(failed).slice(0, 2000)); }
  }
  function pendingCount() { try { return readPending_().rows.length; } catch (e) { return -1; } }
  function lostCount() { return Number(PropertiesService.getScriptProperties().getProperty(Config.PROP.AUDIT_PERDIDOS) || '0'); }

  /** Consulta paginada por mes (solo Administrador). */
  function query(anio, mes, filtro, pagina, tam) {
    var t = Repo.auditoria(anio, mes).all().slice().reverse();
    if (filtro) {
      var f = String(filtro).toLowerCase();
      t = t.filter(function (r) { return (r.email + ' ' + r.accion + ' ' + r.entidadId + ' ' + r.resultado + ' ' + r.correlationId).toLowerCase().indexOf(f) >= 0; });
    }
    tam = Math.min(tam || 100, 500);
    var p = Math.max(0, pagina || 0);
    return { total: t.length, filas: t.slice(p * tam, (p + 1) * tam).map(function (r) { delete r._row; return r; }) };
  }

  return { log: log, flush: flush, query: query, pendingCount: pendingCount, lostCount: lostCount };
})();
