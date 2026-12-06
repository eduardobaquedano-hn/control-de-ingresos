/**
 * Import — flujo completo de importación:
 * archivo → original + SHA-256 → detectar fuente/estructura/periodos →
 * convertir copia temporal (Drive API v3) → extraer → previsualizar →
 * validar/mapear → aprobar → escribir observaciones/agregados (por bloques,
 * con checkpoint) → COMMIT LÓGICO (un único cambio de estado bajo lock) →
 * actualizar versiones vigentes → invalidar caché (revisión) → auditoría.
 * Una falla intermedia nunca deja vigente la importación: las filas escritas
 * sin commit se ignoran en las consultas y el trabajo puede retomarse.
 */

// ============================ API (google.script.run) ============================

function api_importarSubida(token, req) {
  return apiRun_('api_importarSubida', token, 'IMPORTAR', function (ctx) {
    req = req || {};
    var nombre = String(req.nombre || '').slice(0, 200);
    var ext = (nombre.match(/\.([a-z0-9]+)$/i) || [, ''])[1].toLowerCase();
    if (['xlsx', 'xls', 'csv', 'pdf', 'docx'].indexOf(ext) < 0) throw appError_('ARCHIVO_INVALIDO', 'Formato no admitido. Use XLSX o CSV (PDF/DOCX solo como documento de referencia).');
    var b64 = String(req.base64 || '');
    var bytesEst = Math.floor(b64.length * 3 / 4);
    var maxMb = Config.getNum('MAX_SUBIDA_MB');
    if (bytesEst > maxMb * 1048576) throw appError_('ARCHIVO_GRANDE', 'El archivo supera ' + maxMb + ' MB. Súbalo a la carpeta "Entrada" de Drive e impórtelo desde Drive.');
    var bytes = Utilities.base64Decode(b64);
    var mime = ext === 'csv' ? 'text/csv' : ext === 'pdf' ? 'application/pdf' : ext === 'docx' ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : ext === 'xls' ? 'application/vnd.ms-excel' : DriveStore.MIME_XLSX;
    var blob = Utilities.newBlob(bytes, mime, nombre);
    return registerIncoming_(ctx, blob, nombre, bytes, { fechaRecepcion: req.fechaRecepcion, origen: 'NAVEGADOR' }, null);
  }, { accion: 'IMPORTACION_SUBIDA', entidad: 'IMPORTACION', entidadIdFn: function (d) { return d.importId; }, detalleFn: function (d) { return { duplicado: d.duplicado, archivo: d.nombreArchivo, hash: d.hash }; } });
}

function api_importarDesdeDrive(token, req) {
  return apiRun_('api_importarDesdeDrive', token, 'IMPORTAR', function (ctx) {
    var id = String((req && req.id) || '').trim();
    var m = /[-\w]{25,}/.exec(id);
    if (!m) throw appError_('ID_INVALIDO', 'Indique la URL o el ID de un archivo o carpeta de Drive.');
    id = m[0];
    // v0.1.3: una CARPETA ya no se procesa aquí (antes: solo archivos directos y máximo 60, con omisión
    // silenciosa). Se crea un lote de importación histórica: exploración recursiva, paginada y reanudable.
    var fo = null;
    try { fo = DriveApp.getFolderById(id); fo.getName(); } catch (e) { fo = null; }
    if (fo) {
      var lote = Lotes.crear(ctx, id);
      return { lote: true, loteId: lote.id, resultados: [], mensaje: 'Se creó el lote ' + lote.id + ' para la carpeta "' + lote.carpetaRaizNombre + '". Continúe en "Importar histórico": inventario, validación, confirmación y aprobación.' };
    }
    var f;
    try { f = DriveApp.getFileById(id); } catch (e2) { throw appError_('SIN_ACCESO', 'No se encontró el archivo o la cuenta propietaria no tiene acceso.'); }
    var out = [];
    if (!/\.(xlsx|xls|csv)$/i.test(f.getName()) && f.getMimeType() !== DriveStore.MIME_SHEET) throw appError_('ARCHIVO_INVALIDO', 'Formato no admitido. Use XLSX, CSV o una hoja de cálculo de Google.');
    if (!DriveStore.isAuthorized(f)) { out.push({ nombreArchivo: f.getName(), error: 'El archivo no está en una carpeta autorizada (Entrada u otra configurada).' }); return { lote: false, resultados: out }; }
    var blob = f.getMimeType() === DriveStore.MIME_SHEET ? DriveStore.exportXlsxBlob(f.getId(), f.getName() + '.xlsx') : f.getBlob();
    if (blob.getBytes().length > Config.getNum('LOTE_MAX_MB') * 1048576) { out.push({ nombreArchivo: f.getName(), error: 'Archivo mayor a ' + Config.getNum('LOTE_MAX_MB') + ' MB' }); return { lote: false, resultados: out }; }
    var nom = f.getMimeType() === DriveStore.MIME_SHEET ? f.getName() + '.xlsx' : f.getName();
    out.push(registerIncoming_(ctx, blob.setName(nom), nom, blob.getBytes(), { fechaRecepcion: req.fechaRecepcion, requestId: req.requestId, origen: 'DRIVE', driveIdOrigen: f.getId() }, false));
    return { lote: false, resultados: out };

  }, { accion: 'IMPORTACION_DRIVE', entidad: 'IMPORTACION', detalleFn: function (d) { return { lote: d.lote, loteId: d.loteId || '', n: d.resultados.length }; } });
}

/** Registra un archivo entrante (idempotente por hash) y encola su procesamiento. */
function registerIncoming_(ctx, blob, nombre, bytes, req, enLote) {
  var hash = Util.sha256Bytes(bytes);
  var dupMsg = function (dup) { return { duplicado: true, importId: dup.id, estado: dup.estado, nombreArchivo: dup.nombreArchivo, hash: hash, mensaje: 'Este archivo ya fue importado (' + dup.id + ', estado ' + dup.estado + '). No se duplican ingresos.' }; };
  // 1) comprobación rápida bajo lock; 2) copia del original FUERA del lock; 3) registro bajo lock re-verificando.
  var pre = Util.withLock(function () { return ImportModel.findDuplicate(Repo.table('IMPORTACIONES').all(), hash); });
  if (pre) return dupMsg(pre);
  var file = DriveStore.saveIncoming(blob, hash);
  var res = Util.withLock(function () {
    var t = Repo.table('IMPORTACIONES');
    var dup = ImportModel.findDuplicate(t.all(), hash);
    if (dup) { file.setDescription(DriveStore.TAG_TEMP + ' copia duplicada de ' + dup.id); file.moveTo(DriveStore.folder('Temporales')); return dupMsg(dup); }
    var id = Util.shortId('IMP');
    var esDoc = /\.(pdf|docx)$/i.test(nombre);
    var rec = Util.todayIso();
    if (req && req.fechaRecepcion && Periods.isIsoDate(req.fechaRecepcion)) rec = req.fechaRecepcion;
    // Carga histórica: la recepción real es desconocida y NO se inventa (la incorporación queda en creadoEn).
    else if (req && req.sinFechaRecepcion) rec = '';
    t.append([{ id: id, hash: hash, fuente: esDoc ? 'DOCUMENTO' : '', anio: null, nombreArchivo: nombre, archivoOriginalId: file.getId(), copiaConvertidaId: '', previewFileId: '',
      fechaRecepcion: rec, fechaEmision: '', fechaCorte: '', corteCertificado: false, mesesCubiertos: [], mesUltimo: null, parser: '', revision: 0,
      estado: esDoc ? 'REFERENCIA' : 'RECIBIDA', commitOk: false, creadoPor: ctx.email, creadoEn: Util.nowIso(), aprobadoPor: '', aprobadoEn: '', errores: 0, advertencias: 0,
      excepciones: [], hojaPrincipal: '', modo: '', notas: esDoc ? 'Documento de referencia: no se extraen cifras automáticamente.' : '', filasObs: 0, filasAgg: 0, opciones: {}, actualizadoEn: Util.nowIso(), bytes: bytes.length, mimeType: blob.getContentType(),
      origen: (req && req.origen) || 'NAVEGADOR', loteId: (req && req.loteId) || '', rutaOrigen: (req && req.rutaOrigen) || '', driveIdOrigen: (req && req.driveIdOrigen) || '' }]);
    return { duplicado: false, importId: id, nombreArchivo: nombre, hash: hash, esDocumento: esDoc };
  });
  if (res.duplicado || res.esDocumento) return res;
  var q = Jobs.enqueue('IMPORTAR_ARCHIVO', { importId: res.importId }, 'IMP:' + hash + ':' + res.importId, ctx.email);
  res.trabajo = Jobs.publicView(enLote ? q.job : Jobs.runInline(q.job.id, 240000));
  return res;
}

function api_obtenerPreview(token, importId) {
  return apiRun_('api_obtenerPreview', token, 'IMPORTAR', function (ctx) {
    var imp = Repo.table('IMPORTACIONES').find('id', String(importId));
    if (!imp) throw appError_('NO_EXISTE', 'Importación inexistente.');
    if (!imp.previewFileId) return { importacion: publicImport_(imp), lista: false };
    var pr = DriveStore.readJson(imp.previewFileId);
    return buildPreview_(imp, pr);
  }, { auditar: false });
}

function buildPreview_(imp, pr) {
  var cat = Query.catalog();
  var tabla = {};
  pr.agregados.forEach(function (a) { (tabla[a.unidadId] = tabla[a.unidadId] || {})[a.mes] = { c: a.centavos, f: Money.format(a.centavos), comp: a.componentes }; });
  var meses = pr.mesesCubiertos;
  var totales = meses.map(function (m) { return Money.sum(pr.agregados.filter(function (a) { return a.mes === m; }).map(function (a) { return a.centavos; })); });
  var ult = meses[meses.length - 1];
  var comps = [];
  pr.agregados.filter(function (a) { return a.mes === ult; }).forEach(function (a) {
    Object.keys(a.componentes).forEach(function (k) { comps.push({ unidadId: a.unidadId, componenteId: k, nombre: (cat.componente(k) || { nombre: k }).nombre, centavos: a.componentes[k], fmt: Money.format(a.componentes[k]) }); });
  });
  var cambios = [];
  if (pr.fuente && pr.anio) {
    var ctx = Query.context([pr.anio], null);
    var cur = Selection.resolveSource(ctx, pr.fuente, pr.anio);
    cambios = ImportModel.changesVsCurrent(pr.agregados.map(function (a) { return { mes: a.mes, unidadId: a.unidadId, centavos: a.centavos }; }), cur)
      .map(function (c) { c.antesFmt = Money.format(c.antes); c.despuesFmt = Money.format(c.despues); c.diferenciaFmt = c.diferencia === undefined ? '' : Money.format(c.diferencia, { signoExplicito: true }); return c; });
  }
  var sinMapear = pr.observaciones.filter(function (o) { return (o.tipo === 'DETALLE' || o.tipo === 'UNIDAD_DECLARADA') && !o.unidadId; }).length;
  return {
    importacion: publicImport_(imp), lista: true, fuente: pr.fuente, deteccion: pr.deteccion || null, anio: pr.anio, modo: pr.modo || '',
    mesesCubiertos: meses, mesesNoCubiertos: pr.mesesNoCubiertos, corte: pr.corte, hojaPrincipal: pr.hojaPrincipal, hojasAuxiliares: pr.hojasAuxiliares,
    unidades: cat.unidades.map(function (u) { return { id: u.id, nombre: u.nombre }; }), tabla: tabla,
    totales: meses.map(function (m, i) { return { mes: m, c: totales[i], f: Money.format(totales[i]) }; }),
    componentesUltimoMes: comps, validaciones: pr.validaciones, pendientesMapeo: pr.pendientesMapeo, estadisticas: pr.estadisticas,
    cambiosVsVigente: cambios, cifrasSinMapear: sinMapear, bloqueante: pr.bloqueante, notas: pr.notas, secciones: pr.secciones
  };
}

function publicImport_(i) {
  return { id: i.id, fuente: i.fuente, anio: i.anio, nombreArchivo: i.nombreArchivo, hash: i.hash, estado: i.estado, commitOk: i.commitOk, fechaRecepcion: i.fechaRecepcion, fechaEmision: i.fechaEmision,
    fechaCorte: i.fechaCorte, corteCertificado: i.corteCertificado, mesesCubiertos: i.mesesCubiertos, mesUltimo: i.mesUltimo, revision: i.revision, creadoPor: i.creadoPor, creadoEn: i.creadoEn,
    aprobadoPor: i.aprobadoPor, aprobadoEn: i.aprobadoEn, errores: i.errores, advertencias: i.advertencias, parser: i.parser, modo: i.modo, notas: i.notas, opciones: i.opciones || {}, excepciones: i.excepciones || [], bytes: i.bytes,
    origen: i.origen || '', loteId: i.loteId || '', rutaOrigen: i.rutaOrigen || '' };
}

/** Confirma/corrige metadatos: fechas, corte, año, cobertura o fuente (estas tres re-procesan). */
function api_actualizarMetadatos(token, importId, meta) {
  return apiRun_('api_actualizarMetadatos', token, 'IMPORTAR', function (ctx) {
    var r = actualizarMetadatosImp_(String(importId), meta || {});
    if (r.reparse) {
      var q = Jobs.enqueue('IMPORTAR_ARCHIVO', { importId: r.imp.id }, 'REPARSE:' + r.imp.id + ':' + Util.nowIso(), ctx.email);
      return { reprocesado: true, trabajo: Jobs.publicView(Jobs.runInline(q.job.id, 240000)) };
    }
    return { reprocesado: false, importacion: publicImport_(r.imp) };
  }, { accion: 'IMPORTACION_METADATOS', entidad: 'IMPORTACION', entidadIdFn: function () { return importId; }, detalleFn: function () { return Util.sanitize(meta); } });
}

/** Núcleo compartido (pantalla de carga y lotes históricos): valida y aplica metadatos antes de aprobar. */
function actualizarMetadatosImp_(importId, meta) {
    var reparse = false, out;
    Util.withLock(function () {
      var t = Repo.table('IMPORTACIONES'), imp = t.find('id', importId);
      if (!imp) throw appError_('NO_EXISTE', 'Importación inexistente.');
      if (['PREVISUALIZADA', 'RECIBIDA', 'ERROR'].indexOf(imp.estado) < 0) throw appError_('ESTADO', 'Solo se editan metadatos antes de aprobar (estado actual ' + imp.estado + ').');
      ['fechaRecepcion', 'fechaEmision', 'fechaCorte'].forEach(function (k) {
        if (meta[k] === undefined) return;
        if (meta[k] !== '' && !Periods.isIsoDate(meta[k])) throw appError_('FECHA', 'Fecha inválida en ' + k + '.');
        if (k === 'fechaRecepcion' && meta[k] > Util.todayIso()) throw appError_('FECHA', 'La fecha de recepción no puede ser futura.');
        imp[k] = meta[k];
      });
      if (meta.corteCertificado !== undefined) imp.corteCertificado = !!meta.corteCertificado && !!imp.fechaCorte;
      if (meta.notas !== undefined) imp.notas = String(meta.notas).slice(0, 1000);
      var op = imp.opciones || {};
      if (meta.anio !== undefined) { var a = parseInt(meta.anio, 10); if (a && (a < 2000 || a > 2100)) throw appError_('ANIO', 'Año inválido'); if (op.anio !== (a || null)) { op.anio = a || null; reparse = true; } }
      if (meta.mesesCubiertos !== undefined) { var ms = (meta.mesesCubiertos || []).map(Number).filter(function (x) { return x >= 1 && x <= 12; }); if (JSON.stringify(op.mesesCubiertos || []) !== JSON.stringify(ms)) { op.mesesCubiertos = ms; reparse = true; } }
      if (meta.fuenteForzada !== undefined && ['', 'TESORERIA', 'POWERBI'].indexOf(meta.fuenteForzada) >= 0 && (op.fuenteForzada || '') !== meta.fuenteForzada) { op.fuenteForzada = meta.fuenteForzada; reparse = true; }
      if (meta.reprocesar === true) reparse = true;
      imp.opciones = op; imp.actualizadoEn = Util.nowIso();
      if (reparse) imp.estado = 'RECIBIDA';
      t.update(imp);
      out = imp;
    });
    return { reparse: reparse, imp: out };
}

function api_aprobarImportacion(token, importId, req) {
  return apiRun_('api_aprobarImportacion', token, 'APROBAR_IMPORTACION', function (ctx) {
    req = req || {};
    var imp = Repo.table('IMPORTACIONES').find('id', String(importId));
    if (!imp) throw appError_('NO_EXISTE', 'Importación inexistente.');
    if (imp.estado === 'APROBADA') return { yaAprobada: true, importacion: publicImport_(imp) };
    if (imp.estado !== 'PREVISUALIZADA' && imp.estado !== 'APROBANDO') throw appError_('ESTADO', 'La importación no está lista para aprobar (estado ' + imp.estado + ').');
    if (!imp.fechaRecepcion && imp.origen !== 'LOTE_HISTORICO') throw appError_('METADATOS', 'Indique la fecha de recepción.'); // histórico: recepción desconocida permitida (no se inventa)
    if (imp.fuente === 'POWERBI' && !imp.fechaCorte && !req.aceptarCorteNoCertificado) throw appError_('CORTE_BI', 'Confirme la fecha de corte del avance BI o marque explícitamente "corte no certificado".');
    var pr = DriveStore.readJson(imp.previewFileId);
    if (pr.pendientesMapeo && pr.pendientesMapeo.length) throw appError_('MAPEO_PENDIENTE', 'Hay ' + pr.pendientesMapeo.length + ' sección(es)/unidad(es) sin mapear. Mapee los alias y reprocese antes de aprobar.');
    var exc = Array.isArray(req.excepciones) ? req.excepciones : [];
    var errores = pr.validaciones.filter(function (v) { return v.nivel === 'ERROR'; });
    var noCubiertos = errores.filter(function (v) {
      if (!v.anulable) return true;
      var ev = v.evidencia ? (v.evidencia.celda || v.evidencia.fila || '') : '';
      return !exc.some(function (x) { return x.codigo === v.codigo && String(x.celda || '') === String(ev) && String(x.justificacion || '').trim().length >= 10; });
    });
    if (noCubiertos.length) throw appError_('VALIDACION', 'Errores bloqueantes sin resolver: ' + noCubiertos.slice(0, 5).map(function (v) { return v.mensaje; }).join(' | '));
    var q = Jobs.enqueue('APROBAR_IMPORTACION', { importId: imp.id, excepciones: exc, usuario: ctx.email, aceptarCorteNoCertificado: !!req.aceptarCorteNoCertificado }, 'APR:' + imp.id, ctx.email);
    var j = Jobs.runInline(q.job.id, 270000);
    return { trabajo: Jobs.publicView(j), existente: q.existente };
  }, { accion: 'IMPORTACION_APROBACION_SOLICITADA', entidad: 'IMPORTACION', entidadIdFn: function () { return importId; } });
}

function api_descartarImportacion(token, importId, motivo) {
  return apiRun_('api_descartarImportacion', token, 'IMPORTAR', function (ctx) {
    return Util.withLock(function () {
      var t = Repo.table('IMPORTACIONES'), imp = t.find('id', String(importId));
      if (!imp) throw appError_('NO_EXISTE', 'Importación inexistente.');
      if (imp.estado === 'APROBADA' || imp.estado === 'APROBANDO') throw appError_('ESTADO', 'Una importación aprobada no se descarta; el Administrador puede revocarla (se conserva el histórico).');
      imp.estado = 'DESCARTADA'; imp.notas = ('Descartada por ' + ctx.email + ': ' + String(motivo || '')).slice(0, 1000); imp.actualizadoEn = Util.nowIso();
      t.update(imp);
      DriveStore.trashTemp(imp.copiaConvertidaId);
      return publicImport_(imp);
    });
  }, { accion: 'IMPORTACION_DESCARTADA', entidad: 'IMPORTACION', entidadIdFn: function () { return importId; }, detalleFn: function () { return { motivo: motivo }; } });
}

function api_revocarImportacion(token, importId, motivo) {
  return apiRun_('api_revocarImportacion', token, 'SELECCIONAR_VERSION', function (ctx) {
    if (String(motivo || '').trim().length < 10) throw appError_('MOTIVO', 'Indique un motivo (mínimo 10 caracteres).');
    return Util.withLock(function () {
      var t = Repo.table('IMPORTACIONES'), imp = t.find('id', String(importId));
      if (!imp || imp.estado !== 'APROBADA') throw appError_('ESTADO', 'Solo se revocan importaciones aprobadas.');
      var ts = Util.nowIso();
      imp.estado = 'REVOCADA'; imp.notas = ('Revocada por ' + ctx.email + ' el ' + ts + ': ' + motivo).slice(0, 1000); imp.actualizadoEn = ts;
      t.update(imp);
      Repo.table('EVENTOS_ESTADO').append([{ ts: ts, entidad: 'IMPORTACION', entidadId: imp.id, estado: 'REVOCADA', usuario: ctx.email, motivo: String(motivo).slice(0, 300), origen: 'REVOCACION' }]);
      refreshVigentes_(imp.fuente, imp.anio, ctx.email);
      Config.bumpRevision();
      return publicImport_(imp);
    });
  }, { accion: 'IMPORTACION_REVOCADA', entidad: 'IMPORTACION', entidadIdFn: function () { return importId; }, detalleFn: function () { return { motivo: motivo }; } });
}

function api_estadoTrabajo(token, jobId) {
  return apiRun_('api_estadoTrabajo', token, 'VER_DASHBOARD', function (ctx) {
    var j = Jobs.get(String(jobId));
    if (!j) throw appError_('NO_EXISTE', 'Trabajo inexistente.');
    if (j.responsable !== ctx.email && !ctx.permisos.ADMINISTRAR) throw appError_('DENEGADO', 'El trabajo pertenece a otro usuario.');
    // Si quedó pendiente y no hay ejecución activa, avanzar un tramo (no bloquea la interfaz más de ~60 s)
    if (j.estado === 'PENDIENTE' && j.proximoIntento <= Util.nowIso()) j = Jobs.runInline(j.id, 60000);
    return Jobs.publicView(j);
  }, { auditar: false });
}

// ============================ Trabajos ============================

/** IMPORTAR_ARCHIVO: convertir → leer → parsear → guardar previsualización. */
function jobImportarArchivo_(job, ctl) {
  var t = Repo.table('IMPORTACIONES');
  var imp = t.find('id', job.payload.importId);
  if (!imp) throw appError_('NO_EXISTE', 'Importación inexistente');
  if (imp.estado === 'DESCARTADA') return { done: true, resultado: { descartada: true } };
  if (!imp.copiaConvertidaId) {
    ctl.checkpoint(10, 'CONVIRTIENDO', { paso: 'CONVERTIR' });
    imp.copiaConvertidaId = DriveStore.convertToSheet(imp.archivoOriginalId, imp.nombreArchivo);
    imp.actualizadoEn = Util.nowIso();
    t.update(imp);
  }
  ctl.checkpoint(40, 'LEYENDO', { paso: 'LEER' });
  var t0 = Date.now();
  var libro = DriveStore.readLibro(imp.copiaConvertidaId, imp.nombreArchivo);
  var tLeer = Date.now() - t0;
  ctl.checkpoint(60, 'PARSEANDO', { paso: 'PARSEAR' });
  var op = imp.opciones || {};
  var pr = ParserDetect.parse(libro, { catalogo: Query.catalog(), anio: op.anio || null, mesesCubiertos: op.mesesCubiertos && op.mesesCubiertos.length ? op.mesesCubiertos : null, fuenteForzada: op.fuenteForzada || null });
  var tParse = Date.now() - t0 - tLeer;
  ctl.checkpoint(80, 'GUARDANDO_PREVISUALIZACION', { paso: 'PREVIEW' });
  var prevId = DriveStore.saveJson('Previsualizaciones', [String(pr.anio || 'sin_anio')], imp.id + '_r' + Util.nowIso().replace(/[^0-9]/g, '') + '.json', pr);
  Util.withLock(function () {
    t.invalidate();
    var cur = t.find('id', imp.id);
    cur.previewFileId = prevId;
    cur.fuente = pr.fuente || '';
    cur.anio = pr.anio || null;
    cur.mesesCubiertos = pr.mesesCubiertos || [];
    cur.mesUltimo = pr.mesesCubiertos && pr.mesesCubiertos.length ? pr.mesesCubiertos[pr.mesesCubiertos.length - 1] : null;
    cur.parser = pr.parser || '';
    cur.errores = pr.resumenValidacion.errores; cur.advertencias = pr.resumenValidacion.advertencias;
    cur.hojaPrincipal = pr.hojaPrincipal || ''; cur.modo = pr.modo || '';
    cur.filasObs = pr.observaciones.length; cur.filasAgg = pr.agregados.length;
    if (!cur.revision && pr.fuente && pr.anio) cur.revision = ImportModel.nextRevision(t.all().filter(function (x) { return x.id !== cur.id; }), pr.fuente, pr.anio);
    if (!cur.fechaCorte && pr.fuente === 'TESORERIA' && pr.corte) cur.fechaCorte = pr.corte.fechaCorteSugerida; // cierre mensual: fin de mes del último mes cubierto (editable)
    if (!cur.fechaEmision) { var s = Periods.suggestDateFromName(cur.nombreArchivo); if (s && pr.fuente === 'TESORERIA') cur.notas = (cur.notas ? cur.notas + ' ' : '') + 'Sugerencia por nombre: emisión ' + Periods.fmtFecha(s.fecha) + ' (no certificada).'; }
    cur.estado = 'PREVISUALIZADA'; cur.actualizadoEn = Util.nowIso();
    t.update(cur);
  });
  if (pr.fuente && pr.anio) { try { DriveStore.fileOriginal(imp.archivoOriginalId, pr.fuente, pr.anio); } catch (e) { console.warn('No se pudo archivar original: ' + e.message); } }
  Metrics.record('importar.leer', tLeer, true, job.responsable, ''); Metrics.record('importar.parsear', tParse, true, job.responsable, ''); Metrics.flush();
  Audit.log({ accion: 'IMPORTACION_PREVISUALIZADA', entidad: 'IMPORTACION', entidadId: imp.id, email: job.responsable, detalle: { fuente: pr.fuente, anio: pr.anio, meses: pr.mesesCubiertos, errores: pr.resumenValidacion.errores, advertencias: pr.resumenValidacion.advertencias, msLeer: tLeer, msParsear: tParse } });
  return { done: true, resultado: { importId: imp.id, fuente: pr.fuente, anio: pr.anio, bloqueante: pr.bloqueante } };
}

/** APROBAR_IMPORTACION: escritura por bloques retomable + commit lógico. */
function jobAprobarImportacion_(job, ctl) {
  var t = Repo.table('IMPORTACIONES');
  var imp = t.find('id', job.payload.importId);
  if (!imp) throw appError_('NO_EXISTE', 'Importación inexistente');
  if (imp.estado === 'APROBADA' && imp.commitOk) return { done: true, resultado: { importId: imp.id, yaAprobada: true } };
  var cp = job.checkpoint || {};
  if (!cp.commitIniciado) {
    Util.withLock(function () {
      t.invalidate(); var cur = t.find('id', imp.id);
      if (cur.estado !== 'PREVISUALIZADA' && cur.estado !== 'APROBANDO') throw appError_('ESTADO', 'Estado no aprobable: ' + cur.estado);
      cur.estado = 'APROBANDO'; cur.actualizadoEn = Util.nowIso(); t.update(cur); imp = cur;
    });
  }
  var pr = DriveStore.readJson(imp.previewFileId);
  var recs = ImportModel.records(pr, { id: imp.id, hash: imp.hash, nombreArchivo: imp.nombreArchivo, fechaRecepcion: imp.fechaRecepcion, usuario: imp.creadoPor, revision: imp.revision, creadoEn: imp.creadoEn });
  var lote = Config.getNum('LOTE_ESCRITURA');

  // 1) Observaciones (retomable: cuenta lo ya escrito para esta importación)
  var tObs = Repo.observaciones(pr.anio, true);
  var done = tObs.countWhere('importId', imp.id);
  while (done < recs.observaciones.length) {
    if (ctl.timeLeft() < 30000) { ctl.checkpoint(Math.round(10 + 60 * done / recs.observaciones.length), 'ESCRIBIENDO_OBSERVACIONES', { escritas: done }); return { done: false }; }
    var part = recs.observaciones.slice(done, done + lote);
    tObs.append(part);
    done += part.length;
    ctl.checkpoint(Math.round(10 + 60 * done / recs.observaciones.length), 'ESCRIBIENDO_OBSERVACIONES', { escritas: done });
  }
  // 2) Agregados
  var tAgg = Repo.agregados(pr.anio, true);
  var doneA = tAgg.countWhere('importId', imp.id);
  if (doneA < recs.agregados.length) tAgg.append(recs.agregados.slice(doneA));
  ctl.checkpoint(85, 'VERIFICANDO', { escritas: done, agregados: recs.agregados.length });
  if (tObs.countWhere('importId', imp.id) !== recs.observaciones.length) throw appError_('VERIFICACION', 'El número de observaciones escritas no coincide; se reintentará.', { transitorio: true });
  if (tAgg.countWhere('importId', imp.id) !== recs.agregados.length) throw appError_('VERIFICACION', 'El número de agregados escritos no coincide; se reintentará.', { transitorio: true });

  // 3) COMMIT LÓGICO (bajo lock): estado + versiones vigentes + revisión de datos
  var p = job.payload;
  ctl.checkpoint(90, 'COMMIT', { escritas: done, agregados: recs.agregados.length, commitIniciado: true });
  Util.withLock(function () {
    t.invalidate(); var cur = t.find('id', imp.id);
    if (cur.estado === 'APROBADA' && cur.commitOk) return;
    cur.estado = 'APROBADA'; cur.commitOk = true; cur.aprobadoPor = p.usuario; cur.aprobadoEn = Util.nowIso();
    cur.excepciones = p.excepciones || []; cur.actualizadoEn = cur.aprobadoEn;
    if (cur.fuente === 'POWERBI' && !cur.fechaCorte) cur.notas = (cur.notas ? cur.notas + ' ' : '') + 'Corte no certificado aceptado por ' + p.usuario + '.';
    t.update(cur);
    Repo.table('EVENTOS_ESTADO').append([{ ts: cur.aprobadoEn, entidad: 'IMPORTACION', entidadId: cur.id, estado: 'APROBADA', usuario: p.usuario, motivo: '', origen: 'APROBACION' }]);
    Query.reset();
    refreshVigentes_(cur.fuente, cur.anio, p.usuario);
    Config.bumpRevision();
  }, 60000);
  Audit.log({ accion: 'IMPORTACION_APROBADA', entidad: 'IMPORTACION', entidadId: imp.id, email: p.usuario, detalle: { fuente: imp.fuente, anio: imp.anio, meses: imp.mesesCubiertos, observaciones: done, agregados: recs.agregados.length, excepciones: p.excepciones } });

  // 4) Post-commit (idempotente)
  DriveStore.trashTemp(imp.copiaConvertidaId);
  if (imp.fuente === 'TESORERIA' && imp.origen !== 'LOTE_HISTORICO') { // la carga histórica no genera borradores municipales
    try {
      Jobs.enqueue('GENERAR_REPORTE', { tipo: 'MUNICIPAL', formato: 'PDF', borrador: true, filtros: { modoA: 'CIERRE_OFICIAL', modoB: 'CIERRE_OFICIAL', anio: imp.anio, mes: imp.mesUltimo, incluirAjuste: true }, usuario: p.usuario, origen: 'BORRADOR_AUTOMATICO_' + imp.id }, 'BORRADOR:' + imp.id, p.usuario);
    } catch (e) { console.warn('No se pudo encolar borrador: ' + e.message); }
  }
  return { done: true, resultado: { importId: imp.id, observaciones: done, agregados: recs.agregados.length } };
}

/** Recalcula y materializa VERSIONES_VIGENTES para fuente/año (llamar dentro de lock). */
function refreshVigentes_(fuente, anio, usuario) {
  Query.reset();
  var tv = Repo.table('VERSIONES_VIGENTES');
  var ctx = { imports: Repo.table('IMPORTACIONES').all().map(function (r) { return { id: r.id, fuente: r.fuente, anio: r.anio, estado: r.estado, commitOk: r.commitOk, fechaRecepcion: r.fechaRecepcion, revision: r.revision, aprobadoEn: r.aprobadoEn, mesUltimo: r.mesUltimo, fechaCorte: r.fechaCorte }; }) };
  var ag = Repo.agregados(anio, false);
  ctx.aggs = ag ? ag.all() : [];
  ctx.selecciones = tv.all();
  var now = Util.nowIso();
  var d = Selection.diffVigentes(ctx, fuente, anio, ctx.selecciones, now, usuario);
  // Cerrar vigentes cuya importación ya no es elegible (revocada)
  var eleg = {}; ctx.imports.forEach(function (i) { if (Selection.eligible(i, null)) eleg[i.id] = true; });
  var toClose = tv.where(function (v) { return !v.vigenteHasta && v.fuente === fuente && v.anio === anio && (d.cerrar.indexOf(v.id) >= 0 || !eleg[v.importId]); });
  toClose.forEach(function (v) { v.vigenteHasta = now; });
  tv.updateMany(toClose);
  tv.append(d.abrir.map(function (r) { r.id = Util.shortId('VV'); return r; }));
  return { cerradas: toClose.length, abiertas: d.abrir.length };
}
