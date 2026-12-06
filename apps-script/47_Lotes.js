/**
 * Lotes — IMPORTACIÓN HISTÓRICA POR LOTES DESDE DRIVE (v0.1.3). Solo Administrador.
 *
 * Flujo (cada paso es explícito; descubrir un archivo NO significa aprobarlo):
 *   1. INVENTARIO  (trabajo LOTE_INVENTARIO): exploración RECURSIVA y PAGINADA (Drive API v3
 *      files.list + pageToken) desde una carpeta autorizada. Reanudable por presupuesto (la cola
 *      conserva cola de carpetas y pageToken en el checkpoint). Nada se omite en silencio: formatos no
 *      admitidos, accesos directos (no se siguen) y profundidad excedida quedan registrados como
 *      OMITIDO con su motivo; un lote mayor que LOTE_MAX_ARCHIVOS se detiene con error explícito.
 *   2. VALIDACIÓN  (trabajo LOTE_VALIDAR): por archivo — detecta cambios desde el inventario, calcula
 *      SHA-256, omite duplicados idénticos, copia el original (política actual) y ENCOLA el trabajo
 *      existente IMPORTAR_ARCHIVO (parsers y validadores actuales). Fallos aislados por archivo.
 *   3. EVALUACIÓN  (sincronización): compara lo que proponen carpeta y nombre con el CONTENIDO;
 *      toda discrepancia exige revisión. Estados: VALIDADO · POR_CONFIRMAR · REVISION.
 *   4. CONFIRMACIÓN/CORRECCIÓN de metadatos con evidencia (individual o en bloque).
 *   5. APROBACIÓN (trabajo LOTE_APROBAR): encola el trabajo existente APROBAR_IMPORTACION para cada
 *      archivo elegible, con confirmación explícita; verifica antes que el archivo no cambió.
 * Los archivos de entrada nunca se mueven, renombran ni eliminan.
 */
var Lotes = (function () {
  'use strict';
  var MIME_FOLDER = 'application/vnd.google-apps.folder', MIME_SHORTCUT = 'application/vnd.google-apps.shortcut';
  var EXT_OK = /\.(xlsx|xls|csv)$/i;
  var EST = { INVENTARIADO: 'INVENTARIADO', OMITIDO: 'OMITIDO', DUPLICADO: 'DUPLICADO', PROCESANDO: 'PROCESANDO', VALIDADO: 'VALIDADO', POR_CONFIRMAR: 'POR_CONFIRMAR',
    REVISION: 'REVISION', ERROR: 'ERROR', MODIFICADO: 'MODIFICADO', NO_ENCONTRADO: 'NO_ENCONTRADO', APROBANDO: 'APROBANDO', APROBADO: 'APROBADO', DESCARTADO: 'DESCARTADO', REVOCADO: 'REVOCADO', CANCELADO: 'CANCELADO' };
  var TERMINALES = ['OMITIDO', 'DUPLICADO', 'APROBADO', 'DESCARTADO', 'REVOCADO'];
  var EVALUADOS = ['VALIDADO', 'POR_CONFIRMAR', 'REVISION'];
  var MESES_CARPETA = ['01_Enero', '02_Febrero', '03_Marzo', '04_Abril', '05_Mayo', '06_Junio', '07_Julio', '08_Agosto', '09_Septiembre', '10_Octubre', '11_Noviembre', '12_Diciembre'];

  function tL() { return Repo.table('LOTES_IMPORTACION'); }
  function tA() { return Repo.table('ARCHIVOS_LOTE'); }
  function get(loteId) { tL().invalidate(); var l = tL().find('id', String(loteId)); if (!l) throw appError_('NO_EXISTE', 'Lote inexistente: ' + loteId); return l; }
  function filas(loteId) { tA().invalidate(); return tA().where(function (a) { return a.loteId === loteId; }); }

  /** Lectura fresca + modificación bajo bloqueo de un lote (no pisa cambios concurrentes). */
  function mutarLote_(loteId, fn) {
    return Util.withLock(function () {
      var t = tL(); t.invalidate();
      var l = t.find('id', loteId);
      if (!l) throw appError_('NO_EXISTE', 'Lote inexistente: ' + loteId);
      if (fn(l) === false) return l;
      l.actualizadoEn = Util.nowIso(); t.update(l); return l;
    });
  }
  /** Lectura fresca + modificación bajo bloqueo de filas de archivos (fn devuelve true si cambió). */
  function mutarFilas_(loteId, ids, fn) {
    return Util.withLock(function () {
      var t = tA(); t.invalidate();
      var set = ids ? {} : null; if (ids) ids.forEach(function (i) { set[i] = true; });
      var cambiadas = [];
      t.where(function (a) { return a.loteId === loteId && (!set || set[a.id]); }).forEach(function (a) {
        if (fn(a)) { a.actualizadoEn = Util.nowIso(); cambiadas.push(a); }
      });
      t.updateMany(cambiadas);
      return cambiadas;
    });
  }

  // ------------------------------------------------------------------ propuestas desde ruta y nombre
  /** La carpeta y el nombre SOLO proponen; el contenido decide (ver evaluar_). */
  function proponer(ruta, nombre) {
    var p = { fuente: null, anio: null, mes: null, fechaNombre: null, origen: {} };
    String(ruta || '').split('/').forEach(function (s) {
      if (/^(19|20)\d{2}$/.test(s)) { p.anio = Number(s); p.origen.anio = 'CARPETA'; }
      var k = TextNorm.key(s).replace(/\s+/g, '');
      if (k === 'TESORERIA') { p.fuente = 'TESORERIA'; p.origen.fuente = 'CARPETA'; }
      else if (k === 'POWERBI' || k === 'BI') { p.fuente = 'POWERBI'; p.origen.fuente = 'CARPETA'; }
      var mm = /^(\d{2})_/.exec(s);
      if (mm && Number(mm[1]) >= 1 && Number(mm[1]) <= 12) { p.mes = Number(mm[1]); p.origen.mes = 'CARPETA'; }
    });
    var sug = Periods.suggestDateFromName(nombre || '');
    if (sug) { p.fechaNombre = sug.fecha; p.origen.fechaNombre = 'NOMBRE (no certificada)'; }
    return p;
  }

  // ------------------------------------------------------------------ crear / estructura
  function idCarpeta_(txt) { var m = /[-\w]{20,}/.exec(String(txt || '')); if (!m) throw appError_('ID_INVALIDO', 'Indique la URL o el ID de una carpeta de Drive.'); return m[0]; }

  function crear(ctx, carpeta) {
    var id = idCarpeta_(carpeta), fo;
    try { fo = DriveApp.getFolderById(id); fo.getName(); } catch (e) { throw appError_('SIN_ACCESO', 'No se encontró la carpeta o la cuenta propietaria no tiene acceso.'); }
    if (!DriveStore.isAuthorizedFolder(fo)) throw appError_('NO_AUTORIZADA', 'La carpeta no está dentro de una carpeta autorizada (Entrada u otra en CARPETAS_AUTORIZADAS). No se importan ubicaciones ajenas.');
    var lote = { id: Util.shortId('LOTE'), carpetaRaizId: id, carpetaRaizNombre: fo.getName(), administrador: ctx.email, estado: 'ACTIVO', fase: 'INVENTARIANDO', creadoEn: Util.nowIso(), actualizadoEn: Util.nowIso(),
      inventariadoEn: '', finalizadoEn: '', progreso: 0, contadores: {}, trabajoId: '', opciones: {}, nota: '' };
    Util.withLock(function () { tL().append([lote]); });
    var q = Jobs.enqueue('LOTE_INVENTARIO', { loteId: lote.id, corrida: Util.nowIso() }, 'LINV:' + lote.id + ':' + Util.uuid(), ctx.email);
    mutarLote_(lote.id, function (l) { l.trabajoId = q.job.id; });
    return get(lote.id);
  }

  /** Crea (idempotente) Entrada/Historico/<año>/{Tesoreria,PowerBI}/<MM_Mes>. Nunca toca archivos existentes. */
  function crearEstructura(anios) {
    var ys = (anios || []).map(Number).filter(function (y) { return y >= 2000 && y <= 2100; });
    ys = ys.filter(function (y, i) { return ys.indexOf(y) === i; }).sort();
    if (!ys.length || ys.length > 15) throw appError_('ANIOS', 'Indique entre 1 y 15 años válidos (2000–2100).');
    var raiz = DriveStore.ensureChild(DriveStore.folder('Entrada'), 'Historico'), creadas = 0, existentes = 0;
    var asegurar = function (padre, nombre) { var it = padre.getFoldersByName(nombre); if (it.hasNext()) { existentes++; return it.next(); } creadas++; return padre.createFolder(nombre); };
    ys.forEach(function (y) {
      var fy = asegurar(raiz, String(y));
      ['Tesoreria', 'PowerBI'].forEach(function (src) { var fs = asegurar(fy, src); MESES_CARPETA.forEach(function (m) { asegurar(fs, m); }); });
    });
    return { carpetaId: raiz.getId(), url: raiz.getUrl(), anios: ys, creadas: creadas, existentes: existentes };
  }

  // ------------------------------------------------------------------ inventario
  function filaDesdeMeta_(loteId, f, ruta, parentId, corrida) {
    var row = { id: '', loteId: loteId, driveId: f.id, parentId: parentId, ruta: ruta, nombre: f.name, mimeType: f.mimeType, bytes: Number(f.size || 0), md5: f.md5Checksum || '',
      modificadoDrive: f.modifiedTime || '', versionDrive: String(f.version || ''), hash: '', propuesta: proponer(ruta, f.name), detectado: {}, metadatos: {}, importId: '', trabajoId: '',
      estado: EST.INVENTARIADO, motivo: '', errores: [], advertencias: [], duplicadoDe: '', inventariadoEn: corrida, actualizadoEn: Util.nowIso(), intentos: 0 };
    if (f.mimeType === MIME_SHORTCUT) { row.estado = EST.OMITIDO; row.motivo = 'ACCESO_DIRECTO: no se siguen accesos directos (destino ' + ((f.shortcutDetails || {}).targetId || '?') + ' fuera del recorrido).'; }
    else if (f.mimeType !== DriveStore.MIME_SHEET && !EXT_OK.test(f.name)) { row.estado = EST.OMITIDO; row.motivo = 'FORMATO_NO_ADMITIDO: solo XLSX, XLS, CSV u hojas de Google (PDF/DOCX: cárguelos como documento de referencia).'; }
    return row;
  }
  function cambio_(row, meta) {
    if (!meta) return 'NO_ACCESIBLE: el archivo ya no existe o la cuenta perdió acceso';
    if (meta.trashed) return 'EN_PAPELERA';
    if (row.parentId && (meta.parents || []).indexOf(row.parentId) < 0) return 'MOVIDO: ya no está en la carpeta inventariada';
    if ((row.md5 && meta.md5Checksum && row.md5 !== meta.md5Checksum) || (row.versionDrive && meta.version && String(meta.version) !== row.versionDrive) ||
        (row.modificadoDrive && meta.modifiedTime && row.modificadoDrive !== meta.modifiedTime) || (row.bytes && meta.size && Number(meta.size) !== row.bytes)) return 'MODIFICADO: el contenido cambió en Drive después del inventario';
    return '';
  }
  /** Inserta o actualiza filas (por lote + ID de Drive) bajo bloqueo. Un archivo ya procesado que cambió pasa a MODIFICADO. */
  function upsert_(loteId, nuevas) {
    if (!nuevas.length) return;
    Util.withLock(function () {
      var t = tA(); t.invalidate();
      var ex = {}; t.where(function (a) { return a.loteId === loteId; }).forEach(function (a) { ex[a.driveId] = a; });
      var add = [], upd = [];
      nuevas.forEach(function (n) {
        var a = ex[n.driveId];
        if (!a) { n.id = Util.shortId('ARC'); add.push(n); return; }
        var motivo = cambio_(a, { md5Checksum: n.md5, version: n.versionDrive, modifiedTime: n.modificadoDrive, size: n.bytes, parents: [n.parentId], trashed: false });
        a.inventariadoEn = n.inventariadoEn; a.ruta = n.ruta; a.nombre = n.nombre;
        if (motivo && [EST.INVENTARIADO, EST.OMITIDO, EST.NO_ENCONTRADO].indexOf(a.estado) < 0) { a.estado = EST.MODIFICADO; a.motivo = motivo + ' (detectado al reinventariar). Revalide el archivo.'; }
        else if (a.estado === EST.INVENTARIADO || a.estado === EST.NO_ENCONTRADO) { a.md5 = n.md5; a.versionDrive = n.versionDrive; a.modificadoDrive = n.modificadoDrive; a.bytes = n.bytes; a.parentId = n.parentId; a.propuesta = n.propuesta; a.estado = n.estado; a.motivo = n.motivo; }
        a.actualizadoEn = Util.nowIso();
        upd.push(a);
      });
      if (add.length) t.append(add);
      t.updateMany(upd);
    });
  }

  function jobInventario(job, ctl) {
    var p = job.payload, lote = get(p.loteId);
    if (lote.estado === 'CANCELADO') throw appError_('CANCELADO', 'Lote cancelado.');
    var tam = Config.getNum('LOTE_TAMANO_PAGINA') || 100, maxArch = Config.getNum('LOTE_MAX_ARCHIVOS') || 3000, profMax = Config.getNum('LOTE_PROFUNDIDAD_MAX') || 8;
    var cp = job.checkpoint || {};
    var st = cp.estado || { cola: [{ id: lote.carpetaRaizId, ruta: '', prof: 0 }], actual: null, vistas: [lote.carpetaRaizId], archivos: 0, carpetas: 0, paginas: 0, incompleto: false };
    while (true) {
      if (ctl.timeLeft() < 30000) { ctl.checkpoint(Math.min(40, 5 + st.paginas), 'INVENTARIANDO (pausa por presupuesto)', { estado: st }); return { done: false }; }
      if (!st.actual) { if (!st.cola.length) break; st.actual = st.cola.shift(); st.actual.token = ''; }
      var res = DriveStore.listChildren(st.actual.id, st.actual.token, tam);
      if (res.incompleteSearch) st.incompleto = true;
      var nuevas = [];
      (res.files || []).forEach(function (f) {
        var ruta = st.actual.ruta ? st.actual.ruta + '/' + f.name : f.name;
        if (f.mimeType === MIME_FOLDER) {
          if (st.vistas.indexOf(f.id) >= 0) return; // ciclo o carpeta repetida
          st.vistas.push(f.id); st.carpetas++;
          if (st.actual.prof + 1 > profMax) nuevas.push(Object.assign(filaDesdeMeta_(lote.id, { id: f.id, name: f.name, mimeType: MIME_FOLDER }, st.actual.ruta, st.actual.id, p.corrida), { estado: EST.OMITIDO, motivo: 'PROFUNDIDAD_EXCEDIDA: carpeta a más de ' + profMax + ' niveles (LOTE_PROFUNDIDAD_MAX); no se exploró.' }));
          else st.cola.push({ id: f.id, ruta: ruta, prof: st.actual.prof + 1 });
          return;
        }
        nuevas.push(filaDesdeMeta_(lote.id, f, st.actual.ruta, st.actual.id, p.corrida));
      });
      st.archivos += nuevas.length; st.paginas++;
      if (st.archivos > maxArch) throw appError_('LOTE_EXCEDE', 'La carpeta tiene más de ' + maxArch + ' archivos (LOTE_MAX_ARCHIVOS). Divida el histórico en lotes (p. ej., por año). No se omitieron archivos en silencio: el inventario se detuvo.');
      upsert_(lote.id, nuevas);
      st.actual.token = res.nextPageToken || '';
      if (!st.actual.token) st.actual = null;
      ctl.checkpoint(Math.min(40, 5 + st.paginas), 'INVENTARIANDO: ' + st.archivos + ' archivos, ' + st.carpetas + ' carpetas, ' + st.paginas + ' páginas', { estado: st });
    }
    // Archivos de un inventario anterior que ya no aparecen: se marcan (no se borra nada).
    mutarFilas_(lote.id, null, function (a) {
      if (a.inventariadoEn === p.corrida || a.estado === EST.NO_ENCONTRADO) return false;
      if ([EST.APROBADO, EST.APROBANDO].indexOf(a.estado) >= 0) { a.advertencias = (a.advertencias || []).concat([{ codigo: 'NO_ENCONTRADO', mensaje: 'Ya no aparece en la carpeta (la importación aprobada se conserva).' }]); return true; }
      a.estado = EST.NO_ENCONTRADO; a.motivo = 'No apareció en el último inventario (' + p.corrida + ').'; return true;
    });
    mutarLote_(lote.id, function (l) {
      l.inventariadoEn = Util.nowIso(); l.fase = 'INVENTARIADO';
      l.contadores = Object.assign({}, l.contadores || {}, { carpetas: st.carpetas, paginas: st.paginas });
      if (st.incompleto) l.nota = 'Drive informó búsqueda incompleta (incompleteSearch) en alguna página: repita el inventario.';
    });
    actualizarResumen_(lote.id);
    Audit.log({ accion: 'LOTE_INVENTARIADO', entidad: 'LOTE', entidadId: lote.id, email: job.responsable, detalle: { archivos: st.archivos, carpetas: st.carpetas, paginas: st.paginas, incompleto: st.incompleto } });
    return { done: true, resultado: { loteId: lote.id, archivos: st.archivos, carpetas: st.carpetas, paginas: st.paginas } };
  }

  // ------------------------------------------------------------------ validación (registro + encolado del parser)
  function validarArchivo_(lote, row, email) {
    var meta = DriveStore.fileMeta(row.driveId), motivo = cambio_(row, meta);
    if (motivo) return { estado: EST.MODIFICADO, motivo: motivo + '. Revalide el archivo para volver a inventariarlo.' };
    var file = DriveApp.getFileById(row.driveId);
    var esSheet = row.mimeType === DriveStore.MIME_SHEET;
    var nom = esSheet ? row.nombre + '.xlsx' : row.nombre;
    var blob = esSheet ? DriveStore.exportXlsxBlob(row.driveId, nom) : file.getBlob();
    var bytes = blob.getBytes();
    if (bytes.length > Config.getNum('LOTE_MAX_MB') * 1048576) return { estado: EST.ERROR, motivo: 'Archivo mayor a ' + Config.getNum('LOTE_MAX_MB') + ' MB (LOTE_MAX_MB).' };
    var hash = Util.sha256Bytes(bytes);
    var dup = Util.withLock(function () { return ImportModel.findDuplicate(Repo.table('IMPORTACIONES').all(), hash); });
    if (dup) {
      if (dup.loteId === lote.id && dup.driveIdOrigen === row.driveId) {
        // Reejecución: es la MISMA importación de este archivo; no se duplica nada.
        var out = { estado: EST.PROCESANDO, hash: hash, importId: dup.id, motivo: 'Reutiliza ' + dup.id + ' (mismo archivo y contenido).' };
        if (dup.estado === 'RECIBIDA') {
          var jprev = row.trabajoId ? Jobs.get(row.trabajoId) : null;
          if (!jprev || ['ERROR', 'CANCELADO', 'LISTO'].indexOf(jprev.estado) >= 0) out.trabajoId = Jobs.enqueue('IMPORTAR_ARCHIVO', { importId: dup.id }, 'IMP:' + hash + ':' + dup.id + ':' + Util.uuid(), email).job.id;
        }
        return out;
      }
      var otra = dup.loteId === lote.id ? ' (otra ruta de este lote: ' + (dup.rutaOrigen || '') + ')' : '';
      return { estado: EST.DUPLICADO, hash: hash, duplicadoDe: dup.id, motivo: 'Contenido idéntico (SHA-256) a ' + dup.id + ' «' + dup.nombreArchivo + '»' + otra + ', estado ' + dup.estado + '. Se omite: no se duplican importaciones, datos ni originales.' };
    }
    var r = registerIncoming_({ email: email }, blob.setName(nom), nom, bytes, { sinFechaRecepcion: true, origen: 'LOTE_HISTORICO', loteId: lote.id, rutaOrigen: (row.ruta ? row.ruta + '/' : '') + row.nombre, driveIdOrigen: row.driveId }, true);
    if (r.duplicado) return { estado: EST.DUPLICADO, hash: hash, duplicadoDe: r.importId, motivo: r.mensaje };
    return { estado: EST.PROCESANDO, hash: hash, importId: r.importId, trabajoId: r.trabajo ? r.trabajo.id : '', motivo: 'Encolado para lectura y validación del contenido.' };
  }

  function jobValidar(job, ctl) {
    var p = job.payload, lote = get(p.loteId);
    if (lote.estado === 'CANCELADO') throw appError_('CANCELADO', 'Lote cancelado.');
    var pend = filas(lote.id).filter(function (a) { return a.estado === EST.INVENTARIADO; }).sort(function (a, b) { return (a.ruta + '/' + a.nombre) < (b.ruta + '/' + b.nombre) ? -1 : 1; });
    var total = pend.length + ((job.checkpoint || {}).hechos || 0), hechos = (job.checkpoint || {}).hechos || 0;
    for (var i = 0; i < pend.length; i++) {
      if (ctl.timeLeft() < 30000) { ctl.checkpoint(Math.round(100 * hechos / Math.max(1, total)), 'VALIDANDO (pausa por presupuesto): ' + hechos + '/' + total, { hechos: hechos }); return { done: false }; }
      var row = pend[i], r;
      try { r = validarArchivo_(lote, row, job.responsable); }
      catch (e) { r = { estado: EST.ERROR, motivo: 'Fallo aislado al validar: ' + (e.esAplicacion ? e.message : String(e.message || e)).slice(0, 400), fallo: true }; }
      mutarFilas_(lote.id, [row.id], function (a) {
        if (a.estado !== EST.INVENTARIADO) return false; // cambió en paralelo (p. ej., cancelación)
        ['estado', 'motivo', 'hash', 'importId', 'trabajoId', 'duplicadoDe'].forEach(function (k) { if (r[k] !== undefined) a[k] = r[k]; });
        if (r.fallo) a.intentos = (a.intentos || 0) + 1;
        return true;
      });
      hechos++;
      ctl.checkpoint(Math.round(100 * hechos / Math.max(1, total)), 'VALIDANDO: ' + hechos + '/' + total, { hechos: hechos });
    }
    mutarLote_(lote.id, function (l) { l.fase = 'PROCESANDO'; });
    sincronizar(lote.id);
    return { done: true, resultado: { loteId: lote.id, validados: hechos } };
  }

  // ------------------------------------------------------------------ evaluación contenido vs propuesta
  function evaluar_(row, imp, pr) {
    var P = row.propuesta || {}, M = row.metadatos || {}, E = [];
    var A = [], mesN = function (m) { return m ? Periods.nombreMes(m) : '—'; };
    var det = { fuente: imp.fuente || '', anio: imp.anio || null, mesesCubiertos: imp.mesesCubiertos || [], mesUltimo: imp.mesUltimo || null, fechaCorte: imp.fechaCorte || '', corteCertificado: !!imp.corteCertificado,
      fechaRecepcion: imp.fechaRecepcion || '', fechaEmision: imp.fechaEmision || '', incorporadoEn: imp.creadoEn || '', parser: imp.parser || '', corteSugerido: '' };
    var err = function (c, m) { E.push({ nivel: 'ERROR', codigo: c, mensaje: m }); };
    var conf = function (c, m) { E.push({ nivel: 'CONFIRMAR', codigo: c, mensaje: m }); };
    if (!imp.fuente || !imp.anio) err('DETECCION', 'No se pudo determinar fuente y año desde el contenido.');
    if ((!P.fuente || !P.anio || !P.mes) && !M.contenidoConfirmado) conf('SIN_ESTRUCTURA', 'La ruta no sigue Historico/<año>/<Tesoreria|PowerBI>/<MM_Mes>: confirme los metadatos detectados en el contenido (fuente ' + (imp.fuente || '?') + ', año ' + (imp.anio || '?') + ', mes del reporte ' + mesN(imp.mesUltimo) + ').');
    if (!M.aceptarContenido) {
      if (P.fuente && imp.fuente && P.fuente !== imp.fuente) err('FUENTE_DISCREPANTE', 'La carpeta indica ' + P.fuente + '; el contenido es ' + imp.fuente + '.');
      if (P.anio && imp.anio && P.anio !== imp.anio) err('ANIO_DISCREPANTE', 'La carpeta indica ' + P.anio + '; el contenido es del año ' + imp.anio + '.');
      if (P.mes && imp.mesUltimo && P.mes !== imp.mesUltimo) err('MES_DISCREPANTE', 'La carpeta corresponde a ' + mesN(P.mes) + '; el contenido llega hasta ' + mesN(imp.mesUltimo) + ' (el mes del reporte es el periodo reportado).');
    }
    var vErr = (pr && pr.validaciones || []).filter(function (v) { return v.nivel === 'ERROR'; });
    if (vErr.length) err('ERRORES_VALIDACION', vErr.length + ' error(es) del validador: ' + vErr.slice(0, 3).map(function (v) { return v.mensaje; }).join(' | ') + '. Resuélvalos en "Cargar reportes" (aprobación individual con justificación) o descarte el archivo.');
    if (pr && pr.pendientesMapeo && pr.pendientesMapeo.length) err('MAPEO_PENDIENTE', pr.pendientesMapeo.length + ' sección(es)/unidad(es) sin mapear.');
    if (imp.fuente === 'POWERBI') {
      det.corteSugerido = P.fechaNombre || '';
      if (!imp.fechaCorte && !M.aceptarCorteNoCertificado) {
        if (P.fechaNombre) conf('CORTE_POR_CONFIRMAR', 'Corte propuesto por el nombre del archivo: ' + Periods.fmtFecha(P.fechaNombre) + ' (no certificado). Confírmelo con evidencia.');
        else err('CORTE_DESCONOCIDO', 'No hay fecha de corte en el contenido ni en el nombre. Indique el corte con evidencia o acepte explícitamente "corte no certificado".');
      }
      var corte = imp.fechaCorte || P.fechaNombre || '';
      if (corte && imp.anio && imp.mesUltimo) {
        var ym = corte.slice(0, 7), esp = imp.anio + '-' + Periods.pad2(imp.mesUltimo);
        if (ym < esp) err('CORTE_INCOHERENTE', 'El corte ' + Periods.fmtFecha(corte) + ' es anterior al último mes que cubre el reporte (' + mesN(imp.mesUltimo) + ' ' + imp.anio + ').');
        else if (ym > esp) A.push({ codigo: 'CORTE_POSTERIOR_AL_MES', mensaje: 'El corte ' + Periods.fmtFecha(corte) + ' es posterior al mes del reporte: avance tardío.' });
      }
    } else if (imp.fuente === 'TESORERIA' && P.fechaNombre) {
      A.push({ codigo: 'EMISION_SUGERIDA', mensaje: 'El nombre sugiere emisión ' + Periods.fmtFecha(P.fechaNombre) + ' (no certificada; no se aplica automáticamente).' });
    }
    if (!imp.fechaRecepcion) A.push({ codigo: 'RECEPCION_DESCONOCIDA', mensaje: 'Recepción histórica desconocida (no se inventa). En consultas "como se conocía" cuenta desde su incorporación al sistema (' + String(imp.creadoEn || '').slice(0, 10) + ').' });
    if (imp.advertencias) A.push({ codigo: 'ADVERTENCIAS_VALIDADOR', mensaje: imp.advertencias + ' advertencia(s) del validador (ver previsualización).' });
    return { detectado: det, errores: E, advertencias: A };
  }
  function estadoDe_(errores) {
    if (errores.some(function (e) { return e.nivel === 'ERROR'; })) return EST.REVISION;
    if (errores.some(function (e) { return e.nivel === 'CONFIRMAR'; })) return EST.POR_CONFIRMAR;
    return EST.VALIDADO;
  }
  function corteEfectivo_(row) { var d = row.detectado || {}; return d.fechaCorte || (d.fuente === 'POWERBI' ? (row.propuesta || {}).fechaNombre || '' : ''); }

  /**
   * Sincroniza las filas con el estado de sus importaciones y trabajos, evalúa las recién
   * previsualizadas y marca MISMO_CORTE (dos archivos distintos con la misma fuente, año,
   * mes del reporte y corte → revisión). Idempotente; se puede llamar en cada consulta.
   */
  function sincronizar(loteId) {
    Repo.resetMemo();
    var imps = {}, impsAll = Repo.table('IMPORTACIONES').all();
    impsAll.forEach(function (i) { imps[i.id] = i; });
    var jobs = {}; Repo.table('TRABAJOS').all().forEach(function (j) { jobs[j.id] = j; });
    var rows = filas(loteId), cambios = {};
    var set = function (row, k, v) { if (JSON.stringify(row[k]) === JSON.stringify(v)) return; (cambios[row.id] = cambios[row.id] || { _base: row.actualizadoEn })[k] = v; row[k] = v; };
    rows.forEach(function (row) {
      if (!row.importId || [EST.DUPLICADO, EST.OMITIDO, EST.MODIFICADO, EST.CANCELADO, EST.NO_ENCONTRADO, EST.INVENTARIADO].indexOf(row.estado) >= 0) return;
      var imp = imps[row.importId], job = jobs[row.trabajoId];
      if (!imp) return;
      if (imp.estado === 'APROBADA' && imp.commitOk) { set(row, 'estado', EST.APROBADO); set(row, 'motivo', 'Aprobada ' + String(imp.aprobadoEn).slice(0, 16).replace('T', ' ') + ' por ' + imp.aprobadoPor + '.'); return; }
      if (imp.estado === 'DESCARTADA') { set(row, 'estado', EST.DESCARTADO); set(row, 'motivo', imp.notas || 'Descartada.'); return; }
      if (imp.estado === 'REVOCADA') { set(row, 'estado', EST.REVOCADO); set(row, 'motivo', imp.notas || 'Revocada.'); return; }
      if (row.estado === EST.APROBANDO) {
        if (job && job.estado === 'ERROR') { set(row, 'estado', EST.ERROR); set(row, 'motivo', 'La aprobación falló: ' + job.error); }
        else if (job && job.estado === 'CANCELADO') { set(row, 'estado', EST.VALIDADO); set(row, 'motivo', 'Aprobación cancelada antes del commit.'); }
        return;
      }
      if (imp.estado === 'RECIBIDA' || imp.estado === 'ERROR') {
        if (job && job.estado === 'ERROR') { set(row, 'estado', EST.ERROR); set(row, 'motivo', 'Lectura/validación del contenido falló: ' + job.error); }
        else if (job && job.estado === 'CANCELADO') { set(row, 'estado', EST.CANCELADO); set(row, 'motivo', 'Procesamiento cancelado.'); }
        else if (row.estado !== EST.PROCESANDO && row.estado !== EST.ERROR) set(row, 'estado', EST.PROCESANDO);
        return;
      }
      if (imp.estado === 'PREVISUALIZADA' && (row.estado === EST.PROCESANDO || row.estado === EST.ERROR || !row.detectado || !row.detectado.fuente)) {
        var pr = null;
        try { pr = imp.previewFileId ? DriveStore.readJson(imp.previewFileId) : null; } catch (e) { pr = null; }
        var ev = evaluar_(row, imp, pr);
        set(row, 'detectado', ev.detectado); set(row, 'errores', ev.errores); set(row, 'advertencias', ev.advertencias);
        set(row, 'estado', estadoDe_(ev.errores)); set(row, 'motivo', '');
      }
    });
    // MISMO_CORTE: entre filas evaluadas del lote y contra importaciones aprobadas fuera de él
    var grupos = {};
    var clave = function (f, a, m, c) { return c ? [f, a, m, c].join('|') : ''; };
    rows.filter(function (r) { return EVALUADOS.indexOf(r.estado) >= 0 && r.detectado; }).forEach(function (r) {
      var k = clave(r.detectado.fuente, r.detectado.anio, r.detectado.mesUltimo, corteEfectivo_(r)); if (k) (grupos[k] = grupos[k] || []).push({ row: r, hash: r.hash, ref: r.importId });
    });
    impsAll.forEach(function (i) {
      if (i.estado !== 'APROBADA' || !i.commitOk) return;
      var k = clave(i.fuente, i.anio, i.mesUltimo, i.fechaCorte); if (k && grupos[k]) grupos[k].push({ row: null, hash: i.hash, ref: i.id, nombre: i.nombreArchivo });
    });
    Object.keys(grupos).forEach(function (k) {
      var g = grupos[k], hashes = {}; g.forEach(function (x) { hashes[x.hash] = true; });
      var conflicto = Object.keys(hashes).length > 1;
      g.forEach(function (x) {
        if (!x.row) return;
        var r = x.row, sin = (r.errores || []).filter(function (e) { return e.codigo !== 'MISMO_CORTE'; });
        if (conflicto && !(r.metadatos || {}).aceptarMismoCorte) {
          var otros = g.filter(function (y) { return y.hash !== x.hash; }).map(function (y) { return y.row ? (y.row.ruta + '/' + y.row.nombre) : (y.ref + ' «' + y.nombre + '»'); });
          sin = sin.concat([{ nivel: 'ERROR', codigo: 'MISMO_CORTE', mensaje: 'Otro archivo DISTINTO tiene la misma fuente, año, mes del reporte y corte (' + Periods.fmtFecha(corteEfectivo_(r)) + '): ' + otros.slice(0, 3).join('; ') + '. Descarte uno o confirme que son versiones distintas con evidencia.' }]);
        }
        set(r, 'errores', sin); set(r, 'estado', estadoDe_(sin));
      });
    });
    var ids = Object.keys(cambios);
    if (ids.length) {
      mutarFilas_(loteId, ids, function (a) {
        var c = cambios[a.id];
        if (a.actualizadoEn !== c._base) return false; // cambió en paralelo: se reevalúa en la próxima sincronización
        Object.keys(c).forEach(function (k) { if (k !== '_base') a[k] = c[k]; });
        return true;
      });
    }
    return actualizarResumen_(loteId);
  }

  function contar_(rows) {
    var c = { archivos: rows.length };
    Object.keys(EST).forEach(function (k) { c[k] = 0; });
    rows.forEach(function (r) { c[r.estado] = (c[r.estado] || 0) + 1; });
    return c;
  }
  function actualizarResumen_(loteId) {
    var rows = filas(loteId), c = contar_(rows);
    return mutarLote_(loteId, function (l) {
      var activo = l.trabajoId ? Jobs.get(l.trabajoId) : null, enCurso = activo && (activo.estado === 'PENDIENTE' || activo.estado === 'PROCESANDO');
      var term = rows.filter(function (r) { return TERMINALES.indexOf(r.estado) >= 0; }).length;
      l.contadores = Object.assign({ carpetas: (l.contadores || {}).carpetas || 0, paginas: (l.contadores || {}).paginas || 0 }, c);
      l.progreso = rows.length ? Math.round(100 * term / rows.length) : 0;
      if (l.estado === 'CANCELADO') l.fase = 'CANCELADO';
      else if (enCurso) l.fase = activo.tipo === 'LOTE_INVENTARIO' ? 'INVENTARIANDO' : activo.tipo === 'LOTE_VALIDAR' ? 'VALIDANDO' : 'APROBANDO';
      else if (c.PROCESANDO) l.fase = 'PROCESANDO';
      else if (c.APROBANDO) l.fase = 'APROBANDO';
      else if (c.INVENTARIADO) l.fase = 'INVENTARIADO';
      else if (c.VALIDADO || c.POR_CONFIRMAR || c.REVISION || c.MODIFICADO || c.CANCELADO || c.NO_ENCONTRADO) l.fase = 'EN_REVISION';
      else l.fase = c.ERROR ? 'COMPLETADO_CON_ERRORES' : 'COMPLETADO';
      if ((l.fase === 'COMPLETADO' || l.fase === 'COMPLETADO_CON_ERRORES') && !l.finalizadoEn) l.finalizadoEn = Util.nowIso();
    });
  }

  // ------------------------------------------------------------------ metadatos (individual / bloque)
  function exigirEvidencia_(ev) { if (String(ev || '').trim().length < 10) throw appError_('EVIDENCIA', 'Indique la evidencia de la confirmación o corrección (mínimo 10 caracteres): documento, correo, nota de Tesorería, etc.'); }

  /** Aplica una corrección/confirmación a un archivo del lote. Devuelve la fila actualizada. */
  function metadatos(ctx, loteId, archivoId, meta) {
    meta = meta || {};
    exigirEvidencia_(meta.evidencia);
    var row = filas(loteId).filter(function (a) { return a.id === archivoId; })[0];
    if (!row) throw appError_('NO_EXISTE', 'Archivo inexistente en el lote.');
    if ([EST.VALIDADO, EST.POR_CONFIRMAR, EST.REVISION].indexOf(row.estado) < 0) throw appError_('ESTADO', 'Solo se confirman o corrigen archivos ya evaluados (estado actual ' + row.estado + ').');
    if (meta.descartar) {
      descartarImportacionInterna_(row.importId, ctx.email, 'Lote ' + loteId + ': ' + meta.evidencia);
      mutarFilas_(loteId, [row.id], function (a) { a.estado = EST.DESCARTADO; a.motivo = 'Descartado por ' + ctx.email + ': ' + meta.evidencia; a.metadatos = Object.assign({}, a.metadatos || {}, { descartadoPor: ctx.email, evidencia: meta.evidencia }); return true; });
      return sincronizar(loteId);
    }
    var impMeta = {};
    ['fechaCorte', 'fechaRecepcion', 'fechaEmision', 'corteCertificado', 'anio', 'fuenteForzada', 'mesesCubiertos'].forEach(function (k) { if (meta[k] !== undefined) impMeta[k] = meta[k]; });
    if (impMeta.fechaCorte && impMeta.corteCertificado === undefined) impMeta.corteCertificado = false;
    var r = Object.keys(impMeta).length ? actualizarMetadatosImp_(row.importId, impMeta) : { reparse: false };
    var flags = {};
    ['aceptarContenido', 'aceptarMismoCorte', 'aceptarCorteNoCertificado', 'contenidoConfirmado'].forEach(function (k) { if (meta[k] !== undefined) flags[k] = !!meta[k]; });
    var registro = { por: ctx.email, en: Util.nowIso(), evidencia: String(meta.evidencia).slice(0, 500), campos: Object.keys(impMeta).concat(Object.keys(flags)) };
    var trabajoId = '';
    if (r.reparse) trabajoId = Jobs.enqueue('IMPORTAR_ARCHIVO', { importId: row.importId }, 'REPARSE:' + row.importId + ':' + Util.uuid(), ctx.email).job.id;
    mutarFilas_(loteId, [row.id], function (a) {
      a.metadatos = Object.assign({}, a.metadatos || {}, flags, { historial: ((a.metadatos || {}).historial || []).concat([registro]).slice(-10) });
      a.detectado = {}; a.estado = EST.PROCESANDO; a.motivo = r.reparse ? 'Reprocesando con los metadatos corregidos.' : 'Reevaluando con los metadatos confirmados.';
      if (trabajoId) a.trabajoId = trabajoId;
      return true;
    });
    return sincronizar(loteId);
  }

  /** Confirma en bloque las PROPUESTAS de los archivos POR_CONFIRMAR (sin errores): corte del nombre y/o metadatos del contenido. */
  function confirmar(ctx, loteId, ids, evidencia) {
    exigirEvidencia_(evidencia);
    var rows = filas(loteId).filter(function (a) { return a.estado === EST.POR_CONFIRMAR && (!ids || ids.indexOf(a.id) >= 0); });
    var n = 0;
    rows.forEach(function (a) {
      var pend = (a.errores || []).map(function (e) { return e.codigo; });
      var meta = { evidencia: evidencia };
      if (pend.indexOf('CORTE_POR_CONFIRMAR') >= 0 && a.propuesta && a.propuesta.fechaNombre) { meta.fechaCorte = a.propuesta.fechaNombre; meta.corteCertificado = false; }
      if (pend.indexOf('SIN_ESTRUCTURA') >= 0) meta.contenidoConfirmado = true;
      metadatos(ctx, loteId, a.id, meta); n++;
    });
    return { confirmados: n, lote: sincronizar(loteId) };
  }

  // ------------------------------------------------------------------ aprobación
  function aprobar(ctx, loteId, ids, confirmacion) {
    var lote = get(loteId);
    if (lote.estado === 'CANCELADO') throw appError_('ESTADO', 'El lote está cancelado: reanúdelo antes de aprobar.');
    sincronizar(loteId);
    var eleg = filas(loteId).filter(function (a) { return a.estado === EST.VALIDADO && (!ids || ids.indexOf(a.id) >= 0); });
    if (!eleg.length) throw appError_('SIN_ELEGIBLES', 'No hay archivos elegibles (estado VALIDADO) en la selección.');
    var esperado = 'APROBAR ' + eleg.length;
    if (String(confirmacion || '').trim().toUpperCase() !== esperado) throw appError_('CONFIRMACION', 'Para aprobar escriba exactamente: ' + esperado);
    var q = Jobs.enqueue('LOTE_APROBAR', { loteId: loteId, archivos: eleg.map(function (a) { return a.id; }), usuario: ctx.email }, 'LAPR:' + loteId + ':' + Util.uuid(), ctx.email);
    mutarLote_(loteId, function (l) { l.trabajoId = q.job.id; l.fase = 'APROBANDO'; });
    return { trabajo: q.job.id, elegibles: eleg.length };
  }
  function jobAprobar(job, ctl) {
    var p = job.payload, lote = get(p.loteId);
    if (lote.estado === 'CANCELADO') throw appError_('CANCELADO', 'Lote cancelado.');
    var hechos = (job.checkpoint || {}).hechos || [];
    var orden = filas(lote.id).filter(function (a) { return p.archivos.indexOf(a.id) >= 0 && hechos.indexOf(a.id) < 0; }).sort(function (a, b) {
      var ka = [a.detectado.anio, Periods.pad2(a.detectado.mesUltimo || 0), a.detectado.fuente, corteEfectivo_(a)].join('|'), kb = [b.detectado.anio, Periods.pad2(b.detectado.mesUltimo || 0), b.detectado.fuente, corteEfectivo_(b)].join('|');
      return ka < kb ? -1 : 1;
    });
    var imps = {}; Repo.table('IMPORTACIONES').all().forEach(function (i) { imps[i.id] = i; });
    for (var i = 0; i < orden.length; i++) {
      if (ctl.timeLeft() < 30000) { ctl.checkpoint(Math.round(100 * hechos.length / p.archivos.length), 'APROBANDO (pausa por presupuesto)', { hechos: hechos }); return { done: false }; }
      var a = orden[i], res;
      try {
        var motivo = cambio_(a, DriveStore.fileMeta(a.driveId)), imp = imps[a.importId];
        if (a.estado !== EST.VALIDADO) res = { omitir: true };
        else if (motivo) res = { estado: EST.MODIFICADO, motivo: motivo + '. No se aprobó: revalide el archivo.' };
        else if (!imp || imp.estado !== 'PREVISUALIZADA') res = { estado: EST.ERROR, motivo: 'La importación ' + a.importId + ' no está lista para aprobar (estado ' + (imp && imp.estado) + ').' };
        else {
          var q = Jobs.enqueue('APROBAR_IMPORTACION', { importId: a.importId, excepciones: [], usuario: p.usuario, aceptarCorteNoCertificado: !!(a.metadatos || {}).aceptarCorteNoCertificado }, 'APR:' + a.importId, p.usuario);
          res = { estado: EST.APROBANDO, trabajoId: q.job.id, motivo: 'Aprobación encolada (' + q.job.id + ').' };
        }
      } catch (e) { res = { estado: EST.ERROR, motivo: 'Fallo aislado al encolar la aprobación: ' + String(e.message).slice(0, 300) }; }
      if (!res.omitir) mutarFilas_(lote.id, [a.id], function (x) { if (x.estado !== EST.VALIDADO) return false; x.estado = res.estado; x.motivo = res.motivo; if (res.trabajoId) x.trabajoId = res.trabajoId; return true; });
      hechos.push(a.id);
      ctl.checkpoint(Math.round(100 * hechos.length / p.archivos.length), 'APROBANDO: ' + hechos.length + '/' + p.archivos.length, { hechos: hechos });
    }
    Audit.log({ accion: 'LOTE_APROBACION_ENCOLADA', entidad: 'LOTE', entidadId: lote.id, email: p.usuario, detalle: { archivos: p.archivos.length } });
    sincronizar(lote.id);
    return { done: true, resultado: { loteId: lote.id, encoladas: hechos.length } };
  }

  // ------------------------------------------------------------------ cancelación / reanudación / revalidación
  function cancelar(ctx, loteId, motivo) {
    var lote = get(loteId), cancelados = [], rechazados = [];
    mutarLote_(loteId, function (l) { l.estado = 'CANCELADO'; l.fase = 'CANCELADO'; l.nota = ('Cancelado por ' + ctx.email + ': ' + String(motivo || '')).slice(0, 500); });
    var ids = [lote.trabajoId].concat(filas(loteId).map(function (a) { return a.trabajoId; })).filter(String);
    ids.forEach(function (id) {
      var j = Jobs.get(id);
      if (!j || ['LISTO', 'ERROR', 'CANCELADO'].indexOf(j.estado) >= 0) return;
      try { Jobs.cancel(id, ctx.email); cancelados.push(id); } catch (e) { rechazados.push(id + ' (' + e.codigo + ')'); }
    });
    mutarFilas_(loteId, null, function (a) {
      if ([EST.INVENTARIADO, EST.PROCESANDO].indexOf(a.estado) < 0) return false;
      var j = a.trabajoId ? Jobs.get(a.trabajoId) : null;
      if (a.estado === EST.PROCESANDO && j && j.estado !== 'CANCELADO') return false;
      a.estado = EST.CANCELADO; a.motivo = 'Lote cancelado antes de procesar este archivo.'; return true;
    });
    sincronizar(loteId);
    return { trabajosCancelados: cancelados, noCancelables: rechazados };
  }
  function reanudar(ctx, loteId) {
    mutarLote_(loteId, function (l) { l.estado = 'ACTIVO'; l.nota = (l.nota ? l.nota + ' · ' : '') + 'Reanudado por ' + ctx.email + ' ' + Util.nowIso(); });
    mutarFilas_(loteId, null, function (a) { if (a.estado !== EST.CANCELADO) return false; a.estado = EST.INVENTARIADO; a.motivo = 'Reanudado: pendiente de validar.'; return true; });
    return sincronizar(loteId);
  }
  /** MODIFICADO/ERROR/NO_ENCONTRADO → volver a INVENTARIADO con los metadatos actuales de Drive (exige validar de nuevo). */
  function revalidar(ctx, loteId, ids) {
    var rows = filas(loteId).filter(function (a) { return [EST.MODIFICADO, EST.ERROR, EST.NO_ENCONTRADO].indexOf(a.estado) >= 0 && (!ids || ids.indexOf(a.id) >= 0); });
    var imps = {}; Repo.table('IMPORTACIONES').all().forEach(function (i) { imps[i.id] = i; });
    var res = { revalidados: 0, noAccesibles: 0 };
    rows.forEach(function (a) {
      var meta = DriveStore.fileMeta(a.driveId);
      if (!meta || meta.trashed) { res.noAccesibles++; return; }
      var imp = a.importId ? imps[a.importId] : null, nota = '';
      if (imp && a.estado === EST.MODIFICADO && ['PREVISUALIZADA', 'RECIBIDA'].indexOf(imp.estado) >= 0) {
        descartarImportacionInterna_(imp.id, ctx.email, 'El archivo de origen cambió después del inventario (lote ' + loteId + '); se revalida.');
        nota = ' Importación anterior ' + imp.id + ' descartada.';
      } else if (imp && imp.estado === 'APROBADA') nota = ' La versión aprobada anterior (' + imp.id + ') se conserva; el contenido nuevo será otra versión.';
      mutarFilas_(loteId, [a.id], function (x) {
        x.md5 = meta.md5Checksum || ''; x.versionDrive = String(meta.version || ''); x.modificadoDrive = meta.modifiedTime || ''; x.bytes = Number(meta.size || 0); x.parentId = (meta.parents || [])[0] || x.parentId;
        x.estado = EST.INVENTARIADO; x.motivo = 'Revalidación solicitada por ' + ctx.email + '.' + nota; x.hash = ''; x.detectado = {}; x.errores = []; x.advertencias = []; x.duplicadoDe = '';
        if (a.estado === EST.MODIFICADO || (imp && imp.estado !== 'RECIBIDA')) { x.importId = ''; x.trabajoId = ''; }
        return true;
      });
      res.revalidados++;
    });
    res.lote = sincronizar(loteId);
    return res;
  }

  // ------------------------------------------------------------------ vistas / resumen
  function vistaFila(a) {
    var d = a.detectado || {};
    return { id: a.id, ruta: a.ruta, nombre: a.nombre, estado: a.estado, motivo: a.motivo, bytes: a.bytes, propuesta: a.propuesta || {}, detectado: d,
      corte: corteEfectivo_(a), corteCertificado: !!d.corteCertificado, importId: a.importId, duplicadoDe: a.duplicadoDe, errores: a.errores || [], advertencias: a.advertencias || [],
      metadatos: a.metadatos || {}, intentos: a.intentos || 0, hash: a.hash ? a.hash.slice(0, 16) : '', modificadoDrive: a.modificadoDrive, elegible: a.estado === EST.VALIDADO };
  }
  function detalle(loteId) {
    var l = get(loteId);
    var rows = filas(loteId).sort(function (a, b) { return (a.ruta + '/' + a.nombre) < (b.ruta + '/' + b.nombre) ? -1 : 1; });
    var job = l.trabajoId ? Jobs.get(l.trabajoId) : null;
    return { lote: l, trabajo: job ? Jobs.publicView(job) : null, archivos: rows.map(vistaFila) };
  }
  function listar() {
    tL().invalidate();
    return tL().all().slice().reverse().slice(0, 50).map(function (l) { return { id: l.id, carpeta: l.carpetaRaizNombre, carpetaId: l.carpetaRaizId, administrador: l.administrador, estado: l.estado, fase: l.fase, progreso: l.progreso, contadores: l.contadores, creadoEn: l.creadoEn, actualizadoEn: l.actualizadoEn }; });
  }
  function csvCelda_(v) { var s = v === null || v === undefined ? '' : String(v).replace(/\r?\n/g, ' '); return /[",;\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
  /** Resumen descargable: distingue periodo, mes del reporte, corte/emisión, recepción e incorporación. */
  function resumenCsv(loteId) {
    var d = detalle(loteId), l = d.lote;
    var cab = ['ruta', 'archivo', 'estado', 'motivo', 'fuente_propuesta', 'anio_propuesto', 'mes_propuesto', 'fecha_en_nombre', 'fuente_contenido', 'anio_contenido', 'periodo_ingresos_meses', 'mes_del_reporte',
      'fecha_corte', 'corte_certificado', 'fecha_emision', 'fecha_recepcion', 'incorporado_al_sistema', 'duplicado_de', 'importacion', 'errores', 'advertencias', 'evidencia_confirmacion', 'sha256_prefijo'];
    var out = ['# Lote ' + l.id + ' · carpeta "' + l.carpetaRaizNombre + '" · administrador ' + l.administrador + ' · fase ' + l.fase + ' · generado ' + Util.nowIso(), cab.join(',')];
    d.archivos.forEach(function (a) {
      var p = a.propuesta || {}, x = a.detectado || {}, h = ((a.metadatos || {}).historial || []).map(function (r) { return r.evidencia; }).join(' / ');
      out.push([a.ruta, a.nombre, a.estado, a.motivo, p.fuente, p.anio, p.mes, p.fechaNombre, x.fuente, x.anio, (x.mesesCubiertos || []).join(' '), x.mesUltimo, a.corte, a.corte ? (a.corteCertificado ? 'SI' : 'NO') : '',
        x.fechaEmision, x.fechaRecepcion || 'desconocida', x.incorporadoEn, a.duplicadoDe, a.importId,
        a.errores.map(function (e) { return e.codigo + ': ' + e.mensaje; }).join(' | '), a.advertencias.map(function (e) { return e.codigo; }).join(' | '), h, a.hash].map(csvCelda_).join(','));
    });
    return { nombre: 'Resumen_' + l.id + '.csv', csv: '﻿' + out.join('\n') + '\n', filas: d.archivos.length };
  }

  return { EST: EST, MESES_CARPETA: MESES_CARPETA, proponer: proponer, crear: crear, crearEstructura: crearEstructura, jobInventario: jobInventario, jobValidar: jobValidar, jobAprobar: jobAprobar,
    sincronizar: sincronizar, detalle: detalle, listar: listar, metadatos: metadatos, confirmar: confirmar, aprobar: aprobar, cancelar: cancelar, reanudar: reanudar, revalidar: revalidar, resumenCsv: resumenCsv, get: get };
})();

/** Descarte interno (sin token): solo antes de aprobar; conserva el original. */
function descartarImportacionInterna_(importId, email, motivo) {
  if (!importId) return null;
  return Util.withLock(function () {
    var t = Repo.table('IMPORTACIONES'), imp = t.find('id', String(importId));
    if (!imp || imp.estado === 'APROBADA' || imp.estado === 'APROBANDO' || imp.estado === 'DESCARTADA') return imp;
    imp.estado = 'DESCARTADA'; imp.notas = ('Descartada por ' + email + ': ' + String(motivo || '')).slice(0, 1000); imp.actualizadoEn = Util.nowIso();
    t.update(imp);
    DriveStore.trashTemp(imp.copiaConvertidaId);
    return imp;
  });
}

function jobLoteInventario_(job, ctl) { return Lotes.jobInventario(job, ctl); }
function jobLoteValidar_(job, ctl) { return Lotes.jobValidar(job, ctl); }
function jobLoteAprobar_(job, ctl) { return Lotes.jobAprobar(job, ctl); }

// ============================ API (solo Administrador; autorización en servidor) ============================
function api_loteEstructura(token, req) {
  return apiRun_('api_loteEstructura', token, 'IMPORTAR', function () { return Lotes.crearEstructura((req && req.anios) || []); },
    { accion: 'LOTE_ESTRUCTURA_CREADA', entidad: 'LOTE', detalleFn: function (d) { return { anios: d.anios, creadas: d.creadas, existentes: d.existentes }; } });
}
function api_loteCrear(token, req) {
  return apiRun_('api_loteCrear', token, 'IMPORTAR', function (ctx) {
    var l = Lotes.crear(ctx, (req && req.carpeta) || '');
    Jobs.runInline(l.trabajoId, 50000);
    return Lotes.detalle(l.id);
  }, { accion: 'LOTE_CREADO', entidad: 'LOTE', entidadIdFn: function (d) { return d.lote.id; }, detalleFn: function (d) { return { carpeta: d.lote.carpetaRaizId }; } });
}
function api_loteListar(token) { return apiRun_('api_loteListar', token, 'IMPORTAR', function () { return Lotes.listar(); }, { auditar: false }); }
function api_loteDetalle(token, loteId) {
  return apiRun_('api_loteDetalle', token, 'IMPORTAR', function () { Lotes.sincronizar(String(loteId)); return Lotes.detalle(String(loteId)); }, { auditar: false });
}
/** Avanza la cola hasta ~45 s (la interfaz lo llama mientras haya trabajo) y devuelve el detalle. El disparador también la procesa. */
function api_loteAvanzar(token, loteId) {
  return apiRun_('api_loteAvanzar', token, 'IMPORTAR', function () {
    var l = Lotes.get(String(loteId));
    // Solo los trabajos de ESTE lote (su trabajo de lote y los de sus archivos): otros trabajos de la cola
    // los procesa el disparador y no retrasan ni bloquean la carga histórica.
    var ids = {}; if (l.trabajoId) ids[l.trabajoId] = true;
    var impIds = {};
    Repo.table('ARCHIVOS_LOTE').where(function (a) { return a.loteId === l.id; }).forEach(function (a) { if (a.trabajoId) ids[a.trabajoId] = true; if (a.importId) impIds[a.importId] = true; });
    var n = l.estado === 'CANCELADO' ? 0 : Jobs.runQueue(45000, function (j) { return ids[j.id] || (j.payload && (j.payload.loteId === l.id || impIds[j.payload.importId])); });
    Lotes.sincronizar(l.id);
    var d = Lotes.detalle(l.id); d.trabajosProcesados = n;
    return d;
  }, { auditar: false });
}
function api_loteInventariar(token, loteId) {
  return apiRun_('api_loteInventariar', token, 'IMPORTAR', function (ctx) {
    var l = Lotes.get(String(loteId));
    if (l.estado === 'CANCELADO') throw appError_('ESTADO', 'Lote cancelado: reanúdelo primero.');
    var q = Jobs.enqueue('LOTE_INVENTARIO', { loteId: l.id, corrida: Util.nowIso() }, 'LINV:' + l.id + ':' + Util.uuid(), ctx.email);
    Util.withLock(function () { var t = Repo.table('LOTES_IMPORTACION'); var x = t.find('id', l.id); x.trabajoId = q.job.id; x.fase = 'INVENTARIANDO'; t.update(x); });
    Jobs.runInline(q.job.id, 50000);
    return Lotes.detalle(l.id);
  }, { accion: 'LOTE_REINVENTARIO', entidad: 'LOTE', entidadIdFn: function () { return loteId; } });
}
function api_loteValidar(token, loteId) {
  return apiRun_('api_loteValidar', token, 'IMPORTAR', function (ctx) {
    var l = Lotes.get(String(loteId));
    if (l.estado === 'CANCELADO') throw appError_('ESTADO', 'Lote cancelado: reanúdelo primero.');
    var q = Jobs.enqueue('LOTE_VALIDAR', { loteId: l.id }, 'LVAL:' + l.id + ':' + Util.uuid(), ctx.email);
    Util.withLock(function () { var t = Repo.table('LOTES_IMPORTACION'); var x = t.find('id', l.id); x.trabajoId = q.job.id; x.fase = 'VALIDANDO'; t.update(x); });
    Jobs.runInline(q.job.id, 50000);
    Lotes.sincronizar(l.id);
    return Lotes.detalle(l.id);
  }, { accion: 'LOTE_VALIDACION_SOLICITADA', entidad: 'LOTE', entidadIdFn: function () { return loteId; } });
}
function api_loteMetadatos(token, loteId, archivoId, meta) {
  return apiRun_('api_loteMetadatos', token, 'IMPORTAR', function (ctx) { Lotes.metadatos(ctx, String(loteId), String(archivoId), meta || {}); return Lotes.detalle(String(loteId)); },
    { accion: 'LOTE_METADATOS', entidad: 'LOTE', entidadIdFn: function () { return loteId + '/' + archivoId; }, detalleFn: function () { return Util.sanitize(meta || {}); } });
}
function api_loteConfirmar(token, loteId, req) {
  return apiRun_('api_loteConfirmar', token, 'IMPORTAR', function (ctx) { var r = Lotes.confirmar(ctx, String(loteId), req && req.archivos ? req.archivos.map(String) : null, req && req.evidencia); var d = Lotes.detalle(String(loteId)); d.confirmados = r.confirmados; return d; },
    { accion: 'LOTE_METADATOS_CONFIRMADOS', entidad: 'LOTE', entidadIdFn: function () { return loteId; }, detalleFn: function (d) { return { confirmados: d.confirmados, evidencia: req && req.evidencia }; } });
}
function api_loteRevalidar(token, loteId, req) {
  return apiRun_('api_loteRevalidar', token, 'IMPORTAR', function (ctx) { var r = Lotes.revalidar(ctx, String(loteId), req && req.archivos ? req.archivos.map(String) : null); var d = Lotes.detalle(String(loteId)); d.revalidados = r.revalidados; d.noAccesibles = r.noAccesibles; return d; },
    { accion: 'LOTE_REVALIDACION', entidad: 'LOTE', entidadIdFn: function () { return loteId; } });
}
function api_loteAprobar(token, loteId, req) {
  return apiRun_('api_loteAprobar', token, 'APROBAR_IMPORTACION', function (ctx) {
    req = req || {};
    var r = Lotes.aprobar(ctx, String(loteId), req.todos ? null : (req.archivos || []).map(String), req.confirmacion);
    Jobs.runInline(r.trabajo, 50000);
    var d = Lotes.detalle(String(loteId)); d.encolados = r.elegibles; return d;
  }, { accion: 'LOTE_APROBACION_SOLICITADA', entidad: 'LOTE', entidadIdFn: function () { return loteId; }, detalleFn: function (d) { return { elegibles: d.encolados }; } });
}
function api_loteCancelar(token, loteId, motivo) {
  return apiRun_('api_loteCancelar', token, 'IMPORTAR', function (ctx) { var r = Lotes.cancelar(ctx, String(loteId), motivo); var d = Lotes.detalle(String(loteId)); d.cancelacion = r; return d; },
    { accion: 'LOTE_CANCELADO', entidad: 'LOTE', entidadIdFn: function () { return loteId; }, detalleFn: function (d) { return d.cancelacion; } });
}
function api_loteReanudar(token, loteId) {
  return apiRun_('api_loteReanudar', token, 'IMPORTAR', function (ctx) { Lotes.reanudar(ctx, String(loteId)); return Lotes.detalle(String(loteId)); },
    { accion: 'LOTE_REANUDADO', entidad: 'LOTE', entidadIdFn: function () { return loteId; } });
}
function api_loteResumen(token, loteId) {
  return apiRun_('api_loteResumen', token, 'IMPORTAR', function () { Lotes.sincronizar(String(loteId)); return Lotes.resumenCsv(String(loteId)); },
    { accion: 'LOTE_RESUMEN_DESCARGADO', entidad: 'LOTE', entidadIdFn: function () { return loteId; }, detalleFn: function (d) { return { filas: d.filas }; } });
}
