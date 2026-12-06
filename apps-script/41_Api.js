/**
 * Api — endpoints de consulta para la interfaz (respuestas compactas).
 * Todas las funciones validan sesión y permiso en servidor vía apiRun_.
 */

function api_bootstrap(token) {
  return apiRun_('api_bootstrap', token, 'VER_DASHBOARD', function (ctx) {
    var cat = Query.catalog();
    var imps = Query.imports();
    var anios = {};
    imps.forEach(function (i) { if (i.anio && i.estado === 'APROBADA') anios[i.anio] = true; });
    var last = Query.latestCut();
    var inicio = null;
    if (last) {
      var nf = Manifest.normalizeFilters({ modoA: 'CONSOLIDADO', modoB: 'CIERRE_OFICIAL', anio: last.anio, mes: last.mes }, cat, Util.todayIso());
      var cont = dashboardCached_(nf.f);
      inicio = withSnapshot_(cont, 'DASHBOARD', ctx).dash;
    }
    var vistas = Repo.table('VISTAS_GUARDADAS').where(function (v) { return v.propietario === ctx.email || v.compartida; }).map(function (v) { return { id: v.id, nombre: v.nombre, propietario: v.propietario, compartida: v.compartida, aprobada: v.aprobada, filtros: v.filtros }; });
    return {
      usuario: { email: ctx.email, nombre: ctx.nombre, rol: ctx.rol, permisos: ctx.permisos },
      app: APP_INFO, unidades: cat.unidades.map(function (u) { return { id: u.id, nombre: u.nombre }; }),
      anios: Object.keys(anios).map(Number).sort(), ultimoCorte: last, inicio: inicio, vistas: vistas,
      importaciones: imps.filter(function (i) { return i.estado === 'APROBADA'; }).map(function (i) { return { id: i.id, fuente: i.fuente, anio: i.anio, meses: i.mesesCubiertos, recepcion: i.fechaRecepcion, corte: i.fechaCorte, corteCertificado: i.corteCertificado, revision: i.revision, archivo: ctx.permisos.VER_HISTORICO ? i.nombreArchivo : '' }; }),
      config: { maxSubidaMb: Config.getNum('MAX_SUBIDA_MB'), politicaReferencias: Config.get('POLITICA_REFERENCIAS'), hoy: Util.todayIso() },
      revisionDatos: Config.dataRevision()
    };
  }, { accion: 'SESION_BOOTSTRAP' });
}

/**
 * Contenido calculado de una consulta (dashboard + manifiesto + datos de respaldo) con caché por
 * filtros normalizados + revisión de datos + versión del motor. Ambos roles ven todas las unidades:
 * la caché no depende del usuario (la selección de unidades forma parte de los filtros).
 */
function dashboardCached_(f) {
  var key = 'dash:' + Manifest.quickHash(Manifest.canonical({ f: f, r: Config.dataRevision(), m: APP_INFO.motorCalculo, s: APP_INFO.motorSeleccion }));
  var c = Util.cacheGet(key);
  if (c) { c.cache = 'HIT'; return c; }
  var cont = Snapshot.compute(f, { tipo: 'DASHBOARD' });
  Util.cachePut(key, cont, Config.getNum('CACHE_SEG'));
  cont.cache = 'MISS';
  return cont;
}

/** Asocia el contenido a un snapshot opaco del usuario (lo que se exportará). */
function withSnapshot_(cont, tipo, ctx) {
  var snap = Snapshot.create(cont, tipo, ctx.email);
  var dash = JSON.parse(JSON.stringify(cont.dash));
  dash.snapshotId = snap.id; dash.huella = snap.huella.slice(0, 16); dash.cache = cont.cache;
  return { snap: snap, dash: dash };
}

function api_generarDashboard(token, filtros, seq) {
  return apiRun_('api_generarDashboard', token, 'VER_DASHBOARD', function (ctx) {
    var nf = Manifest.normalizeFilters(filtros || {}, Query.catalog(), Util.todayIso());
    if (!nf.ok) throw appError_('FILTROS', nf.errores.join(' '));
    var w = withSnapshot_(dashboardCached_(nf.f), 'DASHBOARD', ctx);
    return { seq: seq, dash: w.dash, filtros: nf.f };
  }, {
    accion: 'VISTA_GENERADA', entidad: 'DASHBOARD', entidadIdFn: function (d) { return d.dash.snapshotId; },
    detalleFn: function (d) { return { filtros: d.filtros, snapshot: d.dash.snapshotId, huella: d.dash.huella, versiones: d.dash.manifiesto ? d.dash.manifiesto.versiones.map(function (v) { return v.importId; }) : [], revision: d.dash.manifiesto ? d.dash.manifiesto.revisionDatos : null, cache: d.dash.cache }; },
    cacheFn: function (d) { return d.dash.cache; }
  });
}

function api_guardarVista(token, v) {
  return apiRun_('api_guardarVista', token, 'GUARDAR_VISTA', function (ctx) {
    v = v || {};
    var nombre = String(v.nombre || '').trim().slice(0, 80);
    if (!nombre) throw appError_('NOMBRE', 'Indique un nombre para la vista.');
    var nf = Manifest.normalizeFilters(v.filtros || {}, Query.catalog(), Util.todayIso());
    if (!nf.ok) throw appError_('FILTROS', nf.errores.join(' '));
    var compartida = !!v.compartida && ctx.permisos.COMPARTIR_VISTA;
    var t = Repo.table('VISTAS_GUARDADAS');
    if (v.id) {
      var ex = t.find('id', String(v.id));
      if (!ex) throw appError_('NO_EXISTE', 'Vista inexistente.');
      if (ex.propietario !== ctx.email && !ctx.permisos.ADMINISTRAR) throw appError_('DENEGADO', 'Solo el propietario modifica la vista.');
      ex.nombre = nombre; ex.filtros = nf.f; ex.compartida = compartida; ex.actualizadoEn = Util.nowIso();
      if (ctx.permisos.ADMINISTRAR && v.aprobada !== undefined) ex.aprobada = !!v.aprobada;
      t.update(ex);
      return { id: ex.id };
    }
    var id = Util.shortId('VIS');
    t.append([{ id: id, nombre: nombre, propietario: ctx.email, compartida: compartida, aprobada: !!v.aprobada && ctx.permisos.ADMINISTRAR, filtros: nf.f, creadoEn: Util.nowIso(), actualizadoEn: Util.nowIso() }]);
    return { id: id };
  }, { accion: 'VISTA_GUARDADA', entidad: 'VISTA', entidadIdFn: function (d) { return d.id; } });
}

function api_eliminarVista(token, id) {
  return apiRun_('api_eliminarVista', token, 'GUARDAR_VISTA', function (ctx) {
    var t = Repo.table('VISTAS_GUARDADAS'), ex = t.find('id', String(id));
    if (!ex) throw appError_('NO_EXISTE', 'Vista inexistente.');
    if (ex.propietario !== ctx.email && !ctx.permisos.ADMINISTRAR) throw appError_('DENEGADO', 'Solo el propietario elimina la vista.');
    t.rewriteWithout(function (r) { return r.id === ex.id; });
    return { id: ex.id };
  }, { accion: 'VISTA_ELIMINADA', entidad: 'VISTA', entidadIdFn: function () { return id; } });
}

function api_historico(token, q) {
  return apiRun_('api_historico', token, 'VER_HISTORICO', function () {
    q = q || {};
    var rows = Repo.table('IMPORTACIONES').all();
    if (q.anio) rows = rows.filter(function (r) { return r.anio === Number(q.anio); });
    if (q.fuente) rows = rows.filter(function (r) { return r.fuente === q.fuente; });
    if (q.estado) rows = rows.filter(function (r) { return r.estado === q.estado; });
    if (q.texto) { var tx = String(q.texto).toLowerCase(); rows = rows.filter(function (r) { return (r.nombreArchivo + ' ' + r.id + ' ' + r.hash).toLowerCase().indexOf(tx) >= 0; }); }
    if (q.corteDesde) rows = rows.filter(function (r) { return (r.fechaCorte || r.fechaRecepcion) >= q.corteDesde; });
    if (q.corteHasta) rows = rows.filter(function (r) { return (r.fechaCorte || r.fechaRecepcion) <= q.corteHasta; });
    rows.sort(function (a, b) { return a.creadoEn < b.creadoEn ? 1 : -1; });
    var vig = {};
    Repo.table('VERSIONES_VIGENTES').where(function (v) { return !v.vigenteHasta; }).forEach(function (v) { vig[v.importId] = (vig[v.importId] || 0) + 1; });
    return rows.slice(0, 300).map(function (r) { var p = publicImport_(r); p.celdasVigentes = vig[r.id] || 0; return p; });
  }, { auditar: false });
}

function api_detalleImportacion(token, importId) {
  return apiRun_('api_detalleImportacion', token, 'VER_HISTORICO', function () {
    var imp = Repo.table('IMPORTACIONES').find('id', String(importId));
    if (!imp) throw appError_('NO_EXISTE', 'Importación inexistente.');
    if (!imp.previewFileId) return { importacion: publicImport_(imp), lista: false };
    var p = buildPreview_(imp, DriveStore.readJson(imp.previewFileId));
    p.vigentes = Repo.table('VERSIONES_VIGENTES').where(function (v) { return v.importId === imp.id; }).map(function (v) { return { mes: v.mes, unidadId: v.unidadId, modo: v.modo, desde: v.vigenteDesde, hasta: v.vigenteHasta }; });
    return p;
  }, { auditar: false });
}

function api_compararVersiones(token, idA, idB) {
  return apiRun_('api_compararVersiones', token, 'VER_HISTORICO', function () {
    var t = Repo.table('IMPORTACIONES'), a = t.find('id', String(idA)), b = t.find('id', String(idB));
    if (!a || !b) throw appError_('NO_EXISTE', 'Importación inexistente.');
    var ag = Query.aggs([a.anio].concat(a.anio !== b.anio ? [b.anio] : []));
    var A = ag.filter(function (x) { return x.importId === a.id; }), B = ag.filter(function (x) { return x.importId === b.id; });
    var keys = {};
    A.concat(B).forEach(function (x) { keys[x.anio + '|' + x.mes + '|' + x.unidadId] = true; });
    var rows = Object.keys(keys).sort().map(function (k) {
      var p = k.split('|');
      var fa = A.filter(function (x) { return x.anio + '|' + x.mes + '|' + x.unidadId === k; })[0], fb = B.filter(function (x) { return x.anio + '|' + x.mes + '|' + x.unidadId === k; })[0];
      var ca = fa ? fa.centavos : null, cb = fb ? fb.centavos : null;
      return { anio: Number(p[0]), mes: Number(p[1]), unidadId: p[2], a: Money.format(ca), b: Money.format(cb), dif: ca !== null && cb !== null ? Money.format(cb - ca, { signoExplicito: true }) : 'N/D', cambio: ca !== cb };
    });
    return { a: publicImport_(a), b: publicImport_(b), filas: rows, cambios: rows.filter(function (r) { return r.cambio; }).length };
  }, { auditar: false });
}

function api_conciliacion(token, q) {
  return apiRun_('api_conciliacion', token, 'VER_CONCILIACION', function (ctx) {
    q = q || {};
    var nf = Manifest.normalizeFilters({ modoA: 'CIERRE_OFICIAL', anio: q.anio, mes: q.mes, incluirAjuste: true, ajusteBiId: q.biId || '', ajusteTId: q.tId || '', unidades: q.unidades || [] }, Query.catalog(), Util.todayIso());
    if (!nf.ok) throw appError_('FILTROS', nf.errores.join(' '));
    var f = nf.f;
    var cont = Snapshot.compute(f, { cobertura: true, usuario: ctx.email, tipo: 'CONCILIACION' });
    var snap = Snapshot.create(cont, 'CONCILIACION', ctx.email);
    var d = { dash: cont.dash, manifiesto: cont.manifiesto };
    var imps = Query.imports().filter(function (i) { return i.estado === 'APROBADA' && i.commitOk && i.anio === f.anio && (i.mesesCubiertos || []).indexOf(f.mes) >= 0; })
      .map(function (i) { return { id: i.id, fuente: i.fuente, recepcion: i.fechaRecepcion, corte: i.fechaCorte, corteCertificado: i.corteCertificado, revision: i.revision, archivo: i.nombreArchivo, mesUltimo: i.mesUltimo }; });
    return { ajuste: d.dash.ajuste, info: d.dash.ajusteInfo, candidatos: imps, filtros: f, chart: d.dash.charts.diferencias || null, manifiesto: d.manifiesto, snapshotId: snap.id };
  }, { accion: 'CONCILIACION_GENERADA', entidad: 'AJUSTE', detalleFn: function (d) { return { filtros: d.filtros, versiones: d.manifiesto.versiones.map(function (v) { return v.importId; }) }; } });
}

/** Histórico interanual (vista opcional): totales anuales por unidad con origen explícito. */
function api_historicoInteranual(token) {
  return apiRun_('api_historicoInteranual', token, 'VER_DASHBOARD', function (ctx) {
    var cat = Query.catalog();
    var U = cat.unidadIds;
    var refs = Query.referencias();
    var years = {};
    Query.imports().forEach(function (i) { if (i.anio) years[i.anio] = true; });
    refs.forEach(function (r) { years[r.anio] = true; });
    var ys = Object.keys(years).map(Number).sort();
    var ctxQ = Query.context(ys, null);
    var out = ys.map(function (y) {
      var res = Selection.resolveYear(ctxQ, { modo: 'CIERRE_OFICIAL', anio: y });
      return {
        anio: y,
        unidades: U.map(function (u) {
          var meses = Periods.range(1, 12).filter(function (m) { return res.meses[m] && res.meses[m].unidades[u]; });
          if (meses.length === 12) return { unidadId: u, centavos: Money.sum(meses.map(function (m) { return res.meses[m].unidades[u].centavos; })), origen: 'Cierres Tesorería ene–dic' };
          var ref = refs.filter(function (r) { return r.anio === y && r.tipo === 'ANUAL' && r.unidadId === u && r.estado !== 'ANULADA'; })[0];
          if (ref) return { unidadId: u, centavos: ref.centavos, origen: 'Referencia: ' + ref.origen + (ref.estado === 'VALIDADA' ? ' (validada)' : ' (no contrastada)') };
          if (meses.length) return { unidadId: u, centavos: Money.sum(meses.map(function (m) { return res.meses[m].unidades[u].centavos; })), origen: 'Parcial: ' + Periods.describeMonths(meses), parcial: true };
          return { unidadId: u, centavos: null, origen: 'N/D' };
        })
      };
    });
    return { anios: out, unidades: U.map(function (u) { return { id: u, nombre: cat.unidad(u).nombre }; }) };
  }, { auditar: false });
}

function api_ping(token) {
  return apiRun_('api_ping', token, null, function () { return { ok: true, ts: Util.nowIso() }; }, { auditar: false });
}

function api_cerrarSesion(token) {
  return apiRun_('api_cerrarSesion', token, null, function (ctx) {
    Access.closeSession(ctx.sesionHash, 'CIERRE_EXPLICITO');
    return { cerrada: true };
  }, { accion: 'SESION_CERRADA', entidad: 'SESION' });
}
