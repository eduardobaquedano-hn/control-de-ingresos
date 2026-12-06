/**
 * Util — utilidades de servidor (fechas en America/Tegucigalpa, hash, HMAC,
 * caché fragmentada, locks y medición).
 */
var Util = (function () {
  'use strict';

  function nowIso() { return Utilities.formatDate(new Date(), Config.TZ, "yyyy-MM-dd'T'HH:mm:ss"); }
  function todayIso() { return Utilities.formatDate(new Date(), Config.TZ, 'yyyy-MM-dd'); }
  function fmtTexto(d) { return Utilities.formatDate(d || new Date(), Config.TZ, "dd/MM/yyyy HH:mm 'h' (z)"); }
  function addMinutesIso(min) { return Utilities.formatDate(new Date(Date.now() + min * 60000), Config.TZ, "yyyy-MM-dd'T'HH:mm:ss"); }

  function uuid() { return Utilities.getUuid(); }
  function shortId(prefix) {
    var t = Utilities.formatDate(new Date(), Config.TZ, 'yyyyMMdd-HHmmss');
    return prefix + '-' + t + '-' + Utilities.getUuid().slice(0, 6).toUpperCase();
  }
  function hex_(bytes) {
    return bytes.map(function (b) { var v = (b < 0 ? b + 256 : b).toString(16); return v.length === 1 ? '0' + v : v; }).join('');
  }
  function sha256Hex(bytesOrString) {
    return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytesOrString, Utilities.Charset.UTF_8));
  }
  function sha256Bytes(bytes) { return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes)); }
  function hmacB64u(text, secret) {
    var sig = Utilities.computeHmacSha256Signature(text, secret, Utilities.Charset.UTF_8);
    return Utilities.base64EncodeWebSafe(sig).replace(/=+$/, '');
  }
  /** Comparación en tiempo constante. */
  function safeEq(a, b) {
    a = String(a); b = String(b);
    if (a.length !== b.length) return false;
    var r = 0;
    for (var i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return r === 0;
  }

  // ---- Caché fragmentada (CacheService: 100 KB por valor) ----
  var CHUNK = 90000;
  function cachePut(key, obj, seconds) {
    try {
      var s = JSON.stringify(obj), c = CacheService.getScriptCache();
      if (s.length <= CHUNK) { c.put(key, s, seconds); return true; }
      var n = Math.ceil(s.length / CHUNK), map = {};
      if (n > 50) return false;
      for (var i = 0; i < n; i++) map[key + '#' + i] = s.slice(i * CHUNK, (i + 1) * CHUNK);
      map[key] = '@@CHUNKS:' + n;
      c.putAll(map, seconds);
      return true;
    } catch (e) { return false; }
  }
  function cacheGet(key) {
    try {
      var c = CacheService.getScriptCache(), v = c.get(key);
      if (v === null) return null;
      if (v.indexOf('@@CHUNKS:') === 0) {
        var n = Number(v.slice(9)), keys = [];
        for (var i = 0; i < n; i++) keys.push(key + '#' + i);
        var parts = c.getAll(keys), s = '';
        for (var j = 0; j < n; j++) { if (!parts[keys[j]]) return null; s += parts[keys[j]]; }
        return JSON.parse(s);
      }
      return JSON.parse(v);
    } catch (e) { return null; }
  }

  /**
   * Ejecuta fn con el ScriptLock. REENTRANTE dentro de la misma ejecución: si ya se
   * posee el lock, ejecuta directamente (evita bloqueos anidados incompatibles).
   * Al adquirirlo descarta la memoria de lecturas (lectura fresca) y al soltarlo
   * hace SpreadsheetApp.flush() para que la siguiente ejecución vea lo escrito.
   * No usar alrededor de conversiones de archivos ni generación completa de reportes.
   */
  var _lockDepth = 0;
  function withLock(fn, waitMs) {
    if (_lockDepth > 0) { _lockDepth++; try { return fn(); } finally { _lockDepth--; } }
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(waitMs || 30000)) throw appError_('OCUPADO', 'El sistema está ocupado procesando otra operación. Intente nuevamente en unos segundos.', { transitorio: true });
    _lockDepth = 1;
    try {
      if (typeof Repo !== 'undefined') Repo.resetMemo();
      var r = fn();
      SpreadsheetApp.flush();
      return r;
    } finally { _lockDepth = 0; lock.releaseLock(); }
  }
  function inLock() { return _lockDepth > 0; }

  function chunks(arr, n) { var out = []; for (var i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; }

  /** Elimina claves sensibles antes de registrar/auditar. */
  function sanitize(obj) {
    if (obj === null || typeof obj !== 'object') return obj;
    var out = Array.isArray(obj) ? [] : {};
    Object.keys(obj).forEach(function (k) {
      if (/token|ticket|secret|sesion|session|password|base64|oauth/i.test(k)) { out[k] = '[omitido]'; return; }
      out[k] = sanitize(obj[k]);
    });
    return out;
  }

  // ---- Métricas por ejecución ----
  var _calls = 0;
  function countCall(n) { _calls += (n || 1); }
  function calls() { return _calls; }

  return {
    nowIso: nowIso, todayIso: todayIso, fmtTexto: fmtTexto, addMinutesIso: addMinutesIso, uuid: uuid, shortId: shortId,
    sha256Hex: sha256Hex, sha256Bytes: sha256Bytes, hmacB64u: hmacB64u, safeEq: safeEq, cachePut: cachePut, cacheGet: cacheGet,
    withLock: withLock, inLock: inLock, chunks: chunks, sanitize: sanitize, countCall: countCall, calls: calls
  };
})();
