/**
 * Core_ReportHtml — HTML del reporte municipal estándar y del PDF de dashboard.
 * Se convierte a PDF en servidor (Apps Script: Blob HTML → PDF). Cada sección
 * es una página A4 horizontal con encabezado, tabla y pie (fecha de emisión,
 * página n de N, responsable, ID de reporte y referencias a fuentes).
 * UNA sola gráfica en el reporte estándar: acumulado vs meta anual.
 */
var ReportHtml = (function () {
  'use strict';
  var C = { coral: '#FF6B3D', carbon: '#1A1E23', urbano: '#3B4048', neutro: '#7A8089', claro: '#ECEFF2', blanco: '#FFFFFF' };

  function esc(s) { return String(s === null || s === undefined ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function sig(signo) { return signo > 0 ? '&#9650; ' : signo < 0 ? '&#9660; ' : ''; }

  function css_() {
    return [
      '@page { size: A4 landscape; margin: 12mm 14mm; }',
      'body { font-family: Inter, "Source Sans 3", Arial, Helvetica, sans-serif; color: ' + C.carbon + '; font-size: 10.5pt; margin: 0; }',
      'h1,h2,h3 { font-family: Montserrat, Poppins, Arial, Helvetica, sans-serif; margin: 0; }',
      '.page { page-break-after: always; }',
      '.page:last-child { page-break-after: auto; }',
      '.hdr { width: 100%; border-collapse: collapse; margin-bottom: 8pt; }',
      '.hdr td { vertical-align: middle; padding: 0; }',
      '.hdr .t { font-size: 9pt; color: ' + C.neutro + '; text-align: right; }',
      '.band { background: ' + C.carbon + '; color: #fff; padding: 7pt 10pt; font-size: 12.5pt; font-weight: bold; }',
      '.band span { color: ' + C.coral + '; }',
      '.sub { color: ' + C.urbano + '; font-size: 9.5pt; margin: 4pt 0 8pt 0; }',
      'table.data { width: 100%; border-collapse: collapse; margin-top: 4pt; }',
      'table.data thead { display: table-header-group; }',
      'table.data tr { page-break-inside: avoid; }',
      'table.data th { background: ' + C.urbano + '; color: #fff; font-size: 9.5pt; padding: 6pt 7pt; text-align: right; border: 1px solid ' + C.urbano + '; }',
      'table.data th:first-child { text-align: left; }',
      'table.data td { padding: 6pt 7pt; border: 1px solid #D5D9DE; text-align: right; white-space: nowrap; font-size: 10pt; }',
      'table.data td:first-child { text-align: left; font-weight: bold; white-space: normal; }',
      'table.data tr.alt td { background: ' + C.claro + '; }',
      'table.data tr.total td { background: ' + C.carbon + '; color: #fff; font-weight: bold; border-color: ' + C.carbon + '; }',
      '.nd { color: ' + C.neutro + '; font-style: italic; }',
      '.notes { font-size: 8.5pt; color: ' + C.urbano + '; margin-top: 6pt; }',
      '.notes li { margin-bottom: 2pt; }',
      '.foot { margin-top: 10pt; border-top: 2px solid ' + C.coral + '; padding-top: 4pt; font-size: 7.5pt; color: ' + C.neutro + '; width: 100%; border-collapse: collapse; }',
      '.foot td { padding: 2pt 0; vertical-align: top; }',
      '.cover { text-align: center; padding-top: 30pt; }',
      '.cover h1 { font-size: 26pt; letter-spacing: 1pt; margin-top: 18pt; }',
      '.cover h2 { font-size: 16pt; font-weight: normal; margin-top: 8pt; color: ' + C.urbano + '; }',
      '.cover .src { color: ' + C.coral + '; font-weight: bold; margin-top: 8pt; font-size: 11pt; }',
      '.cover .meta { margin: 22pt auto 0 auto; border-collapse: collapse; font-size: 9pt; color: ' + C.urbano + '; }',
      '.cover .meta td { padding: 3pt 10pt; text-align: left; border-bottom: 1px solid ' + C.claro + '; }',
      '.chart { text-align: center; margin-top: 4pt; }',
      '.kv { border-collapse: collapse; width: 100%; font-size: 8.5pt; }',
      '.kv td, .kv th { border: 1px solid #D5D9DE; padding: 3pt 5pt; text-align: left; vertical-align: top; }',
      '.kv th { background: ' + C.claro + '; }',
      '.warn { border-left: 3pt solid ' + C.coral + '; background: #FFF4EF; padding: 5pt 8pt; font-size: 8.5pt; margin: 6pt 0; }'
    ].join('\n');
  }

  function header_(assets, titulo) {
    return '<table class="hdr"><tr><td style="width:60%"><table style="border-collapse:collapse"><tr>' +
      (assets.logoDataUri ? '<td><img src="' + assets.logoDataUri + '" style="height:46px;width:auto" alt="Institución demo"></td>' : '') +
      (assets.logoSecundarioDataUri ? '<td style="padding-left:10px"><img src="' + assets.logoSecundarioDataUri + '" style="height:46px;width:auto" alt="Logo institucional"></td>' : '') +
      '</tr></table></td><td class="t">' + esc(titulo) + '</td></tr></table>';
  }

  function footer_(m, n, total) {
    return '<table class="foot"><tr>' +
      '<td style="width:30%">Emitido: ' + esc(m.emitidoEnTexto) + '<br>Responsable: ' + esc(m.responsable) + '</td>' +
      '<td style="width:45%">ID reporte: <b>' + esc(m.reporteId) + '</b> · Motor ' + esc(APP_INFO.motorCalculo) + ' · Plantilla ' + esc(APP_INFO.plantillaReporte) + '<br>Fuentes: ' + esc(m.fuentesTexto) + '</td>' +
      '<td style="width:25%;text-align:right">Página ' + n + ' de ' + total + '<br>' + esc(APP_INFO.organizacion) + '</td>' +
      '</tr></table>';
  }

  function cmpTable_(tab, cols) {
    var h = '<table class="data"><thead><tr>' + cols.map(function (c) { return '<th>' + esc(c.t) + '</th>'; }).join('') + '</tr></thead><tbody>';
    tab.filas.forEach(function (r, i) { h += rowHtml_(r, cols, i % 2 ? 'alt' : ''); });
    h += rowHtml_(tab.total, cols, 'total');
    return h + '</tbody></table>';
  }
  function rowHtml_(r, cols, cls) {
    return '<tr class="' + cls + '">' + cols.map(function (c) {
      var v = c.f(r);
      var isNd = v === 'N/D';
      return '<td' + (isNd ? ' class="nd"' : '') + '>' + (c.signed && !isNd ? sig(r[c.signed]) : '') + esc(v) + '</td>';
    }).join('') + '</tr>';
  }

  function notesFor_(tab) {
    var n = [];
    if (tab.incompleto) n.push('Acumulado incompleto: faltan ' + Periods.describeMonths(tab.mesesFaltantes) + '. No se rellenó con ceros.');
    var withND = tab.filas.concat([tab.total]).filter(function (r) { return r.motivoND; });
    withND.forEach(function (r) { n.push(r.nombre + ': ' + r.motivoND); });
    var refs = {};
    tab.filas.forEach(function (r) { if (r.baseOrigen === 'REFERENCIA') refs[r.baseEtiqueta] = true; });
    Object.keys(refs).forEach(function (k) { n.push('Base — ' + k + '.'); });
    if (tab.parcial) n.push('Comparación parcial: el periodo actual incluye un avance BI provisional frente a un cierre mensual completo.');
    return n.length ? '<ul class="notes">' + n.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '';
  }

  /**
   * @param {Object} dash salida de DashboardModel.build
   * @param {Object} m {reporteId, emitidoEnTexto, responsable, fuentePrincipal ('TESORERIA'|'POWERBI'|'CONSOLIDADO'), titulo, subtitulo, corteTexto, fuentesTexto, versiones[]}
   * @param {Object} assets {logoDataUri, logoSecundarioDataUri?, chartImgDataUri?, chartHtml?}
   */
  function municipal(dash, m, assets) {
    var pages = [];
    var mesTitulo = m.subtitulo;
    // 1. Portada
    pages.push(function (n, T) {
      return '<div class="cover">' +
        (assets.logoDataUri ? '<img src="' + assets.logoDataUri + '" style="height:150px;width:auto" alt="Institución demo">' : '') +
        (assets.logoSecundarioDataUri ? '<img src="' + assets.logoSecundarioDataUri + '" style="height:150px;width:auto;margin-left:30px" alt="Logo institucional">' : '') +
        '<h1>REPORTE DE INGRESOS</h1><h2>' + esc(mesTitulo) + '</h2>' +
        '<div class="sub" style="font-size:11pt;font-style:italic">' + esc(m.corteTexto) + '</div>' +
        '<div class="src">*' + esc(m.fuenteTexto) + '</div>' +
        '<table class="meta"><tr><td>Proyecto</td><td>Proyecto demo — Municipalidad de ejemplo</td></tr>' +
        '<tr><td>Preparado por</td><td>' + esc(APP_INFO.organizacion) + '</td></tr>' +
        '<tr><td>ID de reporte</td><td>' + esc(m.reporteId) + '</td></tr>' +
        '<tr><td>Fecha de emisión</td><td>' + esc(m.emitidoEnTexto) + '</td></tr>' +
        '<tr><td>Fuentes</td><td>' + esc(m.fuentesTexto) + '</td></tr></table>' +
        '</div>' + footer_(m, n, T);
    });
    // 2. Mensual
    if (dash.mensual) pages.push(function (n, T) {
      var M = dash.mensual;
      return header_(assets, m.titulo) + '<div class="band">' + esc(M.titulo) + '</div><div class="sub">' + esc(m.corteTexto) + '</div>' +
        cmpTable_(M, [
          { t: 'Unidad', f: function (r) { return r.nombre; } },
          { t: m.mesNombre + ' ' + m.anioBase, f: function (r) { return r.baseFmt; } },
          { t: m.mesNombre + ' ' + m.anio + ' (' + m.corteCorto + ')', f: function (r) { return r.actualFmt; } },
          { t: 'Meta lograda (%)', f: function (r) { return r.metaLogradaFmt; } },
          { t: 'Dif (L.)', f: function (r) { return r.diferenciaFmt; }, signed: 'signo' }
        ]) + notesFor_(M) + footer_(m, n, T);
    });
    // 3. Acumulado + meta anual
    if (dash.acumulado) pages.push(function (n, T) {
      var A = dash.acumulado;
      return header_(assets, m.titulo) + '<div class="band">' + esc(A.titulo) + '</div>' +
        cmpTable_(A, [
          { t: 'Unidad', f: function (r) { return r.nombre; } },
          { t: 'Enero–' + m.mesNombre + ' ' + m.anioBase, f: function (r) { return r.baseFmt; } },
          { t: 'Enero–' + m.mesNombre + ' ' + m.anio, f: function (r) { return r.actualFmt; } },
          { t: 'Meta lograda (%)', f: function (r) { return r.metaLogradaFmt; } },
          { t: 'Dif (L.)', f: function (r) { return r.diferenciaFmt; }, signed: 'signo' }
        ]) + notesFor_(A) + footer_(m, n, T);
    });
    if (dash.metaAnual) pages.push(function (n, T) {
      var X = dash.metaAnual;
      return header_(assets, m.titulo) + '<div class="band">' + esc(X.titulo) + '</div><div class="sub">La meta anual es la recaudación total enero–diciembre del año anterior; no se prorratea por meses.</div>' +
        cmpTable_(X, [
          { t: 'Unidad', f: function (r) { return r.nombre; } },
          { t: 'Meta anual ' + m.anioMeta + ' (ene–dic)', f: function (r) { return r.baseFmt; } },
          { t: 'Acumulado ' + m.anio, f: function (r) { return r.actualFmt; } },
          { t: 'Avance (%)', f: function (r) { return r.metaLogradaFmt; } },
          { t: 'Dif. acum − meta (L.)', f: function (r) { return r.diferenciaFmt; }, signed: 'signo' },
          { t: 'Pendiente (L.)', f: function (r) { return r.pendienteFmt; } }
        ]) + notesFor_(X) + footer_(m, n, T);
    });
    // 4. Ajuste
    if (dash.ajuste) pages.push(function (n, T) {
      var J = dash.ajuste;
      var biH = 'Power BI (recibido ' + Periods.fmtFecha(J.bi ? J.bi.recepcion : '') + '; corte ' + (J.bi && J.bi.corte ? Periods.fmtFecha(J.bi.corte) + (J.bi.corteCertificado ? '' : ' no certificado') : 'no confirmado') + ')';
      var tH = 'Tesorería (recibido ' + Periods.fmtFecha(J.tesoreria ? J.tesoreria.recepcion : '') + ')';
      var rows = J.filas.slice(0, -1), tot = J.filas[J.filas.length - 1];
      var tab = { filas: rows, total: tot };
      return header_(assets, m.titulo) + '<div class="band">' + esc(J.titulo) + (J.retrospectivo ? ' <span>— comparación retrospectiva</span>' : '') + '</div>' +
        cmpTable_(tab, [
          { t: 'Unidad', f: function (r) { return r.nombre; } },
          { t: biH, f: function (r) { return r.biFmt; } },
          { t: tH, f: function (r) { return r.tesoreriaFmt; } },
          { t: 'Ajuste (Tesorería − BI)', f: function (r) { return r.ajusteFmt; }, signed: 'signo' }
        ]) + '<ul class="notes">' + J.avisos.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join('') +
        (J.cobertura ? '<li>Tributos solo en Tesorería: ' + esc(J.cobertura.soloT.filter(function (x) { return x.fmt !== 'L 0.00'; }).map(function (x) { return x.codigo + ' ' + x.etiqueta; }).join('; ') || 'ninguno con importe') + '. Solo en BI: ' + esc(J.cobertura.soloBI.filter(function (x) { return x.fmt !== 'L 0.00'; }).map(function (x) { return x.codigo + ' ' + x.etiqueta; }).join('; ') || 'ninguno con importe') + '.</li>' : '') +
        '</ul>' + footer_(m, n, T);
    });
    // 5. Gráfica (única)
    if (dash.metaAnual) pages.push(function (n, T) {
      var img = assets.chartImgDataUri ? '<img src="' + assets.chartImgDataUri + '" style="width:100%;max-width:960px;height:auto;max-height:150mm" alt="Acumulado vs meta anual">' : (assets.chartHtml || '<div class="warn">Gráfica no disponible.</div>');
      return header_(assets, m.titulo) + '<div class="band">Gráfica: acumulado ' + esc(m.anio) + ' vs meta anual ' + esc(m.anioMeta) + '</div><div class="sub">' + esc(m.corteTexto) + ' · Cumplimiento total: <b>' + esc(dash.metaAnual.total.metaLogradaFmt) + '</b></div><div class="chart">' + img + '</div>' + footer_(m, n, T);
    });
    // 6. Fuentes y metodología
    pages.push(function (n, T) {
      var v = (m.versiones || []).map(function (x) {
        return '<tr><td>' + esc(x.importId) + '</td><td>' + esc(x.fuente) + '</td><td>' + esc(x.archivo) + '</td><td>' + esc(Periods.fmtFecha(x.recepcion)) + '</td><td>' + esc(x.corte ? Periods.fmtFecha(x.corte) + (x.corteCertificado ? '' : ' (no cert.)') : 'N/D') + '</td><td style="font-family:monospace;font-size:7pt">' + esc(String(x.hash || '').slice(0, 16)) + '…</td></tr>';
      }).join('');
      var adv = (dash.advertencias || []).map(function (a) { return '<li>' + esc(a) + '</li>'; }).join('');
      return header_(assets, m.titulo) + '<div class="band">Fuentes, cobertura y metodología</div>' +
        '<table class="kv" style="margin-top:6pt"><tr><th>Importación</th><th>Fuente</th><th>Archivo</th><th>Recepción</th><th>Corte</th><th>SHA-256</th></tr>' + v + '</table>' +
        '<ul class="notes">' +
        '<li>Meta lograda = A ÷ B × 100. Diferencia = A − B. Con base cero el porcentaje es N/D. Los totales porcentuales son cocientes de importes totales.</li>' +
        '<li>Importes en centavos enteros; cada celda fuente se redondea una vez (mitad alejándose de cero) y los totales suman detalle redondeado; se comparan contra los totales declarados.</li>' +
        '<li>Gestión de la Mora = Servicios Públicos + Industria, Comercio y Servicios + Total de la Mora (Tesorería). En BI la unidad ya viene agrupada.</li>' +
        '<li>Meses no cubiertos por un cierre no se tratan como ingreso cero.</li>' + adv + '</ul>' + footer_(m, n, T);
    });

    var T = pages.length;
    var body = pages.map(function (fn, i) { return '<div class="page">' + fn(i + 1, T) + '</div>'; }).join('');
    return '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>' + esc(m.reporteId) + '</title><style>' + css_() + '</style></head><body>' + body + '</body></html>';
  }

  /** PDF de dashboard: refleja exactamente la vista generada (filtros + tablas + gráficas elegidas). */
  function dashboard(dash, m, assets) {
    var secs = [];
    secs.push('<div class="band">Dashboard — ' + esc(m.titulo) + '</div><div class="sub">' + esc(dash.alcance.join(' · ')) + '</div>' +
      '<table class="kv"><tr>' + dash.kpis.map(function (k) { return '<th>' + esc(k.titulo) + '</th>'; }).join('') + '</tr><tr>' +
      dash.kpis.map(function (k) { return '<td><b>' + esc(k.valor) + '</b><br><span style="color:#7A8089">' + esc(k.nd || k.detalle) + '</span></td>'; }).join('') + '</tr></table>' +
      ((dash.advertencias || []).length ? '<div class="warn">' + dash.advertencias.map(esc).join('<br>') + '</div>' : ''));
    var colsCmp = [
      { t: 'Unidad', f: function (r) { return r.nombre; } }, { t: 'Base', f: function (r) { return r.baseFmt; } },
      { t: 'Actual', f: function (r) { return r.actualFmt; } }, { t: 'Meta lograda', f: function (r) { return r.metaLogradaFmt; } },
      { t: 'Variación', f: function (r) { return r.variacionFmt; } }, { t: 'Dif (L.)', f: function (r) { return r.diferenciaFmt; }, signed: 'signo' }
    ];
    ['mensual', 'acumulado', 'periodoSeleccionado'].forEach(function (k) {
      if (dash[k]) secs.push('<div class="band">' + esc(dash[k].titulo) + '</div>' + cmpTable_(dash[k], colsCmp) + notesFor_(dash[k]));
    });
    if (dash.metaAnual) secs.push('<div class="band">' + esc(dash.metaAnual.titulo) + '</div>' + cmpTable_(dash.metaAnual, [
      { t: 'Unidad', f: function (r) { return r.nombre; } }, { t: 'Meta anual', f: function (r) { return r.baseFmt; } },
      { t: 'Acumulado', f: function (r) { return r.actualFmt; } }, { t: 'Avance', f: function (r) { return r.metaLogradaFmt; } },
      { t: 'Dif (L.)', f: function (r) { return r.diferenciaFmt; }, signed: 'signo' }, { t: 'Pendiente', f: function (r) { return r.pendienteFmt; } }]) + notesFor_(dash.metaAnual));
    if (dash.metaAnual) secs.push('<div class="band">Gráfica: acumulado vs meta anual</div><div class="chart">' + (assets.chartImgDataUri ? '<img src="' + assets.chartImgDataUri + '" style="width:100%;max-width:960px;height:auto;max-height:150mm">' : (assets.chartHtml || '')) + '</div>');
    if (dash.ajuste) secs.push('<div class="band">' + esc(dash.ajuste.titulo) + '</div>' + cmpTable_({ filas: dash.ajuste.filas.slice(0, -1), total: dash.ajuste.filas[dash.ajuste.filas.length - 1] }, [
      { t: 'Unidad', f: function (r) { return r.nombre; } }, { t: 'BI', f: function (r) { return r.biFmt; } }, { t: 'Tesorería', f: function (r) { return r.tesoreriaFmt; } },
      { t: 'Tesorería − BI', f: function (r) { return r.ajusteFmt; }, signed: 'signo' }]) + '<ul class="notes">' + dash.ajuste.avisos.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join('') + '</ul>');
    var T = secs.length;
    var body = secs.map(function (s, i) { return '<div class="page">' + header_(assets, m.titulo) + s + footer_(m, i + 1, T) + '</div>'; }).join('');
    return '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>' + esc(m.reporteId) + '</title><style>' + css_() + '</style></head><body>' + body + '</body></html>';
  }

  /** Gráfica de respaldo en HTML/CSS (sin imágenes) para el convertidor PDF. */
  function chartHtmlFallback(dash) {
    if (!dash.metaAnual) return '';
    var rows = dash.metaAnual.filas;
    var max = 1;
    rows.forEach(function (r) { max = Math.max(max, Math.abs(r.actual || 0), Math.abs(r.base || 0)); });
    var h = '<table style="width:100%;border-collapse:collapse;font-size:9pt">';
    rows.forEach(function (r) {
      var wa = r.actual ? Math.max(0.3, r.actual / max * 70) : 0, wb = r.base ? Math.max(0.3, r.base / max * 70) : 0;
      h += '<tr><td style="width:22%;text-align:right;padding:4pt 6pt;font-weight:bold" rowspan="2">' + esc(r.nombre) + '<br><span style="font-weight:normal;color:#7A8089">Avance ' + esc(r.metaLogradaFmt) + '</span></td>' +
        '<td style="padding:2pt 0"><div style="display:inline-block;height:12pt;width:' + wa.toFixed(2) + '%;background:' + C.coral + '"></div> ' + esc(r.actualFmt) + '</td></tr>' +
        '<tr><td style="padding:2pt 0 6pt 0"><div style="display:inline-block;height:12pt;width:' + wb.toFixed(2) + '%;background:' + C.urbano + '"></div> ' + esc(r.baseFmt) + '</td></tr>';
    });
    return h + '</table><div style="font-size:8.5pt;margin-top:4pt"><span style="color:' + C.coral + '">&#9632;</span> Acumulado actual &nbsp; <span style="color:' + C.urbano + '">&#9632;</span> Meta anual (año anterior)</div>';
  }

  return { municipal: municipal, dashboard: dashboard, chartHtmlFallback: chartHtmlFallback };
})();
