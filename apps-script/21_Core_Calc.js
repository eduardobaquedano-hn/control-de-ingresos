/**
 * Core_Calc — cálculos oficiales (motor APP_INFO.motorCalculo).
 * A = ingreso actual, B = base comparativa (centavos enteros).
 *   Diferencia = A − B ; Meta lograda = A/B×100 ; Variación = (A−B)/B×100.
 *   B = 0 → porcentajes N/D. B < 0 → advertencia. Supera ⇔ A > B en centavos.
 *   Porcentaje total = cociente de importes totales (nunca suma/promedio de %).
 * Acumulado enero–M exige TODOS los meses 1..M; si falta alguno → "acumulado
 * incompleto" con lista de faltantes (no se rellena con ceros).
 * Meta anual = enero–diciembre completo del año anterior (cierres) o total
 * anual de referencia explícito; nunca un año parcial ni prorrateo.
 */
var Calc = (function () {
  'use strict';

  function cellOf_(res, mes, u) {
    if (!res || !res.meses || !res.meses[mes]) return null;
    return res.meses[mes].unidades[u] || null;
  }

  function sumMonths_(res, months, u) {
    var total = 0, faltan = [], fuentes = {}, parcial = false, versiones = {};
    months.forEach(function (m) {
      var c = cellOf_(res, m, u);
      if (!c) { faltan.push(m); return; }
      total = Money.add(total, c.centavos);
      fuentes[c.fuente] = true; versiones[c.importId] = true;
      if (c.parcial) parcial = true;
    });
    return { centavos: faltan.length ? null : total, sumaParcial: total, faltantes: faltan, fuentes: Object.keys(fuentes), parcial: parcial, versiones: Object.keys(versiones) };
  }

  function findRef_(refs, politica, anio, tipo, mes, u) {
    if (!refs) return null;
    for (var i = 0; i < refs.length; i++) {
      var r = refs[i];
      if (r.anio !== anio || r.tipo !== tipo || r.unidadId !== u) continue;
      if (tipo !== 'ANUAL' && r.mes !== mes) continue;
      if (r.estado === 'ANULADA') continue;
      if (politica === 'SOLO_VALIDADAS' && r.estado !== 'VALIDADA') continue;
      return r;
    }
    return null;
  }

  function mkBase_(sum, ref, etiquetaObs) {
    if (sum && sum.centavos !== null) return { centavos: sum.centavos, origen: 'OBSERVACIONES', etiqueta: etiquetaObs, faltantes: [], fuentes: sum.fuentes, versiones: sum.versiones };
    if (ref) return { centavos: ref.centavos, origen: 'REFERENCIA', etiqueta: 'Referencia: ' + ref.origen + (ref.estado !== 'VALIDADA' ? ' (no contrastada con cierres fuente)' : ' (validada)'), referenciaId: ref.id || null, estadoReferencia: ref.estado, faltantes: sum ? sum.faltantes : [], fuentes: [], versiones: [] };
    return { centavos: null, origen: 'SIN_BASE', etiqueta: 'Sin base comparativa', faltantes: sum ? sum.faltantes : [], fuentes: [], versiones: [] };
  }

  function row_(u, nombre, actual, base) {
    var a = actual.centavos, b = base.centavos;
    var r = {
      unidadId: u, nombre: nombre, actual: actual, base: base,
      diferencia: (a !== null && b !== null) ? a - b : null,
      metaLograda: Money.ratioPct(a, b), variacion: Money.variationPct(a, b),
      supera: (a !== null && b !== null) ? a > b : null, iguala: (a !== null && b !== null) ? a === b : null,
      motivoND: null
    };
    if (a === null) r.motivoND = actual.faltantes && actual.faltantes.length ? 'Faltan meses del año actual: ' + Periods.describeMonths(actual.faltantes) : 'Sin dato del año actual';
    else if (b === null) r.motivoND = base.faltantes && base.faltantes.length ? 'Sin base: faltan meses del año base (' + Periods.describeMonths(base.faltantes) + ') y no hay referencia' : 'Sin base comparativa para el año/unidad';
    else if (b === 0) r.motivoND = 'Base cero: porcentaje no definido; se conserva la diferencia absoluta';
    return r;
  }

  function totalRow_(rows, nombre) {
    var aAll = rows.every(function (r) { return r.actual.centavos !== null; });
    var bAll = rows.every(function (r) { return r.base.centavos !== null; });
    var a = aAll ? Money.sum(rows.map(function (r) { return r.actual.centavos; })) : null;
    var b = bAll ? Money.sum(rows.map(function (r) { return r.base.centavos; })) : null;
    var origins = {};
    rows.forEach(function (r) { origins[r.base.origen] = true; });
    var t = row_('TOTAL', nombre, { centavos: a, faltantes: [], fuentes: [] }, { centavos: b, origen: Object.keys(origins).join('+'), etiqueta: Object.keys(origins).length > 1 ? 'Base mixta (observaciones + referencia)' : (rows[0] ? rows[0].base.etiqueta : ''), faltantes: [] });
    var faltA = rows.filter(function (r) { return r.actual.centavos === null; }), faltB = rows.filter(function (r) { return r.base.centavos === null; });
    var lista = function (f) { return f.length === rows.length && rows.length > 1 ? 'todas las unidades' : f.map(function (r) { return r.nombre; }).join(', '); };
    if (!aAll) t.motivoND = 'Total no disponible: falta el dato actual de ' + lista(faltA);
    else if (!bAll) t.motivoND = 'Total no disponible: falta la base de ' + lista(faltB);
    return t;
  }

  /**
   * @param {Object} p {
   *   catalogo, unidades:string[], anio, anioBase, mes, meses?:number[],
   *   A, B, META (resolveYear), anioMeta, referencias[], politicaReferencias
   * }
   */
  function compute(p) {
    var cat = p.catalogo, U = p.unidades && p.unidades.length ? p.unidades : cat.unidadIds;
    var pol = p.politicaReferencias || 'PERMITIR_ETIQUETADAS';
    var M = p.mes, anio = p.anio, anioB = p.anioBase, anioMeta = p.anioMeta || (anio - 1);
    var advert = [];
    var nombre = function (u) { return cat.unidad(u) ? cat.unidad(u).nombre : u; };
    var totalNombre = U.length === cat.unidadIds.length ? 'TOTAL' : 'TOTAL unidades seleccionadas';
    if (anioB !== anio - 1) advert.push('Base alternativa: se compara contra ' + anioB + ' (la meta institucional sigue siendo ' + (anio - 1) + ').');

    // ----- Mensual
    var mensual = null;
    if (M) {
      var rowsM = U.map(function (u) {
        var ca = cellOf_(p.A, M, u), cb = cellOf_(p.B, M, u);
        var actual = ca ? { centavos: ca.centavos, faltantes: [], fuentes: [ca.fuente], parcial: ca.parcial, versiones: [ca.importId] } : { centavos: null, faltantes: [M], fuentes: [] };
        var base = mkBase_(cb ? { centavos: cb.centavos, fuentes: [cb.fuente], versiones: [cb.importId], faltantes: [] } : { centavos: null, faltantes: [M] },
          cb ? null : findRef_(p.referencias, pol, anioB, 'MES', M, u), Periods.nombreMes(M) + ' ' + anioB);
        return row_(u, nombre(u), actual, base);
      });
      mensual = { titulo: 'Ingreso mensual ' + Periods.nombreMes(M) + ' ' + anio + ' vs ' + Periods.nombreMes(M) + ' ' + anioB, mes: M, filas: rowsM, total: totalRow_(rowsM, totalNombre),
        parcial: rowsM.some(function (r) { return r.actual.parcial; }) };
      if (mensual.parcial) advert.push('Comparación parcial: ' + Periods.nombreMes(M) + ' ' + anio + ' es un avance BI frente a un cierre mensual completo de ' + anioB + '. No existe base diaria para comparar el mismo corte.');
    }

    // ----- Acumulado enero–M
    var acumulado = null;
    if (M) {
      var months = Periods.range(1, M);
      var rowsA = U.map(function (u) {
        var sa = sumMonths_(p.A, months, u), sb = sumMonths_(p.B, months, u);
        var base = mkBase_(sb, sb.centavos === null ? findRef_(p.referencias, pol, anioB, 'ACUM', M, u) : null, 'Enero–' + Periods.nombreMes(M) + ' ' + anioB);
        return row_(u, nombre(u), sa, base);
      });
      var incompleto = rowsA.some(function (r) { return r.actual.centavos === null; });
      var falt = {};
      rowsA.forEach(function (r) { (r.actual.faltantes || []).forEach(function (m) { falt[m] = true; }); });
      acumulado = {
        titulo: incompleto ? 'Acumulado incompleto (enero–' + Periods.nombreMes(M) + ' ' + anio + ')' : 'Ingreso acumulado enero–' + Periods.nombreMes(M) + ' ' + anio + ' vs enero–' + Periods.nombreMes(M) + ' ' + anioB,
        mes: M, incompleto: incompleto, mesesFaltantes: Object.keys(falt).map(Number).sort(function (a, b) { return a - b; }),
        filas: rowsA, total: totalRow_(rowsA, totalNombre), parcial: rowsA.some(function (r) { return r.actual.parcial; })
      };
      if (incompleto) advert.push('Acumulado incompleto: faltan ' + Periods.describeMonths(acumulado.mesesFaltantes) + ' de ' + anio + '. No se rellena con ceros.');
    }

    // ----- Meta anual (año anterior completo)
    var metaAnual = null;
    if (M && acumulado) {
      var rowsMeta = U.map(function (u) {
        var sm = sumMonths_(p.META, Periods.range(1, 12), u);
        var okObs = sm.centavos !== null && sm.fuentes.length === 1 && sm.fuentes[0] === 'TESORERIA';
        var base = mkBase_(okObs ? sm : { centavos: null, faltantes: sm.faltantes }, okObs ? null : findRef_(p.referencias, pol, anioMeta, 'ANUAL', null, u), 'Cierres Tesorería enero–diciembre ' + anioMeta);
        if (!okObs && base.origen === 'SIN_BASE') base.etiqueta = 'Meta anual N/D: ' + anioMeta + ' no tiene enero–diciembre completo ni total anual de referencia';
        var ra = acumulado.filas.filter(function (r) { return r.unidadId === u; })[0];
        var r = row_(u, nombre(u), ra.actual, base);
        r.pendiente = r.diferencia !== null ? Math.max(-r.diferencia, 0) : null;
        r.avance = r.metaLograda;
        return r;
      });
      var tm = totalRow_(rowsMeta, totalNombre);
      tm.pendiente = tm.diferencia !== null ? Math.max(-tm.diferencia, 0) : null;
      tm.avance = tm.metaLograda;
      metaAnual = { titulo: 'Acumulado ' + anio + ' vs meta anual (recaudación total ' + anioMeta + ')', anioMeta: anioMeta, filas: rowsMeta, total: tm, incompleto: acumulado.incompleto };
      if (rowsMeta.some(function (r) { return r.base.origen === 'REFERENCIA'; })) advert.push('La meta anual ' + anioMeta + ' usa totales de referencia (' + rowsMeta.filter(function (r) { return r.base.origen === 'REFERENCIA'; })[0].base.etiqueta.replace('Referencia: ', '') + '). Contrastar con los cierres fuente de ' + anioMeta + '.');
    }

    // ----- Periodo seleccionado (rango discontinuo o explícito)
    var periodo = null;
    if (p.meses && p.meses.length && !(Periods.isJanToM(p.meses) && p.meses.length === M)) {
      var ms = p.meses.slice().sort(function (a, b) { return a - b; });
      var rowsP = U.map(function (u) {
        var sa = sumMonths_(p.A, ms, u), sb = sumMonths_(p.B, ms, u);
        return row_(u, nombre(u), sa, mkBase_(sb, null, Periods.describeMonths(ms) + ' ' + anioB));
      });
      periodo = { titulo: 'Total del periodo seleccionado (' + Periods.describeMonths(ms) + ') ' + anio + ' vs mismos meses ' + anioB, meses: ms, filas: rowsP, total: totalRow_(rowsP, totalNombre), discontinuo: !Periods.isJanToM(ms) };
    }

    // ----- Tendencia mensual (vista opcional)
    var tendencia = Periods.range(1, 12).map(function (m) {
      var a = U.map(function (u) { var c = cellOf_(p.A, m, u); return c ? c.centavos : null; });
      var b = U.map(function (u) { var c = cellOf_(p.B, m, u); return c ? c.centavos : null; });
      var fullA = a.every(function (x) { return x !== null; }), fullB = b.every(function (x) { return x !== null; });
      return { mes: m, actual: fullA ? Money.sum(a) : null, base: fullB ? Money.sum(b) : null, fuente: p.A && p.A.meses[m] ? p.A.meses[m].etiqueta : 'Sin datos' };
    });

    return {
      motor: APP_INFO.motorCalculo, anio: anio, anioBase: anioB, anioMeta: anioMeta, mes: M, unidades: U,
      mensual: mensual, acumulado: acumulado, metaAnual: metaAnual, periodo: periodo, tendencia: tendencia,
      cobertura: coverage_(p.A, U), coberturaBase: coverage_(p.B, U), advertencias: advert
    };
  }

  function coverage_(res, U) {
    if (!res) return null;
    return Periods.range(1, 12).map(function (m) {
      var mm = res.meses[m] || { unidades: {} };
      var pres = U.filter(function (u) { return mm.unidades[u]; });
      return { mes: m, fuente: mm.fuente || null, etiqueta: mm.etiqueta || 'Sin datos', unidades: pres.length, completo: pres.length === U.length, parcial: !!mm.parcial };
    });
  }

  /**
   * Ajuste BI vs Tesorería (conciliación informativa, NO contable).
   * @param {Object} p {catalogo, unidades, anio, mes, biAggs[], tAggs[], biImp, tImp, retrospectivo, obsBI?, obsT?}
   */
  function adjustment(p) {
    var cat = p.catalogo, U = p.unidades && p.unidades.length ? p.unidades : cat.unidadIds;
    var pick = function (aggs, u) {
      for (var i = 0; i < aggs.length; i++) if (aggs[i].anio === p.anio && aggs[i].mes === p.mes && aggs[i].unidadId === u) return aggs[i].centavos;
      return null;
    };
    var filas = U.map(function (u) {
      var bi = p.biAggs ? pick(p.biAggs, u) : null, t = p.tAggs ? pick(p.tAggs, u) : null;
      return {
        unidadId: u, nombre: cat.unidad(u).nombre, bi: bi, tesoreria: t, ajuste: (bi !== null && t !== null) ? t - bi : null,
        motivoND: bi === null && t === null ? 'Sin datos en ambas fuentes' : (bi === null ? 'Sin dato BI para la unidad' : (t === null ? 'Sin dato de Tesorería para la unidad' : null))
      };
    });
    var allBi = filas.every(function (f) { return f.bi !== null; }), allT = filas.every(function (f) { return f.tesoreria !== null; });
    var total = {
      unidadId: 'TOTAL', nombre: U.length === cat.unidadIds.length ? 'TOTAL' : 'TOTAL unidades seleccionadas',
      bi: allBi ? Money.sum(filas.map(function (f) { return f.bi; })) : null,
      tesoreria: allT ? Money.sum(filas.map(function (f) { return f.tesoreria; })) : null
    };
    total.ajuste = total.bi !== null && total.tesoreria !== null ? total.tesoreria - total.bi : null;
    var cobertura = p.obsBI && p.obsT ? tributeCoverage_(cat, U, p.anio, p.mes, p.obsBI, p.obsT) : null;
    var avisos = ['La diferencia es una conciliación informativa; no es una transacción contable ni prueba por sí sola un error. Puede deberse a corte temporal, revisiones o cobertura de tributos.'];
    if (p.retrospectivo) avisos.unshift('Comparación RETROSPECTIVA: el BI seleccionado fue recibido después del cierre oficial (o contiene el mes de forma retrospectiva).');
    if (cobertura && cobertura.soloBI.length + cobertura.soloT.length) {
      var nz = function (a) { return a.filter(function (x) { return x.centavos !== 0; }).length; };
      avisos.push('Cobertura de tributos distinta: ' + cobertura.soloT.length + ' código(s) solo en Tesorería (' + nz(cobertura.soloT) + ' con importe en el mes) y ' + cobertura.soloBI.length + ' solo en BI (' + nz(cobertura.soloBI) + ' con importe). Ver detalle.');
    }
    return {
      titulo: 'Ingreso mensual ' + Periods.nombreMes(p.mes) + ' ' + p.anio + ' (Ajuste BI vs Tesorería)',
      anio: p.anio, mes: p.mes, filas: filas, total: total, retrospectivo: !!p.retrospectivo,
      bi: p.biImp ? { importId: p.biImp.id, recepcion: p.biImp.fechaRecepcion, corte: p.biImp.fechaCorte || null, corteCertificado: !!p.biImp.corteCertificado, archivo: p.biImp.nombreArchivo } : null,
      tesoreria: p.tImp ? { importId: p.tImp.id, recepcion: p.tImp.fechaRecepcion, corte: p.tImp.fechaCorte || null, archivo: p.tImp.nombreArchivo } : null,
      coberturaTributos: cobertura, avisos: avisos
    };
  }

  /** Compara tributos por unidad: equivalencia explícita > mismo código (no validada) > sin pareja. */
  function tributeCoverage_(cat, U, anio, mes, obsBI, obsT) {
    function collect(obs) {
      var m = {};
      obs.forEach(function (o) {
        if (o.tipo !== 'DETALLE' || o.anio !== anio || o.mes !== mes || !o.unidadId) return;
        var k = o.unidadId + '|' + o.codigo;
        if (!m[k]) m[k] = { unidadId: o.unidadId, codigo: o.codigo, etiqueta: TextNorm.clean(o.etiquetaNormalizada || o.etiquetaOriginal), centavos: 0 };
        m[k].centavos = Money.add(m[k].centavos, o.centavos);
      });
      return m;
    }
    var b = collect(obsBI), t = collect(obsT);
    var pares = [], soloBI = [], soloT = [], usadosB = {};
    Object.keys(t).forEach(function (k) {
      var tt = t[k];
      var eq = cat.equivalencia('TESORERIA', tt.codigo);
      var kb = eq ? tt.unidadId + '|' + eq.codigoPowerBI : k;
      if (b[kb] && b[kb].unidadId === tt.unidadId) {
        usadosB[kb] = true;
        pares.push({ unidadId: tt.unidadId, codigoT: tt.codigo, codigoBI: b[kb].codigo, etiqueta: tt.etiqueta, tesoreria: tt.centavos, bi: b[kb].centavos, ajuste: tt.centavos - b[kb].centavos, tipo: eq ? 'EQUIVALENCIA_VALIDADA' : 'MISMO_CODIGO_NO_VALIDADO' });
      } else if (U.indexOf(tt.unidadId) >= 0) soloT.push(tt);
    });
    Object.keys(b).forEach(function (k) { if (!usadosB[k] && U.indexOf(b[k].unidadId) >= 0) soloBI.push(b[k]); });
    return { pares: pares, soloT: soloT, soloBI: soloBI };
  }

  return { compute: compute, adjustment: adjustment };
})();
