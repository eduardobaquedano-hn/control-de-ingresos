/**
 * Access — identidad verificable, sesiones de aplicación y permisos (v0.1.1).
 *
 * Separación de conceptos:
 *  1. Identidad Google: Session.getActiveUser().getEmail() cuando Google la
 *     entrega (propietario, o mismo dominio Workspace), o un TICKET firmado
 *     (HMAC-SHA256) emitido por el mini-proyecto "MSPS Identidad".
 *  2. Sesión de aplicación: token aleatorio; en servidor solo su SHA-256.
 *  3. Permiso: rol leído SIEMPRE del servidor (USUARIOS_ROLES).
 * Roles: solo ADMIN y GERENTE. Ambos consultan las seis unidades e históricos;
 * no existe restricción por unidad. Roles desconocidos se rechazan hasta revisión.
 * Nunca se usa getEffectiveUser() como identidad del visitante.
 */
var Access = (function () {
  'use strict';
  var TICKET_MAX_SEG = 300, TICKET_SKEW_SEG = 60, TICKET_MAX_LEN = 1200;

  function owner_() { return Config.prop(Config.PROP.OWNER) || Session.getEffectiveUser().getEmail(); }

  /**
   * ¿Lo ejecuta el propietario desde el editor? En el proyecto principal (Web App "Ejecutar como: Yo")
   * un visitante tiene usuario activo vacío (consumidor) u otro correo (Workspace), por lo que la
   * igualdad activo = efectivo solo se cumple para el propietario. Además, si ya existe un propietario
   * registrado (MSPS_OWNER_EMAIL, fijado en el primer setup), el usuario activo debe coincidir con él.
   */
  function isOwnerContext() {
    var a = '';
    try { a = Session.getActiveUser().getEmail() || ''; } catch (e) { a = ''; }
    var eff = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
    if (!a || a.toLowerCase() !== eff) return false;
    var reg = Config.prop(Config.PROP.OWNER);
    return !reg || reg.toLowerCase() === a.toLowerCase();
  }
  function requireOwnerContext(nombre) {
    if (!isOwnerContext()) throw appError_('DENEGADO', 'La función ' + nombre + ' solo puede ejecutarse por el propietario desde el editor de Apps Script.');
  }

  // ---------------- Tickets de identidad ----------------
  function b64urlDecode_(x) { var b = x; while (b.length % 4) b += '='; return Utilities.newBlob(Utilities.base64DecodeWebSafe(b)).getDataAsString('UTF-8'); }
  function secrets_() {
    var out = [], cur = Config.prop(Config.PROP.TICKET_SECRET);
    if (cur) out.push(cur);
    var prev = Config.prop(Config.PROP.TICKET_SECRET_PREV), hasta = Config.prop(Config.PROP.TICKET_SECRET_PREV_HASTA);
    if (prev && hasta && hasta >= Util.nowIso()) out.push(prev); // ventana de rotación
    return out;
  }

  /** Valida forma, firma, audiencia, correo, nonce, emisión, expiración y duración máxima. No consume. */
  function parseTicket_(ticket) {
    if (typeof ticket !== 'string' || ticket.length < 20 || ticket.length > TICKET_MAX_LEN) return { ok: false, motivo: 'Ticket mal formado' };
    var p = ticket.split('.');
    if (p.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(p[0]) || !/^[A-Za-z0-9_-]+$/.test(p[1])) return { ok: false, motivo: 'Ticket mal formado' };
    var secrets = secrets_();
    if (!secrets.length) return { ok: false, motivo: 'Secreto de identidad no configurado (setup()).' };
    var firmaOk = secrets.some(function (sec) { return Util.safeEq(Util.hmacB64u(p[0], sec), p[1]); });
    if (!firmaOk) return { ok: false, motivo: 'Firma inválida' };
    var d;
    try { d = JSON.parse(b64urlDecode_(p[0])); } catch (e) { return { ok: false, motivo: 'Contenido ilegible' }; }
    if (!d || typeof d !== 'object' || Array.isArray(d)) return { ok: false, motivo: 'Contenido inválido' };
    var keys = Object.keys(d).sort().join(',');
    if (keys !== 'aud,e,exp,iat,n') return { ok: false, motivo: 'Campos inesperados o incompletos' };
    if (d.aud !== 'MSPS') return { ok: false, motivo: 'Audiencia inválida' };
    if (typeof d.e !== 'string' || d.e.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.e)) return { ok: false, motivo: 'Correo inválido' };
    if (typeof d.n !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(d.n)) return { ok: false, motivo: 'Nonce inválido' };
    if (!Number.isInteger(d.iat) || !Number.isInteger(d.exp)) return { ok: false, motivo: 'Tiempos inválidos' };
    var now = Math.floor(Date.now() / 1000);
    if (d.exp <= d.iat || d.exp - d.iat > TICKET_MAX_SEG) return { ok: false, motivo: 'Duración del ticket inconsistente' };
    if (d.iat > now + TICKET_SKEW_SEG) return { ok: false, motivo: 'Emisión en el futuro' };
    if (d.exp < now) return { ok: false, motivo: 'Ticket expirado' };
    return { ok: true, email: d.e.toLowerCase(), nonce: d.n.toLowerCase(), exp: d.exp };
  }

  /**
   * Consumo ATÓMICO y PERSISTENTE del nonce bajo lock: la hoja NONCES es la fuente de verdad
   * (la caché solo acelera). Si el registro persistente falla, NO se abre sesión.
   */
  function consumeNonce_(t) {
    var h = Util.sha256Hex('nonce:' + t.nonce);
    var c = CacheService.getScriptCache();
    if (c.get('nonce:' + h)) return { ok: false, motivo: 'Ticket ya utilizado' };
    try {
      return Util.withLock(function () {
        var tn = Repo.table('NONCES');
        tn.invalidate();
        if (tn.find('nonceHash', h)) return { ok: false, motivo: 'Ticket ya utilizado' };
        var expIso = Utilities.formatDate(new Date((t.exp + 3600) * 1000), Config.TZ, "yyyy-MM-dd'T'HH:mm:ss");
        tn.append([{ nonceHash: h, email: t.email, consumidoEn: Util.nowIso(), expiraEn: expIso }]);
        tn.invalidate();
        if (!tn.find('nonceHash', h)) return { ok: false, motivo: 'No se pudo registrar el uso del ticket' };
        try { c.put('nonce:' + h, '1', 21600); } catch (e) { /* solo aceleración */ }
        return { ok: true };
      }, 15000);
    } catch (e) {
      return { ok: false, motivo: 'No se pudo registrar el uso del ticket (' + (e.codigo || 'error') + '); intente de nuevo.' };
    }
  }

  function verifyTicket_(ticket) {
    var t = parseTicket_(ticket);
    if (!t.ok) return t;
    var c = consumeNonce_(t);
    if (!c.ok) return c;
    return { ok: true, email: t.email };
  }

  /** Limpieza segura de nonces vencidos (más de 1 día después de su vencimiento lógico). */
  function cleanupNonces() {
    var lim = Utilities.formatDate(new Date(Date.now() - 86400000), Config.TZ, "yyyy-MM-dd'T'HH:mm:ss");
    return Repo.table('NONCES').rewriteWithout(function (r) { return r.expiraEn && r.expiraEn < lim; });
  }

  /**
   * Identidad verificada del visitante. El ticket llega por POST (doPost) y, solo si
   * TICKET_POR_GET = SI, también por GET.
   */
  function identify(e, viaPost) {
    var modo = Config.get('MODO_IDENTIDAD') || 'AUTO';
    var active = '';
    try { active = Session.getActiveUser().getEmail() || ''; } catch (err) { active = ''; }
    if (active && modo !== 'TICKET') return { email: active.toLowerCase(), modo: 'GOOGLE_ACTIVE_USER', motivo: null };
    var t = e && e.parameter ? e.parameter.ticket : null;
    if (t && !viaPost && String(Config.get('TICKET_POR_GET')).toUpperCase() !== 'SI') return { email: null, modo: 'TICKET', motivo: 'El ticket debe enviarse por POST (formulario de la página de identidad).' };
    if (t && modo !== 'WORKSPACE') {
      var v = verifyTicket_(t);
      if (v.ok) {
        if (active && active.toLowerCase() !== v.email) return { email: null, modo: 'TICKET', motivo: 'La identidad del ticket no coincide con la sesión de Google.' };
        return { email: v.email, modo: 'TICKET_FIRMADO', motivo: null };
      }
      return { email: null, modo: 'TICKET', motivo: v.motivo };
    }
    return { email: null, modo: modo, motivo: 'Google no entregó la identidad del usuario en este despliegue.' };
  }

  // ---------------- Usuarios y roles ----------------
  function userRecord(email) {
    var key = 'usr:' + email + ':' + Config.dataRevision();
    var c = Util.cacheGet(key);
    if (c) return c.none ? null : c;
    var u = Repo.table('USUARIOS_ROLES').find('email', email);
    if (u) delete u._row;
    Util.cachePut(key, u || { none: true }, 60);
    return u;
  }
  function rolValido(rol) { return rol === Config.ROLES.ADMIN || rol === Config.ROLES.GERENTE; }
  function permissionsFor(rol) {
    var out = {};
    Object.keys(Config.PERMISOS).forEach(function (p) { out[p] = rolValido(rol) && Config.PERMISOS[p].indexOf(rol) >= 0; });
    return out;
  }

  // ---------------- Sesiones ----------------
  function createSession(email, modoIdentidad) {
    var u = userRecord(email);
    if (!u || !u.activo || !rolValido(u.rol)) return null;
    var token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    var h = Util.sha256Hex(token);
    var now = Util.nowIso();
    var exp = Util.addMinutesIso(Config.getNum('SESION_MAX_HORAS') * 60);
    Repo.table('SESIONES').append([{ sesionHash: h, email: email, rol: u.rol, creadaEn: now, ultimaActividad: now, expiraEn: exp, cerradaEn: '', motivoCierre: '', modoIdentidad: modoIdentidad }]);
    Util.cachePut('ses:' + h, { email: email, exp: exp, last: now, lastWrite: now, cerrada: false }, 21600);
    return { token: token, hash: h, usuario: u };
  }

  function loadSession_(h) {
    var s = Util.cacheGet('ses:' + h);
    if (s) return s;
    var r = Repo.table('SESIONES').find('sesionHash', h);
    if (!r) return null;
    s = { email: r.email, exp: r.expiraEn, last: r.ultimaActividad, lastWrite: r.ultimaActividad, cerrada: !!r.cerradaEn };
    Util.cachePut('ses:' + h, s, 21600);
    return s;
  }

  function closeSession_(h, motivo) {
    var t = Repo.table('SESIONES'), r = t.find('sesionHash', h);
    if (r && !r.cerradaEn) { r.cerradaEn = Util.nowIso(); r.motivoCierre = motivo; t.update(r); }
    var s = Util.cacheGet('ses:' + h);
    if (s) { s.cerrada = true; Util.cachePut('ses:' + h, s, 21600); }
  }

  /**
   * Valida token + permiso. Lanza appError_ DENEGADO / SIN_IDENTIDAD / SESION_EXPIRADA.
   * @return {{email, rol, nombre, permisos, sesionHash}}
   */
  function require(token, permiso) {
    if (!token || typeof token !== 'string' || token.length < 40 || token.length > 128) throw appError_('SIN_IDENTIDAD', 'Sesión no válida. Vuelva a ingresar.');
    var h = Util.sha256Hex(token);
    var s = loadSession_(h);
    if (!s || s.cerrada) throw appError_('SIN_IDENTIDAD', 'Sesión no válida o cerrada. Vuelva a ingresar.', { sesion: h });
    var now = Util.nowIso();
    var inactMin = Config.getNum('INACTIVIDAD_MIN');
    var limit = Utilities.formatDate(new Date(Date.now() - inactMin * 60000), Config.TZ, "yyyy-MM-dd'T'HH:mm:ss");
    if (s.exp < now || s.last < limit) {
      closeSession_(h, s.exp < now ? 'EXPIRADA_TIEMPO_MAXIMO' : 'EXPIRADA_INACTIVIDAD');
      Audit.log({ accion: 'SESION_EXPIRADA', email: s.email, sesion: h, resultado: 'OK', detalle: { motivo: s.exp < now ? 'tiempo máximo' : 'inactividad' } });
      throw appError_('SESION_EXPIRADA', 'Su sesión expiró por inactividad. Vuelva a ingresar.');
    }
    var active = '';
    try { active = Session.getActiveUser().getEmail() || ''; } catch (e) { active = ''; }
    if (active && active.toLowerCase() !== s.email && active.toLowerCase() !== String(owner_()).toLowerCase()) {
      throw appError_('DENEGADO', 'La sesión no corresponde al usuario de Google actual.');
    }
    var u = userRecord(s.email);
    if (!u || !u.activo) { closeSession_(h, 'USUARIO_INACTIVO'); throw appError_('DENEGADO', 'Usuario sin acceso activo.', { email: s.email, sesion: h }); }
    if (!rolValido(u.rol)) throw appError_('DENEGADO', 'Rol "' + u.rol + '" no reconocido: requiere revisión del Administrador.', { email: s.email, rol: u.rol, sesion: h });
    var perms = permissionsFor(u.rol);
    if (permiso && !perms[permiso]) throw appError_('DENEGADO', 'Su rol (' + u.rol + ') no tiene permiso para esta acción.', { email: s.email, rol: u.rol, sesion: h, permiso: permiso });
    s.last = now;
    if (!s.lastWrite || (Date.now() - parseIsoMs_(s.lastWrite)) > 60000) {
      var t = Repo.table('SESIONES'), r = t.find('sesionHash', h);
      if (r) { r.ultimaActividad = now; t.update(r); }
      s.lastWrite = now;
    }
    Util.cachePut('ses:' + h, s, 21600);
    return { email: s.email, rol: u.rol, nombre: u.nombre, permisos: perms, sesionHash: h };
  }

  function parseIsoMs_(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/.exec(iso || '');
    if (!m) return 0;
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] + 6, +m[5], +m[6]); // Tegucigalpa = UTC-6
  }

  return {
    isOwnerContext: isOwnerContext, requireOwnerContext: requireOwnerContext, identify: identify, userRecord: userRecord, rolValido: rolValido,
    permissionsFor: permissionsFor, createSession: createSession, closeSession: closeSession_, require: require,
    verifyTicket: verifyTicket_, parseTicket: parseTicket_, cleanupNonces: cleanupNonces, owner: owner_
  };
})();

/**
 * Envoltorio común de TODAS las funciones expuestas a google.script.run:
 * correlación, verificación de sesión y permiso, medición, auditoría y
 * errores seguros (sin trazas ni secretos para el cliente).
 */
function apiRun_(nombre, token, permiso, fn, opts) {
  opts = opts || {};
  var t0 = Date.now(), cid = Utilities.getUuid().slice(0, 8), ctx = null;
  Repo.resetMemo(); Config.resetMemo();
  try {
    ctx = Access.require(token, permiso);
    ctx.correlationId = cid;
    var data = fn(ctx);
    if (opts.auditar !== false) Audit.log({ correlationId: cid, email: ctx.email, rol: ctx.rol, sesion: ctx.sesionHash, accion: opts.accion || nombre, entidad: opts.entidad || '', entidadId: opts.entidadIdFn ? opts.entidadIdFn(data) : '', resultado: 'OK', detalle: opts.detalleFn ? opts.detalleFn(data) : null, ms: Date.now() - t0 });
    Metrics.record(nombre, Date.now() - t0, true, ctx.email, opts.cacheFn ? opts.cacheFn(data) : '');
    return { ok: true, data: data, correlationId: cid, ms: Date.now() - t0 };
  } catch (e) {
    var codigo = e.codigo || 'ERROR_INTERNO';
    var x = e.extra || {};
    Audit.log({ correlationId: cid, email: ctx ? ctx.email : (x.email || ''), rol: ctx ? ctx.rol : (x.rol || ''), sesion: ctx ? ctx.sesionHash : (x.sesion || ''), accion: opts.accion || nombre, resultado: codigo === 'DENEGADO' || codigo === 'SIN_IDENTIDAD' ? 'DENEGADO' : 'ERROR', detalle: { codigo: codigo, mensaje: e.esAplicacion ? e.message : 'error interno', permiso: permiso }, ms: Date.now() - t0 });
    if (!e.esAplicacion) console.error('[' + cid + '] ' + nombre + ': ' + (e && e.stack || e));
    Metrics.record(nombre, Date.now() - t0, false, ctx ? ctx.email : '', '');
    return { ok: false, error: { codigo: codigo, mensaje: e.esAplicacion ? e.message : 'Ocurrió un error interno. Referencia: ' + cid, transitorio: !!x.transitorio }, correlationId: cid };
  } finally {
    Audit.flush();
    Metrics.flush();
  }
}
