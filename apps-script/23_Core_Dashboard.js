/**
 * Core_Dashboard — arma la respuesta compacta del dashboard (KPIs, tablas
 * formateadas, gráficas SVG, cobertura, advertencias) a partir de Calc.
 * Los importes se envían en centavos + texto formateado en servidor, de modo
 * que dashboard, PDF y XLSX usan exactamente el mismo redondeo.
 */
var DashboardModel = (function () {
  'use strict';

  function fmtRow_(r, extra) {
    var o = {
      unidadId: r.unidadId, nombre: r.nombre,
      actual: r.actual.centavos, actualFmt: Money.format(r.actual.centavos),
      base: r.base.centavos, baseFmt: Money.format(r.base.centavos), baseOrigen: r.base.origen, baseEtiqueta: r.base.etiqueta,
      diferencia: r.diferencia, diferenciaFmt: r.diferencia === null ? 'N/D' : Money.format(r.diferencia, { signoExplicito: true }),
      signo: r.diferencia === null ? 0 : (r.diferencia > 0 ? 1 : r.diferencia < 0 ? -1 : 0),
      metaLograda: r.metaLograda.value, metaLogradaFmt: r.metaLograda.display,
      variacion: r.variacion.value, variacionFmt: r.variacion.display,
      supera: r.supera, motivoND: r.motivoND || r.metaLograda.motivo || null,
      advertencia: r.metaLograda.advertencia || null, parcial: !!r.actual.parcial,
      faltantes: r.actual.faltantes || []
    };
    if (extra) for (var k in extra) o[k] = extra[k];
    return o;
  }

  function table_(sec, extraFn) {
    if (!sec) return null;
    return {
      titulo: sec.titulo, incompleto: !!sec.incompleto, mesesFaltantes: sec.mesesFaltantes || [], parcial: !!sec.parcial,
      filas: sec.filas.map(function (r) { return fmtRow_(r, extraFn ? extraFn(r) : null); }),
      total: fmtRow_(sec.total, extraFn ? extraFn(sec.total) : null)
    };
  }

  function metaExtra_(r) {
    return { pendiente: r.pendiente, pendienteFmt: r.pendiente === null || r.pendiente === undefined ? 'N/D' : Money.format(r.pendiente), avanceFmt: r.avance ? r.avance.display : 'N/D' };
  }

  function corteLabel_(res, mes) {
    if (!res || !mes || !res.meses[mes] || !res.meses[mes].fuente) return 'Sin datos para ' + Periods.nombreMes(mes);
    return res.meses[mes].etiqueta + ' · ' + Periods.nombreMes(mes) + ' ' + res.anio;
  }

  /**
   * @param {Object} p {calc, ajuste?, A, B, filtros, catalogo, manifiesto}
   */
  function build(p) {
    var c = p.calc, f = p.filtros, M = c.mes;
    var periodo = M ? Periods.nombreMes(M) + ' ' + c.anio : String(c.anio);
    var corte = corteLabel_(p.A, M);
    var tM = c.mensual ? c.mensual.total : null, tA = c.acumulado ? c.acumulado.total : null, tMeta = c.metaAnual ? c.metaAnual.total : null;
    var kpis = [];
    if (tM) kpis.push({ id: 'periodo', titulo: 'Ingreso del periodo', valor: Money.format(tM.actual.centavos), detalle: periodo + ' · ' + corte, nd: tM.actual.centavos === null ? tM.motivoND : null });
    if (tA) {
      kpis.push({ id: 'acumulado', titulo: c.acumulado.incompleto ? 'Acumulado incompleto' : 'Acumulado enero–' + Periods.nombreMes(M), valor: Money.format(tA.actual.centavos), detalle: c.anio + (c.acumulado.incompleto ? ' · faltan ' + Periods.describeMonths(c.acumulado.mesesFaltantes) : ''), nd: tA.actual.centavos === null ? tA.motivoND : null });
      kpis.push({ id: 'base', titulo: 'Base comparable', valor: Money.format(tA.base.centavos), detalle: 'Enero–' + Periods.nombreMes(M) + ' ' + c.anioBase + ' · ' + (tA.base.etiqueta || ''), nd: tA.base.centavos === null ? tA.motivoND : null });
      kpis.push({ id: 'meta', titulo: 'Meta lograda (acumulado)', valor: tA.metaLograda.display, detalle: 'A/B × 100', nd: tA.metaLograda.ok ? null : tA.metaLograda.motivo || tA.motivoND });
      kpis.push({ id: 'variacion', titulo: 'Variación interanual', valor: tA.variacion.display, detalle: '(A−B)/B × 100', nd: tA.variacion.ok ? null : tA.variacion.motivo || tA.motivoND });
      kpis.push({ id: 'diferencia', titulo: 'Diferencia (L)', valor: tA.diferencia === null ? 'N/D' : Money.format(tA.diferencia, { signoExplicito: true }), signo: tA.diferencia === null ? 0 : (tA.diferencia > 0 ? 1 : tA.diferencia < 0 ? -1 : 0), detalle: 'Acumulado − base', nd: tA.diferencia === null ? tA.motivoND : null });
    }
    if (tMeta) {
      kpis.push({ id: 'avance', titulo: 'Avance meta anual', valor: tMeta.metaLograda.display, detalle: 'vs recaudación total ' + c.anioMeta + ' · ' + (tMeta.base.etiqueta || ''), nd: tMeta.metaLograda.ok ? null : tMeta.motivoND });
      kpis.push({ id: 'pendiente', titulo: 'Pendiente para meta', valor: tMeta.pendiente === null ? 'N/D' : Money.format(tMeta.pendiente), detalle: 'max(meta − acumulado, 0)', nd: tMeta.pendiente === null ? tMeta.motivoND : null });
    }

    var meta = table_(c.metaAnual, metaExtra_);
    var charts = {};
    if (c.metaAnual) {
      charts.metaAnual = ChartSvg.groupedBars({
        titulo: 'Ingresos acumulados ' + c.anio + ' vs meta anual (año ' + c.anioMeta + ')',
        subtitulo: 'Acumulado enero–' + Periods.nombreMes(M) + ' ' + c.anio + ' · ' + corte,
        serieA: 'Acumulado ' + c.anio + ' (enero–' + Periods.nombreMes(M) + ')', serieB: 'Meta anual ' + c.anioMeta + ' (total ene–dic)',
        filas: c.metaAnual.filas.map(function (r) { return { nombre: r.nombre, actual: r.actual.centavos, base: r.base.centavos, avanceDisplay: r.metaLograda.display }; }),
        pie: 'Cumplimiento total: ' + c.metaAnual.total.metaLograda.display + ' · Diferencia: ' + (c.metaAnual.total.diferencia === null ? 'N/D' : Money.format(c.metaAnual.total.diferencia, { signoExplicito: true }))
      });
    }
    charts.tendencia = ChartSvg.monthlyColumns({
      titulo: 'Tendencia mensual ' + c.anio + ' vs ' + c.anioBase + ' (unidades seleccionadas)',
      serieA: String(c.anio), serieB: String(c.anioBase),
      puntos: c.tendencia.map(function (t) { return { mes: t.mes, a: t.actual, b: t.base, marca: t.fuente === 'Cierre Tesorería' ? 'T' : (t.fuente && t.fuente.indexOf('BI') === 0 ? 'BI' : '') }; })
    });
    if (c.acumulado && c.acumulado.total.actual.centavos) {
      var tot = c.acumulado.total.actual.centavos;
      charts.participacion = ChartSvg.signedBars({
        titulo: 'Participación por unidad en el acumulado ' + c.anio,
        filas: c.acumulado.filas.map(function (r) { return { nombre: r.nombre, valor: r.actual.centavos, texto: r.actual.centavos === null ? 'N/D' : Money.formatPct(r.actual.centavos / tot * 100) + ' · ' + Money.format(r.actual.centavos) }; })
      });
    }
    var aj = null;
    if (p.ajuste) {
      aj = {
        titulo: p.ajuste.titulo, retrospectivo: p.ajuste.retrospectivo, avisos: p.ajuste.avisos, bi: p.ajuste.bi, tesoreria: p.ajuste.tesoreria,
        filas: p.ajuste.filas.concat([p.ajuste.total]).map(function (r) {
          return { unidadId: r.unidadId, nombre: r.nombre, bi: r.bi, biFmt: Money.format(r.bi), tesoreria: r.tesoreria, tesoreriaFmt: Money.format(r.tesoreria), ajuste: r.ajuste, ajusteFmt: r.ajuste === null ? 'N/D' : Money.format(r.ajuste, { signoExplicito: true }), signo: r.ajuste === null ? 0 : (r.ajuste > 0 ? 1 : r.ajuste < 0 ? -1 : 0), motivoND: r.motivoND || null };
        }),
        cobertura: p.ajuste.coberturaTributos ? {
          pares: p.ajuste.coberturaTributos.pares.length,
          soloT: p.ajuste.coberturaTributos.soloT.map(function (x) { return { unidadId: x.unidadId, codigo: x.codigo, etiqueta: x.etiqueta, fmt: Money.format(x.centavos) }; }),
          soloBI: p.ajuste.coberturaTributos.soloBI.map(function (x) { return { unidadId: x.unidadId, codigo: x.codigo, etiqueta: x.etiqueta, fmt: Money.format(x.centavos) }; })
        } : null
      };
      charts.diferencias = ChartSvg.signedBars({ titulo: 'Diferencia Tesorería − BI por unidad (' + Periods.nombreMes(p.ajuste.mes) + ' ' + p.ajuste.anio + ')', filas: p.ajuste.filas.map(function (r) { return { nombre: r.nombre, valor: r.ajuste }; }) });
    }

    return {
      generado: true, periodo: periodo, corte: corte, etiquetaModoA: p.A ? p.A.etiquetaModo : '', etiquetaModoB: p.B ? p.B.etiquetaModo : '',
      alcance: Manifest.describeFilters(f, p.catalogo), kpis: kpis,
      mensual: table_(c.mensual), acumulado: table_(c.acumulado), metaAnual: meta, periodoSeleccionado: table_(c.periodo), ajuste: aj,
      cobertura: c.cobertura, coberturaBase: c.coberturaBase, advertencias: c.advertencias, charts: charts,
      manifiesto: p.manifiesto || null
    };
  }

  return { build: build };
})();
