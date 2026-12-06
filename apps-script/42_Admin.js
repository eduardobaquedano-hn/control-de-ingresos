/**
 * Admin — usuarios/roles, catálogo con historial, referencias, selección de
 * versiones, trabajos, bitácora, configuración, respaldo, reconstrucción,
 * verificación de consistencia y diagnóstico.
 */

function catalogHistory_(ctx, entidad, entidadId, accion, antes, despues, motivo) {
  Repo.table('CATALOGO_HISTORIAL').append([{ ts: Util.nowIso(), usuario: ctx.email, entidad: entidad, entidadId: entidadId, accion: accion, antes: antes ? JSON.stringify(antes) : '', despues: despues ? JSON.stringify(despues) : '', motivo: motivo || '' }]);
}

// ----------------------------- Usuarios -----------------------------
function api_adminUsuarios(token) {
  return apiRun_('api_adminUsuarios', token, 'GESTIONAR_USUARIOS', function () {
    return Repo.table('USUARIOS_ROLES').all().map(function (u) { delete u._row; return u; });
  }, { auditar: false });
}

function api_adminGuardarUsuario(token, u) {
  return apiRun_('api_adminGuardarUsuario', token, 'GESTIONAR_USUARIOS', function (ctx) {
    u = u || {};
    var email = String(u.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw appError_('EMAIL', 'Correo inválido.');
    if ([Config.ROLES.ADMIN, Config.ROLES.GERENTE].indexOf(u.rol) < 0) throw appError_('ROL', 'Rol inválido: use ADMIN o GERENTE.');
    return Util.withLock(function () {
      var t = Repo.table('USUARIOS_ROLES'), ex = t.find('email', email);
      if (ex && ex.email === ctx.email && (u.rol !== 'ADMIN' || u.activo === false)) throw appError_('AUTOBLOQUEO', 'No puede quitarse a sí mismo el rol de Administrador.');
      var antes = ex ? JSON.parse(JSON.stringify(ex)) : null;
      // La columna "unidades" se conserva por compatibilidad pero no restringe el acceso (v0.1.1).
      if (ex) { ex.nombre = String(u.nombre || ex.nombre).slice(0, 80); ex.rol = u.rol; ex.activo = u.activo !== false; ex.actualizadoPor = ctx.email; ex.actualizadoEn = Util.nowIso(); t.update(ex); }
      else t.append([{ email: email, nombre: String(u.nombre || '').slice(0, 80), rol: u.rol, activo: u.activo !== false, unidades: '*', creadoPor: ctx.email, creadoEn: Util.nowIso(), actualizadoPor: '', actualizadoEn: '' }]);
      Config.bumpRevision(); // invalida caché de usuarios y sesiones activas del usuario
      catalogHistory_(ctx, 'USUARIO', email, ex ? 'ACTUALIZAR' : 'CREAR', antes, { rol: u.rol, activo: u.activo !== false }, u.motivo);
      return { email: email };
    });
  }, { accion: 'USUARIO_GUARDADO', entidad: 'USUARIO', entidadIdFn: function (d) { return d.email; } });
}

// ----------------------------- Catálogo -----------------------------
function api_adminCatalogo(token) {
  return apiRun_('api_adminCatalogo', token, 'GESTIONAR_CATALOGO', function () {
    var strip = function (r) { delete r._row; return r; };
    return {
      unidades: Repo.table('UNIDADES').all().map(strip), componentes: Repo.table('COMPONENTES').all().map(strip),
      alias: Repo.table('ALIAS').all().map(strip), equivalencias: Repo.table('EQUIVALENCIAS').all().map(strip),
      historial: Repo.table('CATALOGO_HISTORIAL').all().slice(-200).reverse().map(strip)
    };
  }, { auditar: false });
}

function api_adminGuardarAlias(token, a) {
  return apiRun_('api_adminGuardarAlias', token, 'GESTIONAR_CATALOGO', function (ctx) {
    a = a || {};
    if (['TESORERIA', 'POWERBI'].indexOf(a.fuente) < 0) throw appError_('FUENTE', 'Fuente inválida.');
    if (['SECCION', 'SUBTOTAL', 'UNIDAD', 'RESUMEN'].indexOf(a.tipo) < 0) throw appError_('TIPO', 'Tipo de alias inválido.');
    var comp = Query.catalog().componente(a.componente);
    if (!comp) throw appError_('COMPONENTE', 'Componente inexistente.');
    if (comp.fuente !== a.fuente) throw appError_('COMPONENTE', 'El componente no corresponde a la fuente.');
    if (String(a.motivo || '').trim().length < 5) throw appError_('MOTIVO', 'Indique el motivo del mapeo.');
    return Util.withLock(function () {
      var t = Repo.table('ALIAS'), k = TextNorm.key(a.texto);
      var ex = t.where(function (x) { return x.fuente === a.fuente && x.tipo === a.tipo && TextNorm.key(x.texto) === k && x.activo; })[0];
      if (ex) {
        var antes = { componente: ex.componente };
        ex.componente = a.componente; t.update(ex);
        catalogHistory_(ctx, 'ALIAS', ex.id, 'REASIGNAR', antes, { componente: a.componente }, a.motivo);
      } else {
        var id = Util.shortId('ALI');
        t.append([{ id: id, fuente: a.fuente, tipo: a.tipo, texto: String(a.texto).slice(0, 300), componente: a.componente, activo: true, creadoPor: ctx.email, creadoEn: Util.nowIso() }]);
        catalogHistory_(ctx, 'ALIAS', id, 'CREAR', null, { texto: a.texto, componente: a.componente, fuente: a.fuente, tipo: a.tipo }, a.motivo);
      }
      Config.bumpRevision();
      return { ok: true };
    });
  }, { accion: 'CATALOGO_ALIAS', entidad: 'ALIAS' });
}

function api_adminDesactivarAlias(token, id, motivo) {
  return apiRun_('api_adminDesactivarAlias', token, 'GESTIONAR_CATALOGO', function (ctx) {
    var t = Repo.table('ALIAS'), ex = t.find('id', String(id));
    if (!ex) throw appError_('NO_EXISTE', 'Alias inexistente.');
    ex.activo = false; t.update(ex);
    catalogHistory_(ctx, 'ALIAS', ex.id, 'DESACTIVAR', { activo: true }, { activo: false }, motivo);
    Config.bumpRevision();
    return { ok: true };
  }, { accion: 'CATALOGO_ALIAS_DESACTIVADO', entidad: 'ALIAS', entidadIdFn: function () { return id; } });
}

function api_adminGuardarEquivalencia(token, e) {
  return apiRun_('api_adminGuardarEquivalencia', token, 'GESTIONAR_CATALOGO', function (ctx) {
    e = e || {};
    if (!/^\d{1,8}$/.test(String(e.codigoTesoreria)) || !/^\d{1,8}$/.test(String(e.codigoPowerBI))) throw appError_('CODIGO', 'Códigos inválidos.');
    if (Query.catalog().unidadIds.indexOf(e.unidadId) < 0) throw appError_('UNIDAD', 'Unidad inválida.');
    var id = Util.shortId('EQV');
    Repo.table('EQUIVALENCIAS').append([{ id: id, codigoTesoreria: String(e.codigoTesoreria), codigoPowerBI: String(e.codigoPowerBI), unidadId: e.unidadId, nota: String(e.nota || '').slice(0, 300), activo: true, creadoPor: ctx.email, creadoEn: Util.nowIso() }]);
    catalogHistory_(ctx, 'EQUIVALENCIA', id, 'CREAR', null, e, e.nota);
    Config.bumpRevision();
    return { id: id };
  }, { accion: 'CATALOGO_EQUIVALENCIA', entidad: 'EQUIVALENCIA', entidadIdFn: function (d) { return d.id; } });
}

function api_adminRenombrarUnidad(token, id, nombre, motivo) {
  return apiRun_('api_adminRenombrarUnidad', token, 'GESTIONAR_CATALOGO', function (ctx) {
    var t = Repo.table('UNIDADES'), u = t.find('id', String(id));
    if (!u) throw appError_('NO_EXISTE', 'Unidad inexistente.');
    var antes = u.nombre; u.nombre = String(nombre).slice(0, 80); t.update(u);
    catalogHistory_(ctx, 'UNIDAD', u.id, 'RENOMBRAR', { nombre: antes }, { nombre: u.nombre }, motivo);
    Config.bumpRevision();
    return { ok: true };
  }, { accion: 'CATALOGO_UNIDAD', entidad: 'UNIDAD', entidadIdFn: function () { return id; } });
}

// ----------------------------- Referencias -----------------------------
function api_adminReferencias(token) {
  return apiRun_('api_adminReferencias', token, 'GESTIONAR_REFERENCIAS', function () {
    return Repo.table('REFERENCIAS').all().map(function (r) { delete r._row; r.fmt = Money.format(r.centavos); return r; });
  }, { auditar: false });
}

function api_adminCargarReferenciasPDF(token) {
  return apiRun_('api_adminCargarReferenciasPDF', token, 'GESTIONAR_REFERENCIAS', function (ctx) {
    return Util.withLock(function () {
      var t = Repo.table('REFERENCIAS'), ex = {};
      t.all().forEach(function (r) { ex[r.id] = true; });
      var rows = References.seedRows(ctx.email, Util.nowIso()).filter(function (r) { return !ex[r.id]; });
      t.append(rows);
      Repo.table('EVENTOS_ESTADO').append(rows.map(function (r) { return { ts: r.creadoEn, entidad: 'REFERENCIA', entidadId: r.id, estado: r.estado, usuario: ctx.email, motivo: '', origen: 'CARGA' }; }));
      Config.bumpRevision();
      return { agregadas: rows.length };
    });
  }, { accion: 'REFERENCIAS_PDF_CARGADAS', entidad: 'REFERENCIA', detalleFn: function (d) { return d; } });
}

function api_adminValidarReferencia(token, id, estado, nota) {
  return apiRun_('api_adminValidarReferencia', token, 'GESTIONAR_REFERENCIAS', function (ctx) {
    if (['VALIDADA', 'ANULADA', 'REFERENCIA_PDF'].indexOf(estado) < 0) throw appError_('ESTADO', 'Estado inválido.');
    if (String(nota || '').trim().length < 10) throw appError_('NOTA', 'Documente la evidencia de la validación (mínimo 10 caracteres).');
    var t = Repo.table('REFERENCIAS'), r = t.find('id', String(id));
    if (!r) throw appError_('NO_EXISTE', 'Referencia inexistente.');
    var antes = r.estado;
    r.estado = estado; r.validadoPor = ctx.email; r.validadoEn = Util.nowIso(); r.nota = String(nota).slice(0, 500);
    t.update(r);
    Repo.table('EVENTOS_ESTADO').append([{ ts: r.validadoEn, entidad: 'REFERENCIA', entidadId: r.id, estado: estado, usuario: ctx.email, motivo: String(nota).slice(0, 300), origen: 'VALIDACION' }]);
    catalogHistory_(ctx, 'REFERENCIA', r.id, 'ESTADO', { estado: antes }, { estado: estado }, nota);
    Config.bumpRevision();
    return { id: r.id, estado: estado };
  }, { accion: 'REFERENCIA_ESTADO', entidad: 'REFERENCIA', entidadIdFn: function () { return id; } });
}

function api_adminAgregarReferencia(token, r) {
  return apiRun_('api_adminAgregarReferencia', token, 'GESTIONAR_REFERENCIAS', function (ctx) {
    r = r || {};
    var anio = parseInt(r.anio, 10), tipo = r.tipo, mes = r.mes ? parseInt(r.mes, 10) : null;
    if (!anio || ['ANUAL', 'MES', 'ACUM'].indexOf(tipo) < 0 || (tipo !== 'ANUAL' && !(mes >= 1 && mes <= 12))) throw appError_('DATOS', 'Datos de referencia inválidos.');
    if (Query.catalog().unidadIds.concat(['TOTAL']).indexOf(r.unidadId) < 0) throw appError_('UNIDAD', 'Unidad inválida.');
    var c = Money.stringToCents(String(r.importe));
    if (c === null) throw appError_('IMPORTE', 'Importe inválido.');
    if (String(r.origen || '').trim().length < 5) throw appError_('ORIGEN', 'Indique el documento de origen.');
    var id = 'REF-' + anio + '-' + tipo + (mes ? '-' + mes : '') + '-' + r.unidadId + '-' + Util.uuid().slice(0, 4);
    var ts = Util.nowIso();
    Repo.table('REFERENCIAS').append([{ id: id, anio: anio, tipo: tipo, mes: mes, unidadId: r.unidadId, centavos: c, origen: String(r.origen).slice(0, 200), estado: 'REFERENCIA_PDF', creadoPor: ctx.email, creadoEn: ts, validadoPor: '', validadoEn: '', nota: String(r.nota || '').slice(0, 300) }]);
    Repo.table('EVENTOS_ESTADO').append([{ ts: ts, entidad: 'REFERENCIA', entidadId: id, estado: 'REFERENCIA_PDF', usuario: ctx.email, motivo: '', origen: 'CARGA' }]);
    Config.bumpRevision();
    return { id: id };
  }, { accion: 'REFERENCIA_AGREGADA', entidad: 'REFERENCIA', entidadIdFn: function (d) { return d.id; } });
}

// ----------------------------- Versiones -----------------------------
function api_adminSeleccionarVersion(token, s) {
  return apiRun_('api_adminSeleccionarVersion', token, 'SELECCIONAR_VERSION', function (ctx) {
    s = s || {};
    if (String(s.motivo || '').trim().length < 10) throw appError_('MOTIVO', 'Indique el motivo de la selección (mínimo 10 caracteres).');
    return Util.withLock(function () {
      var imp = Repo.table('IMPORTACIONES').find('id', String(s.importId));
      if (!imp || imp.estado !== 'APROBADA' || !imp.commitOk) throw appError_('VERSION', 'Solo se seleccionan importaciones aprobadas.');
      var meses = (s.meses && s.meses.length ? s.meses : imp.mesesCubiertos).map(Number).filter(function (m) { return imp.mesesCubiertos.indexOf(m) >= 0; });
      var unidades = s.unidadId && s.unidadId !== '*' ? [s.unidadId] : Query.catalog().unidadIds;
      var tv = Repo.table('VERSIONES_VIGENTES'), now = Util.nowIso();
      var close = tv.where(function (v) { return !v.vigenteHasta && v.fuente === imp.fuente && v.anio === imp.anio && meses.indexOf(v.mes) >= 0 && unidades.indexOf(v.unidadId) >= 0; });
      close.forEach(function (v) { v.vigenteHasta = now; });
      tv.updateMany(close);
      var add = [];
      meses.forEach(function (m) { unidades.forEach(function (u) { add.push({ id: Util.shortId('VV'), anio: imp.anio, mes: m, unidadId: u, fuente: imp.fuente, importId: imp.id, modo: 'MANUAL', vigenteDesde: now, vigenteHasta: '', usuario: ctx.email, motivo: String(s.motivo).slice(0, 300) }); }); });
      tv.append(add);
      Config.bumpRevision();
      return { seleccionadas: add.length, cerradas: close.length };
    });
  }, { accion: 'VERSION_SELECCIONADA', entidad: 'VERSION', detalleFn: function () { return s; } });
}

function api_adminRestaurarSeleccionAutomatica(token, s) {
  return apiRun_('api_adminRestaurarSeleccionAutomatica', token, 'SELECCIONAR_VERSION', function (ctx) {
    s = s || {};
    return Util.withLock(function () {
      var tv = Repo.table('VERSIONES_VIGENTES'), now = Util.nowIso();
      var close = tv.where(function (v) { return !v.vigenteHasta && v.modo === 'MANUAL' && v.fuente === s.fuente && v.anio === Number(s.anio); });
      close.forEach(function (v) { v.vigenteHasta = now; });
      tv.updateMany(close);
      var r = refreshVigentes_(s.fuente, Number(s.anio), ctx.email);
      Config.bumpRevision();
      return { manualesCerradas: close.length, abiertas: r.abiertas };
    });
  }, { accion: 'VERSION_AUTOMATICA_RESTAURADA', entidad: 'VERSION', detalleFn: function () { return s; } });
}

function api_adminVigentes(token, q) {
  return apiRun_('api_adminVigentes', token, 'VER_HISTORICO', function () {
    q = q || {};
    return Repo.table('VERSIONES_VIGENTES').where(function (v) { return (!q.anio || v.anio === Number(q.anio)) && (!q.fuente || v.fuente === q.fuente) && (q.historial || !v.vigenteHasta); })
      .map(function (v) { delete v._row; return v; });
  }, { auditar: false });
}

// ----------------------------- Trabajos / bitácora / configuración -----------------------------
function api_adminTrabajos(token) {
  return apiRun_('api_adminTrabajos', token, 'ADMINISTRAR', function () {
    return Repo.table('TRABAJOS').all().slice(-200).reverse().map(Jobs.publicView);
  }, { auditar: false });
}
function api_adminReintentarTrabajo(token, id) {
  return apiRun_('api_adminReintentarTrabajo', token, 'ADMINISTRAR', function () { return Jobs.publicView(Jobs.retry(String(id))); }, { accion: 'TRABAJO_REINTENTO', entidad: 'TRABAJO', entidadIdFn: function () { return id; } });
}
function api_cancelarTrabajo(token, id) {
  return apiRun_('api_cancelarTrabajo', token, 'VER_DASHBOARD', function (ctx) {
    var j = Jobs.get(String(id));
    if (!j) throw appError_('NO_EXISTE', 'Trabajo inexistente.');
    if (j.responsable !== ctx.email && !ctx.permisos.ADMINISTRAR) throw appError_('DENEGADO', 'El trabajo pertenece a otro usuario.');
    return Jobs.publicView(Jobs.cancel(j.id, ctx.email));
  }, { accion: 'TRABAJO_CANCELADO', entidad: 'TRABAJO', entidadIdFn: function () { return id; } });
}
function api_adminAuditoria(token, q) {
  return apiRun_('api_adminAuditoria', token, 'VER_AUDITORIA', function () {
    q = q || {};
    var hoy = Util.todayIso();
    return Audit.query(Number(q.anio || hoy.slice(0, 4)), Number(q.mes || hoy.slice(5, 7)), q.filtro, Number(q.pagina || 0), Number(q.tam || 100));
  }, { auditar: false });
}
function api_adminConfiguracion(token) {
  return apiRun_('api_adminConfiguracion', token, 'ADMINISTRAR', function () {
    var cur = {};
    Repo.table('CONFIGURACION').all().forEach(function (r) { cur[r.clave] = r; });
    return Object.keys(Config.DEFAULTS).map(function (k) { return { clave: k, valor: cur[k] ? cur[k].valor : Config.DEFAULTS[k][0], descripcion: Config.DEFAULTS[k][1], actualizadoPor: cur[k] ? cur[k].actualizadoPor : '', actualizadoEn: cur[k] ? cur[k].actualizadoEn : '' }; });
  }, { auditar: false });
}
function api_adminGuardarConfiguracion(token, clave, valor) {
  return apiRun_('api_adminGuardarConfiguracion', token, 'ADMINISTRAR', function (ctx) {
    if (!Config.DEFAULTS[clave]) throw appError_('CLAVE', 'Clave de configuración no permitida.');
    var v = String(valor).slice(0, 500);
    var t = Repo.table('CONFIGURACION'), r = t.find('clave', clave);
    var antes = r ? r.valor : Config.DEFAULTS[clave][0];
    if (r) { r.valor = v; r.actualizadoPor = ctx.email; r.actualizadoEn = Util.nowIso(); t.update(r); }
    else t.append([{ clave: clave, valor: v, descripcion: Config.DEFAULTS[clave][1], actualizadoPor: ctx.email, actualizadoEn: Util.nowIso() }]);
    catalogHistory_(ctx, 'CONFIGURACION', clave, 'CAMBIAR', { valor: antes }, { valor: v }, '');
    Config.bumpRevision();
    return { clave: clave, valor: v };
  }, { accion: 'CONFIGURACION_CAMBIADA', entidad: 'CONFIGURACION', entidadIdFn: function (d) { return d.clave; } });
}

// ----------------------------- Respaldo / reconstrucción / consistencia -----------------------------
function api_adminRespaldo(token) {
  return apiRun_('api_adminRespaldo', token, 'ADMINISTRAR', function (ctx) {
    var q = Jobs.enqueue('RESPALDO', { usuario: ctx.email }, 'RESPALDO:' + Util.todayIso() + ':' + Util.nowIso().slice(11, 15), ctx.email);
    return Jobs.publicView(Jobs.runInline(q.job.id, 240000));
  }, { accion: 'RESPALDO_SOLICITADO', entidad: 'SISTEMA' });
}
function jobRespaldo_(job, ctl) {
  var stamp = Util.nowIso().replace(/[^0-9]/g, '').slice(0, 14);
  var dest = DriveStore.path('Respaldos', [stamp]);
  var ids = [{ id: Config.dbId(), n: 'MSPS_DB' }];
  var p = Config.particiones();
  Object.keys(p).forEach(function (k) { if (k.indexOf('OBSERVACIONES_') === 0) ids.push({ id: p[k], n: 'MSPS_' + k }); });
  var out = [];
  ids.forEach(function (x, i) {
    DriveApp.getFileById(x.id).makeCopy(x.n + '_respaldo_' + stamp, dest);
    out.push(x.n);
    ctl.checkpoint(Math.round(100 * (i + 1) / ids.length), 'COPIANDO', { copiados: out });
  });
  DriveStore.saveJson('Respaldos', [stamp], 'propiedades.json', { particiones: p, carpetas: Config.folders(), revision: Config.dataRevision(), version: APP_INFO });
  Audit.log({ accion: 'RESPALDO_GENERADO', entidad: 'SISTEMA', email: job.responsable, detalle: { carpeta: stamp, archivos: out } });
  return { done: true, resultado: { carpeta: stamp, archivos: out } };
}

function api_adminReconstruirAgregados(token, anio) {
  return apiRun_('api_adminReconstruirAgregados', token, 'ADMINISTRAR', function (ctx) {
    var q = Jobs.enqueue('RECONSTRUIR_AGREGADOS', { anio: Number(anio), usuario: ctx.email }, 'REBUILD:' + anio + ':' + Util.nowIso(), ctx.email);
    return Jobs.publicView(Jobs.runInline(q.job.id, 240000));
  }, { accion: 'RECONSTRUCCION_SOLICITADA', entidad: 'AGREGADOS', entidadIdFn: function () { return String(anio); } });
}
/** Reconstruye AGREGADOS_<año> desde OBSERVACIONES (DETALLE / UNIDAD_DECLARADA) sin tocar el historial. */
function jobReconstruirAgregados_(job, ctl) {
  var anio = job.payload.anio;
  var tObs = Repo.observaciones(anio, false);
  if (!tObs) return { done: true, resultado: { anio: anio, filas: 0 } };
  var obs = tObs.all();
  var byImp = {};
  obs.forEach(function (o) { (byImp[o.importId] = byImp[o.importId] || []).push(o); });
  var cat = Query.catalog(), rows = [];
  var committed = {};
  Repo.table('IMPORTACIONES').all().forEach(function (i) { if (i.commitOk) committed[i.id] = true; });
  Object.keys(byImp).filter(function (id) { return committed[id]; }).forEach(function (id) {
    ParserCommon.aggregate(byImp[id], cat.unidadIds).forEach(function (a) { rows.push({ importId: id, fuente: byImp[id][0].fuente, anio: a.anio, mes: a.mes, unidadId: a.unidadId, centavos: a.centavos, metodo: a.metodo, nDetalle: a.nDetalle, componentes: a.componentes }); });
  });
  ctl.checkpoint(60, 'COMPARANDO', {});
  var tAgg = Repo.agregados(anio, true), cur = tAgg.all(), dif = 0;
  var idx = {}; cur.forEach(function (a) { idx[a.importId + '|' + a.mes + '|' + a.unidadId] = a.centavos; });
  rows.forEach(function (r) { if (idx[r.importId + '|' + r.mes + '|' + r.unidadId] !== r.centavos) dif++; });
  var nComm = cur.filter(function (a) { return committed[a.importId]; }).length;
  if (nComm !== rows.length) dif += Math.abs(nComm - rows.length);
  ctl.checkpoint(70, 'REESCRIBIENDO', { commitIniciado: true });
  Util.withLock(function () {
    // Se reconstruyen solo importaciones con commit; las filas de importaciones en curso se conservan tal cual
    tAgg.rewriteWithout(function (a) { return committed[a.importId]; });
    tAgg.append(rows);
    Config.bumpRevision();
  }, 60000);
  Audit.log({ accion: 'AGREGADOS_RECONSTRUIDOS', entidad: 'AGREGADOS', entidadId: String(anio), email: job.responsable, detalle: { filas: rows.length, diferenciasPrevias: dif } });
  return { done: true, resultado: { anio: anio, filas: rows.length, diferenciasPrevias: dif } };
}

function api_adminConsistencia(token, anio) {
  return apiRun_('api_adminConsistencia', token, 'ADMINISTRAR', function () { return consistencyCheck_(Number(anio)); }, { accion: 'CONSISTENCIA_VERIFICADA', entidad: 'SISTEMA', detalleFn: function (d) { return { problemas: d.problemas.length }; } });
}
function consistencyCheck_(anio) {
  var prob = [], imps = Repo.table('IMPORTACIONES').all().filter(function (i) { return i.anio === anio; });
  var tObs = Repo.observaciones(anio, false), tAgg = Repo.agregados(anio, false);
  var obs = tObs ? tObs.all() : [], agg = tAgg ? tAgg.all() : [];
  var obsBy = {}, aggBy = {};
  obs.forEach(function (o) { if (o.tipo === 'DETALLE' || o.tipo === 'UNIDAD_DECLARADA') obsBy[o.importId] = Money.add(obsBy[o.importId] || 0, o.centavos); });
  agg.forEach(function (a) { aggBy[a.importId] = Money.add(aggBy[a.importId] || 0, a.centavos); });
  imps.forEach(function (i) {
    var nObs = obs.filter(function (o) { return o.importId === i.id; }).length;
    if (i.estado === 'APROBADA') {
      if (!i.commitOk) prob.push({ tipo: 'COMMIT', importId: i.id, mensaje: 'Aprobada sin commitOk' });
      if (nObs !== i.filasObs) prob.push({ tipo: 'FILAS_OBS', importId: i.id, mensaje: 'Observaciones ' + nObs + ' ≠ esperadas ' + i.filasObs });
      if ((obsBy[i.id] || 0) !== (aggBy[i.id] || 0)) prob.push({ tipo: 'SUMAS', importId: i.id, mensaje: 'Suma observaciones ' + Money.format(obsBy[i.id] || 0) + ' ≠ agregados ' + Money.format(aggBy[i.id] || 0) });
    } else if (nObs > 0 && i.estado !== 'APROBANDO') prob.push({ tipo: 'HUERFANAS', importId: i.id, mensaje: nObs + ' observaciones de importación no vigente (' + i.estado + '); se ignoran en consultas' });
  });
  var vig = {};
  Repo.table('VERSIONES_VIGENTES').where(function (v) { return !v.vigenteHasta && v.anio === anio; }).forEach(function (v) {
    var k = v.fuente + '|' + v.mes + '|' + v.unidadId;
    if (vig[k]) prob.push({ tipo: 'VIGENTE_DUPLICADA', mensaje: 'Más de una versión vigente para ' + k });
    vig[k] = true;
  });
  return { anio: anio, importaciones: imps.length, observaciones: obs.length, agregados: agg.length, problemas: prob };
}

function jobMantenimiento_(job, ctl) {
  var n = DriveStore.cleanupTemp(24);
  return { done: true, resultado: { temporalesEliminados: n } };
}
/** Mantenimiento ligero (cada hora desde el disparador): sesiones expiradas y temporales. */
function jobMantenimientoLigero_() {
  var t = Repo.table('SESIONES'), now = Util.nowIso();
  var lim = Utilities.formatDate(new Date(Date.now() - Config.getNum('INACTIVIDAD_MIN') * 60000), Config.TZ, "yyyy-MM-dd'T'HH:mm:ss");
  var exp = t.where(function (s) { return !s.cerradaEn && (s.expiraEn < now || s.ultimaActividad < lim); });
  exp.slice(0, 200).forEach(function (s) { s.cerradaEn = now; s.motivoCierre = s.expiraEn < now ? 'EXPIRADA_TIEMPO_MAXIMO' : 'EXPIRADA_INACTIVIDAD'; });
  t.updateMany(exp.slice(0, 200));
  if (exp.length) Audit.log({ accion: 'SESIONES_EXPIRADAS', entidad: 'SESION', detalle: { n: exp.length } });
  var nn = Access.cleanupNonces();
  if (nn) Audit.log({ accion: 'NONCES_DEPURADOS', entidad: 'SISTEMA', detalle: { n: nn } });
  DriveStore.cleanupTemp(24);
}

// ----------------------------- Diagnóstico -----------------------------
function api_adminDiagnostico(token) {
  return apiRun_('api_adminDiagnostico', token, 'ADMINISTRAR', function () { return diagnosticoData_(); }, { auditar: false });
}

function diagnosticoData_() {
  var r = [];
  function chk(n, f) { try { var v = f(); r.push({ prueba: n, estado: v.ok ? 'PASS' : 'FAIL', detalle: v.d }); } catch (e) { r.push({ prueba: n, estado: 'FAIL', detalle: e.message }); } }
  chk('Instalación (setup)', function () { return { ok: !!Config.prop(Config.PROP.DB_ID), d: 'Versión setup ' + Config.prop(Config.PROP.SETUP_VERSION) }; });
  chk('Hojas del esquema', function () { var ss = SpreadsheetApp.openById(Config.dbId()); var miss = Object.keys(Config.SCHEMA).filter(function (k) { return !ss.getSheetByName(k); }); return { ok: !miss.length, d: miss.length ? 'Faltan: ' + miss.join(', ') : 'Completas (' + Object.keys(Config.SCHEMA).length + ')' }; });
  chk('Drive API v3 avanzada', function () { return { ok: typeof Drive !== 'undefined' && !!Drive.Files, d: typeof Drive !== 'undefined' ? 'Habilitada' : 'No habilitada' }; });
  chk('Disparador de trabajos (privado)', function () { var all = ScriptApp.getProjectTriggers(); var t = all.filter(function (x) { return x.getHandlerFunction() === APP_TRIGGERS.cola; }); var viejos = all.filter(function (x) { return APP_TRIGGERS.antiguos.indexOf(x.getHandlerFunction()) >= 0; }); return { ok: t.length === 1 && !viejos.length, d: t.length + ' de ' + APP_TRIGGERS.cola + '; antiguos: ' + viejos.length }; });
  chk('Disparador privado verificado en Google', function () { var st = JSON.parse(Config.prop('MSPS_PRUEBA_DISPARADOR') || '{}'); return { ok: !!st.ejecutado, d: st.ejecutado ? 'Handler privado ejecutado por disparador el ' + st.ejecutado : (st.programado ? 'Programado el ' + st.programado + '; aún no ejecutado' : 'PENDIENTE: ejecute probarDisparadorPrivado()') }; });
  chk('Auditoría sin pérdidas', function () { var p = Audit.pendingCount(), l = Audit.lostCount(); return { ok: l === 0, d: 'Pendientes de reintento: ' + p + ' · perdidos: ' + l }; });
  chk('Migraciones aplicadas', function () { var m = JSON.parse(Config.prop(Config.PROP.MIGRACIONES) || '{}'); var req = ['M001_ROLES_ADMIN_GERENTE', 'M002_EVENTOS_ESTADO', 'M003_PROCEDENCIA_IMPORTACIONES']; var falt = req.filter(function (k) { return !m[k]; }); return { ok: !falt.length, d: falt.length ? 'Faltan: ' + falt.join(', ') : 'Todas (' + req.length + ')' }; });
  chk('Roles válidos', function () { var bad = Repo.table('USUARIOS_ROLES').where(function (u) { return u.rol !== 'ADMIN' && u.rol !== 'GERENTE'; }); return { ok: !bad.length, d: bad.length ? bad.length + ' usuario(s) con rol no reconocido (sin acceso hasta revisión): ' + bad.map(function (u) { return u.email + ' ' + u.rol; }).join(', ') : 'Solo ADMIN/GERENTE' }; });
  chk('Carpeta raíz no pública', function () { var s = DriveStore.sharingStatus(Config.prop(Config.PROP.ROOT_ID)); return { ok: !s.publico, d: 'Acceso ' + s.acceso + '; editores ' + s.editores.length + '; lectores ' + s.lectores.length }; });
  chk('Secreto de identidad', function () { return { ok: !!Config.prop(Config.PROP.TICKET_SECRET), d: 'Modo ' + Config.get('MODO_IDENTIDAD') + '; URL identidad ' + (Config.prop(Config.PROP.IDENTITY_URL) ? 'configurada' : 'NO configurada') }; });
  chk('Administrador activo', function () { var a = Repo.table('USUARIOS_ROLES').where(function (u) { return u.rol === 'ADMIN' && u.activo; }); return { ok: a.length > 0, d: a.length + ' administrador(es)' }; });
  chk('Logo disponible', function () { var l = DriveStore.logoDataUri(false); return { ok: /^data:image\//.test(l), d: Math.round(l.length / 1024) + ' KB' }; });
  chk('Charts (PNG)', function () { var dt = Charts.newDataTable().addColumn(Charts.ColumnType.STRING, 'a').addColumn(Charts.ColumnType.NUMBER, 'b').addRow(['x', 1]).build(); var b = Charts.newBarChart().setDataTable(dt).setDimensions(200, 100).build().getAs('image/png'); return { ok: b.getBytes().length > 100, d: b.getBytes().length + ' bytes' }; });
  chk('Caché', function () { CacheService.getScriptCache().put('diag', '1', 60); return { ok: CacheService.getScriptCache().get('diag') === '1', d: 'OK' }; });
  return { pruebas: r, revisionDatos: Config.dataRevision(), version: APP_INFO, metricas: Metrics.summary(7), cuotas: 'Ver https://developers.google.com/apps-script/guides/services/quotas (6 min/ejecución; disparadores 90 min/día consumidor, 6 h/día Workspace).' };
}
