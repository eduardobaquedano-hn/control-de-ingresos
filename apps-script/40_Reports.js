/**
 * Reports — reporte municipal estándar (PDF/XLSX), exportaciones de dashboard y
 * conciliación (PDF/XLSX/CSV) — v0.1.1.
 *  - Exportan EXACTAMENTE un snapshot generado en servidor (46_Snapshot.gs).
 *  - Generación por FASES IDEMPOTENTES con ID de reporte estable por trabajo:
 *    RESERVA (nombre/versión bajo lock) → MANIFIESTO → GRÁFICA → PUBLICACIÓN
 *    (archivo final, nombre único reservado: si ya existe se reutiliza) → REGISTRO.
 *    Una interrupción en cualquier punto y su reintento producen UN solo reporte
 *    lógico y UN solo archivo final. Cancelación permitida antes de publicar.
 *  - Visibilidad: MUNICIPAL = COMPARTIDO (ambos roles activos lo listan y descargan);
 *    exportaciones de dashboard/conciliación = PERSONAL (autor y Administrador).
 *  - BORRADOR/GENERADO/EMITIDO: EMITIDO es una marca institucional opcional del
 *    Administrador; no condiciona la generación ni la descarga.
 */

function api_solicitarReporte(token, req) {
  req = req || {};
  var permiso = req.tipo === 'MUNICIPAL' ? 'GENERAR_REPORTE_MUNICIPAL' : 'EXPORTAR';
  return apiRun_('api_solicitarReporte', token, permiso, function (ctx) {
    var formato = ['PDF', 'XLSX', 'CSV'].indexOf(req.formato) >= 0 ? req.formato : 'PDF';
    var tipo, snap;
    if (req.tipo === 'MUNICIPAL') {
      tipo = 'MUNICIPAL';
      if (formato === 'CSV') throw appError_('FORMATO', 'El reporte municipal estándar se genera en PDF o Excel.');
      var raw = req.filtros || {};
      var nf = Manifest.normalizeFilters({ modoA: raw.modoA, modoB: 'CIERRE_OFICIAL', anio: raw.anio, mes: raw.mes, incluirAjuste: true, ajusteBiId: raw.ajusteBiId, ajusteTId: raw.ajusteTId, consulta: raw.consulta, asOf: raw.asOf }, Query.catalog(), Util.todayIso());
      if (!nf.ok) throw appError_('FILTROS', nf.errores.join(' '));
      if (!nf.f.mes) throw appError_('FILTROS', 'Indique el mes del reporte municipal.');
      // Reporte oficial: siempre seis unidades y sus comparativas oficiales (selección explícita de este tipo de reporte).
      snap = Snapshot.create(Snapshot.compute(nf.f, { cobertura: true, usuario: ctx.email, tipo: 'REPORTE_MUNICIPAL', plantilla: formato === 'XLSX' ? APP_INFO.plantillaExcel : APP_INFO.plantillaReporte }), 'MUNICIPAL', ctx.email);
      var dash = snap.dash;
      if (!dash.acumulado || dash.acumulado.total.actual === null) {
        throw appError_('DATOS_INCOMPLETOS', 'No hay datos completos para el reporte municipal de ' + Periods.nombreMes(nf.f.mes) + ' ' + nf.f.anio + ' con la fuente seleccionada: ' + (dash.acumulado ? 'faltan ' + Periods.describeMonths(dash.acumulado.mesesFaltantes) : 'sin datos') + '.');
      }
    } else {
      snap = Snapshot.load(String(req.snapshotId || ''), ctx);
      tipo = snap.tipo === 'CONCILIACION' ? 'CONCILIACION' : 'DASHBOARD';
    }
    var snapFileId = Snapshot.persist(snap);
    var reqId = String(req.requestId || Util.uuid()).slice(0, 60);
    var q = Jobs.enqueue('GENERAR_REPORTE', { tipo: tipo, formato: formato, snapshotId: snap.id, snapshotFileId: snapFileId, usuario: ctx.email, nombreUsuario: ctx.nombre, borrador: false },
      'REP:' + ctx.email + ':' + reqId, ctx.email);
    var j = q.existente ? q.job : Jobs.runInline(q.job.id, 270000);
    return { trabajo: Jobs.publicView(j), existente: q.existente, snapshotId: snap.id, huella: snap.huella.slice(0, 16) };
  }, { accion: 'EXPORTACION_SOLICITADA', entidad: 'REPORTE', detalleFn: function (d) { return { tipo: req.tipo, formato: req.formato, snapshot: d.snapshotId, huella: d.huella, trabajo: d.trabajo && d.trabajo.id }; } });
}

/** Busca o crea el registro lógico del reporte (reserva de nombre/versión bajo lock). */
function reserveReport_(reporteId, job, snap, p, base, ext) {
  return Util.withLock(function () {
    var t = Repo.table('REPORTES_GENERADOS');
    var ex = t.find('id', reporteId);
    if (ex) return ex;
    var nombre = nextVersionName_(base, ext);
    var row = { id: reporteId, tipo: p.tipo, formato: p.formato, archivoId: '', nombreArchivo: nombre, manifiestoId: '', manifiestoHash: '', filtros: snap.filtros,
      autor: p.usuario, creadoEn: Util.nowIso(), plantilla: p.formato === 'XLSX' ? APP_INFO.plantillaExcel : APP_INFO.plantillaReporte, motor: APP_INFO.motorCalculo,
      estado: 'EN_PROCESO', trabajoId: job.id, bytes: 0, hashArchivo: '', graficaId: '', renderGrafica: '', nota: p.origen || '',
      snapshotId: snap.id, visibilidad: p.tipo === 'MUNICIPAL' ? 'COMPARTIDO' : 'PERSONAL', fase: 'RESERVADO' };
    t.append([row]);
    t.invalidate();
    return t.find('id', reporteId);
  });
}

function setReportFields_(reporteId, fields) {
  Util.withLock(function () {
    var t = Repo.table('REPORTES_GENERADOS'), r = t.find('id', reporteId);
    if (!r) throw appError_('NO_EXISTE', 'Registro de reporte inexistente: ' + reporteId);
    Object.keys(fields).forEach(function (k) { r[k] = fields[k]; });
    t.update(r);
  });
}

/**
 * Generación de reporte por FASES idempotentes con PRESUPUESTO de tiempo (v0.1.2).
 *   SNAPSHOT (solo procesos automáticos) → RESERVA → MANIFIESTO → GRÁFICA (PDF) →
 *   [commit] PUBLICACIÓN (PDF/XLSX/CSV) → REGISTRO
 * Antes de cada fase costosa se comprueba ctl.timeLeft() contra MARGEN_FASE_MS. Si no alcanza,
 * se guarda el progreso (checkpoint combinado: reporteId, snapshot, commitIniciado…) y el trabajo
 * vuelve a PENDIENTE; la reanudación reutiliza snapshot, ID, reserva (mismo nombre _vNN),
 * manifiesto, gráfica y archivo final ya creados (búsqueda por nombre determinista).
 * Una llamada individual a Google (conversión PDF, exportación XLSX, Charts) NO puede
 * interrumpirse: el margen debe cubrirla y su duración real se valida en Google.
 */
function jobGenerarReporte_(job, ctl) {
  var p = job.payload, cp = job.checkpoint || {};
  var reporteId = cp.reporteId || ('REP-' + String(job.id).replace(/^JOB-/, ''));
  var margen = Math.max(5000, Config.getNum('MARGEN_FASE_MS') || 45000);
  var avance = false, fasesNuevas = 0, progresoInicial = Number(job.progreso) || 0, snapFileId = p.snapshotFileId || cp.snapshotFileId;
  function cpBase(extra) { return Object.assign({ reporteId: reporteId, snapshotFileId: snapFileId }, extra || {}); }
  // Avance = completar una fase MÁS ALLÁ de donde quedó la ejecución anterior (repetir una reserva idempotente no cuenta).
  function fase(progreso, paso, extra) {
    var nueva = progreso > progresoInicial;
    ctl.checkpoint(progreso, paso, cpBase(Object.assign({ fase: paso }, nueva ? { pausasSinAvance: 0 } : {}, extra || {})));
    if (nueva) { avance = true; fasesNuevas++; }
  }
  /** true si NO hay tiempo para iniciar `nombreFase`: deja el trabajo en pausa con su progreso. */
  function sinTiempo(nombreFase, progreso) {
    var porTramos = ctl.fasesMax && fasesNuevas >= ctl.fasesMax;
    if (ctl.timeLeft() >= margen && !porTramos) return false;
    var c = job.checkpoint || {};
    // Pausa "sin avance": ninguna fase completada en una ejecución que tenía presupuesto suficiente.
    var sinAvance = (!avance && ctl.budgetMs >= 2 * margen) ? (c.pausasSinAvance || 0) + 1 : (c.pausasSinAvance || 0);
    if (sinAvance > 3) throw appError_('PRESUPUESTO', 'El reporte no avanza: la fase ' + nombreFase + ' no cabe en el presupuesto (MARGEN_FASE_MS=' + margen + ', presupuesto ' + ctl.budgetMs + ' ms). Revise PRESUPUESTO_TRABAJO_MS / MARGEN_FASE_MS.');
    ctl.checkpoint(progreso, 'EN PAUSA antes de ' + nombreFase + (porTramos ? ' (diagnóstico por tramos)' : ' (presupuesto de tiempo)'), cpBase({ pausaAntesDe: nombreFase, pausas: (c.pausas || 0) + 1, pausasSinAvance: sinAvance }));
    return true;
  }
  var PAUSA = { done: false, pausa: true };
  try {
    // 0. Snapshot fijo del trabajo (procesos automáticos: se calcula UNA vez y se conserva)
    if (!snapFileId) {
      if (sinTiempo('SNAPSHOT', 2)) return PAUSA;
      var nf = Manifest.normalizeFilters(p.filtros, Query.catalog(), Util.todayIso());
      if (!nf.ok) throw appError_('FILTROS', nf.errores.join(' '));
      var snap0 = Snapshot.create(Snapshot.compute(nf.f, { cobertura: true, usuario: p.usuario, tipo: 'REPORTE_MUNICIPAL', plantilla: APP_INFO.plantillaReporte }), 'MUNICIPAL', p.usuario);
      snapFileId = Snapshot.persist(snap0);
      fase(5, 'SNAPSHOT');
    }
    var snap = DriveStore.readJson(snapFileId);
    var f = snap.filtros, dash = snap.dash;
    if (p.tipo === 'MUNICIPAL' && (!dash.acumulado || dash.acumulado.total.actual === null)) throw appError_('DATOS_INCOMPLETOS', 'Datos incompletos para el reporte municipal.');

    // 1. RESERVA del nombre/versión y del registro lógico (idempotente por reporteId: no consume otra versión)
    var fuenteTag = f.modoA === 'CIERRE_OFICIAL' ? 'Tesoreria' : f.modoA === 'AVANCE_BI' ? 'BI' : f.modoA === 'CONSOLIDADO' ? 'Consolidado' : 'Seleccion';
    var pref = p.tipo === 'MUNICIPAL' ? 'Ingresos_MSPS_' : p.tipo === 'CONCILIACION' ? 'Conciliacion_MSPS_' : 'Dashboard_MSPS_';
    var base = pref + f.anio + '_' + Periods.pad2(f.mes || 0) + '_' + fuenteTag;
    var ext = p.formato === 'PDF' ? 'pdf' : p.formato === 'XLSX' ? 'xlsx' : 'csv';
    var rep = reserveReport_(reporteId, job, snap, p, base, ext);
    if (rep.estado === 'CANCELADO') throw appError_('CANCELADO', 'El reporte fue cancelado.');
    var nombre = rep.nombreArchivo;
    fase(15, 'RESERVADO');

    // 2. MANIFIESTO (archivo con nombre determinista; reutilizable)
    if (sinTiempo('MANIFIESTO', 15)) return PAUSA;
    var man = JSON.parse(JSON.stringify(snap.manifiesto));
    man.id = reporteId; man.snapshotId = snap.id; man.snapshotHuella = snap.huella; man.tipo = p.tipo; man.formato = p.formato;
    man.plantilla = p.formato === 'XLSX' ? APP_INFO.plantillaExcel : APP_INFO.plantillaReporte;
    var manJson = Manifest.canonical(man), manHash = Util.sha256Hex(manJson);
    var manFolder = DriveStore.path('Manifiestos', [String(f.anio)]);
    var manName = reporteId + '_manifiesto.json';
    var manFile = DriveStore.findFileByName(manFolder, manName) || manFolder.createFile(Utilities.newBlob(manJson, 'application/json', manName));
    Util.withLock(function () {
      var tm = Repo.table('MANIFIESTOS');
      if (!tm.find('id', reporteId)) tm.append([{ id: reporteId, hash: manHash, tipo: p.tipo, creadoEn: Util.nowIso(), usuario: p.usuario, json: manJson.length < 45000 ? manJson : '(ver archivo ' + manFile.getId() + ')' }]);
    });
    if (rep.fase === 'RESERVADO') setReportFields_(reporteId, { manifiestoId: manFile.getId(), manifiestoHash: manHash, fase: 'MANIFIESTO' });
    fase(30, 'MANIFIESTO');

    // 3. GRÁFICA (solo PDF; nombre determinista; reutilizable)
    var g = { render: 'NO_APLICA' };
    if (p.formato === 'PDF') {
      if (sinTiempo('GRAFICA', 30)) return PAUSA;
      g = chartAsset_(dash, reporteId, f.anio);
      fase(45, 'GRAFICA');
    }

    // 4. PUBLICACIÓN. La comprobación de tiempo va ANTES del commit (pausa aún cancelable).
    //    El checkpoint de commit verifica atómicamente la cancelación; desde aquí no se cancela.
    //    El nombre reservado es único: si el archivo ya existe (interrupción entre crear y
    //    registrar, o pausa posterior al commit), se reutiliza; nunca se crea un segundo.
    var folder = DriveStore.path('Reportes', [String(f.anio), Periods.pad2(f.mes || 0)]);
    var file = DriveStore.findFileByName(folder, nombre);
    if (!file) {
      if (sinTiempo('PUBLICACION', 50)) return PAUSA;
      fase(55, 'PUBLICANDO', { commitIniciado: true });
      var responsable = Config.get('RESPONSABLE_REPORTE') || p.nombreUsuario || p.usuario;
      var meta = reportMeta_(dash, f, snap, reporteId, responsable, man);
      var blob;
      if (p.formato === 'PDF') {
        var assets = { logoDataUri: DriveStore.logoDataUri(false), logoSecundarioDataUri: DriveStore.logoDataUri(true), chartImgDataUri: g.dataUri || null, chartHtml: g.dataUri ? null : ReportHtml.chartHtmlFallback(dash) };
        var html = p.tipo === 'MUNICIPAL' ? ReportHtml.municipal(dash, meta, assets) : ReportHtml.dashboard(dash, meta, assets);
        blob = htmlToPdf_(html, nombre);
      } else if (p.formato === 'XLSX') {
        blob = buildXlsx_(dash, snap, meta, nombre, reporteId, ctl, margen);
        if (!blob) { ctl.checkpoint(65, 'EN PAUSA antes de EXPORTAR_XLSX (presupuesto de tiempo)', cpBase({ pausaAntesDe: 'EXPORTAR_XLSX', pausas: ((job.checkpoint || {}).pausas || 0) + 1 })); return PAUSA; }
      } else {
        blob = Utilities.newBlob(buildCsv_(dash, snap, man), 'text/csv', nombre);
      }
      file = DriveStore.findFileByName(folder, nombre) || folder.createFile(blob.setName(nombre));
      file.setDescription('MSPS ' + reporteId + ' · manifiesto ' + manHash.slice(0, 16) + ' · ' + APP_INFO.version);
      fase(80, 'PUBLICADO', { commitIniciado: true, archivoId: file.getId() });
    } else if (!Jobs.commitIniciado(job)) {
      // Archivo ya publicado por una ejecución anterior interrumpida: se registra (el commit queda marcado).
      fase(80, 'PUBLICADO', { commitIniciado: true, archivoId: file.getId() });
    }

    // 5. REGISTRO (idempotente)
    if (sinTiempo('REGISTRO', 80)) return PAUSA;
    var bytes = file.getBlob().getBytes();
    setReportFields_(reporteId, { archivoId: file.getId(), bytes: bytes.length, hashArchivo: Util.sha256Bytes(bytes), graficaId: g.fileId || '', renderGrafica: g.render || '',
      estado: p.borrador ? 'BORRADOR' : 'GENERADO', fase: 'PUBLICADO', manifiestoId: manFile.getId(), manifiestoHash: manHash });
    Audit.log({ accion: 'EXPORTACION_GENERADA', entidad: 'REPORTE', entidadId: reporteId, email: p.usuario, detalle: { tipo: p.tipo, formato: p.formato, archivo: nombre, snapshot: snap.id, manifiesto: manHash.slice(0, 16), versiones: man.versiones.map(function (v) { return v.importId; }), render: g.render, intento: (job.intentos || 0) + 1, pausas: (job.checkpoint || {}).pausas || 0 } });
    return { done: true, resultado: { reporteId: reporteId, nombreArchivo: nombre, formato: p.formato, bytes: bytes.length, snapshotId: snap.id, pausas: (job.checkpoint || {}).pausas || 0 } };
  } catch (e) {
    if (e.codigo === 'CANCELADO') {
      try { setReportFields_(reporteId, { estado: 'CANCELADO', fase: 'CANCELADO' }); } catch (e2) { /* sin reserva aún */ }
      DriveStore.trashOwnTemps(reporteId);
    }
    throw e;
  }
}

function nextVersionName_(base, ext) {
  var n = 0;
  Repo.table('REPORTES_GENERADOS').all().forEach(function (r) {
    var m = new RegExp('^' + base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '_v(\\d+)\\.' + ext + '$').exec(r.nombreArchivo);
    if (m) n = Math.max(n, Number(m[1]));
  });
  return base + '_v' + (n + 1 < 10 ? '0' : '') + (n + 1) + '.' + ext;
}

function reportMeta_(dash, f, snap, reporteId, responsable, man) {
  var mesN = Periods.nombreMes(f.mes);
  var corte = '', fuenteTexto = '';
  var cov = (dash.cobertura || [])[f.mes - 1] || {};
  if (f.modoA === 'CIERRE_OFICIAL') { corte = 'CIERRE AL ' + Periods.daysInMonth(f.anio, f.mes) + ' DE ' + mesN.toUpperCase() + ' DEL ' + f.anio; fuenteTexto = 'Datos de Tesorería (cierre oficial)'; }
  else if (f.modoA === 'AVANCE_BI') { corte = 'AVANCE PROVISIONAL BI ' + (cov.etiqueta || ''); fuenteTexto = 'Datos provisionales de Power BI'; }
  else if (f.modoA === 'CONSOLIDADO') { corte = 'CONSOLIDADO DISPONIBLE · ' + mesN + ': ' + (cov.etiqueta || 'sin datos'); fuenteTexto = 'Datos consolidados: Tesorería (meses cerrados) + Power BI (meses abiertos)'; }
  else { corte = 'REPORTE ÚNICO SELECCIONADO · ' + (cov.etiqueta || ''); fuenteTexto = 'Datos de una importación seleccionada'; }
  if (f.consulta === 'A_FECHA') corte += ' · DATOS COMO SE CONOCÍAN AL ' + Periods.fmtFecha(f.asOf);
  return {
    reporteId: reporteId, emitidoEnTexto: Util.fmtTexto(new Date()), responsable: responsable,
    titulo: (snap.tipo === 'CONCILIACION' ? 'Conciliación BI vs Tesorería ' : 'Reporte de ingresos ') + mesN + ' ' + f.anio, subtitulo: 'MES DE ' + mesN.toUpperCase() + ' DEL ' + f.anio,
    corteTexto: corte, fuenteTexto: fuenteTexto, corteCorto: f.modoA === 'CIERRE_OFICIAL' ? 'al ' + Periods.daysInMonth(f.anio, f.mes) : (cov.parcial ? 'avance' : 'BI'),
    fuentesTexto: man.versiones.map(function (v) { return v.fuente + ' ' + v.importId + ' (rec. ' + Periods.fmtFecha(v.recepcion) + ')'; }).join('; '),
    anio: f.anio, anioBase: f.anioBase, anioMeta: f.anio - 1, mesNombre: mesN, versiones: man.versiones, snapshotId: snap.id, alcance: dash.alcance
  };
}

/** Gráfica persistente con nombre determinista (se reutiliza en reintentos). */
function chartAsset_(dash, reporteId, anio) {
  if (!dash.metaAnual) return { render: 'SIN_GRAFICA' };
  var modo = Config.get('GRAFICA_PDF') || 'CHARTS_PNG';
  if (modo === 'HTML') return { render: 'HTML_CONFIGURADO' };
  var folder = DriveStore.path('Graficas', [String(anio)]);
  if (modo === 'SVG' && dash.charts && dash.charts.metaAnual) {
    var nameS = reporteId + '_grafica.svg';
    var sf = DriveStore.findFileByName(folder, nameS) || folder.createFile(Utilities.newBlob(dash.charts.metaAnual, 'image/svg+xml', nameS));
    return { fileId: sf.getId(), dataUri: 'data:image/svg+xml;base64,' + Utilities.base64Encode(sf.getBlob().getBytes()), render: 'SVG' };
  }
  var nameP = reporteId + '_grafica.png';
  var exist = DriveStore.findFileByName(folder, nameP);
  if (exist) return { fileId: exist.getId(), dataUri: 'data:image/png;base64,' + Utilities.base64Encode(exist.getBlob().getBytes()), render: 'CHARTS_PNG' };
  try {
    var anioT = anio;
    var dt = Charts.newDataTable()
      .addColumn(Charts.ColumnType.STRING, 'Unidad')
      .addColumn(Charts.ColumnType.NUMBER, 'Acumulado ' + anioT)
      .addColumn(Charts.ColumnType.NUMBER, 'Meta anual ' + (anioT - 1));
    dash.metaAnual.filas.forEach(function (r) {
      dt.addRow([r.nombre + '  (' + r.metaLogradaFmt + ')', r.actual === null ? 0 : r.actual / 100, r.base === null ? 0 : r.base / 100]);
    });
    var chart = Charts.newBarChart().setDataTable(dt.build())
      .setColors(['#FF6B3D', '#3B4048']).setDimensions(1100, 560)
      .setTitle('Ingresos acumulados ' + anioT + ' vs meta anual ' + (anioT - 1) + ' — Cumplimiento total ' + dash.metaAnual.total.metaLogradaFmt)
      .setLegendPosition(Charts.Position.TOP)
      .setOption('hAxis.format', '#,##0').setOption('fontName', 'Arial').setOption('chartArea', { left: 260, top: 60, width: '65%', height: '80%' })
      .build();
    var png = chart.getAs('image/png').setName(nameP);
  } catch (e) {
    // Solo la falla del SERVICIO Charts activa el respaldo HTML.
    console.warn('Charts no disponible, se usa respaldo HTML: ' + e.message);
    return { render: 'HTML_RESPALDO', error: e.message };
  }
  // La escritura en Drive queda FUERA del try: una falla aquí es transitoria y debe reintentar la fase
  // (el reintento encuentra el archivo por su nombre determinista y no lo duplica).
  var file = folder.createFile(png);
  return { fileId: file.getId(), dataUri: 'data:image/png;base64,' + Utilities.base64Encode(png.getBytes()), render: 'CHARTS_PNG' };
}

/** Escribe el layout en una hoja temporal propia (nombre determinista) y la exporta como .xlsx real. */
/** Devuelve el blob XLSX, o null si no queda tiempo para la exportación (el temporal se descarta y se rehace al reanudar). */
function buildXlsx_(dash, snap, meta, nombre, reporteId, ctl, margen) {
  DriveStore.trashOwnTemps(reporteId); // un reintento descarta su temporal anterior
  var layout = XlsxLayout.build(dash, { reporteId: meta.reporteId, emitidoEnTexto: meta.emitidoEnTexto, responsable: meta.responsable, manifiesto: snap.manifiesto, titulo: meta.titulo, datosSeleccionados: snap.datos, snapshotId: snap.id });
  var ss = SpreadsheetApp.create('TMP_' + reporteId);
  var file = DriveApp.getFileById(ss.getId());
  file.setDescription(DriveStore.TAG_TEMP + ' ' + reporteId);
  file.moveTo(DriveStore.folder('Temporales'));
  try {
    var first = ss.getSheets()[0];
    layout.hojas.forEach(function (h, i) {
      var sh = i === 0 ? first.setName(h.nombre) : ss.insertSheet(h.nombre);
      var ncols = h.filas.reduce(function (m, r) { return Math.max(m, r.length); }, 1);
      var grid = h.filas.map(function (r) { var x = r.slice(); while (x.length < ncols) x.push(''); return x.map(function (v) { return typeof v === 'string' && /^[=+\-@]/.test(v) ? "'" + v : v; }); });
      if (grid.length > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), grid.length - sh.getMaxRows());
      if (ncols > sh.getMaxColumns()) sh.insertColumnsAfter(sh.getMaxColumns(), ncols - sh.getMaxColumns());
      sh.getRange(1, 1, grid.length, ncols).setValues(grid);
      (h.formatos || []).forEach(function (fm) { sh.getRange(fm.fila, fm.col, fm.nfilas, fm.ncols).setNumberFormat(fm.formato); });
      (h.encabezados || []).forEach(function (r) { sh.getRange(r, 1, 1, ncols).setFontWeight('bold').setBackground('#3B4048').setFontColor('#FFFFFF'); });
      if (h.titulo) sh.getRange(h.titulo, 1).setFontWeight('bold').setFontSize(13);
      if (h.totalFila) sh.getRange(h.totalFila, 1, 1, ncols).setFontWeight('bold').setBackground('#1A1E23').setFontColor('#FFFFFF');
      (h.anchos || []).forEach(function (w, j) { sh.setColumnWidth(j + 1, Math.round(w * 7)); });
      if (h.congelar) sh.setFrozenRows(h.congelar);
      if (h.nombre === 'Meta anual' && dash.metaAnual) {
        var n = dash.metaAnual.filas.length;
        var ch = sh.newChart().asBarChart().addRange(sh.getRange(3, 1, n + 1, 3)).setPosition(h.filas.length + 3, 1, 0, 0)
          .setOption('title', 'Acumulado vs meta anual').setOption('colors', ['#3B4048', '#FF6B3D']).setOption('width', 900).setOption('height', 420).build();
        sh.insertChart(ch);
      }
    });
    SpreadsheetApp.flush();
    if (ctl && margen && ctl.timeLeft() < margen) return null;
    if (ctl) ctl.checkpoint(70, 'EXPORTANDO_XLSX', { reporteId: reporteId, commitIniciado: true });
    return DriveStore.exportXlsxBlob(ss.getId(), nombre);
  } finally {
    DriveStore.trashTemp(ss.getId());
  }
}

function buildCsv_(dash, snap, man) {
  var rows = [['# Exportación CSV del snapshot ' + snap.id + ' — alcance: ' + (dash.alcance || []).join(' · ')]];
  rows.push(['# Tablas de la vista (solo unidades filtradas)']);
  rows.push(['Tabla', 'Unidad', 'Actual_L', 'Base_L', 'Diferencia_L', 'MetaLograda_pct', 'Variacion_pct', 'Nota']);
  ['mensual', 'acumulado', 'metaAnual', 'periodoSeleccionado'].forEach(function (k) {
    if (!dash[k]) return;
    dash[k].filas.concat([dash[k].total]).forEach(function (r) {
      rows.push([k, r.nombre, r.actual === null ? 'N/D' : r.actual / 100, r.base === null ? 'N/D' : r.base / 100, r.diferencia === null ? 'N/D' : r.diferencia / 100,
        r.metaLograda === null ? 'N/D' : Math.round(r.metaLograda * 100) / 100, r.variacion === null ? 'N/D' : Math.round(r.variacion * 100) / 100, r.motivoND || '']);
    });
  });
  if (dash.ajuste) dash.ajuste.filas.forEach(function (r) { rows.push(['ajuste', r.nombre, r.tesoreria === null ? 'N/D' : r.tesoreria / 100, r.bi === null ? 'N/D' : r.bi / 100, r.ajuste === null ? 'N/D' : r.ajuste / 100, '', '', 'Tesorería − BI']); });
  rows.push([]);
  rows.push(['# Datos por mes/unidad. PERIODO_SELECCIONADO/BASE_PERIODO = periodo elegido; RESPALDO_* = meses usados solo para calcular acumulado o meta anual']);
  rows.push(['Proposito', 'Lado', 'Año', 'Mes', 'Unidad', 'Importe_L', 'Fuente', 'Importacion', 'Etiqueta', 'Seleccion']);
  (snap.datos || []).forEach(function (r) { rows.push(r); });
  rows.push([]); rows.push(['Manifiesto', man.id || '', 'snapshot', snap.id, 'motor', APP_INFO.motorCalculo]);
  return CsvSafe.build(rows);
}

/** HTML → PDF en servidor. Renderer configurable: HTML_BLOB (por defecto) o DOCS (A4 horizontal garantizado). */
function htmlToPdf_(html, nombre) {
  var renderer = Config.get('RENDER_PDF') || 'HTML_BLOB';
  if (renderer === 'DOCS') {
    var f = Drive.Files.create({ name: 'TMP_' + nombre, mimeType: 'application/vnd.google-apps.document', parents: [Config.folders().Temporales], description: DriveStore.TAG_TEMP }, Utilities.newBlob(html, 'text/html', nombre + '.html'));
    var doc = DocumentApp.openById(f.id);
    doc.getBody().setPageWidth(842).setPageHeight(595).setMarginTop(34).setMarginBottom(34).setMarginLeft(40).setMarginRight(40);
    doc.saveAndClose();
    var pdf = DriveApp.getFileById(f.id).getAs('application/pdf');
    DriveStore.trashTemp(f.id);
    return pdf.setName(nombre);
  }
  return Utilities.newBlob(html, 'text/html', nombre + '.html').getAs('application/pdf').setName(nombre);
}

function api_listarReportes(token, filtro) {
  return apiRun_('api_listarReportes', token, 'EXPORTAR', function (ctx) {
    filtro = filtro || {};
    var rows = Repo.table('REPORTES_GENERADOS').all().filter(function (r) { return reportVisible_(r, ctx) && r.estado !== 'CANCELADO'; });
    if (filtro.anio) rows = rows.filter(function (r) { return r.filtros && r.filtros.anio === Number(filtro.anio); });
    rows.sort(function (a, b) { return a.creadoEn < b.creadoEn ? 1 : -1; });
    var trabajos = Repo.table('TRABAJOS').where(function (j) { return j.tipo === 'GENERAR_REPORTE' && (j.responsable === ctx.email || ctx.permisos.ADMINISTRAR) && j.estado !== 'LISTO'; })
      .sort(function (a, b) { return a.creadoEn < b.creadoEn ? 1 : -1; }).slice(0, 20).map(Jobs.publicView);
    return {
      reportes: rows.slice(0, 200).map(function (r) { return { id: r.id, tipo: r.tipo, formato: r.formato, nombreArchivo: r.nombreArchivo, autor: r.autor, creadoEn: r.creadoEn, estado: r.estado, bytes: r.bytes, visibilidad: r.visibilidad || (r.tipo === 'MUNICIPAL' ? 'COMPARTIDO' : 'PERSONAL'), descargable: !!r.archivoId && r.fase !== 'RESERVADO', manifiestoHash: String(r.manifiestoHash).slice(0, 16), periodo: r.filtros ? Periods.nombreMes(r.filtros.mes) + ' ' + r.filtros.anio : '', modo: r.filtros ? r.filtros.modoA : '', renderGrafica: r.renderGrafica }; }),
      trabajos: trabajos
    };
  }, { auditar: false });
}

/** Política: MUNICIPAL = compartido con usuarios activos; exportaciones personales = autor y Administrador. */
function reportVisible_(r, ctx) {
  if (r.estado === 'EN_PROCESO' || r.estado === 'CANCELADO') return r.autor === ctx.email || !!ctx.permisos.ADMINISTRAR;
  if (ctx.permisos.ADMINISTRAR || r.autor === ctx.email) return true;
  var vis = r.visibilidad || (r.tipo === 'MUNICIPAL' ? 'COMPARTIDO' : 'PERSONAL');
  return vis === 'COMPARTIDO';
}

/** Entrega el archivo al navegador (la app NO comparte enlaces de Drive con usuarios de consulta). */
function api_descargarReporte(token, reporteId) {
  return apiRun_('api_descargarReporte', token, 'EXPORTAR', function (ctx) {
    var r = Repo.table('REPORTES_GENERADOS').find('id', String(reporteId));
    if (!r || !reportVisible_(r, ctx)) throw appError_('DENEGADO', 'Reporte inexistente o no autorizado.');
    if (!r.archivoId || r.estado === 'EN_PROCESO' || r.estado === 'CANCELADO') throw appError_('NO_DISPONIBLE', 'El reporte aún no está publicado.');
    var b = DriveApp.getFileById(r.archivoId).getBlob();
    var bytes = b.getBytes();
    if (bytes.length > Config.getNum('MAX_DESCARGA_MB') * 1048576) throw appError_('ARCHIVO_GRANDE', 'El archivo excede el tamaño entregable por la aplicación; solicite al Administrador el acceso en Drive.');
    if (Util.sha256Bytes(bytes) !== r.hashArchivo) throw appError_('INTEGRIDAD', 'El archivo almacenado no coincide con su huella registrada. Contacte al Administrador.');
    return { nombre: r.nombreArchivo, mimeType: b.getContentType(), base64: Utilities.base64Encode(bytes), bytes: bytes.length };
  }, { accion: 'ENLACE_ENTREGADO', entidad: 'REPORTE', entidadIdFn: function () { return reporteId; }, detalleFn: function (d) { return { archivo: d.nombre, bytes: d.bytes, nota: 'Contenido entregado al navegador; no confirma descarga completada.' }; } });
}

function api_registrarEvento(token, ev) {
  return apiRun_('api_registrarEvento', token, 'VER_DASHBOARD', function () { return { registrado: true }; }, {
    accion: ev && ev.tipo === 'CLIC_DESCARGA' ? 'CLIC_DESCARGA' : 'EVENTO_CLIENTE', entidad: 'REPORTE', entidadIdFn: function () { return String(ev && ev.reporteId || '').slice(0, 60); },
    detalleFn: function () { return { tipo: String(ev && ev.tipo || '').slice(0, 40), nota: 'Clic observado en la app (no confirma descarga completada).' }; }
  });
}

function api_emitirReporte(token, reporteId) {
  return apiRun_('api_emitirReporte', token, 'EMITIR_REPORTE', function (ctx) {
    var t = Repo.table('REPORTES_GENERADOS'), r = t.find('id', String(reporteId));
    if (!r) throw appError_('NO_EXISTE', 'Reporte inexistente.');
    if (r.tipo !== 'MUNICIPAL' || (r.estado !== 'BORRADOR' && r.estado !== 'GENERADO')) throw appError_('ESTADO', 'Solo se marcan como emitidos reportes municipales publicados.');
    r.estado = 'EMITIDO'; r.nota = (r.nota ? r.nota + ' · ' : '') + 'Emitido por ' + ctx.email + ' el ' + Util.nowIso();
    t.update(r);
    return { id: r.id, estado: r.estado };
  }, { accion: 'REPORTE_EMITIDO', entidad: 'REPORTE', entidadIdFn: function () { return reporteId; } });
}
