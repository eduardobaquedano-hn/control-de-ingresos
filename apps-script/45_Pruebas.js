/**
 * Pruebas EN GOOGLE (ejecutar desde el editor como propietario). Resultados en
 * la hoja PRUEBAS (PASS/FAIL + evidencia + ms). Estas son las pruebas que
 * acreditan el comportamiento real de Google (conversión Drive v3, Sheets,
 * PDF de Apps Script, exportación XLSX, tiempos). Las pruebas locales del
 * paquete NO sustituyen esta ejecución.
 */

function registrarPrueba_(suite, id, nombre, ok, evidencia, ms) {
  Repo.table('PRUEBAS').append([{ ts: Util.nowIso(), suite: suite, id: id, nombre: nombre, estado: ok ? 'PASS' : 'FAIL', evidencia: String(evidencia).slice(0, 4000), ms: ms || 0 }]);
  console.log((ok ? 'PASS ' : 'FAIL ') + id + ' ' + nombre + ' — ' + evidencia + (ms ? ' (' + ms + ' ms)' : ''));
}

/**
 * Aceptación con los archivos reales en Drive (deben estar en la carpeta Entrada).
 * @param {string} idTesoreria ID del XLSX de prueba en Drive
 * @param {string} idBI ID del XLSX de prueba en Drive
 * @param {boolean=} cargarReferencias true para cargar las referencias del PDF ejemplo y verificar porcentaje esperado
 */
function pruebasAceptacionGoogle(idTesoreria, idBI, cargarReferencias) {
  Access.requireOwnerContext('pruebasAceptacionGoogle');
  var S = 'ACEPTACION_GOOGLE', owner = Session.getEffectiveUser().getEmail().toLowerCase();
  var tok = Access.createSession(owner, 'PRUEBA_EDITOR').token;
  var fixture = JSON.parse(PropertiesService.getScriptProperties().getProperty('ACEPTACION_ESPERADA_JSON') || 'null');
  if (!fixture) throw new Error('Configura ACEPTACION_ESPERADA_JSON para los XLSX de prueba.');
  var esperado = fixture.unidades;
  var t0, r;
  function imp(id, fecha) {
    t0 = Date.now(); r = api_importarDesdeDrive(tok, { id: id, fechaRecepcion: fecha });
    var ms = Date.now() - t0;
    if (!r.ok) throw new Error(r.error.mensaje);
    var x = r.data.resultados[0];
    if (x.error) throw new Error(x.error);
    if (x.trabajo && x.trabajo.estado !== 'LISTO') Jobs.runInline(x.trabajo.id, 240000);
    return { importId: x.importId, ms: ms, duplicado: x.duplicado };
  }
  try {
    var it = imp(idTesoreria, '2026-09-10');
    registrarPrueba_(S, 'G-01', 'Importación XLSX Tesorería (conversión Drive v3 + parseo) ≤ 60 s', it.ms <= 60000 || it.duplicado, it.importId + (it.duplicado ? ' (ya existía)' : ''), it.ms);
    var p = api_obtenerPreview(tok, it.importId).data;
    var okT = p.fuente === 'TESORERIA' && p.anio === 2026 && p.mesesCubiertos.join() === '1,2,3,4,5,6,7,8' && p.totales[7].f === fixture.tesoreriaMes;
    registrarPrueba_(S, 'G-02', 'Previsualización Tesorería en Google (fuente, año, meses, total agosto)', okT, JSON.stringify({ fuente: p.fuente, anio: p.anio, meses: p.mesesCubiertos, totalAgo: p.totales[7] && p.totales[7].f, errores: p.importacion.errores }));
    if (p.importacion.estado !== 'APROBADA') { t0 = Date.now(); r = api_aprobarImportacion(tok, it.importId, {}); registrarPrueba_(S, 'G-03', 'Aprobación (escritura + commit)', r.ok && r.data.trabajo.estado === 'LISTO', JSON.stringify(r.ok ? r.data.trabajo : r.error), Date.now() - t0); }
    var ib = imp(idBI, '2026-10-01');
    registrarPrueba_(S, 'G-04', 'Importación XLSX Power BI ≤ 60 s', ib.ms <= 60000 || ib.duplicado, ib.importId, ib.ms);
    var pb = api_obtenerPreview(tok, ib.importId).data;
    registrarPrueba_(S, 'G-05', 'BI: año del pie, meses 1–9, total septiembre', pb.anio === 2026 && pb.mesesCubiertos.length === 9 && pb.totales[8].f === fixture.biMes, JSON.stringify({ anio: pb.anio, meses: pb.mesesCubiertos, sep: pb.totales[8] && pb.totales[8].f }));
    if (pb.importacion.estado !== 'APROBADA') api_aprobarImportacion(tok, ib.importId, { aceptarCorteNoCertificado: true });
    if (cargarReferencias) api_adminCargarReferenciasPDF(tok);

    var f = { modoA: 'CIERRE_OFICIAL', anio: 2026, mes: 8, incluirAjuste: true, ajusteBiId: ib.importId };
    t0 = Date.now(); r = api_generarDashboard(tok, f, 1); var msFrio = Date.now() - t0;
    var d = r.data.dash, ok6 = true, ev = [];
    d.mensual.filas.forEach(function (x) { var e = esperado[x.unidadId]; if (x.actualFmt !== 'L ' + e[0]) { ok6 = false; ev.push(x.unidadId + ' mes ' + x.actualFmt); } });
    d.acumulado.filas.forEach(function (x) { var e = esperado[x.unidadId]; if (x.actualFmt !== 'L ' + e[1]) { ok6 = false; ev.push(x.unidadId + ' acum ' + x.actualFmt); } });
    ok6 = ok6 && d.mensual.total.actualFmt === fixture.tesoreriaMes && d.acumulado.total.actualFmt === fixture.tesoreriaAcum;
    registrarPrueba_(S, 'G-06', 'Sección 6: agosto y enero–agosto por unidad y total (Google)', ok6, ev.join('; ') || 'coinciden al centavo', msFrio);
    var aj = d.ajuste;
    registrarPrueba_(S, 'G-07', 'Ajuste retrospectivo BI vs Tesorería total', !!aj && aj.filas[aj.filas.length - 1].ajusteFmt === fixture.ajuste, aj ? aj.filas[aj.filas.length - 1].ajusteFmt : 'sin ajuste');
    if (cargarReferencias) registrarPrueba_(S, 'G-08', 'Meta anual porcentaje esperado (referencia PDF)', d.metaAnual.total.metaLogradaFmt === fixture.metaPct, d.metaAnual.total.metaLogradaFmt + ' ' + d.metaAnual.total.diferenciaFmt);
    var tiempos = [];
    for (var i = 0; i < 20; i++) { t0 = Date.now(); api_generarDashboard(tok, f, i + 2); tiempos.push(Date.now() - t0); }
    tiempos.sort(function (a, b) { return a - b; });
    registrarPrueba_(S, 'G-09', 'Dashboard cacheado p95 ≤ 2 s (servidor, sin red del navegador)', tiempos[18] <= 2000, 'p50 ' + tiempos[10] + ' ms · p95 ' + tiempos[18] + ' ms · frío ' + msFrio + ' ms', tiempos[18]);

    t0 = Date.now(); r = api_solicitarReporte(tok, { tipo: 'MUNICIPAL', formato: 'PDF', filtros: f, requestId: 'acept-pdf-' + Date.now() });
    var jp = r.ok ? r.data.trabajo : null;
    registrarPrueba_(S, 'G-10', 'PDF municipal generado en Google ≤ 60 s (revisar visualmente)', !!jp && jp.estado === 'LISTO', jp ? JSON.stringify(jp.resultado || jp.error) : JSON.stringify(r.error), Date.now() - t0);
    t0 = Date.now(); r = api_solicitarReporte(tok, { tipo: 'MUNICIPAL', formato: 'XLSX', filtros: f, requestId: 'acept-xlsx-' + Date.now() });
    var jx = r.ok ? r.data.trabajo : null;
    registrarPrueba_(S, 'G-11', 'XLSX municipal exportado (Drive v3 export) ≤ 60 s', !!jx && jx.estado === 'LISTO', jx ? JSON.stringify(jx.resultado || jx.error) : JSON.stringify(r.error), Date.now() - t0);
    if (jx && jx.estado === 'LISTO') {
      var rep = Repo.table('REPORTES_GENERADOS').find('id', jx.resultado.reporteId);
      var back = DriveStore.convertToSheet(rep.archivoId, 'verificacion_' + rep.nombreArchivo);
      var sh = SpreadsheetApp.openById(back).getSheetByName('Meta anual');
      var tot = sh.getRange(10, 1, 1, 4).getValues()[0];
      var okX = Math.round(tot[2] * 100) === d.metaAnual.total.actual && typeof tot[2] === 'number';
      registrarPrueba_(S, 'G-12', 'XLSX reabierto: totales numéricos = dashboard al centavo', okX, JSON.stringify(tot));
      DriveStore.trashTemp(back);
    }
    var cons = consistencyCheck_(2026);
    registrarPrueba_(S, 'G-13', 'Consistencia (commit, sumas, vigentes únicas)', !cons.problemas.some(function (x) { return x.tipo !== 'HUERFANAS'; }), JSON.stringify(cons.problemas).slice(0, 1000));
  } catch (e) {
    registrarPrueba_(S, 'G-ERR', 'Ejecución interrumpida', false, e.message);
  } finally { Audit.flush(); }
  return 'Ver hoja PRUEBAS';
}

/**
 * PRESUPUESTO POR FASES Y CANCELACIÓN EN GOOGLE (v0.1.2). Requiere datos aprobados
 * (ejecute antes pruebasAceptacionGoogle). Ejecuta reportes de dashboard POR TRAMOS (opción de
 * diagnóstico fasesMax=1: cada ejecución completa una fase nueva y pausa, igual que al agotar el presupuesto).
 * Mide la duración REAL de cada tramo (conversión PDF, exportación XLSX, Charts, Drive) para
 * calibrar MARGEN_FASE_MS: una llamada individual a Google no puede interrumpirse.
 * Las exportaciones de prueba quedan como reportes PERSONALES del propietario.
 */
function pruebaPresupuestoYCancelacionGoogle() {
  Access.requireOwnerContext('pruebaPresupuestoYCancelacionGoogle');
  var S = 'PRESUPUESTO_GOOGLE', owner = Session.getEffectiveUser().getEmail().toLowerCase();
  var tok = Access.createSession(owner, 'PRUEBA_EDITOR').token;
  try {
    var last = Query.latestCut();
    if (!last) throw new Error('Requiere al menos una importación aprobada (ejecute antes pruebasAceptacionGoogle).');
    var r = api_generarDashboard(tok, { modoA: last.fuente === 'TESORERIA' ? 'CIERRE_OFICIAL' : 'CONSOLIDADO', anio: last.anio, mes: last.mes }, 1);
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    var snap = Snapshot.load(r.data.dash.snapshotId, { email: owner, permisos: {} });
    var snapFileId = Snapshot.persist(snap);
    var margen = Config.getNum('MARGEN_FASE_MS');
    var encolar = function (formato, etiqueta) {
      return Jobs.enqueue('GENERAR_REPORTE', { tipo: 'DASHBOARD', formato: formato, snapshotId: snap.id, snapshotFileId: snapFileId, usuario: owner, nombreUsuario: 'Prueba de presupuesto', borrador: false },
        'REP:' + owner + ':prueba-' + etiqueta + '-' + Date.now(), owner).job;
    };
    var salidas = function (jobId) {
      Repo.resetMemo();
      var regs = Repo.table('REPORTES_GENERADOS').where(function (x) { return x.trabajoId === jobId; });
      var n = 0;
      if (regs[0]) { var it = DriveStore.path('Reportes', [String(snap.filtros.anio), Periods.pad2(snap.filtros.mes || 0)]).getFilesByName(regs[0].nombreArchivo); while (it.hasNext()) if (!it.next().isTrashed()) n++; }
      return { regs: regs.length, archivos: n, reg: regs[0] || {} };
    };
    var porTramos = function (j, alPausar) {
      var tramos = [], maxMs = 0, nombres = {};
      for (var k = 0; k < 15 && (j.estado === 'PENDIENTE' || j.estado === 'PROCESANDO'); k++) {
        var antes = j.paso, t0 = Date.now();
        j = Jobs.runInline(j.id, 270000, { fasesMax: 1 });
        var ms = Date.now() - t0; maxMs = Math.max(maxMs, ms);
        tramos.push(antes + ' → ' + j.paso + ' (' + ms + ' ms)');
        var o = salidas(j.id); if (o.reg.nombreArchivo) nombres[o.reg.nombreArchivo] = true;
        if (j.estado === 'PENDIENTE' && alPausar) { var x = alPausar(j); if (x) j = x; }
      }
      return { j: j, tramos: tramos, maxMs: maxMs, nombres: Object.keys(nombres) };
    };

    // P-01 PDF por tramos: un único reporte lógico, un archivo y el mismo nombre reservado
    var a = porTramos(encolar('PDF', 'tramos-pdf'));
    var oa = salidas(a.j.id);
    registrarPrueba_(S, 'P-01', 'PDF por tramos (una fase por ejecución): LISTO, 1 reporte lógico, 1 archivo, mismo nombre, ≥ 3 pausas', a.j.estado === 'LISTO' && oa.regs === 1 && oa.archivos === 1 && a.nombres.length === 1 && a.tramos.length >= 4, a.tramos.join(' | '));
    // P-02 calibración: la fase real más lenta (una por ejecución) debe caber en MARGEN_FASE_MS
    registrarPrueba_(S, 'P-02', 'Fase real más lenta ≤ MARGEN_FASE_MS (' + margen + ' ms)', Math.max(a.maxMs, 0) <= margen, 'máximo ' + a.maxMs + ' ms (PDF). Si FAIL: suba MARGEN_FASE_MS por encima de la fase más lenta medida.', a.maxMs);
    // P-03 pausa ANTES del commit + cancelación → CANCELADO sin archivo
    var jc = Jobs.runInline(encolar('PDF', 'cancelar').id, 270000, { fasesMax: 1 });
    var okPausa = jc.estado === 'PENDIENTE' && !Jobs.commitIniciado(jc);
    var jx = okPausa ? Jobs.cancel(jc.id, owner) : jc, oc = salidas(jc.id);
    registrarPrueba_(S, 'P-03', 'Pausa antes del commit + cancelar → CANCELADO, sin archivo final', okPausa && jx.estado === 'CANCELADO' && oc.archivos === 0 && (oc.regs === 0 || oc.reg.estado === 'CANCELADO'), JSON.stringify({ pausa: jc.paso, final: jx.estado, archivos: oc.archivos }));
    // P-04 XLSX: si pausa DESPUÉS del commit, cancelar se rechaza y termina con un único archivo
    var rechazos = [];
    var b = porTramos(encolar('XLSX', 'tramos-xlsx'), function (j) {
      if (!Jobs.commitIniciado(j)) return null;
      try { Jobs.cancel(j.id, owner); rechazos.push('ACEPTADA (incoherente)'); } catch (e) { rechazos.push(e.codigo); }
      return null;
    });
    var ob = salidas(b.j.id);
    registrarPrueba_(S, 'P-04', 'XLSX por tramos: commitIniciado se conserva en pausas; cancelar tras el commit se rechaza; 1 archivo', b.j.estado === 'LISTO' && ob.archivos === 1 && rechazos.length > 0 && rechazos.every(function (x) { return x === 'NO_CANCELABLE'; }), b.tramos.join(' | ') + ' · cancelaciones tras commit: ' + (rechazos.join(',') || 'no hubo pausa posterior al commit'), b.maxMs);
  } catch (e) {
    registrarPrueba_(S, 'P-ERR', 'Ejecución interrumpida', false, e.message);
  } finally { Audit.flush(); }
  return 'Ver hoja PRUEBAS';
}

/**
 * Volumen SINTÉTICO (separado de los datos reales): 10 años × (36 BI + 12 cierres) × 6 unidades.
 * Mide el motor en memoria y la lectura/escritura por bloques en un libro temporal propio
 * que se envía a la papelera al terminar. No toca las hojas de datos reales.
 */
function pruebaVolumenSintetico() {
  Access.requireOwnerContext('pruebaVolumenSintetico');
  var S = 'SINTETICO', imports = [], aggs = [], y0 = 2017, id = 0;
  for (var y = y0; y < y0 + 10; y++) {
    for (var k = 0; k < 48; k++) {
      var fuente = k < 12 ? 'TESORERIA' : 'POWERBI', mesU = fuente === 'TESORERIA' ? k + 1 : Math.min(12, Math.floor((k - 12) / 3) + 1);
      var iid = 'SYN-' + (++id);
      imports.push({ id: iid, fuente: fuente, anio: y, estado: 'APROBADA', commitOk: true, fechaRecepcion: y + '-' + Periods.pad2(mesU) + '-' + Periods.pad2(1 + (k % 3) * 9), revision: k + 1, aprobadoEn: y + '-' + Periods.pad2(mesU) + '-28T10:00:00', mesUltimo: mesU, mesesCubiertos: Periods.range(1, mesU) });
      for (var m = 1; m <= mesU; m++) ['CAT', 'CPM', 'GM', 'IP', 'PC', 'PMU'].forEach(function (u, j) { aggs.push({ importId: iid, fuente: fuente, anio: y, mes: m, unidadId: u, centavos: 100000000 * (j + 1) + m * 1000 + k }); });
    }
  }
  var cat = Catalog.build(), t0 = Date.now(), times = [];
  var ctx = { imports: imports, aggs: aggs, selecciones: [] };
  for (var q = 0; q < 20; q++) {
    var yy = y0 + 1 + (q % 9), t1 = Date.now();
    var A = Selection.resolveYear(ctx, { modo: q % 2 ? 'CONSOLIDADO' : 'CIERRE_OFICIAL', anio: yy });
    var B = Selection.resolveYear(ctx, { modo: 'CIERRE_OFICIAL', anio: yy - 1 });
    Calc.compute({ catalogo: cat, anio: yy, anioBase: yy - 1, mes: 1 + (q % 12), A: A, B: B, META: B, referencias: [] });
    times.push(Date.now() - t1);
  }
  times.sort(function (a, b) { return a - b; });
  registrarPrueba_(S, 'SYN-01', 'Motor en memoria: ' + imports.length + ' importaciones, ' + aggs.length + ' agregados; 20 consultas', true, 'p50 ' + times[10] + ' ms · p95 ' + times[18] + ' ms', times[18]);
  var ss = SpreadsheetApp.create('MSPS_PRUEBA_SINTETICA_' + Util.nowIso().replace(/[^0-9]/g, ''));
  var f = DriveApp.getFileById(ss.getId()); f.setDescription(DriveStore.TAG_TEMP); f.moveTo(DriveStore.folder('Temporales'));
  try {
    var sh = ss.getSheets()[0];
    var rows = aggs.map(function (a) { return [a.importId, a.fuente, String(a.anio), String(a.mes), a.unidadId, String(a.centavos), 'SUMA_DETALLE', '1', '{}']; });
    sh.insertRowsAfter(sh.getMaxRows(), rows.length);
    t0 = Date.now();
    Util.chunks(rows, 5000).forEach(function (part, i) { sh.getRange(2 + i * 5000, 1, part.length, 9).setValues(part); });
    SpreadsheetApp.flush();
    var msW = Date.now() - t0;
    t0 = Date.now(); var back = sh.getRange(2, 1, rows.length, 9).getValues(); var msR = Date.now() - t0;
    registrarPrueba_(S, 'SYN-02', 'Escritura por bloques de ' + rows.length + ' filas (libro sintético temporal)', true, msW + ' ms', msW);
    registrarPrueba_(S, 'SYN-03', 'Lectura en un bloque de ' + back.length + ' filas', back.length === rows.length, msR + ' ms (referencia: un año real ≈ 3.5 mil filas de agregados)', msR);
  } finally { DriveStore.trashTemp(ss.getId()); }
  return 'Ver hoja PRUEBAS';
}

/**
 * CONCURRENCIA REAL EN GOOGLE (§6). Programa N ejecuciones simultáneas (disparadores
 * de un solo uso sobre el manejador PRIVADO pruebaConcurrenciaEjecutar_). Cada
 * ejecución: (1) toma una sesión de la lista, (2) consulta el dashboard y
 * (3) ESCRIBE K registros con ID único en PRUEBAS (append bajo bloqueo, uno a uno,
 * intercalándose con las demás ejecuciones), K eventos de auditoría y una
 * actualización de su propia fila de control. La aceptación NO es "las consultas
 * respondieron": pruebaConcurrenciaVerificar() compara número esperado de
 * registros, IDs exactos, duplicados y sobrescrituras.
 * Requiere usuarios ADMIN/GERENTE activos. Al final: pruebaConcurrenciaLimpiar().
 */
var CONC_PROP_ = 'MSPS_PRUEBA_CONCURRENCIA';
function pruebaConcurrenciaProgramar(ejecuciones, registrosPorEjecucion) {
  Access.requireOwnerContext('pruebaConcurrenciaProgramar');
  var plan = concPlan_(ejecuciones, registrosPorEjecucion);
  for (var j = 0; j < plan.n; j++) ScriptApp.newTrigger('pruebaConcurrenciaEjecutar_').timeBased().after(60 * 1000).create();
  return 'Corrida ' + plan.run + ': ' + plan.n + ' ejecuciones programadas para ~1 min (' + plan.k + ' registros c/u). ' +
    'Espere 3–5 min, ejecute pruebaConcurrenciaVerificar() y luego pruebaConcurrenciaLimpiar().';
}
function concPlan_(n, k) {
  n = Math.max(2, Math.min(Number(n) || 5, 10)); k = Math.max(1, Math.min(Number(k) || 20, 100));
  var us = Repo.table('USUARIOS_ROLES').where(function (u) { return u.activo && Access.rolValido(u.rol); });
  if (!us.length) throw new Error('No hay usuarios activos con rol válido.');
  var run = 'CONC-' + Utilities.formatDate(new Date(), Config.TZ, 'yyyyMMddHHmmss') + '-' + Utilities.getUuid().slice(0, 6);
  var slots = [];
  for (var i = 0; i < n; i++) {
    var u = us[i % us.length];
    slots.push({ w: i + 1, email: u.email, rol: u.rol, token: Access.createSession(u.email, 'PRUEBA_CONCURRENCIA').token });
  }
  // Fila de control por ejecución (se actualiza al final: detecta sobrescritura de filas vecinas).
  Repo.table('PRUEBAS').append(slots.map(function (s) { return { ts: Util.nowIso(), suite: 'CONC_CONTROL', id: run + '-W' + s.w, nombre: 'Control ejecución ' + s.w, estado: 'PENDIENTE', evidencia: '', ms: 0 }; }));
  // El plan va a la caché (tokens de sesión: nunca a Properties ni a la hoja); los metadatos sin tokens a Properties.
  CacheService.getScriptCache().put('conc:slots:' + run, JSON.stringify(slots), 3600);
  PropertiesService.getScriptProperties().setProperty(CONC_PROP_, JSON.stringify({ run: run, n: n, k: k, creado: Util.nowIso(), tomados: 0 }));
  return { run: run, n: n, k: k };
}
/** Manejador PRIVADO (solo como disparador o desde la simulación). */
function pruebaConcurrenciaEjecutar_(e) {
  var props = PropertiesService.getScriptProperties();
  var mine = null, plan = null;
  Util.withLock(function () {
    plan = JSON.parse(props.getProperty(CONC_PROP_) || 'null');
    if (!plan) return;
    var cache = CacheService.getScriptCache(), key = 'conc:slots:' + plan.run;
    var arr = JSON.parse(cache.get(key) || '[]');
    mine = arr.shift() || null;
    cache.put(key, JSON.stringify(arr), 3600);
    if (mine) { plan.tomados++; props.setProperty(CONC_PROP_, JSON.stringify(plan)); }
  }, 30000);
  if (!mine) return;
  var t0 = Date.now(), errores = [];
  // (1) consulta
  var last = Query.latestCut() || { anio: Number(Utilities.formatDate(new Date(), Config.TZ, 'yyyy')), mes: 1 };
  var r = api_generarDashboard(mine.token, { modoA: 'CONSOLIDADO', anio: last.anio, mes: last.mes }, 1);
  if (!r.ok) errores.push('dashboard: ' + JSON.stringify(r.error));
  var msDash = Date.now() - t0;
  // (2) escrituras intercaladas, una a una (cada append toma y suelta el bloqueo)
  for (var i = 1; i <= plan.k; i++) {
    var id = plan.run + '-W' + mine.w + '-R' + ('000' + i).slice(-3);
    try { Repo.table('PRUEBAS').append([{ ts: Util.nowIso(), suite: 'CONC_ESCRITURA', id: id, nombre: 'Registro concurrente', estado: 'PASS', evidencia: JSON.stringify({ run: plan.run, w: mine.w, i: i, email: mine.email }), ms: 0 }]); }
    catch (err) { errores.push(id + ': ' + err.message); }
    Audit.log({ accion: 'PRUEBA_CONCURRENCIA', email: mine.email, rol: mine.rol, entidad: 'PRUEBA', entidadId: id, detalle: { run: plan.run, w: mine.w, i: i } });
    if (i % 5 === 0) Audit.flush();
  }
  Audit.flush();
  // (3) actualización de la fila de control propia (lectura fresca + localización por clave bajo bloqueo)
  try {
    Repo.resetMemo();
    var tb = Repo.table('PRUEBAS'), row = tb.find('id', plan.run + '-W' + mine.w);
    if (!row) throw new Error('fila de control no encontrada');
    row.estado = errores.length ? 'FAIL' : 'PASS';
    row.evidencia = JSON.stringify({ email: mine.email, rol: mine.rol, msDash: msDash, ms: Date.now() - t0, errores: errores.slice(0, 5) });
    row.ms = Date.now() - t0;
    tb.update(row);
  }
  catch (err2) { console.error('Control W' + mine.w + ': ' + err2.message); }
}
/** Verificación objetiva de la última corrida: conteos, IDs exactos, duplicados y sobrescrituras. */
function pruebaConcurrenciaVerificar(run) {
  Access.requireOwnerContext('pruebaConcurrenciaVerificar');
  return concVerificar_(run);
}
function concVerificar_(run) {
  Repo.resetMemo();
  var plan = JSON.parse(PropertiesService.getScriptProperties().getProperty(CONC_PROP_) || 'null');
  if (!plan || (run && plan.run !== run)) throw new Error('No hay una corrida de concurrencia registrada' + (run ? ' con ID ' + run : '') + '.');
  var S = 'CONCURRENCIA', all = Repo.table('PRUEBAS').all();
  var reg = all.filter(function (x) { return x.suite === 'CONC_ESCRITURA' && String(x.id).indexOf(plan.run + '-') === 0; });
  var ctl = all.filter(function (x) { return x.suite === 'CONC_CONTROL' && String(x.id).indexOf(plan.run + '-') === 0; });
  var esperados = {}, n = 0;
  for (var w = 1; w <= plan.n; w++) for (var i = 1; i <= plan.k; i++) { esperados[plan.run + '-W' + w + '-R' + ('000' + i).slice(-3)] = { w: w, i: i }; n++; }
  var vistos = {}, dup = [], extra = [], corruptos = [];
  reg.forEach(function (x) {
    if (vistos[x.id]) dup.push(x.id); vistos[x.id] = true;
    if (!esperados[x.id]) { extra.push(x.id); return; }
    var ev; try { ev = JSON.parse(x.evidencia); } catch (e) { ev = null; }
    if (!ev || ev.run !== plan.run || ev.w !== esperados[x.id].w || ev.i !== esperados[x.id].i) corruptos.push(x.id);   // contenido de otra fila = sobrescritura
  });
  var faltan = Object.keys(esperados).filter(function (k) { return !vistos[k]; });
  registrarPrueba_(S, 'CONC-01', 'Ejecuciones que tomaron turno = programadas (' + plan.n + ')', plan.tomados === plan.n, 'tomados ' + plan.tomados + ' de ' + plan.n);
  registrarPrueba_(S, 'CONC-02', 'Registros escritos = esperados (' + n + ')', reg.length === n, 'encontrados ' + reg.length);
  registrarPrueba_(S, 'CONC-03', 'IDs exactos: ninguno faltante, duplicado ni ajeno', !faltan.length && !dup.length && !extra.length, JSON.stringify({ faltan: faltan.slice(0, 10), nFaltan: faltan.length, duplicados: dup.slice(0, 10), ajenos: extra.slice(0, 10) }));
  registrarPrueba_(S, 'CONC-04', 'Sin sobrescrituras (contenido de cada fila corresponde a su ID)', !corruptos.length, corruptos.length ? corruptos.slice(0, 10).join(', ') : 'contenido coherente en ' + reg.length + ' filas');
  var ctlOk = ctl.length === plan.n && ctl.every(function (x) { return x.estado === 'PASS'; });
  registrarPrueba_(S, 'CONC-05', 'Filas de control actualizadas por su propia ejecución (sin pérdida de update)', ctlOk, ctl.map(function (x) { return x.id.split('-').pop() + ':' + x.estado; }).join(' '));
  // Auditoría: eventos del run en el mes actual (y el anterior si la corrida cruzó el cambio de mes)
  var hoy = new Date(), aud = [], meses = {};
  meses[plan.creado.slice(0, 7)] = true; meses[Util.nowIso().slice(0, 7)] = true;
  Object.keys(meses).forEach(function (ym) {
    var t = Repo.auditoria(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)));
    aud = aud.concat(t.all().filter(function (a) { return a.accion === 'PRUEBA_CONCURRENCIA' && String(a.entidadId).indexOf(plan.run + '-') === 0; }));
  });
  var audIds = {}; aud.forEach(function (a) { audIds[a.entidadId] = (audIds[a.entidadId] || 0) + 1; });
  var audFalt = Object.keys(esperados).filter(function (k) { return !audIds[k]; }), audDup = Object.keys(audIds).filter(function (k) { return audIds[k] > 1; });
  registrarPrueba_(S, 'CONC-06', 'Auditoría: ' + n + ' eventos, sin pérdidas ni duplicados (pendientes en búfer: ' + Audit.pendingCount() + ', perdidos: ' + Audit.lostCount() + ')',
    !audFalt.length && !audDup.length && Audit.lostCount() === 0, 'eventos ' + aud.length + ' · faltan ' + audFalt.length + ' · duplicados ' + audDup.length);
  var cons = consistencyCheck_(Number(Utilities.formatDate(hoy, Config.TZ, 'yyyy')));
  registrarPrueba_(S, 'CONC-07', 'Consistencia de datos financieros tras la corrida', !cons.problemas.some(function (x) { return x.tipo !== 'HUERFANAS'; }), JSON.stringify(cons.problemas).slice(0, 800));
  Audit.flush();
  var res = { run: plan.run, esperados: n, encontrados: reg.length, faltan: faltan.length, duplicados: dup.length, sobrescritos: corruptos.length, controles: ctl.length, eventosAuditoria: aud.length };
  console.log(JSON.stringify(res));
  return res;
}
/** Equivalente en la simulación local: ejecuta los manejadores como "ejecuciones" y verifica igual. No acredita Google. */
function pruebaConcurrenciaSimulada_(n, k) {
  concPlan_(n || 5, k || 6);
  var plan = JSON.parse(PropertiesService.getScriptProperties().getProperty(CONC_PROP_));
  for (var j = 0; j < plan.n; j++) pruebaConcurrenciaEjecutar_({});
  return concVerificar_(plan.run);
}
function pruebaConcurrenciaLimpiar() {
  Access.requireOwnerContext('pruebaConcurrenciaLimpiar');
  var n = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'pruebaConcurrenciaEjecutar_' || t.getHandlerFunction() === 'pruebaConcurrenciaEjecutar') { ScriptApp.deleteTrigger(t); n++; } });
  PropertiesService.getScriptProperties().deleteProperty(CONC_PROP_);
  return n + ' disparadores de prueba eliminados (los registros CONC_* quedan en PRUEBAS como evidencia).';
}
