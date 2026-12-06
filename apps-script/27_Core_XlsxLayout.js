/**
 * Core_XlsxLayout — define el contenido del Excel exportado (independiente del
 * escritor). Apps Script lo escribe en una hoja de cálculo temporal y la
 * exporta a .xlsx real (Drive API v3 export). Las pruebas locales lo escriben
 * con openpyxl para revisión.
 * Política: el Excel contiene VALORES calculados por el motor (no fórmulas),
 * idénticos al centavo a los del dashboard y del PDF del mismo manifiesto.
 * Importes = número (lempiras con 2 decimales); porcentajes = fracción con
 * formato 0.00 %; N/D = texto.
 */
var XlsxLayout = (function () {
  'use strict';
  var FMT = { MONEDA: '"L "#,##0.00;"-L "#,##0.00;"L "0.00', PCT: '0.00%', TEXTO: '@', ENTERO: '0' };

  function money_(c) { return c === null || c === undefined ? 'N/D' : c / 100; }
  function pct_(v) { return v === null || v === undefined ? 'N/D' : v / 100; }

  function cmpSheet_(nombre, tab, headers, cols, notas) {
    var filas = [[tab.titulo], [], headers];
    var fmts = [];
    var all = tab.filas.concat([tab.total]);
    all.forEach(function (r) { filas.push(cols.map(function (c) { return c.v(r); })); });
    cols.forEach(function (c, j) { if (c.fmt) fmts.push({ fila: 4, col: j + 1, nfilas: all.length, ncols: 1, formato: FMT[c.fmt] }); });
    filas.push([]);
    (notas || []).forEach(function (n) { filas.push([n]); });
    return { nombre: nombre, filas: filas, formatos: fmts, encabezados: [3], titulo: 1, totalFila: 3 + all.length, anchos: [34].concat(cols.slice(1).map(function () { return 22; })), congelar: 3 };
  }

  function notas_(tab) {
    var n = [];
    tab.filas.concat([tab.total]).forEach(function (r) { if (r.motivoND) n.push(r.nombre + ': ' + r.motivoND); });
    var refs = {};
    tab.filas.forEach(function (r) { if (r.baseOrigen === 'REFERENCIA') refs[r.baseEtiqueta] = true; });
    Object.keys(refs).forEach(function (k) { n.push('Base — ' + k); });
    return n;
  }

  /**
   * @param {Object} dash DashboardModel.build
   * @param {Object} ctx {reporteId, emitidoEnTexto, responsable, manifiesto, datosSeleccionados: [[...]], titulo}
   */
  function build(dash, ctx) {
    var sheets = [];
    var res = [['Plataforma de Control de Ingresos MSPS — ' + ctx.titulo], [], ['ID reporte', ctx.reporteId], ['Snapshot', ctx.snapshotId || ''], ['Emitido', ctx.emitidoEnTexto], ['Responsable', ctx.responsable], ['Motor', APP_INFO.motorCalculo], ['Plantilla', APP_INFO.plantillaExcel], [], ['Alcance']];
    dash.alcance.forEach(function (a) { res.push(['', a]); });
    res.push([]); res.push(['Indicador', 'Valor', 'Detalle']);
    var kStart = res.length + 1;
    dash.kpis.forEach(function (k) { res.push([k.titulo, k.valor, k.nd || k.detalle]); });
    res.push([]); res.push(['Advertencias']);
    (dash.advertencias || []).forEach(function (a) { res.push(['', a]); });
    sheets.push({ nombre: 'Resumen', filas: res, formatos: [{ fila: kStart, col: 2, nfilas: dash.kpis.length, ncols: 1, formato: FMT.TEXTO }], encabezados: [kStart - 1], titulo: 1, anchos: [32, 40, 70] });

    var cmpCols = [
      { v: function (r) { return r.nombre; } },
      { v: function (r) { return money_(r.base); }, fmt: 'MONEDA' },
      { v: function (r) { return money_(r.actual); }, fmt: 'MONEDA' },
      { v: function (r) { return pct_(r.metaLograda); }, fmt: 'PCT' },
      { v: function (r) { return pct_(r.variacion); }, fmt: 'PCT' },
      { v: function (r) { return money_(r.diferencia); }, fmt: 'MONEDA' },
      { v: function (r) { return r.baseEtiqueta || ''; } }
    ];
    var cmpHead = function (b, a) { return ['Unidad', b, a, 'Meta lograda (%)', 'Variación interanual (%)', 'Diferencia (L)', 'Origen de la base']; };
    if (dash.mensual) sheets.push(cmpSheet_('Mensual', dash.mensual, cmpHead('Base (mismo mes año base)', 'Actual'), cmpCols, notas_(dash.mensual)));
    if (dash.acumulado) sheets.push(cmpSheet_('Acumulado', dash.acumulado, cmpHead('Base acumulada', 'Acumulado actual'), cmpCols, notas_(dash.acumulado).concat(dash.acumulado.incompleto ? ['Acumulado incompleto: faltan ' + Periods.describeMonths(dash.acumulado.mesesFaltantes)] : [])));
    if (dash.metaAnual) sheets.push(cmpSheet_('Meta anual', dash.metaAnual,
      ['Unidad', 'Meta anual (total ene–dic año anterior)', 'Acumulado actual', 'Avance (%)', 'Diferencia acum − meta (L)', 'Pendiente (L)', 'Origen de la meta'],
      [cmpCols[0], cmpCols[1], cmpCols[2], cmpCols[3], cmpCols[5], { v: function (r) { return money_(r.pendiente); }, fmt: 'MONEDA' }, cmpCols[6]], notas_(dash.metaAnual)));
    if (dash.periodoSeleccionado) sheets.push(cmpSheet_('Periodo seleccionado', dash.periodoSeleccionado, cmpHead('Mismos meses año base', 'Total del periodo'), cmpCols, notas_(dash.periodoSeleccionado)));
    if (dash.ajuste) {
      var aj = { titulo: dash.ajuste.titulo, filas: dash.ajuste.filas.slice(0, -1), total: dash.ajuste.filas[dash.ajuste.filas.length - 1] };
      var s = cmpSheet_('Ajuste', aj, ['Unidad', 'Power BI', 'Tesorería', 'Tesorería − BI (L)', 'Motivo N/D'], [
        { v: function (r) { return r.nombre; } }, { v: function (r) { return money_(r.bi); }, fmt: 'MONEDA' },
        { v: function (r) { return money_(r.tesoreria); }, fmt: 'MONEDA' }, { v: function (r) { return money_(r.ajuste); }, fmt: 'MONEDA' },
        { v: function (r) { return r.motivoND || ''; } }], dash.ajuste.avisos);
      if (dash.ajuste.cobertura) {
        s.filas.push([]); s.filas.push(['Tributos solo en Tesorería', 'Unidad', 'Código', 'Etiqueta', 'Importe']);
        dash.ajuste.cobertura.soloT.forEach(function (x) { s.filas.push(['', x.unidadId, x.codigo, x.etiqueta, x.fmt]); });
        s.filas.push(['Tributos solo en BI', 'Unidad', 'Código', 'Etiqueta', 'Importe']);
        dash.ajuste.cobertura.soloBI.forEach(function (x) { s.filas.push(['', x.unidadId, x.codigo, x.etiqueta, x.fmt]); });
      }
      sheets.push(s);
    }
    // Datos por mes/unidad (solo unidades filtradas). Se separan los del periodo elegido de los
    // meses usados únicamente como respaldo de cálculo (acumulado enero–M o meta anual).
    var head = ['Propósito', 'Lado', 'Año', 'Mes', 'Unidad', 'Importe (L)', 'Fuente', 'Importación', 'Etiqueta del periodo', 'Selección'];
    var datos = ctx.datosSeleccionados || [];
    var periodo = datos.filter(function (r) { return r[0] === 'PERIODO_SELECCIONADO' || r[0] === 'BASE_PERIODO'; });
    var respaldo = datos.filter(function (r) { return !(r[0] === 'PERIODO_SELECCIONADO' || r[0] === 'BASE_PERIODO'); });
    var dsP = [['Datos del periodo seleccionado (' + dash.alcance.filter(function (a) { return /^Unidades|^Mes|^Meses/.test(a); }).join(' · ') + ')'], [], head].concat(periodo);
    sheets.push({ nombre: 'Datos del periodo', filas: dsP, formatos: [{ fila: 4, col: 6, nfilas: Math.max(1, periodo.length), ncols: 1, formato: FMT.MONEDA }], encabezados: [3], titulo: 1, anchos: [24, 7, 7, 6, 8, 20, 13, 30, 30, 12], congelar: 3 });
    var dsR = [['Respaldo de cálculo — meses usados solo para calcular el acumulado enero–M y la meta anual (no forman parte del periodo seleccionado)'], [], head].concat(respaldo);
    sheets.push({ nombre: 'Respaldo de cálculo', filas: dsR, formatos: [{ fila: 4, col: 6, nfilas: Math.max(1, respaldo.length), ncols: 1, formato: FMT.MONEDA }], encabezados: [3], titulo: 1, anchos: [26, 7, 7, 6, 8, 20, 13, 30, 30, 12], congelar: 3 });

    var mf = ctx.manifiesto || {};
    var fu = [['Fuentes, versiones y metodología'], [], ['Importación', 'Fuente', 'Año', 'Archivo', 'SHA-256', 'Recepción', 'Corte', 'Corte certificado', 'Revisión', 'Aprobada']];
    (mf.versiones || []).forEach(function (v) { fu.push([v.importId, v.fuente, v.anio, v.archivo, v.hash, v.recepcion, v.corte || 'N/D', v.corteCertificado ? 'Sí' : 'No', v.revision, v.aprobadoEn]); });
    fu.push([]);
    ['Meta lograda = A ÷ B × 100; Variación = (A − B) ÷ B × 100; Diferencia = A − B. Base 0 → porcentaje N/D.',
      'Los porcentajes de los totales son cocientes de importes totales, nunca suma o promedio de porcentajes.',
      'Importes calculados en centavos enteros (redondeo único por celda fuente, mitad alejándose de cero). El Excel contiene valores del motor, no fórmulas.',
      'Meses no cubiertos por un cierre no son ingreso cero. Acumulados incompletos se rotulan como tales.',
      'Cada recepción BI es una fotografía: no se suma a otras recepciones.'].forEach(function (t) { fu.push([t]); });
    fu.push([]); fu.push(['Manifiesto (JSON canónico)']);
    var json = Manifest.canonical(mf);
    for (var i = 0; i < json.length; i += 40000) fu.push([json.slice(i, i + 40000)]);
    sheets.push({ nombre: 'Fuentes y metodología', filas: fu, formatos: [], encabezados: [3], titulo: 1, anchos: [26, 12, 8, 40, 30, 12, 12, 10, 8, 20] });
    return { hojas: sheets, formatos: FMT };
  }

  return { build: build, FMT: FMT };
})();
